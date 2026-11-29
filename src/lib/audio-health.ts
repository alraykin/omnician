/** Hands-free (HFP) Bluetooth is 8 or 16 kHz. Media/A2DP and the built-in mic are 44.1/48 kHz. */
export const HFP_RATE_MAX = 16000
export const CLOCK_STALE_MS = 300
export const ROUTE_QUIET_MS = 150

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

/**
 * Recreate when the graph cannot make sound: interrupted, HFP/16k route,
 * sample-rate mismatch vs hardware, or currentTime frozen while we think we are running.
 * ctx.state === 'running' is not enough on iOS.
 */
export function shouldRecreatePlaybackGraph(args: {
  ctxRate: number
  ctxState: string
  hwRate: number | null | undefined
  snap?: SessionHealthSnap | null
  frozenMs: number
  holdSuspended: boolean
}): boolean {
  if (args.ctxState === 'closed' || args.ctxState === 'interrupted') return true
  if (sessionIsUnsafeForContext(args.snap)) return true
  if (sampleRateMismatch(args.ctxRate, args.hwRate)) return true
  if (!args.holdSuspended && args.frozenMs >= CLOCK_STALE_MS) return true
  return false
}

export function trackLabelLooksLikeHfp(label: string): boolean {
  const s = label.toLowerCase()
  if (/iphone|ipad|built-?in/.test(s) && /mic/.test(s)) return false
  return /tesla|hands-?free|\bhfp\b|car audio|bluetooth.*headset/.test(s)
}
