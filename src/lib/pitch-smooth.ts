import {
  MIN_CLARITY,
  MIN_CLARITY_BASS,
  MIN_CLARITY_FIRST,
  MIN_CLARITY_MID,
  MIN_CLARITY_SUB,
  MIN_HZ,
  MAX_HZ,
} from './yin'

/** Sliding display window. Time-based so 44.1 kHz and 48 kHz feel the same. */
export const DISPLAY_WINDOW_MS = 50

export const SMOOTH = {
  minClarity: MIN_CLARITY,
  minClarityBass: MIN_CLARITY_BASS,
  minClarityFirst: MIN_CLARITY_FIRST,
  holdMs: 720,
  onsetRatio: 2.1,
  octaveLo: 1.87,
  octaveHi: 2.14,
  displayWindowMs: DISPLAY_WINDOW_MS,
}

export type DisplaySample = {
  at: number
  logHz: number
  weight: number
}

export type SmoothState = {
  hz: number | null
  display: DisplaySample[]
  lastRms: number
  envRms: number
  lastOkAt: number
  held: boolean
  octaveHits: number
}

export function createSmoothState(): SmoothState {
  return {
    hz: null,
    display: [],
    lastRms: 0,
    envRms: 0,
    lastOkAt: 0,
    held: false,
    octaveHits: 0,
  }
}

function octavePair(a: number, b: number): boolean {
  if (a <= 0 || b <= 0) return false
  const r = a > b ? a / b : b / a
  return r > SMOOTH.octaveLo && r < SMOOTH.octaveHi
}

function passes(frequency: number, clarity: number, first: boolean): boolean {
  if (!Number.isFinite(frequency) || frequency < MIN_HZ || frequency > MAX_HZ) return false
  if (first) return clarity >= SMOOTH.minClarityFirst
  const floor =
    frequency < 32
      ? MIN_CLARITY_SUB
      : frequency < 55
        ? SMOOTH.minClarityBass
        : frequency < 260
          ? MIN_CLARITY_MID
          : SMOOTH.minClarity
  return clarity >= floor
}

function displayWeight(clarity: number): number {
  if (!Number.isFinite(clarity) || clarity <= 0) return 0.05
  return Math.max(0.05, Math.min(1, clarity))
}

function trimDisplay(state: SmoothState, nowMs: number): void {
  const cut = nowMs - DISPLAY_WINDOW_MS
  while (state.display.length > 1 && state.display[0] && state.display[0].at < cut) {
    state.display.shift()
  }
}

function averagedHz(samples: DisplaySample[]): number | null {
  let weight = 0
  let sum = 0
  for (const sample of samples) {
    weight += sample.weight
    sum += sample.logHz * sample.weight
  }
  if (!(weight > 0)) return null
  const hz = 2 ** (sum / weight)
  return Number.isFinite(hz) && hz > 0 ? hz : null
}

function pushDisplay(state: SmoothState, hz: number, clarity: number, nowMs: number): number {
  state.display.push({
    at: nowMs,
    logHz: Math.log2(hz),
    weight: displayWeight(clarity),
  })
  trimDisplay(state, nowMs)
  return averagedHz(state.display) ?? hz
}

export type SmoothResult = {
  hz: number | null
  snapped: boolean
  held: boolean
  onset: boolean
}

/**
 * Fast lock on a new pluck. Loudness never decides whether a note is shown —
 * only YIN clarity / periodicity. Display Hz is a ~50 ms log-frequency average
 * of detector hops (clarity-weighted). Onset resets that window so the last
 * note does not smear into the next; the first hop still shows immediately.
 */
export function pushEstimate(
  state: SmoothState,
  rawHz: number,
  clarity: number,
  signal: number,
  nowMs: number,
  _dtSec: number,
): SmoothResult {
  const first = state.hz === null
  const rising = state.lastRms > 0 && signal > state.lastRms * SMOOTH.onsetRatio
  const strong = passes(rawHz, clarity, first)
  const noteJump =
    state.hz !== null &&
    !octavePair(rawHz, state.hz) &&
    Math.abs(1200 * Math.log2(rawHz / state.hz)) > 80
  const onset = strong && (first || state.held || rising || noteJump)

  state.envRms = Math.max(signal, state.envRms * 0.988)

  if (strong) {
    if (state.hz !== null && octavePair(rawHz, state.hz) && !onset) {
      state.octaveHits += 1
      if (state.octaveHits < 4) {
        state.lastRms = signal
        state.held = true
        return { hz: state.hz, snapped: false, held: true, onset: false }
      }
    } else {
      state.octaveHits = 0
    }

    if (state.hz !== null) {
      const jumpCents = Math.abs(1200 * Math.log2(rawHz / state.hz))
      if (jumpCents > 1400 && !octavePair(rawHz, state.hz)) {
        state.lastRms = signal
        state.held = true
        return { hz: state.hz, snapped: false, held: true, onset: false }
      }
    }

    state.lastRms = signal
    state.lastOkAt = nowMs
    state.held = false

    if (onset) {
      state.display = []
      const hz = pushDisplay(state, rawHz, clarity, nowMs)
      state.hz = hz
      state.envRms = signal
      state.octaveHits = 0
      return { hz, snapped: true, held: false, onset }
    }

    const hz = pushDisplay(state, rawHz, clarity, nowMs)
    state.hz = hz
    return { hz, snapped: false, held: false, onset: false }
  }

  state.lastRms *= 0.9
  if (state.hz !== null && nowMs - state.lastOkAt <= SMOOTH.holdMs) {
    state.held = true
    return { hz: state.hz, snapped: false, held: true, onset: false }
  }

  state.hz = null
  state.display = []
  state.held = false
  state.octaveHits = 0
  return { hz: null, snapped: false, held: false, onset: false }
}
