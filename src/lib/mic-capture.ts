import {
  adoptMicStream,
  awaitPlayAndRecordForMic,
  getCaptureAudioContext,
  prepareCaptureFromGesture,
  resumeCaptureAudioContext,
} from '@/lib/audio-context'
import { trackLabelLooksLikeHfp } from '@/lib/audio-health'
import { noteAudioEvent } from '@/lib/audio-log'
import { peekNativeMicPermission, requestNativeMicPermission } from '@/native/ios-audio-session'

type ChromeAudioTrack = MediaTrackConstraints & {
  googEchoCancellation?: boolean
  googNoiseSuppression?: boolean
  googAutoGainControl?: boolean
  googHighpassFilter?: boolean
  googTypingNoiseDetection?: boolean
  voiceIsolation?: boolean | { exact?: boolean }
  latency?: number
}

const INPUT_KEY = 'omnician.tuner-input.v1'

function rawAudio(deviceId?: string | null): ChromeAudioTrack {
  const constraints: ChromeAudioTrack = {
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    channelCount: { ideal: 2, max: 2 },
    latency: 0.01,
    googEchoCancellation: false,
    googNoiseSuppression: false,
    googAutoGainControl: false,
    googHighpassFilter: false,
    googTypingNoiseDetection: false,
    voiceIsolation: false,
  }
  if (deviceId) {
    ;(constraints as MediaTrackConstraints).deviceId = { exact: deviceId }
  }
  return constraints
}

export type CaptureReport = {
  settings: MediaTrackSettings
  constraints: MediaTrackConstraints
  contextSampleRate: number
  baseLatency: number
  outputLatency: number | null
}

export function logCapture(report: CaptureReport): void {
  const settings = report.settings
  noteAudioEvent(
    `capture settings sr=${settings.sampleRate ?? '—'} ch=${settings.channelCount ?? '—'} echo=${String(settings.echoCancellation)} ns=${String(settings.noiseSuppression)} agc=${String(settings.autoGainControl)} ctxSr=${report.contextSampleRate}`,
  )
  if (!import.meta.env.DEV) return
  console.info('[omnician tuner] capture', {
    applied: report.settings,
    requested: report.constraints,
    contextSampleRate: report.contextSampleRate,
    baseLatencyMs: Math.round(report.baseLatency * 1000),
    outputLatencyMs:
      report.outputLatency === null ? null : Math.round(report.outputLatency * 1000),
  })
}

export function loadInputDeviceId(): string | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(INPUT_KEY)
    return raw && raw.length > 0 ? raw : null
  } catch {
    return null
  }
}

export function saveInputDeviceId(id: string | null): void {
  if (typeof localStorage === 'undefined') return
  if (!id) localStorage.removeItem(INPUT_KEY)
  else localStorage.setItem(INPUT_KEY, id)
}

async function preferredBuiltInDeviceId(): Promise<string | null> {
  const devices = await listAudioInputs()
  const builtin = devices.find((item) => {
    const label = item.label || ''
    if (trackLabelLooksLikeHfp(label)) return false
    return /iphone|ipad|built-?in/i.test(label) && /mic/i.test(label)
  })
  return builtin?.deviceId ?? null
}

async function deviceIdLooksLikeHfp(id: string): Promise<boolean> {
  const devices = await listAudioInputs()
  const match = devices.find((item) => item.deviceId === id)
  return match ? trackLabelLooksLikeHfp(match.label) : false
}

export async function listAudioInputs(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return []
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    return devices.filter((item) => item.kind === 'audioinput')
  } catch {
    return []
  }
}

function describeConstraints(constraints: MediaStreamConstraints): string {
  const audio = constraints.audio
  if (audio === true) return 'audio:true'
  if (!audio) return 'audio:off'
  const echo = 'echoCancellation' in audio ? String(audio.echoCancellation) : '?'
  const device = audio.deviceId ? 'device' : 'default'
  return `raw echo=${echo} ${device}`
}

function describeTrack(track: MediaStreamTrack | undefined): string {
  if (!track) return 'none'
  const settings = track.getSettings()
  return `state=${track.readyState} muted=${track.muted ? '1' : '0'} enabled=${track.enabled ? '1' : '0'} sr=${settings.sampleRate ?? '—'} label=${track.label || '—'}`
}

async function waitTrackUnmute(track: MediaStreamTrack, ms = 250): Promise<void> {
  if (!track.muted) return
  await new Promise<void>((resolve) => {
    const done = () => {
      track.removeEventListener('unmute', done)
      window.clearTimeout(timer)
      resolve()
    }
    const timer = window.setTimeout(done, ms)
    track.addEventListener('unmute', done)
  })
}

