/**
 * One audio owner for Tuner vs Click/Drums.
 * Routing calls enterTool synchronously and never awaits.
 *
 * idle → requesting → running → stopping → idle
 */
export type AudioPhase = 'idle' | 'requesting' | 'running' | 'stopping'
export type AudioTool = 'none' | 'tuner' | 'click' | 'drums'

export type AudioLifecycle = {
  phase: AudioPhase
  tool: AudioTool
  generation: number
}

const GESTURE_MS = 2500

let phase: AudioPhase = 'idle'
let tool: AudioTool = 'none'
let generation = 0
let gestureAt = 0
let startCapture: ((generation: number, fromGesture: boolean) => void) | null = null
let haltCapture: (() => void) | null = null

function paint(): void {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.audioTool = tool
  document.documentElement.dataset.audioPhase = phase
}

export function bindTunerLifecycle(
  start: (generation: number, fromGesture: boolean) => void,
  halt: () => void,
): void {
  startCapture = start
  haltCapture = halt
}

export function getAudioLifecycle(): AudioLifecycle {
  return { phase, tool, generation }
}

export function isTunerWanted(): boolean {
  return tool === 'tuner'
}

export function lifecycleGeneration(): number {
  return generation
}

export function setLifecyclePhase(next: AudioPhase): void {
  if (phase === next) {
    paint()
    return
  }
  phase = next
  paint()
}

/** Call from a tap so capture resume / getUserMedia may use the gesture. */
export function markTunerGesture(): void {
  gestureAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
}

export function hasRecentTunerGesture(): boolean {
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
  return now - gestureAt < GESTURE_MS
}

export function tabToTool(tab: string): AudioTool {
  if (tab === 'tuner') return 'tuner'
  if (tab === 'click') return 'click'
  if (tab === 'drums') return 'drums'
  return 'none'
}

/**
 * Tab routing. Sets the wanted tool and kicks work off without awaiting.
 * A second call with the same running tuner is a no-op unless `force`.
 */
export function enterTool(next: AudioTool, options: { force?: boolean } = {}): void {
  const force = Boolean(options.force)
  if (!force && next === tool && next === 'tuner' && (phase === 'running' || phase === 'requesting')) {
    paint()
    return
  }
  if (!force && next === tool && next !== 'tuner' && phase !== 'requesting' && phase !== 'running') {
    paint()
    return
  }

  generation += 1
  const gen = generation
  const prev = tool
  tool = next
  paint()

  if (next === 'tuner') {
    phase = 'requesting'
    paint()
    startCapture?.(gen, force || hasRecentTunerGesture())
    return
  }

  if (prev === 'tuner' || phase === 'requesting' || phase === 'running') {
    phase = 'stopping'
    paint()
    haltCapture?.()
  }
  phase = 'idle'
  paint()
}

export function resetAudioLifecycleForTests(): void {
  phase = 'idle'
  tool = 'none'
  generation = 0
  gestureAt = 0
  paint()
}
