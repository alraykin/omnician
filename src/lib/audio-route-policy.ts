/** Policy for AVAudioSession route-change / recover so we never chase our own tail. */

export const CLOCK_RECREATE_MS = 1000
export const RECOVER_COOLDOWN_MS = 2000

export const SELF_ROUTE_REASONS = ['categoryChange', 'override', 'routeConfigurationChange'] as const

export type RoutePorts = {
  reason: string
  oldIn: string
  newIn: string
  oldOut: string
  newOut: string
  oldSr?: number
  newSr?: number
}

export type NativeRouteDecision = {
  preferInput: boolean
  setActive: boolean
  emit: 'route-change' | 'route-skip'
}

export type RecoverAction = 'skip' | 'resume' | 'recreate'

export function isSelfInducedRouteReason(reason: string): boolean {
  return SELF_ROUTE_REASONS.some((item) => item.toLowerCase() === reason.toLowerCase())
}

export function routePortsEqual(a: Pick<RoutePorts, 'oldIn' | 'newIn' | 'oldOut' | 'newOut'>): boolean {
  return a.oldIn === a.newIn && a.oldOut === a.newOut
}

export function routeEventIsNoOp(ev: RoutePorts): boolean {
  const samePorts = routePortsEqual(ev)
  const sameSr =
    ev.oldSr == null ||
    ev.newSr == null ||
    ev.oldSr < 8000 ||
    ev.newSr < 8000 ||
    Math.abs(ev.oldSr - ev.newSr) < 1
  if (samePorts && sameSr) return true
  if (isSelfInducedRouteReason(ev.reason) && samePorts) return true
  return false
}

/** Prefer the built-in mic only when the current input is not already that mic. */
export function shouldPreferBuiltInMic(args: {
  inputType?: string
  inputName?: string
  hfp?: boolean
}): boolean {
  if (args.hfp) return true
  const type = (args.inputType ?? '').toLowerCase()
  const name = (args.inputName ?? '').toLowerCase()
  if (type.includes('microphonebuiltin') || type.includes('builtinmic')) return false
  if ((name.includes('iphone') || name.includes('ipad') || name.includes('built-in')) && name.includes('mic')) {
    return false
  }
  if (!type && !name) return false
  return true
}

export function decideNativeRouteActions(args: {
  reason: string
  oldIn: string
  newIn: string
  oldOut: string
  newOut: string
  currentInputIsBuiltIn: boolean
  hfp: boolean
}): NativeRouteDecision {
  const noOp = routeEventIsNoOp({
    reason: args.reason,
    oldIn: args.oldIn,
    newIn: args.newIn,
    oldOut: args.oldOut,
    newOut: args.newOut,
  })
  if (noOp) {
    return { preferInput: false, setActive: false, emit: 'route-skip' }
  }
  return {
    preferInput: !args.currentInputIsBuiltIn || args.hfp,
    setActive: false,
    emit: 'route-change',
  }
}

export function decideRecover(args: {
  reason: string
  ctxState: string
  frozenMs: number
  holdSuspended: boolean
  nativeInFlight: boolean
  lastRecoverAt: number
  now: number
  noOpRoute: boolean
  hfp: boolean
  srMismatch: boolean
}): RecoverAction {
  if (args.noOpRoute && args.reason.includes('route')) return 'skip'
  if (args.reason !== 'play' && args.now - args.lastRecoverAt < RECOVER_COOLDOWN_MS) return 'skip'
  if (args.srMismatch || args.hfp) return 'recreate'
  if (args.ctxState === 'closed') return 'recreate'
  if (args.ctxState === 'interrupted' || args.ctxState === 'suspended') {
    if (args.holdSuspended && args.ctxState === 'suspended') return 'skip'
    return 'resume'
  }
  if (args.reason === 'sched-frozen') {
    if (args.nativeInFlight || args.frozenMs < CLOCK_RECREATE_MS) return 'resume'
    if (args.ctxState === 'running' && args.frozenMs >= CLOCK_RECREATE_MS) return 'recreate'
    return 'resume'
  }
  if (args.ctxState === 'running') {
    if (args.reason.includes('route') && !args.noOpRoute) return 'resume'
    return 'skip'
  }
  return 'resume'
}

export type RouteLoopResult = {
  preferredInputCalls: number
  setActiveCalls: number
  recreates: number
  recovers: number
  skipped: number
  routeEvents: number
}

/**
 * Built-in mic + Speaker: one setPreferredInput produces a self-induced
 * override route-change with identical ports. That must not prefer again
 * or recreate the AudioContext, even if it repeats.
 */
export function simulateSelfInducedPreferredInputLoop(): RouteLoopResult {
  const ports = {
    inName: 'iPhone Microphone',
    outName: 'Speaker',
  }
  let preferredInputCalls = 1
  let setActiveCalls = 0
  let recreates = 0
  let recovers = 0
  let skipped = 0
  let lastRecoverAt = Number.NEGATIVE_INFINITY
  let now = 0
  for (let i = 0; i < 20; i += 1) {
    now += 16
    const native = decideNativeRouteActions({
      reason: 'override',
      oldIn: ports.inName,
      newIn: ports.inName,
      oldOut: ports.outName,
      newOut: ports.outName,
      currentInputIsBuiltIn: true,
      hfp: false,
    })
    if (native.preferInput) preferredInputCalls += 1
    if (native.setActive) setActiveCalls += 1
    const noOp = native.emit === 'route-skip'
    if (noOp) skipped += 1
    const action = decideRecover({
      reason: 'route-change',
      ctxState: 'running',
      frozenMs: i === 0 ? 0 : 400,
      holdSuspended: false,
      nativeInFlight: false,
      lastRecoverAt,
      now,
      noOpRoute: noOp,
      hfp: false,
      srMismatch: false,
    })
    if (action !== 'skip') {
      recovers += 1
      lastRecoverAt = now
    }
    if (action === 'recreate') recreates += 1
  }
  return {
    preferredInputCalls,
    setActiveCalls,
    recreates,
    recovers,
    skipped,
    routeEvents: 20,
  }
}