export async function requestRawMic(
  deviceId?: string | null,
  options?: { prompt?: boolean; simple?: boolean },
): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw Object.assign(new Error('NO_MIC_API'), { code: 'unavailable' })
  }

  const prompt = options?.prompt !== false
  const nativePerm = prompt ? await requestNativeMicPermission() : await peekNativeMicPermission()
  if (nativePerm === 'denied') {
    throw Object.assign(new Error('MIC_DENIED'), { name: 'NotAllowedError' })
  }
  if (nativePerm === 'undetermined' && !prompt) {
    throw Object.assign(new Error('MIC_PROMPT'), { name: 'NotAllowedError' })
  }
  prepareCaptureFromGesture()
  await awaitPlayAndRecordForMic()

  const builtinId = await preferredBuiltInDeviceId()
  const saved = deviceId ?? loadInputDeviceId()
  const preferred =
    saved && !(await deviceIdLooksLikeHfp(saved)) ? saved : builtinId ?? saved
  const simple = Boolean(options?.simple)
  const attempts: MediaStreamConstraints[] = simple
    ? [{ audio: true, video: false }]
    : [
        { audio: rawAudio(preferred), video: false },
        {
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
            channelCount: 2,
            ...(preferred ? { deviceId: { exact: preferred } } : {}),
          },
          video: false,
        },
        {
          audio: {
            echoCancellation: false,
            noiseSuppression: false,
            autoGainControl: false,
          },
          video: false,
        },
        { audio: true, video: false },
      ]

  let lastError: unknown
  for (const constraints of attempts) {
    try {
      noteAudioEvent(`gum try ${describeConstraints(constraints)}`)
      const stream = await navigator.mediaDevices.getUserMedia(constraints)
      const track = stream.getAudioTracks()[0]
      if (track) {
        track.enabled = true
        if (track.muted) await waitTrackUnmute(track)
      }
      noteAudioEvent(`gum ok ${describeConstraints(constraints)} ${describeTrack(track)}`)
      if (track && track.readyState !== 'live') {
        stream.getTracks().forEach((item) => item.stop())
        continue
      }
      if (track && trackLabelLooksLikeHfp(track.label)) {
        noteAudioEvent(`gum drop hfp input ${track.label}`)
        stream.getTracks().forEach((item) => item.stop())
        continue
      }
      const cap = getCaptureAudioContext()
      if (cap.state !== 'running') {
        void cap.resume().catch((error) => {
          noteAudioEvent(`capture resume after gum ${error instanceof Error ? error.message : String(error)}`)
        })
      }
      return adoptMicStream(stream)
    } catch (error) {
      lastError = error
      noteAudioEvent(
        `gum fail ${describeConstraints(constraints)} ${error instanceof Error ? error.name : 'Error'}: ${error instanceof Error ? error.message : String(error)}`,
      )
      if (isPermissionError(error)) throw error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('MIC_FAILED')
}

function errorName(error: unknown): string {
  if (!error || typeof error !== 'object' || !('name' in error)) return ''
  return String(error.name)
}

function errorMessage(error: unknown): string {
  if (!error || typeof error !== 'object' || !('message' in error)) return ''
  return String(error.message)
}

export function isPermissionError(error: unknown): boolean {
  const name = errorName(error)
  return (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    name === 'SecurityError'
  )
}

export function isUnavailableError(error: unknown): boolean {
  const name = errorName(error)
  return (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'NotReadableError' ||
    name === 'OverconstrainedError' ||
    errorMessage(error) === 'NO_MIC_API'
  )
}

export function captureSampleRate(stream: MediaStream): number | null {
  const rate = stream.getAudioTracks()[0]?.getSettings()?.sampleRate
  return typeof rate === 'number' && rate >= 8000 && rate <= 192000 ? rate : null
}

export function captureChannelCount(stream: MediaStream): number | null {
  const count = stream.getAudioTracks()[0]?.getSettings()?.channelCount
  return typeof count === 'number' && count > 0 ? count : null
}

export function captureDeviceLabel(stream: MediaStream): string {
  const track = stream.getAudioTracks()[0]
  return track?.label || 'Default input'
}

export function createTunerContextSync(_sampleRate?: number | null): AudioContext {
  return getCaptureAudioContext()
}

export async function createTunerContext(): Promise<AudioContext> {
  const audio = getCaptureAudioContext()
  try {
    await audio.resume()
  } catch {
    await resumeCaptureAudioContext()
  }
  return audio
}

export const TUNER_INPUT_GAIN_DB = 12
export const TUNER_INPUT_GAIN = 10 ** (TUNER_INPUT_GAIN_DB / 20)

let softLimitCurve: Float32Array<ArrayBuffer> | null = null

function tunerSoftLimitCurve(): Float32Array<ArrayBuffer> {
  if (softLimitCurve) return softLimitCurve
  const n = 1024
  const curve = new Float32Array(new ArrayBuffer(n * 4))
  for (let i = 0; i < n; i += 1) {
    const x = i / (n / 2) - 1
    curve[i] = Math.tanh(x)
  }
  softLimitCurve = curve
  return curve
}

/** Mono downmix + 6 Hz high-pass + 8 kHz low-pass + ~+12 dB with tanh limit. No AGC. */
export function connectRawInput(audio: AudioContext, source: AudioNode, dest: AudioNode): GainNode {
  const mono = audio.createGain()
  mono.channelCount = 1
  mono.channelCountMode = 'explicit'
  mono.channelInterpretation = 'speakers'

  const highpass = audio.createBiquadFilter()
  highpass.type = 'highpass'
  highpass.frequency.value = 6
  highpass.Q.value = 0.707

  const lowpass = audio.createBiquadFilter()
  lowpass.type = 'lowpass'
  lowpass.frequency.value = 8000
  lowpass.Q.value = 0.707

  const boost = audio.createGain()
  boost.gain.value = TUNER_INPUT_GAIN

  const limit = audio.createWaveShaper()
  limit.curve = tunerSoftLimitCurve()
  limit.oversample = '2x'

  source.connect(mono)
  mono.connect(highpass)
  highpass.connect(lowpass)
  lowpass.connect(boost)
  boost.connect(limit)
  limit.connect(dest)

  // Safari/WebKit skip worklets that never reach destination.
  const silent = audio.createGain()
  silent.gain.value = 0
  dest.connect(silent)
  silent.connect(audio.destination)
  return mono
}
