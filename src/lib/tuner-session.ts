import {
  adoptMicStream,
  beginCaptureFromGesture,
  contextNeedsResume,
  ensureCaptureContextAfterSession,
  getCaptureAudioContext,
  leaveCaptureForPlayback,
  markCaptureUsed,
  onHiddenReleaseCapture,
  releaseMicStream,
} from '@/lib/audio-context'
import { noteAudioEvent } from '@/lib/audio-log'
import {
  bindTunerLifecycle,
  isTunerWanted,
  lifecycleGeneration,
  markTunerGesture,
  setLifecyclePhase,
} from '@/lib/audio-lifecycle'
import { isNativeApp } from '@/lib/native-origin'
import {
  hasNativeAudioSessionPlugin,
  peekNativeMicPermission,
  requestNativeMicPermission,
  type NativeMicPermission,
} from '@/native/ios-audio-session'
import { clampA4 } from '@/lib/custom-presets'
import { analyzeFrequency, A4_HZ, rms } from '@/lib/notes'
import {
  captureChannelCount,
  captureDeviceLabel,
  captureSampleRate,
  connectRawInput,
  isPermissionError,
  isUnavailableError,
  loadInputDeviceId,
  logCapture,
  requestRawMic,
  saveInputDeviceId,
} from '@/lib/mic-capture'
import { createPitchScratch, estimateFromFilled, MAX_WINDOW } from '@/lib/mpm'
import { createSmoothState, pushEstimate, type SmoothState } from '@/lib/pitch-smooth'
import {
  isReferenceToneLeak,
  onReferenceToneChange,
  stopReferenceTone,
} from '@/lib/reference-tone'

const UI_PERIOD_MS = 16

export type TunerStatus =
  | 'idle'
  | 'starting'
  | 'listening'
  | 'denied'
  | 'unavailable'
  | 'error'

export type TunerReading = ReturnType<typeof analyzeFrequency> & {
  clarity: number
}

export type TunerDebugInfo = {
  sampleRate: number | null
  captureRate: number | null
  channelCount: number | null
  deviceLabel: string
  rms: number
  rawHz: number
  clarity: number
  note: string
  cents: number | null
  engine: 'worklet' | 'analyser' | 'none'
  muted: boolean
  trackState: string
}

export type TunerPermission = NativeMicPermission | 'unknown'

export type TunerSnapshot = {
  status: TunerStatus
  reading: TunerReading | null
  needsGesture: boolean
  permission: TunerPermission
  debug: TunerDebugInfo
}

type EstimateMsg = {
  type: 'estimate'
  hz: number
  clarity: number
  rms: number
  time: number
}

type StartOptions = {
  fromGesture?: boolean
  force?: boolean
  generation?: number
  streamPromise?: Promise<MediaStream>
  simple?: boolean
}

export const SILENT_RMS_MS = 1500

const listeners = new Set<(snapshot: TunerSnapshot) => void>()

const emptyDebug = (): TunerDebugInfo => ({
  sampleRate: null,
  captureRate: null,
  channelCount: null,
  deviceLabel: '—',
  rms: 0,
  rawHz: 0,
  clarity: 0,
  note: '—',
  cents: null,
  engine: 'none',
  muted: false,
  trackState: 'none',
})

let snapshot: TunerSnapshot = {
  status: 'idle',
  reading: null,
  needsGesture: false,
  permission: 'unknown',
  debug: emptyDebug(),
}

let a4Hz = A4_HZ
let sessionId = 0
let lastStartHadGesture = false
let startGeneration = 0
let lastError = ''
let lastCaptureRate: number | null = null
let lastChannelCount: number | null = null
let lastDeviceLabel = '—'
let preferredDeviceId: string | null = loadInputDeviceId()
let engine: 'worklet' | 'analyser' | 'none' = 'none'

let audio: AudioContext | null = null
let stream: MediaStream | null = null
let captureSource: AudioNode | null = null
let forkNotch: BiquadFilterNode | null = null
let rejectHz: number | null = null
let oscillator: OscillatorNode | null = null
let worklet: AudioWorkletNode | null = null
let raf = 0
let smooth: SmoothState = createSmoothState()
let lastPublish = 0
let lastTick = 0
let emptySince = 0
let emptyRetries = 0
let lastRmsLog = 0
let listeningSince = 0
let gapStartedAt = 0
let firstNoteLogged = false
let workletWarmed = false

