import { Capacitor, registerPlugin } from '@capacitor/core'

import { noteAudioEvent } from '@/lib/audio-log'
import { hardwareRouteChanged, ROUTE_QUIET_MS, sessionIsUnsafeForContext } from '@/lib/audio-health'
import { routeEventIsNoOp } from '@/lib/audio-route-policy'

function formatBridgeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`
  return String(error)
}

export type NativeDecodedSample = {
  sampleRate: number
  numberOfChannels: number
  length: number
  pcmBase64: string
}

export type NativeSessionSnapshot = {
  category: string
  mode?: string
  options: string
  sampleRate?: number
  ioBufferDuration?: number
  inputs?: string
  outputs?: string
  inputTypes?: string
  outputTypes?: string
  hfp?: boolean
  otherAudioPlaying: boolean
  nowPlaying?: boolean
  error?: string
}

export type NativeMicPermission = 'granted' | 'denied' | 'undetermined'

type NativeMicPermissionRow = {
  status?: NativeMicPermission | string
  granted?: boolean
}

export type NativeSessionEvent = {
  action?: string
  event?: string
  reason?: string
  oldIn?: string
  newIn?: string
  oldOut?: string
  newOut?: string
  skipped?: boolean
}

type NativeAudioPlugin = {
  setSession?: (options: { category: 'playback' | 'playAndRecord' }) => Promise<NativeSessionSnapshot | unknown>
  getSession?: () => Promise<NativeSessionSnapshot>
  requestMicPermission?: () => Promise<NativeMicPermissionRow>
  getMicPermission?: () => Promise<NativeMicPermissionRow>
  openAppSettings?: () => Promise<{ ok?: boolean }>
  setNowPlaying?: (options: { title: string; subtitle: string; playing: boolean; artworkUrl?: string }) => Promise<unknown>
  clearNowPlaying?: () => Promise<unknown>
  shareText?: (options: { text: string; title?: string }) => Promise<{ ok?: boolean }>
  decodeSample?: (options: { base64: string; ext?: string }) => Promise<NativeDecodedSample>
  addListener?: (
    event: string,
    cb: (data: NativeSessionEvent) => void,
  ) => Promise<{ remove: () => Promise<void> }> | { remove: () => Promise<void> }
}

const OmnicianAudio = registerPlugin<NativeAudioPlugin>('OmnicianAudio')

let lastNativeSession: NativeSessionSnapshot | null = null
let lastAskedCategory: 'playback' | 'playAndRecord' | null = null
let sessionListenerWired = false
const sessionListeners = new Set<(event: string, detail: NativeSessionEvent) => void>()
let applySeq = 0
let sessionEpoch = 0
let applyChain: Promise<void> = Promise.resolve()
let testPlugin: NativeAudioPlugin | null | undefined
let nativeEventInFlight = false
let lastHardwareSnap: NativeSessionSnapshot | null = null

export function nativeSessionEpoch(): number {
  return sessionEpoch
}

export function nativeHardwareSampleRate(): number | null {
  const rate = lastNativeSession?.sampleRate
  return typeof rate === 'number' && rate >= 8000 ? rate : null
}

export function isNativeAudioEventInFlight(): boolean {
  return nativeEventInFlight
}

export function markNativeAudioEventInFlight(value: boolean): void {
  nativeEventInFlight = value
}

export function formatNativeSession(snap: NativeSessionSnapshot | null): string {
  if (!snap) return 'av=none'
  const bits = [
    `cat=${snap.category}`,
    snap.mode ? `mode=${snap.mode}` : null,
    snap.sampleRate ? `sr=${Math.round(snap.sampleRate)}` : null,
    snap.inputs ? `in=${snap.inputs}` : null,
    snap.outputs ? `out=${snap.outputs}` : null,
    snap.hfp ? 'hfp=1' : null,
    snap.error ? `err=${snap.error}` : null,
  ]
  return bits.filter(Boolean).join(' ')
}

function rememberSession(row: unknown): NativeSessionSnapshot | null {
  if (!row || typeof row !== 'object' || !('category' in row)) return lastNativeSession
  lastNativeSession = row as NativeSessionSnapshot
  return lastNativeSession
}

function nativePlugin(): NativeAudioPlugin | null {
  if (testPlugin !== undefined) return testPlugin
  if (typeof window === 'undefined') return null
  if (!Capacitor.isNativePlatform()) return null
  return OmnicianAudio
}

/** Tests inject a fake OmnicianAudio plugin so session writes can be asserted in Node. */
export function installNativeAudioPluginForTests(plugin: NativeAudioPlugin | null | undefined): void {
  testPlugin = plugin
}

/** True when OmnicianAudio.setSession is available (Capacitor or a test fake). */
export function hasNativeAudioSessionPlugin(): boolean {
  return nativePlugin()?.setSession != null
}

function parseMicPermission(row: NativeMicPermissionRow | undefined, grantedFallback?: boolean): NativeMicPermission {
  const status = typeof row?.status === 'string' ? row.status : ''
  if (status === 'granted' || status === 'denied' || status === 'undetermined') return status
  if (typeof row?.granted === 'boolean') return row.granted ? 'granted' : 'denied'
  if (grantedFallback === true) return 'granted'
  if (grantedFallback === false) return 'denied'
  return 'undetermined'
}

let micPermissionInFlight: Promise<NativeMicPermission> | null = null

/**
 * Native iOS record-permission prompt (NSMicrophoneUsageDescription).
 * No-ops as granted on web so the browser can prompt via getUserMedia.
 */
export async function requestNativeMicPermission(): Promise<NativeMicPermission> {
  const plugin = nativePlugin()
  if (!plugin?.requestMicPermission) return 'granted'
  if (micPermissionInFlight) return micPermissionInFlight
  micPermissionInFlight = plugin
    .requestMicPermission()
    .then((row) => {
      const status = parseMicPermission(row)
      noteAudioEvent(`mic permission ${status}`)
      return status
    })
    .catch(() => 'undetermined' as const)
    .finally(() => {
      micPermissionInFlight = null
    })
  return micPermissionInFlight
}

/** Read-only mic permission. Does not show the iOS prompt. Web: granted so getUserMedia can ask. */
export async function peekNativeMicPermission(): Promise<NativeMicPermission> {
  const plugin = nativePlugin()
  if (plugin?.getMicPermission) {
    try {
      return parseMicPermission(await plugin.getMicPermission())
    } catch {
      return 'undetermined'
    }
  }
  if (!plugin?.requestMicPermission) return 'granted'
  return 'undetermined'
}

export function canOpenAppSettings(): boolean {
  return nativePlugin()?.openAppSettings != null
}

export async function openOmnicianAppSettings(): Promise<boolean> {
  const plugin = nativePlugin()
  if (!plugin?.openAppSettings) return false
  try {
    const row = await plugin.openAppSettings()
    return row?.ok !== false
  } catch {
    return false
  }
}

export const NATIVE_SESSION_WAIT_MS = 450

/** Resolves after the latest native setSession write (or skip), or the timeout. */
export async function waitNativeAudioSession(ms = NATIVE_SESSION_WAIT_MS): Promise<void> {
  await Promise.race([
    applyChain.catch(() => undefined),
    new Promise<void>((resolve) => {
      setTimeout(resolve, ms)
    }),
  ])
}

async function pullNativeSessionSnapshot(): Promise<void> {
  const plugin = nativePlugin()
  if (!plugin?.getSession) return
  try {
    rememberSession(await plugin.getSession())
  } catch {
    /* overlay / tests */
  }
}

/**
 * Tuner/Listen: the native session must already be playAndRecord *and active*
 * before WKWebView getUserMedia. A leftover Click .playback category yields
 * live tracks with no samples.
 */
export async function awaitNativePlayAndRecord(): Promise<boolean> {
  if (!hasNativeAudioSessionPlugin()) {
    await waitNativeAudioSession()
    return true
  }
  await waitNativeAudioSession()
  await pullNativeSessionSnapshot()
  if (lastNativeSession?.category === 'playAndRecord' || lastAskedCategory === 'playAndRecord') {
    return true
  }
  applyNativeAudioSession('play-and-record')
  await waitNativeAudioSession()
  await pullNativeSessionSnapshot()
  return lastNativeSession?.category === 'playAndRecord'
}

export async function refreshNativeAudioSession(): Promise<NativeSessionSnapshot | null> {
  await pullNativeSessionSnapshot()
  return lastNativeSession
}

/** Wait for HFP/16 kHz to drop after a route-change storm, or the session timeout. */
export async function waitForSafeNativeRoute(ms = NATIVE_SESSION_WAIT_MS): Promise<boolean> {
  if (!hasNativeAudioSessionPlugin()) return true
  const deadline = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + ms
  while ((typeof performance !== 'undefined' ? performance.now() : Date.now()) < deadline) {
    await pullNativeSessionSnapshot()
    if (!sessionIsUnsafeForContext(lastNativeSession)) return true
    await new Promise<void>((resolve) => {
      setTimeout(resolve, ROUTE_QUIET_MS)
    })
  }
  await pullNativeSessionSnapshot()
  return !sessionIsUnsafeForContext(lastNativeSession)
}

export async function flushNativeAudioSessionForTests(): Promise<void> {
  await waitNativeAudioSession()
}

/**
 * Talks to the iOS OmnicianAudio plugin when running inside Capacitor.
 * Native always stays on playAndRecord (A2DP + speaker, built-in mic) so
 * Tuner ↔ Click does not flip category or pull in HFP. No-ops in Safari.
 */
export function applyNativeAudioSession(_kind: 'playback' | 'play-and-record'): boolean {
  const plugin = nativePlugin()
  if (!plugin?.setSession) return false
  const category = 'playAndRecord'
  if (lastNativeSession?.category === 'playAndRecord') return true
  if (lastAskedCategory === 'playAndRecord' && lastNativeSession == null) return true
  lastAskedCategory = category
  const seq = ++applySeq
  sessionEpoch += 1
  const epoch = sessionEpoch
  applyChain = applyChain.catch(() => undefined).then(async () => {
    if (seq !== applySeq || lastAskedCategory !== category) return
    try {
      const row = await plugin.setSession!({ category })
      if (seq !== applySeq) return
      const snap = rememberSession(row)
      noteAudioEvent(`av setSession ${category} ${formatNativeSession(snap)} epoch=${epoch}`)
    } catch (error) {
      const message = formatBridgeError(error)
      if (lastNativeSession) lastNativeSession = { ...lastNativeSession, error: message }
      noteAudioEvent(`av setSession ${category} error ${message}`)
    }
  })
  return true
}

export function peekNativeAudioSession(): NativeSessionSnapshot | null {
  return lastNativeSession
}

export function resetNativeAudioSessionForTests(): void {
  lastNativeSession = null
  lastAskedCategory = null
  sessionListenerWired = false
  sessionListeners.clear()
  applySeq = 0
  sessionEpoch = 0
  applyChain = Promise.resolve()
  testPlugin = undefined
  nativeEventInFlight = false
  lastHardwareSnap = null
}

export async function shareNativeText(text: string, title = 'Omnician audio log'): Promise<boolean> {
  const plugin = nativePlugin()
  if (!plugin?.shareText) return false
  try {
    const row = await plugin.shareText({ text, title })
    return row?.ok !== false
  } catch {
    return false
  }
}

export function pullNativeAudioSession(): void {
  const plugin = nativePlugin()
  if (!plugin?.getSession) return
  void plugin.getSession().then((row) => {
    rememberSession(row)
  }).catch(() => {
    /* overlay only */
  })
}

export function publishNativeNowPlaying(info: {
  title: string
  subtitle: string
  playing: boolean
  artworkUrl?: string
}): void {
  const plugin = nativePlugin()
  if (!plugin?.setNowPlaying) return
  void plugin.setNowPlaying(info).catch(() => {
    /* JS MediaSession still applies */
  })
}

export function clearNativeNowPlaying(): void {
  const plugin = nativePlugin()
  if (!plugin?.clearNowPlaying) return
  void plugin.clearNowPlaying().catch(() => {
    /* ignore */
  })
}

export function listenNativeSession(
  onEvent: (event: string, detail: NativeSessionEvent) => void,
): () => void {
  sessionListeners.add(onEvent)
  wireNativeSessionListener()
  return () => {
    sessionListeners.delete(onEvent)
  }
}

function formatRouteDetail(data: NativeSessionEvent): string {
  return `reason=${data.reason ?? '—'} in=${data.oldIn ?? '—'}->${data.newIn ?? '—'} out=${data.oldOut ?? '—'}->${data.newOut ?? '—'}`
}

function wireNativeSessionListener(): void {
  if (sessionListenerWired) return
  const plugin = nativePlugin()
  if (!plugin?.addListener) return
  sessionListenerWired = true
  void Promise.resolve(
    plugin.addListener('session', (data) => {
      const event = typeof data?.event === 'string' ? data.event : ''
      if (!event) return
      if (event === 'interrupt-began') nativeEventInFlight = true
      if (event === 'interrupt-ended' || event === 'interrupt-resume') nativeEventInFlight = false
      if (event.startsWith('keepCategory-') || event.startsWith('setCategory-') || event.startsWith('setActive-')) {
        const cat = event.slice(event.indexOf('-') + 1)
        if (cat === 'playback' || cat === 'playAndRecord') {
          lastAskedCategory = cat
          if (lastNativeSession) lastNativeSession = { ...lastNativeSession, category: cat }
        }
      }
      const noOpRoute =
        event === 'route-skip' ||
        Boolean(data.skipped) ||
        routeEventIsNoOp({
          reason: data.reason ?? '',
          oldIn: data.oldIn ?? '',
          newIn: data.newIn ?? '',
          oldOut: data.oldOut ?? '',
          newOut: data.newOut ?? '',
        })
      if (event === 'route-skip' || event === 'route-change') {
        if (noOpRoute) {
          noteAudioEvent(`skipped no-op route change ${formatRouteDetail(data)}`)
        } else {
          noteAudioEvent(`av route-change ${formatRouteDetail(data)} ${formatNativeSession(lastNativeSession)}`)
        }
      } else {
        noteAudioEvent(`av ${event} ${formatNativeSession(lastNativeSession)}`)
      }
      const detail: NativeSessionEvent = { ...data, event, skipped: noOpRoute || data.skipped }
      if (noOpRoute && (event === 'route-change' || event === 'route-skip')) {
        for (const listener of sessionListeners) listener('route-skip', detail)
        return
      }
      if (event !== 'route-change') {
        for (const listener of sessionListeners) listener(event, detail)
      }
      void pullNativeSessionSnapshot().then(() => {
        if (event === 'route-change' || event.startsWith('interrupt')) {
          const changed = hardwareRouteChanged(lastHardwareSnap, lastNativeSession)
          if (event === 'route-change' && !changed) {
            noteAudioEvent(
              `skipped no-op route change ${formatRouteDetail(data)} snap ${formatNativeSession(lastNativeSession)}`,
            )
            for (const listener of sessionListeners) listener('route-skip', { ...detail, skipped: true })
            return
          }
          lastHardwareSnap = lastNativeSession
          noteAudioEvent(`av ${event} snap ${formatNativeSession(lastNativeSession)}`)
        }
        if (event === 'route-change') {
          for (const listener of sessionListeners) listener(event, detail)
        }
      })
    }),
  ).catch(() => {
    sessionListenerWired = false
  })
}

export function listenNativeRemote(onAction: (action: string) => void): () => void {
  const plugin = nativePlugin()
  if (!plugin?.addListener) return () => {}
  let removed = false
  let handle: { remove: () => Promise<void> } | null = null
  void Promise.resolve(plugin.addListener('remote', (data) => {
    const action = typeof data?.action === 'string' ? data.action : 'toggle'
    onAction(action)
  })).then((next) => {
    if (removed) {
      void next?.remove?.()
      return
    }
    handle = next
  }).catch(() => {
    /* no native plugin */
  })
  return () => {
    removed = true
    void handle?.remove?.()
  }
}

/** Decode licensed sample bytes with AVAudioFile when WKWebView decodeAudioData fails. */
export async function decodeSampleNative(data: ArrayBuffer, ext: string): Promise<NativeDecodedSample | null> {
  const plugin = nativePlugin()
  if (!plugin?.decodeSample) return null
  try {
    return await plugin.decodeSample({ base64: arrayBufferToBase64(data), ext })
  } catch {
    return null
  }
}

export function nativePcmToAudioBuffer(ctx: BaseAudioContext, decoded: NativeDecodedSample): AudioBuffer {
  const bytes = base64ToBytes(decoded.pcmBase64)
  const aligned = bytes.byteOffset % 4 === 0 ? bytes : bytes.slice()
  const interleaved = new Float32Array(aligned.buffer, aligned.byteOffset, aligned.byteLength / 4)
  const channels = Math.max(1, Math.floor(decoded.numberOfChannels) || 1)
  const length = Math.max(1, Math.floor(decoded.length) || Math.floor(interleaved.length / channels))
  const rate = decoded.sampleRate > 0 ? decoded.sampleRate : ctx.sampleRate
  const buffer = ctx.createBuffer(channels, length, rate)
  for (let c = 0; c < channels; c += 1) {
    const dest = buffer.getChannelData(c)
    for (let i = 0; i < length; i += 1) {
      dest[i] = interleaved[i * channels + c] ?? 0
    }
  }
  return buffer
}

function arrayBufferToBase64(data: ArrayBuffer): string {
  const bytes = new Uint8Array(data)
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}
