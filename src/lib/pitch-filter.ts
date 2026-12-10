/**
 * Pre-detection filtering is intentionally off.
 * Alex: no high-pass, band, or noise filter between the mic and YIN.
 * Capture gain lives in mic-capture; echoCancellation / NS / AGC stay off.
 */

export const HP_HZ = 0
export const LP_HZ = 0

export type PitchFilter = Record<string, never>

export function createPitchFilter(_sampleRate: number): PitchFilter {
  return {}
}

export function filterSample(_state: PitchFilter, x: number): number {
  return x
}

export function filterBuffer(
  input: ArrayLike<number>,
  _sampleRate: number,
  out?: Float32Array,
): Float32Array {
  const dest = out && out.length === input.length ? out : new Float32Array(input.length)
  if (dest === input) return dest
  for (let i = 0; i < input.length; i += 1) dest[i] = input[i]
  return dest
}