function pitchWorkletUrl(): string {
  const base = import.meta.env.BASE_URL.endsWith('/')
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`
  return `${base}worklets/pitch-processor.js`
}

function emit(partial: Partial<TunerSnapshot>): void {
  snapshot = { ...snapshot, ...partial }
  for (const listener of listeners) listener(snapshot)
}

function currentDebug(partial: Partial<TunerDebugInfo> = {}): TunerDebugInfo {
  const track = stream?.getAudioTracks()[0]
  return {
    ...snapshot.debug,
    sampleRate: audio?.sampleRate ?? snapshot.debug.sampleRate,
    captureRate: lastCaptureRate,
    channelCount: lastChannelCount,
    deviceLabel: lastDeviceLabel,
    engine,
    muted: Boolean(track?.muted),
    trackState: track?.readyState ?? (stream ? 'unknown' : 'none'),
    ...partial,
  }
}

function exposeDebug(): void {
  if (typeof window === 'undefined') return
  Object.defineProperty(window, '__OMNICIAN_TUNER__', {
    configurable: true,
    get() {
      return {
        status: snapshot.status,
        needsGesture: snapshot.needsGesture,
        permission: snapshot.permission,
        track: stream?.getAudioTracks()[0]?.readyState ?? 'none',
        context: audio?.state ?? 'none',
        pages: isTunerWanted() ? 1 : 0,
        lastError,
        engine,
        sampleRate: audio?.sampleRate ?? null,
        captureRate: lastCaptureRate,
        channelCount: lastChannelCount,
        deviceLabel: lastDeviceLabel,
        workletUrl: pitchWorkletUrl(),
        debug: snapshot.debug,
        live: tracksAreLive(),
        hz: snapshot.reading?.frequency ?? snapshot.debug.rawHz,
        rms: snapshot.debug.rms,
      }
    },
  })
}

exposeDebug()

async function loadPitchWorklet(ctx: AudioContext): Promise<boolean> {
  if (!ctx.audioWorklet) {
    lastError = 'NO_AUDIO_WORKLET'
    return false
  }
  const url = pitchWorkletUrl()
  try {
    await ctx.audioWorklet.addModule(url)
    workletWarmed = true
    return true
  } catch (error) {
    lastError = `WORKLET: ${error instanceof Error ? error.message : String(error)} @ ${url}`
    return false
  }
}

/** Compile the pitch worklet as soon as Tuner is on screen, before the first pluck. */
export async function warmPitchWorklet(): Promise<void> {
  if (workletWarmed) return
  try {
    const ctx = getCaptureAudioContext()
    await loadPitchWorklet(ctx)
  } catch {
    workletWarmed = false
  }
}

async function micPermissionState(): Promise<'granted' | 'denied' | 'prompt' | 'unknown'> {
  try {
    const result = await navigator.permissions.query({
      name: 'microphone' as PermissionName,
    })
    if (result.state === 'granted' || result.state === 'denied' || result.state === 'prompt') {
      return result.state
    }
    return 'unknown'
  } catch {
    return 'unknown'
  }
}

function applyNotch(node: BiquadFilterNode | null, hz: number | null): void {
  if (!node) return
  if (hz && hz > 20) {
    node.frequency.value = hz
    node.Q.value = 18
    return
  }
  node.frequency.value = 12
  node.Q.value = 30
}

function applyEstimate(hz: number, clarity: number, signal: number, now: number): void {
  maybeRestartSilentNativeMic(signal, now)
  if (!lastRmsLog || now - lastRmsLog >= 500) {
    lastRmsLog = now
    const track = stream?.getAudioTracks()[0]
    noteAudioEvent(
      `tuner rms=${signal.toFixed(5)} hz=${hz.toFixed(2)} clr=${clarity.toFixed(3)} ctx=${audio?.state ?? 'none'} sr=${audio?.sampleRate ?? '—'} track=${track?.readyState ?? 'none'} muted=${track?.muted ? '1' : '0'}`,
    )
  }
  const heard = isReferenceToneLeak(hz, rejectHz, signal) ? 0 : hz
  const prev = lastTick || now
  lastTick = now
  const dt = Math.min(0.05, Math.max(0.003, (now - prev) / 1000))
  const next = pushEstimate(smooth, heard, clarity, heard > 0 ? signal : 0, now, dt)
  if (next.onset && next.hz) {
    const origin = gapStartedAt || listeningSince || now
    noteAudioEvent(
      `tuner onset dt=${(now - origin).toFixed(0)}ms hz=${next.hz.toFixed(2)} clr=${clarity.toFixed(3)}`,
    )
  }
  if (next.hz === null) {
    if (!gapStartedAt) gapStartedAt = now
    firstNoteLogged = false
  } else if (!firstNoteLogged) {
    firstNoteLogged = true
    const origin = gapStartedAt || listeningSince || now
    noteAudioEvent(
      `tuner first-note ${(now - origin).toFixed(0)}ms hz=${next.hz.toFixed(2)} clr=${clarity.toFixed(3)} onset=${next.onset ? '1' : '0'}`,
    )
    gapStartedAt = 0
  }
  const rawNote = hz > 0 ? analyzeFrequency(hz, a4Hz) : null
  const debug = currentDebug({
    rms: signal,
    rawHz: hz,
    clarity,
    note: rawNote ? `${rawNote.sharpName}${rawNote.octave}` : '—',
    cents: rawNote ? rawNote.cents : null,
  })

  if (next.hz === null) {
    if (snapshot.reading !== null && now - lastPublish > 32) {
      lastPublish = now
      emit({ reading: null, debug })
      return
    }
    if (now - lastPublish > 80) {
      lastPublish = now
      emit({ debug })
    }
    return
  }

  const due = next.snapped || now - lastPublish >= UI_PERIOD_MS
  if (!due) {
    if (now - lastPublish > 50) {
      lastPublish = now
      emit({ debug })
    }
    return
  }
  lastPublish = now
  const note = analyzeFrequency(next.hz, a4Hz)
  emit({ reading: { ...note, clarity }, debug })
}

function teardown(nextStatus: TunerStatus | null): void {
  sessionId += 1
  cancelAnimationFrame(raf)
  raf = 0
  lastPublish = 0
  lastTick = 0
  emptySince = 0
  lastRmsLog = 0
  listeningSince = 0
  gapStartedAt = 0
  firstNoteLogged = false
  smooth = createSmoothState()
  engine = 'none'
  lastDeviceLabel = stream ? lastDeviceLabel : '—'

  const node = worklet
  worklet = null
  try {
    node?.port.close()
    node?.disconnect()
  } catch {
    // already gone
  }

  try {
    captureSource?.disconnect()
  } catch {
    // already gone
  }
  captureSource = null
  try {
    forkNotch?.disconnect()
  } catch {
    // already gone
  }
  forkNotch = null

  const liveStream = stream
  stream = null
  releaseMicStream(liveStream)

  const osc = oscillator
  oscillator = null
  try {
    osc?.stop()
  } catch {
    // already stopped
  }

  audio = null

  if (nextStatus !== null) {
    emit({ status: nextStatus, reading: null, needsGesture: nextStatus === 'denied' })
  } else {
    emit({ reading: null })
  }
}

async function resumeContext(): Promise<boolean> {
  if (!audio || audio.state === 'closed') {
    emit({ needsGesture: snapshot.status === 'listening' || snapshot.needsGesture })
    return false
  }
  try {
    if (contextNeedsResume(audio) || audio.state !== 'running') await audio.resume()
  } catch {
    emit({ needsGesture: true })
    return false
  }
  if (audio.state === 'running') {
    if (snapshot.needsGesture) emit({ needsGesture: false })
    return true
  }
  emit({ needsGesture: true })
  return false
}

function tracksAreLive(): boolean {
  const track = stream?.getAudioTracks()[0]
  return Boolean(track && track.readyState === 'live')
}

function demoToneActive(): boolean {
  if (typeof window === 'undefined') return false
  const demoHz = Number(new URLSearchParams(window.location.search).get('demo'))
  return Number.isFinite(demoHz) && demoHz > 20 && demoHz < 4000
}

/** Listening with a running graph and a live mic track (or the ?demo oscillator). */
function micGraphIsLive(): boolean {
  if (snapshot.status !== 'listening') return false
  if (!audio || audio.state === 'closed') return false
  if (engine !== 'worklet' && engine !== 'analyser') return false
  if (demoToneActive()) return Boolean(oscillator)
  return tracksAreLive()
}

/** In-flight startTuner must not keep the mic after the user left Tuner. */
function finishIfTunerHidden(session: number, extraStream?: MediaStream | null): boolean {
  if (sessionId !== session) {
    if (extraStream) releaseMicStream(extraStream)
    return true
  }
  if (isTunerWanted() && startGeneration === lifecycleGeneration()) return false
  if (extraStream) releaseMicStream(extraStream)
  teardown('idle')
  leaveCaptureForPlayback()
  setLifecyclePhase('idle')
  return true
}

function maybeRestartSilentNativeMic(signal: number, now: number): void {
  if (!hasNativeAudioSessionPlugin()) return
  if (!isTunerWanted() || snapshot.status !== 'listening') return
  if (demoToneActive()) return
  if (signal >= 0.001) {
    emptySince = 0
    emptyRetries = 0
    return
  }
  if (!tracksAreLive()) return
  if (!emptySince) emptySince = now
  if (now - emptySince < SILENT_RMS_MS || emptyRetries >= 1) return
  emptyRetries += 1
  emptySince = 0
  const track = stream?.getAudioTracks()[0]
  noteAudioEvent(
    `tuner silent-retry rms=${signal.toFixed(5)} muted=${track?.muted ? '1' : '0'} state=${track?.readyState ?? 'none'} ctx=${audio?.state ?? 'none'}`,
  )
  void startTuner({ force: true, fromGesture: lastStartHadGesture, simple: true })
}

export function getTunerSnapshot(): TunerSnapshot {
  return snapshot
}

export function subscribeTuner(listener: (next: TunerSnapshot) => void): () => void {
  listeners.add(listener)
  listener(snapshot)
  return () => {
    listeners.delete(listener)
  }
}

export function setTunerA4(next: number): void {
  a4Hz = clampA4(next)
}

export function getTunerInputDeviceId(): string | null {
  return preferredDeviceId
}

export async function setTunerInputDevice(id: string | null): Promise<void> {
  preferredDeviceId = id
  saveInputDeviceId(id)
  if (isTunerWanted()) {
    const micPromise = requestRawMic(preferredDeviceId, { prompt: true })
    await startTuner({ force: true, fromGesture: true, streamPromise: micPromise })
  }
}

export function stopTuner(): void {
  teardown('idle')
  setLifecyclePhase('idle')
}

/** Stop mic + restore .playback. Sync; tab switches must not await. */
export function haltTuner(): void {
  stopReferenceTone()
  teardown('idle')
  leaveCaptureForPlayback()
  setLifecyclePhase('idle')
}

export async function startTuner(options: StartOptions = {}): Promise<void> {
  const fromGesture = Boolean(options.fromGesture)
  if (fromGesture) {
    lastStartHadGesture = true
    markTunerGesture()
  }

  startGeneration = options.generation ?? lifecycleGeneration()
  if (!isTunerWanted()) return

  const deadListening = snapshot.status === 'listening' && !micGraphIsLive()
  const force = Boolean(options.force) || deadListening

  if (!force && snapshot.status === 'starting') {
    void resumeContext()
    return
  }
  if (!force && micGraphIsLive()) {
    void resumeContext()
    return
  }

  if (force) {
    teardown(null)
  }

  if (!window.isSecureContext) {
    emit({ status: 'unavailable', reading: null, needsGesture: false })
    return
  }

  emit({ status: 'starting', reading: null, needsGesture: false })
  setLifecyclePhase('requesting')
  smooth = createSmoothState()

  const session = sessionId + 1
  sessionId = session

  let ctx: AudioContext
  try {
    ctx = fromGesture || lastStartHadGesture ? beginCaptureFromGesture() : getCaptureAudioContext()
    if (audio && audio.state !== 'closed' && audio !== ctx) {
      audio = ctx
    }
  } catch {
    if (sessionId === session) emit({ status: 'unavailable', needsGesture: false })
    return
  }

  audio = ctx
  void ctx.resume().catch(() => undefined)

  const demoHz = Number(new URLSearchParams(window.location.search).get('demo'))
  const useDemo = Number.isFinite(demoHz) && demoHz > 20 && demoHz < 4000

  if (!useDemo) {
    const nativePerm = fromGesture
      ? await requestNativeMicPermission()
      : await peekNativeMicPermission()
    if (finishIfTunerHidden(session)) return
    emit({ permission: nativePerm })
    if (nativePerm === 'denied') {
      emit({ status: 'denied', reading: null, needsGesture: false, permission: 'denied' })
      setLifecyclePhase('idle')
      return
    }
    if (nativePerm === 'undetermined' && isNativeApp() && !fromGesture && !lastStartHadGesture) {
      emit({ status: 'idle', reading: null, needsGesture: true, permission: 'undetermined' })
      setLifecyclePhase('idle')
      return
    }
  }

  let source: AudioNode
  if (useDemo) {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    gain.gain.value = 0.22
    osc.type = 'sawtooth'
    osc.frequency.value = demoHz
    osc.connect(gain)
    osc.start()
    oscillator = osc
    source = gain
  } else {
    markCaptureUsed()
    let nextStream: MediaStream
    try {
      nextStream = await (options.streamPromise ??
        requestRawMic(preferredDeviceId, { prompt: fromGesture, simple: options.simple }))
    } catch (error) {
      lastError = `${error instanceof Error ? error.name : 'Error'}: ${error instanceof Error ? error.message : String(error)}`
      if (audio === ctx) audio = null
      if (finishIfTunerHidden(session)) return
      if (isPermissionError(error)) {
        const permission = await micPermissionState()
        if (finishIfTunerHidden(session)) return
        if (permission === 'denied' || lastStartHadGesture || fromGesture) {
          emit({ status: 'denied', needsGesture: true, reading: null })
          return
        }
        emit({ status: 'idle', needsGesture: true, reading: null })
        return
      }
      if (isUnavailableError(error)) {
        emit({ status: 'unavailable', needsGesture: false, reading: null })
        return
      }
      emit({ status: 'error', needsGesture: true, reading: null })
      return
    }

    if (finishIfTunerHidden(session, nextStream)) {
      if (audio === ctx) audio = null
      return
    }

    stream = adoptMicStream(nextStream)
    const micTrack = nextStream.getAudioTracks()[0]
    if (micTrack) {
      micTrack.enabled = true
      micTrack.addEventListener('mute', () => noteAudioEvent('tuner track mute'))
      micTrack.addEventListener('unmute', () => noteAudioEvent('tuner track unmute'))
    }
    // Dedicated mic context after playAndRecord is active. Session category
    // changes interrupt WKWebView; recreate if this graph is stale.
    ctx = ensureCaptureContextAfterSession()
    audio = ctx
    try {
      if (contextNeedsResume(ctx) || ctx.state !== 'running') {
        await ctx.resume()
      }
    } catch {
      try {
        await ctx.resume()
      } catch {
        /* pointerdown / beginTunerFromTap will retry */
      }
    }
    if (finishIfTunerHidden(session)) return
    const track = nextStream.getAudioTracks()[0]
    const trackRate = captureSampleRate(nextStream)
    lastChannelCount = captureChannelCount(nextStream)
    lastDeviceLabel = captureDeviceLabel(nextStream)
    if (trackRate) lastCaptureRate = trackRate
    if (track) {
      logCapture({
        settings: track.getSettings(),
        constraints: track.getConstraints(),
        contextSampleRate: ctx.sampleRate,
        baseLatency: ctx.baseLatency,
        outputLatency: 'outputLatency' in ctx ? ctx.outputLatency : null,
      })
    }
    try {
      source = ctx.createMediaStreamSource(nextStream)
      captureSource = source
    } catch (error) {
      lastError = `SOURCE: ${error instanceof Error ? error.message : String(error)}`
      releaseMicStream(nextStream)
      stream = null
      if (audio === ctx) audio = null
      if (sessionId !== session) return
      emit({ status: 'error', needsGesture: true, reading: null })
      return
    }
  }

  if (finishIfTunerHidden(session)) return

  try {
    await ctx.resume()
  } catch {
    try {
      await ctx.resume()
    } catch {
      /* gesture resume is best-effort; needsGesture is set below */
    }
  }
  if (finishIfTunerHidden(session)) return

  let workletOk = false
  try {
    workletOk = await loadPitchWorklet(ctx)
  } catch (error) {
    lastError = `WORKLET: ${error instanceof Error ? error.message : String(error)}`
    workletOk = false
  }
  if (finishIfTunerHidden(session)) {
    if (audio === ctx) audio = null
    return
  }

  const onEstimate = (hz: number, clarity: number, signal: number) => {
    if (sessionId !== session) return
    applyEstimate(hz, clarity, signal, performance.now())
  }

  const notch = ctx.createBiquadFilter()
  notch.type = 'notch'
  applyNotch(notch, rejectHz)
  source.connect(notch)
  forkNotch = notch
  const pitched = notch

  const attachAnalyser = () => {
    const analyser = ctx.createAnalyser()
    const fftSize = Math.min(32768, Math.max(16384, MAX_WINDOW))
    analyser.fftSize = fftSize
    analyser.smoothingTimeConstant = 0
    connectRawInput(ctx, pitched, analyser)
    const scratch = createPitchScratch()
    const buffer = new Float32Array(fftSize)
    let prevHz: number | null = null
    let misses = 0
    const tick = () => {
      if (sessionId !== session) return
      analyser.getFloatTimeDomainData(buffer)
      const signal = rms(buffer.subarray(buffer.length - Math.min(buffer.length, 2048)))
      const estimate = estimateFromFilled(buffer, buffer.length, ctx.sampleRate, scratch, prevHz)
      if (estimate.frequency > 0) {
        prevHz = estimate.frequency
        misses = 0
      } else {
        misses += 1
        if (misses > 12) prevHz = null
      }
      onEstimate(estimate.frequency, estimate.clarity, signal)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    engine = 'analyser'
  }

  try {
    if (workletOk) {
      try {
        const node = new AudioWorkletNode(ctx, 'omnician-pitch', {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          outputChannelCount: [1],
          channelCount: 1,
          channelCountMode: 'explicit',
          channelInterpretation: 'speakers',
        })
        node.port.onmessage = (event: MessageEvent<EstimateMsg & { channelCount?: number }>) => {
          if (event.data?.type !== 'estimate') return
          if (typeof event.data.channelCount === 'number') lastChannelCount = event.data.channelCount
          onEstimate(event.data.hz, event.data.clarity, event.data.rms)
        }
        connectRawInput(ctx, pitched, node)
        worklet = node
        engine = 'worklet'
      } catch (error) {
        lastError = `WORKLET_NODE: ${error instanceof Error ? error.message : String(error)}`
        attachAnalyser()
      }
    } else {
      attachAnalyser()
    }

    if (finishIfTunerHidden(session)) return
    const needsGesture = contextNeedsResume(ctx)
    listeningSince = performance.now()
    gapStartedAt = listeningSince
    firstNoteLogged = false
    noteAudioEvent(
      `tuner listening ctx=${ctx.state} sr=${ctx.sampleRate} engine=${engine} ${currentDebug().trackState} muted=${currentDebug().muted ? '1' : '0'}`,
    )
    emit({
      status: 'listening',
      needsGesture,
      permission: 'granted',
      reading: null,
      debug: currentDebug(),
    })
    setLifecyclePhase('running')
  } catch (error) {
    lastError = `${error instanceof Error ? error.name : 'Error'}: ${error instanceof Error ? error.message : String(error)}`
    if (sessionId !== session) return
    teardown(null)
    emit({ status: 'error', needsGesture: true, reading: null })
    setLifecyclePhase('idle')
  }
}

export async function resumeTuner(): Promise<void> {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return

  if (!isTunerWanted()) return

  if (micGraphIsLive()) {
    const resumed = await resumeContext()
    if (!resumed) emit({ needsGesture: true })
    return
  }

  await startTuner({ force: true, fromGesture: lastStartHadGesture })
}

export function primeTuner(): void {
  lastStartHadGesture = true
  markTunerGesture()
}

/** Tap on the Tuner tab: resume contexts in the gesture; routing starts capture. */
export function beginTunerFromTap(): void {
  primeTuner()
  void resumeContext()
}

export function enterTunerPage(): void {
  emptyRetries = 0
  emptySince = 0
  if (micGraphIsLive()) {
    void resumeContext()
    return
  }
  void startTuner({
    fromGesture: lastStartHadGesture,
    force: snapshot.status === 'listening',
  })
}

export function leaveTunerPage(): void {
  haltTuner()
}

onHiddenReleaseCapture(() => {
  stopReferenceTone()
  if (stream) haltTuner()
})

bindTunerLifecycle((generation, fromGesture) => {
  void startTuner({ fromGesture, force: true, generation })
}, haltTuner)

onReferenceToneChange((hz) => {
  rejectHz = hz
  applyNotch(forkNotch, hz)
})
