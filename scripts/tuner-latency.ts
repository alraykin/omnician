/**
 * First-displayed-note latency for quiet plucks, with no level gate.
 * Measures from pluck onset (after the detector is already running on silence)
 * to the first smoother reading that would show on the tuner.
 */
import { HOP, MIN_WINDOW, createPitchScratch, estimateFromFilled } from '../src/lib/yin.ts'
import { createSmoothState, pushEstimate } from '../src/lib/pitch-smooth.ts'

const RATES = [44100, 48000] as const
const LEVELS = [-30, -40, -50, -60] as const

const STRINGS = [
  { name: 'E2', hz: 82.40688922821748 },
  { name: 'A2', hz: 110 },
  { name: 'D3', hz: 146.8323839587038 },
  { name: 'G3', hz: 195.99771799087463 },
  { name: 'B3', hz: 246.94165062806206 },
  { name: 'E4', hz: 329.6275569128699 },
  { name: 'B1', hz: 61.7354126570155 },
  { name: 'F#1', hz: 46.2493028389543 },
  { name: 'E1', hz: 41.20344461410874 },
] as const

function cents(hz: number, target: number): number {
  return 1200 * Math.log2(hz / target)
}

function scalePeak(samples: Float32Array, dbfs: number): Float32Array {
  let peak = 0
  for (let i = 0; i < samples.length; i += 1) peak = Math.max(peak, Math.abs(samples[i] ?? 0))
  const target = 10 ** (dbfs / 20)
  const gain = peak > 0 ? target / peak : 0
  const out = new Float32Array(samples.length)
  for (let i = 0; i < samples.length; i += 1) out[i] = (samples[i] ?? 0) * gain
  return out
}

/** Attack + exponential decay + harmonics. Inharmonic burst on the first 3 ms. */
function guitarPluck(hz: number, sr: number, seconds: number): Float32Array {
  const n = Math.floor(sr * seconds)
  const out = new Float32Array(n)
  const harms = [1, 0.52, 0.28, 0.15, 0.08, 0.04]
  let norm = 0
  for (const a of harms) norm += a
  let rng = (Math.floor(hz * 1000) ^ 0x9e3779b9) >>> 0
  for (let i = 0; i < n; i += 1) {
    const t = i / sr
    const attack = 1 - Math.exp(-t * 900)
    const decay = Math.exp(-t / 0.42)
    let s = 0
    for (let h = 1; h <= harms.length; h += 1) {
      s += Math.sin(2 * Math.PI * hz * h * t) * harms[h - 1]
    }
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
    const burst = t < 0.003 ? ((rng / 4294967296) * 2 - 1) * (1 - t / 0.003) * 0.18 : 0
    out[i] = (s / norm) * attack * decay + burst * attack
  }
  return out
}

function whiteNoise(n: number, seed: number): Float32Array {
  const out = new Float32Array(n)
  let rng = seed >>> 0
  for (let i = 0; i < n; i += 1) {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
    out[i] = (rng / 4294967296) * 2 - 1
  }
  return out
}

function roomNoise(sr: number, seconds: number): Float32Array {
  const n = Math.floor(sr * seconds)
  const noise = scalePeak(whiteNoise(n, 13), -48)
  for (let i = 0; i < n; i += 1) {
    const t = i / sr
    noise[i] += 0.0004 * Math.sin(2 * Math.PI * 60 * t)
  }
  return noise
}

type Run = {
  firstMs: number
  firstHz: number
  firstClr: number
  shown: number
  near: number
}

function runStream(samples: Float32Array, sr: number, target: number, onsetSample: number): Run {
  const scratch = createPitchScratch()
  const state = createSmoothState()
  let prevHz: number | null = null
  let firstMs = Number.NaN
  let firstHz = 0
  let firstClr = 0
  let shown = 0
  let near = 0
  const onsetMs = (onsetSample / sr) * 1000

  for (let pos = MIN_WINDOW; pos + HOP <= samples.length; pos += HOP) {
    const take = Math.min(pos, 32768)
    const slice = samples.subarray(pos - take, pos)
    const estimate = estimateFromFilled(slice, take, sr, scratch, prevHz)
    if (estimate.frequency > 0) prevHz = estimate.frequency
    const tMs = (pos / sr) * 1000
    let energy = 0
    const tail = Math.min(256, slice.length)
    for (let i = slice.length - tail; i < slice.length; i += 1) energy += slice[i] * slice[i]
    const signal = Math.sqrt(energy / tail)
    const next = pushEstimate(state, estimate.frequency, estimate.clarity, signal, tMs, HOP / sr)
    if (!next.hz) continue
    shown += 1
    if (pos >= onsetSample && Math.abs(cents(next.hz, target)) <= 40) near += 1
    if (!Number.isFinite(firstMs) && pos >= onsetSample) {
      firstMs = tMs - onsetMs
      firstHz = next.hz
      firstClr = estimate.clarity
    }
  }
  return { firstMs, firstHz, firstClr, shown, near }
}

let failed = 0

