import {
  MIN_CLARITY,
  MIN_CLARITY_BASS,
  MIN_CLARITY_FIRST,
  MIN_CLARITY_MID,
  MIN_CLARITY_SUB,
  MIN_HZ,
  MAX_HZ,
} from './yin'

export const SMOOTH = {
  minClarity: MIN_CLARITY,
  minClarityBass: MIN_CLARITY_BASS,
  minClarityFirst: MIN_CLARITY_FIRST,
  holdMs: 720,
  medianSize: 3,
  onsetRatio: 2.1,
  octaveLo: 1.87,
  octaveHi: 2.14,
  /** Follow a real jump; never lerp toward 0¢. */
  snapCents: 36,
  /** Light exponential on sustain — jitter only, no fake settling. */
  sustainAlpha: 0.28,
}

export type SmoothState = {
  hz: number | null
  centsHz: number | null
  median: number[]
  lastRms: number
  envRms: number
  lastOkAt: number
  held: boolean
  octaveHits: number
}

export function createSmoothState(): SmoothState {
  return {
    hz: null,
    centsHz: null,
    median: [],
    lastRms: 0,
    envRms: 0,
    lastOkAt: 0,
    held: false,
    octaveHits: 0,
  }
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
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

export type SmoothResult = {
  hz: number | null
  snapped: boolean
  held: boolean
  onset: boolean
}

/**
 * Fast lock on a new pluck (raw Hz — not pulled to 0¢). Loudness never
 * decides whether a note is shown — only YIN clarity / periodicity.
 * Onset still resets the smoother; it is not required to display a note.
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
  const onset = strong && (first || state.held || rising)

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
      state.hz = rawHz
      state.centsHz = rawHz
      state.median = [rawHz]
      state.envRms = signal
      state.octaveHits = 0
      return { hz: rawHz, snapped: true, held: false, onset }
    }

    const window = state.median
    window.push(rawHz)
    if (window.length > SMOOTH.medianSize) window.shift()
    const mid = window.length >= 3 ? median(window) : rawHz
    const prev = state.centsHz ?? mid
    const jump = Math.abs(1200 * Math.log2(mid / prev))
    const next = jump > SMOOTH.snapCents ? mid : prev + SMOOTH.sustainAlpha * (mid - prev)
    state.centsHz = next
    state.hz = next
    return { hz: next, snapped: false, held: false, onset: false }
  }

  state.lastRms *= 0.9
  if (state.hz !== null && nowMs - state.lastOkAt <= SMOOTH.holdMs) {
    state.held = true
    return { hz: state.hz, snapped: false, held: true, onset: false }
  }

  state.hz = null
  state.centsHz = null
  state.median = []
  state.held = false
  state.octaveHits = 0
  return { hz: null, snapped: false, held: false, onset: false }
}
