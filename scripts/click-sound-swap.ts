/**
 * Click sound swap must not restart the transport; Click/Drums toggle must stop it.
 *
 *   npx --yes tsx scripts/click-sound-swap.ts
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  createClickTransportSim,
  pumpClickTransport,
  swapClickSound,
  switchRhythmMode,
} from '../src/lib/click-transport.ts'
import { START_LEAD_SEC } from '../src/lib/lookahead-scheduler.ts'
import { makeBar } from '../src/lib/rhythm.ts'

const BPM = 120
const BEAT = 60 / BPM
const bar = makeBar(4, 4, 1)

function diffs(times: number[]): number[] {
  const out: number[] = []
  for (let i = 1; i < times.length; i += 1) out.push((times[i] ?? 0) - (times[i - 1] ?? 0))
  return out
}

console.log('==== sound swap mid-bar: no gap, beat index continues ====')
{
  const sim = createClickTransportSim({ bar, bpm: BPM, sound: 'wood', startTime: START_LEAD_SEC })
  pumpClickTransport(sim, START_LEAD_SEC + BEAT * 2.4)
  assert.equal(sim.playing, true)
  assert.equal(sim.events.length, 3, 'two-plus beats already on the timeline')
  assert.deepEqual(
    sim.events.map((event) => event.beat),
    [0, 1, 2],
  )
  const before = sim.events.map((event) => event.time)
  const nextTime = sim.nextTime
  const step = sim.step
  const barIndex = sim.barIndex
  const queued = sim.sources.length

  swapClickSound(sim, 'clave')

  assert.equal(sim.playing, true, 'swap must not stop the transport')
  assert.equal(sim.nextTime, nextTime, 'swap must not rewind nextTime')
  assert.equal(sim.step, step, 'swap must not reset the pulse index')
  assert.equal(sim.barIndex, barIndex, 'swap must not reset the bar')
  assert.equal(sim.sources.length, queued, 'already-scheduled notes stay queued')
  assert.ok(sim.sources.every((event) => event.sound === 'wood'), 'queued notes keep the old sample')

  pumpClickTransport(sim, START_LEAD_SEC + BEAT * 7)
  const times = sim.events.map((event) => event.time)
  const beats = sim.events.map((event) => event.beat)
  const sounds = sim.events.map((event) => event.sound)
  assert.ok(times.length >= 7, `scheduled ${times.length} pulses`)
  for (const gap of diffs(times)) {
    assert.ok(Math.abs(gap - BEAT) < 1e-9, `gap ${gap} must stay one beat (no restart hole)`)
  }
  assert.deepEqual(beats.slice(0, 7), [0, 1, 2, 3, 0, 1, 2])
  assert.deepEqual(sounds.slice(0, 3), ['wood', 'wood', 'wood'])
  assert.ok(
    sounds.slice(3).every((id) => id === 'clave'),
    `from the next not-yet-scheduled pulse, got ${sounds.slice(3).join(',')}`,
  )
  assert.deepEqual(
    before,
    sim.events.slice(0, before.length).map((event) => event.time),
    'already-scheduled times are unchanged',
  )
  console.log(
    `ok    swap at t=${before.at(-1)?.toFixed(3)} → next ${times[3]?.toFixed(3)} beat ${beats[3]} (${sounds[3]})`,
  )
}

console.log('==== Click → Drums and Drums → Click stop the transport ====')
for (const next of ['drums', 'click'] as const) {
  const sim = createClickTransportSim({ bar, bpm: BPM, sound: 'wood' })
  pumpClickTransport(sim, START_LEAD_SEC + BEAT * 3)
  assert.ok(sim.sources.length > 0, 'had scheduled voices before the toggle')
  if (next === 'click') {
    sim.mode = 'drums'
    sim.sources.push({
      time: sim.nextTime + BEAT,
      kind: 'drum',
      sound: 'wood',
      bar: 0,
      beat: 0,
      step: 0,
    })
  }
  const scheduledBefore = sim.events.length
  switchRhythmMode(sim, next)
  assert.equal(sim.playing, false, `${next}: play state resets to stopped`)
  assert.equal(sim.sources.length, 0, `${next}: no scheduled sources remaining`)
  assert.equal(sim.mode, next)
  pumpClickTransport(sim, START_LEAD_SEC + BEAT * 8)
  assert.equal(sim.events.length, scheduledBefore, `${next}: stopped transport must not schedule more`)
  console.log(`ok    switch to ${next}: stopped, sources empty`)
}

const engine = readFileSync(new URL('../src/hooks/useRhythmEngine.ts', import.meta.url), 'utf8')
assert.match(engine, /clickRef\.current = clickSound/)
assert.match(engine, /kit\.click\(playTime, accent, clickRef\.current/)
assert.match(engine, /await kit\.ensureClicksReady\(\)/)
assert.match(engine, /stopScheduler\('mode-switch'\)/)
assert.match(engine, /\}, \[ensureKit, playing, stopScheduler, clearVisuals\]\)/)
assert.doesNotMatch(engine, /\[ensureKit, playing, stopScheduler, clearVisuals, clickSound\]/)
assert.doesNotMatch(engine, /if \(!playing \|\| liveModeRef\.current !== mode\)/)

const page = readFileSync(new URL('../src/pages/RhythmPage.tsx', import.meta.url), 'utf8')
assert.match(page, /halt\('mode-switch'\)/)
assert.match(page, /setPlaying\(false\)/)
assert.match(page, /ClickSoundPicker value=\{clickSound\} onChange=\{setClickSound\} playing=\{playing\}/)

const picker = readFileSync(new URL('../src/components/rhythm/ClickSoundPicker.tsx', import.meta.url), 'utf8')
assert.match(picker, /data-click-preview=\{playing \? 'off' : 'on'\}/)
assert.match(picker, /if \(!playing\) getOrCreateRhythmKit\(\)\?\.previewClick\(id\)/)

const audio = readFileSync(new URL('../src/lib/rhythm-audio.ts', import.meta.url), 'utf8')
assert.match(audio, /ensureClicksReady\(\): Promise<void>/)
assert.match(audio, /this\.clicksReady = loadClicks/)
assert.match(audio, /CLICK_SOUNDS\.map\(async \(id\) =>/)

const laptop = readFileSync(new URL('../src/components/fold/ClickLaptop.tsx', import.meta.url), 'utf8')
assert.match(laptop, /ClickSoundPicker value=\{clickSound\} onChange=\{onSound\} playing=\{playing\}/)

console.log('click-sound-swap: ok')