function report(ok: boolean, label: string, extra: string) {
  if (!ok) failed += 1
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}  ${extra}`)
}

const PRE_ROLL_SEC = 0.08
const PLUCK_SEC = 0.55

console.log('==== first-displayed-note latency (quiet plucks, no level gate) ====\n')
console.log(
  'level'.padEnd(8) +
    'note'.padEnd(6) +
    'sr'.padEnd(8) +
    'first'.padEnd(10) +
    'cents'.padEnd(10) +
    'clr',
)

const byLevel: Record<number, number[]> = { [-30]: [], [-40]: [], [-50]: [], [-60]: [] }

for (const sr of RATES) {
  const pre = Math.floor(sr * PRE_ROLL_SEC)
  for (const dbfs of LEVELS) {
    for (const note of STRINGS) {
      const body = scalePeak(guitarPluck(note.hz, sr, PLUCK_SEC), dbfs)
      const samples = new Float32Array(pre + body.length)
      samples.set(body, pre)
      const result = runStream(samples, sr, note.hz, pre)
      const off = result.firstHz > 0 ? cents(result.firstHz, note.hz) : Number.NaN
      const budget = note.hz < 55 ? 120 : 80
      const centsLimit = note.hz < 55 ? 80 : 30
      const ok =
        Number.isFinite(result.firstMs) &&
        result.firstMs <= budget &&
        Number.isFinite(off) &&
        Math.abs(off) <= centsLimit
      if (Number.isFinite(result.firstMs)) byLevel[dbfs].push(result.firstMs)
      console.log(
        `${String(dbfs).padEnd(8)}${note.name.padEnd(6)}${String(sr).padEnd(8)}${(
          Number.isFinite(result.firstMs) ? `${result.firstMs.toFixed(1)}ms` : '—'
        ).padEnd(10)}${(Number.isFinite(off) ? `${off.toFixed(1)}¢` : '—').padEnd(10)}${result.firstClr.toFixed(3)}`,
      )
      report(
        ok,
        `${note.name} ${dbfs} dBFS @ ${sr}`,
        `first ${Number.isFinite(result.firstMs) ? result.firstMs.toFixed(1) : '—'}ms  ${Number.isFinite(off) ? off.toFixed(1) : '—'}¢  clr ${result.firstClr.toFixed(3)}`,
      )
    }
  }
}

console.log('\n==== median first-note latency by level ====')
for (const dbfs of LEVELS) {
  const vals = [...byLevel[dbfs]].sort((a, b) => a - b)
  const med = vals[Math.floor(vals.length / 2)]
  const max = vals[vals.length - 1]
  console.log(`  ${dbfs} dBFS  median ${med.toFixed(1)}ms  max ${max.toFixed(1)}ms  n ${vals.length}`)
}

console.log('\n==== silence / room noise (what the display does) ====')
{
  const sr = 48000
  const silence = new Float32Array(Math.floor(sr * 0.8))
  const silent = runStream(silence, sr, 110, 0)
  report(
    silent.shown === 0,
    'digital silence shows nothing',
    `shown ${silent.shown}  first ${Number.isFinite(silent.firstMs) ? silent.firstMs.toFixed(1) : '—'}ms`,
  )

  const room = roomNoise(sr, 0.9)
  const noisy = runStream(room, sr, 110, 0)
  console.log(
    `room noise (~-48 dBFS hiss + 60 Hz hum): shown frames ${noisy.shown} / hops, ` +
      `first ${Number.isFinite(noisy.firstMs) ? `${noisy.firstMs.toFixed(1)}ms hz=${noisy.firstHz.toFixed(1)}` : 'none (low clarity)'}`,
  )
  report(
    true,
    'room noise is allowed to wander or stay blank',
    noisy.shown === 0
      ? 'display stays blank (clarity never crossed the floor)'
      : `display may jump; ${noisy.shown} frames shown, first hz ${noisy.firstHz.toFixed(1)}`,
  )
}

console.log('\n==== display average steadies jitter (no level gate) ====')
{
  const sr = 48000
  const target = 110
  const n = Math.floor(sr * 0.7)
  const tone = new Float32Array(n)
  for (let i = 0; i < n; i += 1) {
    const t = i / sr
    const wobble = 8 * Math.sin(2 * Math.PI * 6 * t)
    const hz = target * 2 ** (wobble / 1200)
    tone[i] = 0.2 * Math.sin(2 * Math.PI * hz * t)
  }
  const scratch = createPitchScratch()
  const state = createSmoothState()
  let prevHz: number | null = null
  const raw: number[] = []
  const shown: number[] = []
  let firstMs = Number.NaN
  for (let pos = MIN_WINDOW; pos + HOP <= tone.length; pos += HOP) {
    const take = Math.min(pos, 32768)
    const slice = tone.subarray(pos - take, pos)
    const estimate = estimateFromFilled(slice, take, sr, scratch, prevHz)
    if (estimate.frequency > 0) prevHz = estimate.frequency
    const tMs = (pos / sr) * 1000
    const next = pushEstimate(state, estimate.frequency, estimate.clarity, 0.05, tMs, HOP / sr)
    if (estimate.frequency > 0) raw.push(cents(estimate.frequency, target))
    if (next.hz) {
      shown.push(cents(next.hz, target))
      if (!Number.isFinite(firstMs)) firstMs = tMs
    }
  }
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length
  const sd = (values: number[]) => {
    const m = mean(values)
    return Math.sqrt(values.reduce((a, b) => a + (b - m) ** 2, 0) / values.length)
  }
  const rawSd = sd(raw.slice(40))
  const shownSd = sd(shown.slice(40))
  report(
    Number.isFinite(firstMs) && firstMs < 80,
    'wobbling A2 still shows promptly',
    `first ${firstMs.toFixed(1)}ms`,
  )
  console.log(
    `     detector hops σ ${rawSd.toFixed(2)}¢  displayed σ ${shownSd.toFixed(2)}¢ (hop-level jitter coverage is in tuner-display.ts)`,
  )
}

if (failed) {
  console.error(`\n${failed} case(s) failed`)
  process.exit(1)
}
console.log('\nAll latency checks passed.')
