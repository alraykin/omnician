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
const E2_HZ = 82.41
const A2_HZ = 110
const CENTS_LIMIT = 80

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
  await page.locator('[data-tuner-status]').waitFor({ state: 'visible', timeout: 8000 })
  await page.locator('[data-tuner-status]').click({ force: true })
  const deadline = Date.now() + 14000
  let last: TunerProbe | null = null
  while (Date.now() < deadline) {
    last = await probe(page)
    if (
      last.status === 'listening' &&
      last.track === 'live' &&
      last.hz > 0 &&
      centsOff(last.hz, expectedHz) <= CENTS_LIMIT
    ) {
      return last
    }
    await page.waitForTimeout(120)
  }
  assert.fail(
    `${label}: expected ~${expectedHz} Hz listening (got ${JSON.stringify(last)})`,
  )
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

async function launchWithSine(hz: number): Promise<{ browser: Browser; wav: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'omnician-sine-'))
  const wav = join(dir, `sine-${hz}.wav`)
  writeSineWav(wav, hz)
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
assert.ok(
  micSrc.indexOf('requestNativeMicPermission()') < micSrc.indexOf('mediaDevices.getUserMedia'),
  'native mic permission must run before getUserMedia',
)
assert.ok(
  micSrc.indexOf('await awaitPlayAndRecordForMic()') < micSrc.indexOf('mediaDevices.getUserMedia'),
  'iOS getUserMedia must wait for playAndRecord',
)

const sessionSrc = readFileSync(new URL('../src/native/ios-audio-session.ts', import.meta.url), 'utf8')
assert.match(sessionSrc, /awaitNativePlayAndRecord/)
assert.match(sessionSrc, /playAndRecord/)

const pluginSrc = readFileSync(new URL('../ios/App/App/OmnicianAudioPlugin.swift', import.meta.url), 'utf8')
assert.match(pluginSrc, /requestMicPermission/)
assert.match(pluginSrc, /AVAudioApplication\.requestRecordPermission/)
assert.match(pluginSrc, /requestRecordPermission/)
assert.match(pluginSrc, /openSettingsURLString/)
assert.match(pluginSrc, /setActive\(false\)/)
assert.doesNotMatch(pluginSrc, /mode: \.measurement/)
assert.match(pluginSrc, /mode: \.default/)
assert.match(pluginSrc, /\.defaultToSpeaker/)
assert.match(pluginSrc, /\.allowBluetooth,/)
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
assert.match(tunerSrc, /micGraphIsLive/)
assert.match(tunerSrc, /force: snapshot.status === 'listening'/)
assert.match(tunerSrc, /leaveCaptureForPlayback/)
assert.match(tunerSrc, /abandonTuner/)
assert.match(tunerSrc, /tunerShouldRun/)
assert.match(tunerSrc, /finishIfTunerHidden/)
assert.match(tunerSrc, /if \(!tunerShouldRun\(\)\)/)

const tabSrc = readFileSync(new URL('../src/components/AppTabBar.tsx', import.meta.url), 'utf8')
assert.match(tabSrc, /abandonTuner\(\)/)
assert.doesNotMatch(tabSrc, /await /)
const leaveForTabSrc = tabSrc.slice(tabSrc.indexOf('export function leaveForTab'))
assert.doesNotMatch(leaveForTabSrc.slice(0, leaveForTabSrc.indexOf('export function AppTabBar')), /await /)

async function runFlowFreshE2(): Promise<void> {
  const { browser } = await launchWithSine(E2_HZ)
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
    page.setDefaultTimeout(12000)
    await page.goto(`${BASE}/tuner`, { waitUntil: 'domcontentloaded' })
    const heard = await waitForPitch(page, E2_HZ, 'open Tuner fresh')
    assert.ok(heard.engine === 'worklet' || heard.engine === 'analyser', `engine=${heard.engine}`)
    await page.locator('[data-tab="click"]').click()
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
    await page.locator('[data-tab="tuner"]').click()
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
    await page.locator('[data-tab="click"]').click()
    await expectMicReleased(page, 'Tuner → Click')
    await clickPlay(page)
    await page.locator('[data-transport-playing="1"]').first().waitFor({ state: 'attached', timeout: 8000 })
    await page.locator('[data-tab="tuner"]').click()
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
    await waitForPitch(page, A2_HZ, 'cycle: Tuner')
    await page.locator('[data-tab="click"]').click()
    await expectMicReleased(page, 'cycle: Tuner → Click')
    await clickPlay(page)
    await page.locator('[data-transport-playing="1"]').first().waitFor({ state: 'attached', timeout: 8000 })
    await page.locator('[data-tab="tuner"]').click()
    await waitForPitch(page, A2_HZ, 'cycle: Click → Tuner')
    await page.locator('[data-tab="drums"]').click()
    await expectMicReleased(page, 'cycle: Tuner → Drums')
    await clickPlay(page)
    await page.locator('[data-transport-playing="1"]').first().waitFor({ state: 'attached', timeout: 8000 })
    await page.locator('[data-tab="tuner"]').click()
    await waitForPitch(page, A2_HZ, 'cycle: Drums → Tuner')
  } finally {
    await browser.close()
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
console.log('tuner-mic-flows: ok')
