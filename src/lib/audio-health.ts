import { CLOCK_RECREATE_MS } from '@/lib/audio-route-policy'

/** Hands-free (HFP) Bluetooth is 8 or 16 kHz. Media/A2DP and the built-in mic are 44.1/48 kHz. */
export const HFP_RATE_MAX = 16000
export const CLOCK_STALE_MS = 300
export const ROUTE_QUIET_MS = 150
export { CLOCK_RECREATE_MS }

export type SessionHealthSnap = {
  sampleRate?: number
  inputs?: string
  outputs?: string
  inputTypes?: string
  outputTypes?: string
  hfp?: boolean
}

export function sessionLooksLikeHfp(snap: SessionHealthSnap | null | undefined): boolean {
  if (!snap) return false
  if (snap.hfp) return true
  if (typeof snap.sampleRate === 'number' && snap.sampleRate > 0 && snap.sampleRate <= HFP_RATE_MAX) {
    return true
  }
  const blob = `${snap.inputs ?? ''} ${snap.outputs ?? ''} ${snap.inputTypes ?? ''} ${snap.outputTypes ?? ''}`.toLowerCase()
  return /hfp|bluetoothhfp|hands-?free/.test(blob)
}

export function sampleRateMismatch(ctxRate: number, hwRate: number | null | undefined): boolean {
  if (!hwRate || hwRate < 8000) return false
  return Math.abs(ctxRate - hwRate) > 1
}

export function sessionIsUnsafeForContext(snap: SessionHealthSnap | null | undefined): boolean {
  if (!snap) return false
  if (sessionLooksLikeHfp(snap)) return true
  if (typeof snap.sampleRate === 'number' && snap.sampleRate > 0 && snap.sampleRate < 24000) return true
  return false
}

export function hardwareRouteChanged(
  prev: SessionHealthSnap | null | undefined,
  next: SessionHealthSnap | null | undefined,
): boolean {
  if (!next) return false
  if (!prev) return true
  if ((prev.inputs ?? '') !== (next.inputs ?? '')) return true
  if ((prev.outputs ?? '') !== (next.outputs ?? '')) return true
  if ((prev.inputTypes ?? '') !== (next.inputTypes ?? '')) return true
  if ((prev.outputTypes ?? '') !== (next.outputTypes ?? '')) return true
  const prevRate = prev.sampleRate ?? 0
  const nextRate = next.sampleRate ?? 0
  if (prevRate >= 8000 && nextRate >= 8000 && Math.abs(prevRate - nextRate) > 1) return true
  if (Boolean(prev.hfp) !== Boolean(next.hfp)) return true
  return false
}

/**
 * Recreate when the graph cannot make sound: closed, HFP/16k route,
 * sample-rate mismatch vs hardware, or currentTime frozen > 1s while running
 * with no native interruption in flight. Interrupted graphs resume, they do
 * not recreate — recreating was chasing our own AVAudioSession loop.
 */
export function shouldRecreatePlaybackGraph(args: {
  ctxRate: number
  ctxState: string
  hwRate: number | null | undefined
  snap?: SessionHealthSnap | null
  frozenMs: number
  holdSuspended: boolean
  nativeInFlight?: boolean
}): boolean {
  if (args.ctxState === 'closed') return true
  if (sessionIsUnsafeForContext(args.snap)) return true
  if (sampleRateMismatch(args.ctxRate, args.hwRate)) return true
  if (
    !args.holdSuspended &&
    !args.nativeInFlight &&
    args.ctxState === 'running' &&
    args.frozenMs >= CLOCK_RECREATE_MS
  ) {
    return true
  }
  return false
}

export function trackLabelLooksLikeHfp(label: string): boolean {
  const s = label.toLowerCase()
  if (/iphone|ipad|built-?in/.test(s) && /mic/.test(s)) return false
  return /tesla|hands-?free|\bhfp\b|car audio|bluetooth.*headset/.test(s)
}
