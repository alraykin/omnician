/**
 * Click transport rules used by tests (and documented for the live scheduler):
 * swapping the click sound never rewinds the clock; switching Click/Drums stops.
 */

import { START_LEAD_SEC } from './lookahead-scheduler'
import {
  barDurationSec,
  clickPulsesInBar,
  type ClickSoundId,
  type RhythmBar,
  type RhythmMode,
} from './rhythm'

export type ScheduledVoice = {
  time: number
  kind: 'click' | 'drum'
  sound: ClickSoundId
  bar: number
  beat: number
  step: number
}

export type ClickTransportSim = {
  playing: boolean
  mode: RhythmMode
  sound: ClickSoundId
  bpm: number
  bar: RhythmBar
  nextTime: number
  step: number
  barIndex: number
  events: ScheduledVoice[]
  sources: ScheduledVoice[]
}

export function createClickTransportSim(input: {
  bar: RhythmBar
  bpm: number
  sound?: ClickSoundId
  startTime?: number
}): ClickTransportSim {
  return {
    playing: true,
    mode: 'click',
    sound: input.sound ?? 'wood',
    bpm: input.bpm,
    bar: input.bar,
    nextTime: input.startTime ?? START_LEAD_SEC,
    step: 0,
    barIndex: 0,
    events: [],
    sources: [],
  }
}

/** Keep already-queued notes. The next not-yet-scheduled pulse uses `sound`. */
export function swapClickSound(sim: ClickTransportSim, sound: ClickSoundId): void {
  sim.sound = sound
}

/** Both directions: transport stopped, nothing left on the timeline. */
export function switchRhythmMode(sim: ClickTransportSim, mode: RhythmMode): void {
  sim.playing = false
  sim.mode = mode
  sim.sources = []
  sim.step = 0
  sim.barIndex = 0
  sim.nextTime = 0
}

export function pumpClickTransport(sim: ClickTransportSim, horizon: number): void {
  if (!sim.playing || sim.mode !== 'click') return
  const pulses = clickPulsesInBar(sim.bar, sim.bpm)
  const length = Math.max(1, pulses.length)
  while (sim.nextTime < horizon) {
    const step = sim.step
    const pulse = pulses[step]
    if (!pulse) return
    const event: ScheduledVoice = {
      time: sim.nextTime,
      kind: 'click',
      sound: sim.sound,
      bar: sim.barIndex,
      beat: pulse.beat,
      step: pulse.slot,
    }
    sim.events.push(event)
    sim.sources.push(event)
    const nextStep = step + 1
    if (nextStep >= length) {
      const barEnd =
        sim.nextTime - pulse.offsetSec + barDurationSec(sim.bar.beats, sim.bpm, sim.bar.beatUnit)
      sim.step = 0
      sim.barIndex += 1
      const nextPulses = clickPulsesInBar(sim.bar, sim.bpm)
      sim.nextTime = barEnd + (nextPulses[0]?.offsetSec ?? 0)
    } else {
      const next = pulses[nextStep]
      if (!next) return
      sim.step = nextStep
      sim.nextTime = sim.nextTime + (next.offsetSec - pulse.offsetSec)
    }
  }
}
