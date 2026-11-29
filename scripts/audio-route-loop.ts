/**
 * Build 0077b3c loop: setPreferredInput(builtInMic) on an already-built-in
 * route emits a self-induced override route-change with identical ports.
 * That must not prefer again or recreate the AudioContext.
 */
import assert from 'node:assert/strict'

import {
  decideNativeRouteActions,
  decideRecover,
  routeEventIsNoOp,
  shouldPreferBuiltInMic,
  simulateSelfInducedPreferredInputLoop,
} from '../src/lib/audio-route-policy.ts'

assert.equal(
  shouldPreferBuiltInMic({
    inputType: 'MicrophoneBuiltIn',
    inputName: 'iPhone Microphone',
    hfp: false,
  }),
  false,
  'already on the built-in mic',
)
assert.equal(
  shouldPreferBuiltInMic({
    inputType: 'BluetoothHFP',
    inputName: 'Tesla Model Y',
    hfp: true,
  }),
  true,
  'car HFP must still prefer the built-in mic',
)

assert.equal(
  routeEventIsNoOp({
    reason: 'override',
    oldIn: 'iPhone Microphone',
    newIn: 'iPhone Microphone',
    oldOut: 'Speaker',
    newOut: 'Speaker',
    oldSr: 48000,
    newSr: 48000,
  }),
  true,
)

const afterPrefer = decideNativeRouteActions({
  reason: 'override',
  oldIn: 'iPhone Microphone',
  newIn: 'iPhone Microphone',
  oldOut: 'Speaker',
  newOut: 'Speaker',
  currentInputIsBuiltIn: true,
  hfp: false,
})
assert.equal(afterPrefer.preferInput, false)
assert.equal(afterPrefer.setActive, false)
assert.equal(afterPrefer.emit, 'route-skip')

const car = decideNativeRouteActions({
  reason: 'newDeviceAvailable',
  oldIn: 'iPhone Microphone',
  newIn: 'Tesla Model Y',
  oldOut: 'Speaker',
  newOut: 'Tesla Model Y',
  currentInputIsBuiltIn: false,
  hfp: true,
})
assert.equal(car.preferInput, true)
assert.equal(car.emit, 'route-change')

const loop = simulateSelfInducedPreferredInputLoop()
assert.equal(loop.preferredInputCalls, 1, 'self-induced route-change must not prefer again')
assert.equal(loop.setActiveCalls, 0)
assert.equal(loop.recreates, 0, 'no-op route-change must not recreate AudioContext')
assert.equal(loop.recovers, 0)
assert.equal(loop.skipped, 20)
assert.equal(loop.routeEvents, 20)
assert.ok(loop.routeEvents < 50, 'loop count is bounded')

assert.equal(
  decideRecover({
    reason: 'sched-frozen',
    ctxState: 'running',
    frozenMs: 400,
    holdSuspended: false,
    nativeInFlight: false,
    lastRecoverAt: 0,
    now: 10_000,
    noOpRoute: false,
    hfp: false,
    srMismatch: false,
  }),
  'resume',
)

assert.equal(
  decideRecover({
    reason: 'sched-frozen',
    ctxState: 'running',
    frozenMs: 1200,
    holdSuspended: false,
    nativeInFlight: true,
    lastRecoverAt: 0,
    now: 10_000,
    noOpRoute: false,
    hfp: false,
    srMismatch: false,
  }),
  'resume',
)

assert.equal(
  decideRecover({
    reason: 'sched-frozen',
    ctxState: 'running',
    frozenMs: 1200,
    holdSuspended: false,
    nativeInFlight: false,
    lastRecoverAt: 0,
    now: 10_000,
    noOpRoute: false,
    hfp: false,
    srMismatch: false,
  }),
  'recreate',
)

console.log('audio-route-loop: ok')
