/**
 * Hidden keep-alive tools must not steal orientation / fold layout.
 * Visit Tuner, then Click, rotate, and assert Click (not Tuner landscape) stays up.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { chromium, type Browser, type Page } from 'playwright-core'

const BASE = process.env.OMNICIAN_BASE_URL ?? 'http://127.0.0.1:43121'
const CHROME = process.env.CHROME_PATH ?? '/usr/local/bin/google-chrome'

const PORTRAIT = { width: 390, height: 844 }
const LANDSCAPE = { width: 844, height: 390 }
const LAPTOP = { width: 626, height: 890 }
const BOOK = { width: 890, height: 626 }

const foldSrc = readFileSync(new URL('../src/components/fold/FoldShell.tsx', import.meta.url), 'utf8')
assert.match(foldSrc, /useToolVisible/)
assert.match(foldSrc, /if \(!visible\) return null/)
assert.doesNotMatch(foldSrc, /createPortal\(/)

const overlaySrc = readFileSync(new URL('../src/components/SheetClose.tsx', import.meta.url), 'utf8')
assert.match(overlaySrc, /ToolBodyPortal/)

const keepSrc = readFileSync(new URL('../src/components/ToolKeepAlive.tsx', import.meta.url), 'utf8')
assert.match(keepSrc, /ToolVisibilityProvider/)
assert.match(keepSrc, /inert=\{!tunerOn\}/)
assert.match(keepSrc, /inert=\{!rhythmOn\}/)
assert.match(keepSrc, /hidden=\{!tunerOn\}/)

const visSrc = readFileSync(new URL('../src/lib/tool-visibility.ts', import.meta.url), 'utf8')
assert.match(visSrc, /export function useToolVisible/)
assert.match(visSrc, /export function ToolBodyPortal/)

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8')
assert.match(css, /\[data-tool-keep\]\[hidden\]/)
assert.match(css, /display: none !important/)

function pathOf(page: Page): string {
  return new URL(page.url()).pathname
}

async function snapshot(page: Page) {
  return page.evaluate(() => {
    const shells = [...document.querySelectorAll('[data-fold-shell]')].map((node) => ({
      layout: node.getAttribute('data-fold-layout'),
      hidden: Boolean(node.closest('[hidden]')),
    }))
    return {
      path: location.pathname,
      tool: document.documentElement.dataset.audioTool ?? '',
      foldOverlay: document.documentElement.dataset.foldOverlay ?? '',
      foldLayout: document.documentElement.dataset.foldLayout ?? '',
      tunerLandscape: document.querySelectorAll('[data-tuner-landscape]').length,
      tunerKeep: document.querySelector('[data-tool-keep="tuner"]')?.getAttribute('data-tool-active') ?? 'missing',
      rhythmKeep: document.querySelector('[data-tool-keep="rhythm"]')?.getAttribute('data-tool-active') ?? 'missing',
      rotateBack: document.querySelectorAll('[data-phone-portrait-guard]').length,
      shells,
    }
  })
}

async function rotate(page: Page, size: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(size)
  await page.waitForTimeout(80)
}

async function assertStays(
  page: Page,
  path: string,
  label: string,
  extra?: (row: Awaited<ReturnType<typeof snapshot>>) => void,
): Promise<void> {
  const row = await snapshot(page)
  assert.equal(row.path, path, `${label}: path ${row.path} != ${path}`)
  if (path === '/tuner') assert.equal(row.tool, 'tuner', `${label}: audio tool`)
  if (path === '/click') assert.equal(row.tool, 'click', `${label}: audio tool`)
  if (path === '/drums') assert.equal(row.tool, 'drums', `${label}: audio tool`)
  extra?.(row)
}

async function withBrowser<T>(run: (page: Page) => Promise<T>): Promise<T> {
  const browser: Browser = await chromium.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
  })
  try {
    const page = await browser.newPage({ viewport: PORTRAIT })
    page.setDefaultTimeout(12000)
    return await run(page)
  } finally {
    await browser.close()
  }
}

async function visit(page: Page, path: string): Promise<void> {
  await page.goto(`${BASE}${path}`, { waitUntil: 'domcontentloaded' })
  await page.waitForTimeout(60)
}

async function clickTab(page: Page, tab: 'home' | 'tuner' | 'click' | 'drums'): Promise<void> {
  const tabBtn = page.locator(`[data-tab="${tab}"]`).filter({ visible: true }).first()
  if (tab === 'home') {
    const home = page.locator('[data-home-wordmark], [data-tab="home"]').filter({ visible: true }).first()
    if (await home.count()) {
      await home.click()
      await page.waitForTimeout(40)
      return
    }
  }
  await tabBtn.click()
  await page.waitForTimeout(40)
}

async function cycleOrientations(page: Page, path: string, label: string): Promise<void> {
  await rotate(page, PORTRAIT)
  await assertStays(page, path, `${label} portrait`)
  await rotate(page, LANDSCAPE)
  await assertStays(page, path, `${label} landscape`, (row) => {
    if (path !== '/tuner') {
      assert.equal(row.tunerLandscape, 0, `${label} landscape: tuner landscape overlay leaked`)
      assert.notEqual(row.foldOverlay, 'book', `${label} landscape: hidden tuner owned fold overlay`)
    }
    if (path === '/tuner') {
      assert.ok(row.tunerLandscape > 0, `${label} landscape: expected tuner landscape`)
      assert.equal(row.foldOverlay, 'book', `${label} landscape: tuner should own fold overlay`)
    }
    if (path === '/click') {
      const tunerShell = row.shells.some((shell) => shell.layout === 'book')
      assert.equal(tunerShell, false, `${label} landscape: tuner book shell leaked onto Click`)
      assert.equal(row.foldOverlay, 'tent', `${label} landscape: click tent should own fold overlay`)
    }
  })
  await rotate(page, PORTRAIT)
  await assertStays(page, path, `${label} back to portrait`, (row) => {
    if (path !== '/tuner') assert.equal(row.tunerLandscape, 0, `${label} portrait: tuner landscape leaked`)
  })
}

await withBrowser(async (page) => {
  await visit(page, '/tuner')
  await assertStays(page, '/tuner', 'cold tuner')
  await cycleOrientations(page, '/tuner', 'tuner')

  await clickTab(page, 'click')
  await assertStays(page, '/click', 'tuner → click')
  await cycleOrientations(page, '/click', 'click after tuner')

  await clickTab(page, 'drums')
  await cycleOrientations(page, '/drums', 'drums')

  await clickTab(page, 'tuner')
  await clickTab(page, 'click')
  await clickTab(page, 'drums')
  await clickTab(page, 'click')
  await cycleOrientations(page, '/click', 'click after several tabs')

  await visit(page, '/')
  await cycleOrientations(page, '/', 'home')

  await visit(page, '/settings')
  await cycleOrientations(page, '/settings', 'settings')
})

await withBrowser(async (page) => {
  await visit(page, '/tuner?fold=laptop')
  await rotate(page, LAPTOP)
  await assertStays(page, '/tuner', 'tuner laptop', (row) => {
    assert.ok(
      row.shells.some((shell) => shell.layout === 'laptop'),
      `tuner laptop missing shell ${JSON.stringify(row.shells)}`,
    )
  })
  await page.goto(`${BASE}/click?fold=laptop`, { waitUntil: 'domcontentloaded' })
  await rotate(page, LAPTOP)
  await assertStays(page, '/click', 'click laptop after tuner', (row) => {
    assert.equal(row.tunerLandscape, 0)
    assert.equal(
      row.shells.filter((shell) => shell.layout === 'laptop').length <= 1,
      true,
      `extra laptop shells ${JSON.stringify(row.shells)}`,
    )
  })
  await rotate(page, BOOK)
  await page.goto(`${BASE}/click?fold=book`, { waitUntil: 'domcontentloaded' })
  await assertStays(page, '/click', 'click book', (row) => {
    assert.equal(row.tunerLandscape, 0)
  })
  await page.goto(`${BASE}/click?fold=tent`, { waitUntil: 'domcontentloaded' })
  await rotate(page, LANDSCAPE)
  await assertStays(page, '/click', 'click tent', (row) => {
    assert.equal(row.tunerLandscape, 0)
    const tunerBook = row.shells.some((shell) => shell.layout === 'book')
    assert.equal(tunerBook, false, 'tuner book shell on Click tent')
  })
})

console.log('tool-keep-orientation: ok')
