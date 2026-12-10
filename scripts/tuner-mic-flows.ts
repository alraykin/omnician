/**
 * Tuner mic must start every time the page is shown and release when hidden.
 * Covers the iOS session-before-GUM contract (source) and the three web flows
 * with Chromium's fake mic (82.41 Hz E2 / 110 Hz A2).
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { chromium, type Browser, type Page } from 'playwright-core'

const BASE = process.env.OMNICIAN_BASE_URL ?? 'http://127.0.0.1:43121'
const CHROME = process.env.CHROME_PATH ?? '/usr/local/bin/google-chrome'
const E2_HZ = 82.40688922821748
const A2_HZ = 110
const D3_HZ = 146.8323839587038
const G3_HZ = 195.99771799087463
const B3_HZ = 246.94165062806206
const E4_HZ = 329.6275569128699
const CENTS_LIMIT = 15
const CENTS_ACCURATE = 15
const STRING_NOTES = [
  { name: 'E2', hz: E2_HZ },
  { name: 'A2', hz: A2_HZ },
  { name: 'D3', hz: D3_HZ },
  { name: 'G3', hz: G3_HZ },
  { name: 'B3', hz: B3_HZ },
  { name: 'E4', hz: E4_HZ },
] as const

type TunerProbe = {
  status: string
  track: string
  context: string
  pages: number
  hz: number
  rms: number
  live: boolean
  engine: string
}

function writeSineWav(file: string, hz: number, seconds = 4, sampleRate = 48000): void {
  const channels = 2
  const frames = sampleRate * seconds
  const dataSize = frames * channels * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(channels, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * channels * 2, 28)
  buf.writeUInt16LE(channels * 2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < frames; i += 1) {
    const s = Math.sin((2 * Math.PI * hz * i) / sampleRate)
    const v = Math.max(-32767, Math.min(32767, Math.round(s * 0.8 * 32767)))
    buf.writeInt16LE(v, 44 + i * channels * 2)
    buf.writeInt16LE(v, 44 + i * channels * 2 + 2)
  }
  writeFileSync(file, buf)
}

function centsOff(hz: number, expected: number): number {
  if (!(hz > 0) || !(expected > 0)) return Infinity
  return Math.abs(1200 * Math.log2(hz / expected))
}

async function probe(page: Page): Promise<TunerProbe> {
  return page.evaluate(() => {
    const row = (window as Window & { __OMNICIAN_TUNER__?: TunerProbe }).__OMNICIAN_TUNER__
    return {
      status: row?.status ?? 'missing',
      track: row?.track ?? 'none',
      context: row?.context ?? 'none',
      pages: row?.pages ?? 0,
      hz: Number(row?.hz ?? 0),
      rms: Number(row?.rms ?? 0),
      live: Boolean(row?.live),
      engine: String(row?.engine ?? 'none'),
    }
  })
}

async function waitForPitch(page: Page, expectedHz: number, label: string): Promise<TunerProbe> {
  await page.locator('[data-tuner-status]').waitFor({ state: 'attached', timeout: 8000 })
  const deadline = Date.now() + 8000
  let last: TunerProbe | null = null
  while (Date.now() < deadline) {
    last = await probe(page)
    if (
      last.status === 'listening' &&
      last.track === 'live' &&
      last.hz > 0 &&
      centsOff(last.hz, expectedHz) <= CENTS_LIMIT
    ) {
      const gates = await page.locator('[data-tuner-mic-gate]').count()
      assert.equal(gates, 0, `${label}: gate must be hidden while listening`)
      return last
    }
    await page.waitForTimeout(80)
  }
  assert.fail(
    `${label}: expected ~${expectedHz} Hz auto-start listening (got ${JSON.stringify(last)})`,
  )
}

async function visibleTab(page: Page, tab: 'tuner' | 'click' | 'drums') {
  return page.locator(`[data-tab="${tab}"]`).filter({ visible: true }).first()
}

async function switchTabMs(page: Page, tab: 'tuner' | 'click' | 'drums'): Promise<number> {
  return page.evaluate(async (next) => {
    const el = [...document.querySelectorAll(`[data-tab="${next}"]`)].find(
      (node) => node instanceof HTMLElement && !node.closest('[hidden]'),
    )
    if (!(el instanceof HTMLElement)) throw new Error(`missing tab ${next}`)
    const t0 = performance.now()
    el.click()
    const deadline = t0 + 400
    while (performance.now() < deadline) {
      if (document.documentElement.dataset.audioTool === next) return performance.now() - t0
      await new Promise((resolve) => requestAnimationFrame(resolve))
    }
    return performance.now() - t0
  }, tab)
}

async function expectMicReleased(page: Page, label: string): Promise<void> {
  const deadline = Date.now() + 4000
  let last: TunerProbe | null = null
  while (Date.now() < deadline) {
    last = await probe(page)
    if (last.pages === 0 && last.track !== 'live' && last.status !== 'listening' && last.status !== 'starting') {
      return
    }
    await page.waitForTimeout(80)
  }
  assert.fail(`${label}: mic should be released after leaving Tuner (got ${JSON.stringify(last)})`)
}

async function clickPlay(page: Page): Promise<void> {
  const play = page.locator('[data-transport="play"]').filter({ visible: true }).first()
  await play.waitFor({ state: 'visible', timeout: 8000 })
  await play.click()
}

async function launchWithSine(
  hz: number,
  sampleRate = 48000,
): Promise<{ browser: Browser; wav: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'omnician-sine-'))
  const wav = join(dir, `sine-${hz}.wav`)
  writeSineWav(wav, hz, 4, sampleRate)
  const browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: [
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${wav}`,
      '--mute-audio',
    ],
  })
  return { browser, wav }
}

const micSrc = readFileSync(new URL('../src/lib/mic-capture.ts', import.meta.url), 'utf8')
assert.match(micSrc, /awaitPlayAndRecordForMic/)
assert.match(micSrc, /requestNativeMicPermission/)
assert.match(micSrc, /peekNativeMicPermission/)
assert.ok(
  Math.max(micSrc.indexOf('requestNativeMicPermission()'), micSrc.indexOf('peekNativeMicPermission()')) <
    micSrc.indexOf('mediaDevices.getUserMedia'),
  'native mic permission must run before getUserMedia',
)
assert.ok(
  micSrc.indexOf('await awaitPlayAndRecordForMic()') < micSrc.indexOf('mediaDevices.getUserMedia'),
  'iOS getUserMedia must wait for playAndRecord',
)
assert.match(micSrc, /capture resume after gum/)
assert.match(micSrc, /echoCancellation: false/)
assert.match(micSrc, /noiseSuppression: false/)
assert.match(micSrc, /autoGainControl: false/)
assert.match(micSrc, /voiceIsolation: false/)
assert.match(micSrc, /TUNER_INPUT_GAIN_DB = 12/)
assert.match(micSrc, /createWaveShaper/)
assert.match(micSrc, /export function connectRawInput/)
const connectRaw = micSrc.slice(micSrc.indexOf('export function connectRawInput'))
assert.doesNotMatch(connectRaw, /createBiquadFilter/)
assert.doesNotMatch(connectRaw, /highpass/)
assert.doesNotMatch(connectRaw, /lowpass/)

const yinSrc = readFileSync(new URL('../src/lib/yin.ts', import.meta.url), 'utf8')
assert.doesNotMatch(yinSrc, /noiseGate/)
assert.doesNotMatch(yinSrc, /updateNoiseFloor/)
assert.doesNotMatch(yinSrc, /MIN_RMS/)
assert.match(yinSrc, /MIN_CLARITY_FIRST/)
assert.match(yinSrc, /HOP = 256/)

const workletSrc = readFileSync(new URL('../public/worklets/pitch-processor.js', import.meta.url), 'utf8')
assert.doesNotMatch(workletSrc, /noiseGate/)
assert.doesNotMatch(workletSrc, /MIN_RMS/)
assert.doesNotMatch(workletSrc, /highpass/)
assert.doesNotMatch(workletSrc, /lowpass/)
assert.match(workletSrc, /HOP = 256/)

const smoothSrc = readFileSync(new URL('../src/lib/pitch-smooth.ts', import.meta.url), 'utf8')
assert.match(smoothSrc, /DISPLAY_WINDOW_MS = 50/)
assert.doesNotMatch(smoothSrc, /MIN_RMS/)
assert.doesNotMatch(smoothSrc, /minRms/)
assert.match(smoothSrc, /Math\.log2/)

const feelSrc = readFileSync(new URL('../src/lib/feel.ts', import.meta.url), 'utf8')
assert.match(feelSrc, /IN_TUNE_CENTS = 2/)
assert.ok(
  micSrc.indexOf('mediaDevices.getUserMedia') < micSrc.indexOf('capture resume after gum'),
  'after getUserMedia, resume the capture context once — do not setSession',
)

const sessionSrc = readFileSync(new URL('../src/native/ios-audio-session.ts', import.meta.url), 'utf8')
assert.match(sessionSrc, /awaitNativePlayAndRecord/)
assert.match(sessionSrc, /playAndRecord/)
assert.match(sessionSrc, /peekNativeMicPermission/)
assert.match(sessionSrc, /getMicPermission/)

const pluginSrc = readFileSync(new URL('../ios/App/App/OmnicianAudioPlugin.swift', import.meta.url), 'utf8')
assert.match(pluginSrc, /requestMicPermission/)
assert.match(pluginSrc, /AVAudioApplication\.requestRecordPermission/)
assert.match(pluginSrc, /requestRecordPermission/)
assert.match(pluginSrc, /openSettingsURLString/)
assert.doesNotMatch(pluginSrc, /setActive\(false\)/)
assert.doesNotMatch(pluginSrc, /mode: \.measurement/)
assert.match(pluginSrc, /mode: \.default/)
assert.match(pluginSrc, /\.defaultToSpeaker/)
assert.match(pluginSrc, /\.allowBluetoothA2DP/)
assert.match(pluginSrc, /setPreferredInput/)
assert.doesNotMatch(pluginSrc, /\[\.defaultToSpeaker, \.allowBluetooth,/)
assert.match(pluginSrc, /Thread\.isMainThread/)

const info = readFileSync(new URL('../ios/App/App/Info.plist', import.meta.url), 'utf8')
assert.match(
  info,
  /<key>NSMicrophoneUsageDescription<\/key>\s*<string>Omnician uses the microphone to tune your instrument\.<\/string>/,
)

const gateSrc = readFileSync(new URL('../src/components/tuner/TunerMicGate.tsx', import.meta.url), 'utf8')
assert.match(gateSrc, /data-tuner-start/)
assert.match(gateSrc, /Turn on Microphone for Omnician in iPhone Settings/)
assert.match(gateSrc, /Microphone is off — tap to allow/)
assert.match(gateSrc, /data-tuner-open-settings/)

const bridgeSrc = readFileSync(new URL('../ios/App/App/OmnicianBridgeViewController.swift', import.meta.url), 'utf8')
assert.match(bridgeSrc, /requestMediaCapturePermissionFor/)
assert.match(bridgeSrc, /decisionHandler\(\.grant\)/)
assert.match(bridgeSrc, /allowsInlineMediaPlayback = true/)

const tunerSrc = readFileSync(new URL('../src/lib/tuner-session.ts', import.meta.url), 'utf8')
assert.match(tunerSrc, /requestNativeMicPermission/)
assert.match(tunerSrc, /peekNativeMicPermission/)
assert.match(tunerSrc, /micGraphIsLive/)
assert.match(tunerSrc, /leaveCaptureForPlayback/)
assert.match(tunerSrc, /haltTuner/)
assert.match(tunerSrc, /finishIfTunerHidden/)
assert.match(tunerSrc, /bindTunerLifecycle/)

const lifeSrc = readFileSync(new URL('../src/lib/audio-lifecycle.ts', import.meta.url), 'utf8')
assert.match(lifeSrc, /export function enterTool/)
assert.match(lifeSrc, /idle → requesting → running → stopping/)
assert.doesNotMatch(lifeSrc, /await /)

const tabSrc = readFileSync(new URL('../src/components/AppTabBar.tsx', import.meta.url), 'utf8')
assert.match(tabSrc, /enterTool\(/)
assert.doesNotMatch(tabSrc, /await /)
const leaveForTabSrc = tabSrc.slice(tabSrc.indexOf('export function leaveForTab'))
assert.doesNotMatch(leaveForTabSrc.slice(0, leaveForTabSrc.indexOf('export function AppTabBar')), /await /)

const keepSrc = readFileSync(new URL('../src/components/ToolKeepAlive.tsx', import.meta.url), 'utf8')
assert.match(keepSrc, /data-tool-keep="tuner"/)
assert.match(keepSrc, /enterTool\(tabToTool\(tab\)\)/)
assert.match(gateSrc, /permission === 'granted'/)
assert.match(gateSrc, /Open iPhone Settings/)

async function runFlowFreshE2(): Promise<void> {
  const { browser } = await launchWithSine(E2_HZ)
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(12000)
    await page.goto(`${BASE}/tuner`, { waitUntil: 'domcontentloaded' })
    const heard = await waitForPitch(page, E2_HZ, 'open Tuner fresh')
    assert.ok(heard.engine === 'worklet' || heard.engine === 'analyser', `engine=${heard.engine}`)
    await (await visibleTab(page, 'click')).click()
    await page.locator('[data-transport="play"]').filter({ visible: true }).first().waitFor({ state: 'visible' })
    await expectMicReleased(page, 'fresh Tuner → Click')
  } finally {
    await browser.close()
  }
}

async function runFlowPlayThenTuner(): Promise<void> {
  const { browser } = await launchWithSine(A2_HZ)
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(12000)
    await page.goto(`${BASE}/click`, { waitUntil: 'domcontentloaded' })
    await clickPlay(page)
    await page.locator('[data-transport-playing="1"]').first().waitFor({ state: 'attached', timeout: 8000 })
    await clickPlay(page)
    await page.locator('[data-transport-playing="0"]').first().waitFor({ state: 'attached', timeout: 8000 })
    await (await visibleTab(page, 'tuner')).click()
    await waitForPitch(page, A2_HZ, 'Click Play → Stop → Tuner')
  } finally {
    await browser.close()
  }
}

async function runFlowTunerPlayTuner(): Promise<void> {
  const { browser } = await launchWithSine(A2_HZ)
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(12000)
    await page.goto(`${BASE}/tuner`, { waitUntil: 'domcontentloaded' })
    await waitForPitch(page, A2_HZ, 'Tuner before Play')
    await (await visibleTab(page, 'click')).click()
    await expectMicReleased(page, 'Tuner → Click')
    await clickPlay(page)
    await page.locator('[data-transport-playing="1"]').first().waitFor({ state: 'attached', timeout: 8000 })
    await (await visibleTab(page, 'tuner')).click()
    await waitForPitch(page, A2_HZ, 'Tuner → Click Play → Tuner')
  } finally {
    await browser.close()
  }
}

async function runCycleTunerClickDrums(): Promise<void> {
  const { browser } = await launchWithSine(A2_HZ)
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(12000)
    await page.goto(`${BASE}/tuner`, { waitUntil: 'domcontentloaded' })
    await waitForPitch(page, A2_HZ, 'cycle: cold Tuner auto-start')
    const times: number[] = []
    for (let i = 0; i < 5; i += 1) {
      const toClick = await switchTabMs(page, 'click')
      times.push(toClick)
      assert.ok(toClick < 100, `cycle ${i + 1}: Tuner → Click took ${toClick.toFixed(1)}ms`)
      await expectMicReleased(page, `cycle ${i + 1}: Tuner → Click`)
      await clickPlay(page)
      await page.locator('[data-transport-playing="1"]').first().waitFor({ state: 'attached', timeout: 8000 })
      const toTuner = await switchTabMs(page, 'tuner')
      times.push(toTuner)
      assert.ok(toTuner < 100, `cycle ${i + 1}: Click → Tuner took ${toTuner.toFixed(1)}ms`)
      await waitForPitch(page, A2_HZ, `cycle ${i + 1}: Click → Tuner auto-start`)
      const toDrums = await switchTabMs(page, 'drums')
      times.push(toDrums)
      assert.ok(toDrums < 100, `cycle ${i + 1}: Tuner → Drums took ${toDrums.toFixed(1)}ms`)
      await expectMicReleased(page, `cycle ${i + 1}: Tuner → Drums`)
      await clickPlay(page)
      await page.locator('[data-transport-playing="1"]').first().waitFor({ state: 'attached', timeout: 8000 })
      const drumsToTuner = await switchTabMs(page, 'tuner')
      times.push(drumsToTuner)
      assert.ok(drumsToTuner < 100, `cycle ${i + 1}: Drums → Tuner took ${drumsToTuner.toFixed(1)}ms`)
      await waitForPitch(page, A2_HZ, `cycle ${i + 1}: Drums → Tuner auto-start`)
    }
    console.log(
      `tab-switch ms: min=${Math.min(...times).toFixed(1)} max=${Math.max(...times).toFixed(1)}`,
    )
  } finally {
    await browser.close()
  }
}

async function runPitchSweeps(): Promise<void> {
  const detune = (hz: number, cents: number) => hz * 2 ** (cents / 1200)
  const cases: Array<{ label: string; hz: number; note: string; cents: number; rate: number }> = []
  for (const rate of [44100, 48000]) {
    for (const note of STRING_NOTES) {
      cases.push({ label: `${note.name}@${rate}`, hz: note.hz, note: note.name, cents: 0, rate })
    }
  }
  for (const rate of [44100, 48000]) {
    for (const note of STRING_NOTES) {
      for (const cents of [-10, 10]) {
        cases.push({
          label: `${note.name}${cents > 0 ? '+' : ''}${cents}c@${rate}`,
          hz: detune(note.hz, cents),
          note: note.name,
          cents,
          rate,
        })
      }
    }
  }

  for (const item of cases) {
    const { browser } = await launchWithSine(item.hz, item.rate)
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
      page.setDefaultTimeout(12000)
      await page.goto(`${BASE}/tuner`, { waitUntil: 'domcontentloaded' })
      const heard = await waitForPitch(page, item.hz, item.label)
      const shown = await page.locator('[data-tuner-note-name]').first().getAttribute('data-tuner-note-name')
      assert.equal(shown, item.note, `${item.label}: note ${shown} != ${item.note}`)
      const centsAttr = await page.locator('[data-tuner-cents]').first().getAttribute('data-tuner-cents')
      const cents = Number(centsAttr)
      assert.ok(Number.isFinite(cents), `${item.label}: missing cents`)
      assert.ok(
        Math.abs(cents - item.cents) <= CENTS_ACCURATE,
        `${item.label}: cents ${cents} vs ${item.cents} (hz=${heard.hz})`,
      )
      if (item.cents !== 0) {
        assert.ok(Math.abs(cents) >= 0.5, `${item.label}: cents snapped to 0 (${cents})`)
      }
    } finally {
      await browser.close()
    }
  }
}

async function runColdClickPlay(): Promise<void> {
  const { browser } = await launchWithSine(A2_HZ)
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(12000)
    await page.goto(`${BASE}/click`, { waitUntil: 'domcontentloaded' })
    await clickPlay(page)
    await page.locator('[data-transport-playing="1"]').first().waitFor({ state: 'attached', timeout: 8000 })
  } finally {
    await browser.close()
  }
}

await runFlowFreshE2()
await runFlowPlayThenTuner()
await runFlowTunerPlayTuner()
await runCycleTunerClickDrums()
await runColdClickPlay()
await runPitchSweeps()
console.log('tuner-mic-flows: ok')
