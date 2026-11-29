/**
 * Simulated iPhone failure from the 9f34279 Tesla HFP log:
 * a 16 kHz AudioContext left on 48 kHz hardware, and a frozen currentTime
 * that still reported state=running.
 */
import assert from 'node:assert/strict'

import {
  CLOCK_RECREATE_MS,
  CLOCK_STALE_MS,
  HFP_RATE_MAX,
  sampleRateMismatch,
  sessionLooksLikeHfp,
  sessionIsUnsafeForContext,
  shouldRecreatePlaybackGraph,
  trackLabelLooksLikeHfp,
} from '../src/lib/audio-health.ts'
import {
  createClockWatch,
  pumpClickScheduler,
  START_LEAD_SEC,
} from '../src/lib/lookahead-scheduler.ts'

const teslaHfp = {
  sampleRate: 16000,
  inputs: 'Tesla Model Y',
  outputs: 'Tesla Model Y',
  inputTypes: 'BluetoothHFP',
  outputTypes: 'BluetoothHFP',
  hfp: true,
}

const speaker48k = {
  sampleRate: 48000,
  inputs: 'iPhone Microphone',
  outputs: 'Speaker',
  inputTypes: 'MicrophoneBuiltIn',
  outputTypes: 'Speaker',
  hfp: false,
}

assert.equal(sessionLooksLikeHfp(teslaHfp), true)
assert.equal(sessionLooksLikeHfp(speaker48k), false)
assert.equal(sessionIsUnsafeForContext(teslaHfp), true)
assert.equal(sessionIsUnsafeForContext(speaker48k), false)
assert.equal(sampleRateMismatch(16000, 48000), true)
assert.equal(sampleRateMismatch(48000, 48000), false)
assert.ok(16000 <= HFP_RATE_MAX)

assert.equal(
  shouldRecreatePlaybackGraph({
    ctxRate: 16000,
    ctxState: 'running',
    hwRate: 48000,
    snap: speaker48k,
    frozenMs: 0,
    holdSuspended: false,
  }),
  true,
  '16k context on 48k hardware must recreate even if state is running',
)

assert.equal(
  shouldRecreatePlaybackGraph({
    ctxRate: 16000,
    ctxState: 'running',
    hwRate: 16000,
    snap: teslaHfp,
    frozenMs: 0,
    holdSuspended: false,
  }),
  true,
  'HFP/16k route must not keep the graph',
)

assert.equal(
  shouldRecreatePlaybackGraph({
    ctxRate: 48000,
    ctxState: 'running',
    hwRate: 48000,
    snap: speaker48k,
    frozenMs: CLOCK_STALE_MS,
    holdSuspended: false,
  }),
  false,
  'frozen currentTime for 300ms must resume, not recreate, while running',
)

assert.equal(
  shouldRecreatePlaybackGraph({
    ctxRate: 48000,
    ctxState: 'running',
    hwRate: 48000,
    snap: speaker48k,
    frozenMs: CLOCK_RECREATE_MS,
    holdSuspended: false,
  }),
  true,
  'frozen currentTime for 1s must recreate even when state says running',
)

assert.equal(
  shouldRecreatePlaybackGraph({
    ctxRate: 48000,
    ctxState: 'running',
    hwRate: 48000,
    snap: speaker48k,
    frozenMs: CLOCK_RECREATE_MS,
    holdSuspended: false,
    nativeInFlight: true,
  }),
  false,
  'do not recreate a frozen clock while a native interruption is in flight',
)

assert.equal(
  shouldRecreatePlaybackGraph({
    ctxRate: 48000,
    ctxState: 'running',
    hwRate: 48000,
    snap: speaker48k,
    frozenMs: CLOCK_RECREATE_MS,
    holdSuspended: true,
  }),
  false,
  'Stop-suspended graphs may sit still',
)

assert.equal(
  shouldRecreatePlaybackGraph({
    ctxRate: 48000,
    ctxState: 'interrupted',
    hwRate: 48000,
    snap: speaker48k,
    frozenMs: 0,
    holdSuspended: false,
  }),
  false,
  'interrupted graphs resume; they do not recreate',
)

assert.equal(
  shouldRecreatePlaybackGraph({
    ctxRate: 48000,
    ctxState: 'running',
    hwRate: 48000,
    snap: speaker48k,
    frozenMs: 120,
    holdSuspended: false,
  }),
  false,
  'short freeze is a pause, not a recreate',
)

assert.equal(trackLabelLooksLikeHfp('Tesla Model Y'), true)
assert.equal(trackLabelLooksLikeHfp('iPhone Microphone'), false)

const watch = createClockWatch(0.736, 0)
const first = pumpClickScheduler({
  nextTime: 0.736 + START_LEAD_SEC,
  remaining: 32,
  audioTime: 0.736,
  wallMs: 0,
  beatSec: 0.5,
  watch,
  emit: () => undefined,
})
assert.equal(first.frozen, false)
assert.ok(first.scheduled > 0, 'moving clock still schedules')

let scheduledWhileFrozen = 0
for (let i = 1; i <= 20; i += 1) {
  const row = pumpClickScheduler({
    nextTime: first.nextTime,
    remaining: 32 - first.scheduled,
    audioTime: 0.736,
    wallMs: i * 25,
    beatSec: 0.5,
    watch,
    emit: () => {
      scheduledWhileFrozen += 1
    },
  })
  assert.equal(row.frozen, i * 25 >= 110)
  if (row.frozen) assert.equal(row.scheduled, 0)
}
assert.equal(scheduledWhileFrozen, 0, 'frozen clock must not invent virtual beats')

console.log('audio-clock-recover: ok')
