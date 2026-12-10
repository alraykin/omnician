/**
 * Display smoothing: ~50 ms log-frequency average, first hop still instant,
 * onset clears the window, ±2 ¢ is in-tune and ±3 ¢ is not.
 */
import assert from 'node:assert/strict'

import { DISPLAY_WINDOW_MS, createSmoothState, pushEstimate } from '../src/lib/pitch-smooth.ts'
import { IN_TUNE_CENTS, IN_TUNE_EXIT_CENTS, isInTune } from '../src/lib/feel.ts'

assert.equal(DISPLAY_WINDOW_MS, 50)
assert.equal(IN_TUNE_CENTS, 2)
assert.equal(IN_TUNE_EXIT_CENTS, 2)
assert.equal(isInTune(0), true)
assert.equal(isInTune(2), true)
assert.equal(isInTune(-2), true)
assert.equal(isInTune(2.01), false)
assert.equal(isInTune(3), false)
assert.equal(isInTune(-3), false)

function cents(hz: number, target: number): number {
  return 1200 * Math.log2(hz / target)
}

function stddev(values: number[]): number {
  const mean = values.reduce((a, b) => a + b, 0) / values.length
  const varSum = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length
  return Math.sqrt(varSum)
}

function hop(state: ReturnType<typeof createSmoothState>, hz: number, tMs: number, signal = 0.05, clarity = 0.9) {
  return pushEstimate(state, hz, clarity, signal, tMs, 0.005)
}

const A2 = 110
const E2 = 82.40688922821748

{
  const state = createSmoothState()
  const first = hop(state, A2, 0, 0.02)
  assert.equal(first.onset, true)
  assert.ok(first.hz && Math.abs(cents(first.hz, A2)) < 0.05, `first hop should show immediately, got ${first.hz}`)
}

{
  const hops441 = 1000 / (44100 / 256)
  const hops48 = 1000 / (48000 / 256)
  for (const [label, hopMs] of [
    ['44.1k', hops441],
    ['48k', hops48],
  ] as const) {
    const state = createSmoothState()
    const raw: number[] = []
    const shown: number[] = []
    hop(state, A2, 0, 0.02)
    for (let i = 1; i <= 24; i += 1) {
      const jitter = 14 * Math.sin(i * 1.7)
      const hz = A2 * 2 ** (jitter / 1200)
      const next = hop(state, hz, i * hopMs, 0.02)
      raw.push(jitter)
      if (next.hz) shown.push(cents(next.hz, A2))
    }
    const rawSd = stddev(raw)
    const shownSd = stddev(shown)
    assert.ok(
      shownSd < rawSd * 0.65,
      `${label} display should be steadier than raw hops: shown ${shownSd.toFixed(2)}¢ vs raw ${rawSd.toFixed(2)}¢`,
    )
    console.log(
      `ok   jitter ${label}  raw σ ${rawSd.toFixed(2)}¢  shown σ ${shownSd.toFixed(2)}¢  hops ${shown.length}`,
    )
  }
}

{
  const state = createSmoothState()
  hop(state, A2, 0, 0.01)
  hop(state, A2 * 2 ** (4 / 1200), 6, 0.01)
  hop(state, A2 * 2 ** (-3 / 1200), 12, 0.01)
  const before = state.hz
  assert.ok(before && Math.abs(cents(before, A2)) < 8)
  const switched = hop(state, E2, 18, 0.08)
  assert.equal(switched.onset, true, 'new note should clear the window')
  assert.ok(switched.hz && Math.abs(cents(switched.hz, E2)) < 1, `expected E2, got ${switched.hz}`)
  console.log('ok   onset clears the 50 ms window (A2 does not smear into E2)')
}

{
  const hops = 1000 / (48000 / 256)
  const early = [0, hops, 2 * hops]
  for (const t of early) {
    assert.ok(t < DISPLAY_WINDOW_MS, 'first hops sit inside the 50 ms window')
  }
  const filled = Math.ceil(DISPLAY_WINDOW_MS / hops)
  assert.ok(filled >= 8 && filled <= 12, `48 kHz window should hold ~9 hops, got ${filled}`)
  const filled441 = Math.ceil(DISPLAY_WINDOW_MS / (1000 / (44100 / 256)))
  assert.ok(Math.abs(filled441 * (1000 / (44100 / 256)) - DISPLAY_WINDOW_MS) < hops + 1)
  console.log(`ok   window is ${DISPLAY_WINDOW_MS} ms (~${filled} hops @ 48 kHz, ~${filled441} @ 44.1 kHz)`)
}

console.log('tuner-display: ok')
