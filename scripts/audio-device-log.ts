import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const log = read('../src/lib/audio-log.ts')
assert.match(log, /MAX_EVENTS = 80/)
assert.match(log, /subscribeAudioLog/)

const report = read('../src/lib/audio-log-report.ts')
assert.match(report, /formatAudioLogText/)
assert.match(report, /tuner \$\{tuner\.status\}/)
assert.match(report, /rms=\$\{tuner\.debug\.rms/)

const ui = read('../src/lib/audio-log-ui.ts')
assert.match(ui, /openAudioLog/)
assert.match(ui, /shareAudioLogText/)
assert.match(ui, /copyAudioLogText/)
assert.match(ui, /navigator\.share/)
assert.match(ui, /shareNativeText/)

const overlay = read('../src/components/AudioLogOverlay.tsx')
assert.match(overlay, /data-audio-log="on"/)
assert.match(overlay, /data-audio-log-copy/)
assert.match(overlay, /data-audio-log-share/)

const gear = read('../src/components/SettingsGearLink.tsx')
assert.match(gear, /openAudioLog/)
assert.match(gear, /LONG_PRESS_MS = 650/)
assert.match(gear, /data-settings-gear/)

const about = read('../src/pages/SettingsPage.tsx')
assert.match(about, /data-settings-about-stamp/)
assert.match(about, /taps.current >= 5/)
assert.match(about, /openAudioLog/)

const app = read('../src/App.tsx')
assert.match(app, /AudioLogOverlay/)

const ctx = read('../src/lib/audio-context.ts')
assert.match(ctx, /playSilentUnlock/)
assert.match(ctx, /createBuffer\(1, 1/)
assert.match(ctx, /ensureCaptureContextAfterSession/)
assert.match(ctx, /waitUntilPlaybackRunning/)
assert.match(ctx, /NATIVE_SESSION_WAIT_MS/)
assert.match(ctx, /interrupted/)

const play = read('../src/pages/RhythmPage.tsx')
const tap = play.slice(play.indexOf('const startStop = useCallback'))
assert.ok(tap.indexOf('waitUntilPlaybackRunning(ctx)') < tap.indexOf('setPlaying(true)'))
assert.match(tap, /startingRef\.current/)

const tuner = read('../src/lib/tuner-session.ts')
assert.match(tuner, /SILENT_RMS_MS = 1500/)
assert.match(tuner, /silent-retry/)
assert.match(tuner, /simple: true/)
assert.match(tuner, /ensureCaptureContextAfterSession/)
assert.match(tuner, /tuner first-note/)
assert.match(tuner, /tuner onset/)
assert.match(tuner, /warmPitchWorklet/)

const mic = read('../src/lib/mic-capture.ts')
assert.match(mic, /\{ audio: true, video: false \}/)
assert.match(mic, /options\?\.simple/)

const swift = read('../ios/App/App/OmnicianAudioPlugin.swift')
assert.match(swift, /shareText/)
assert.match(swift, /UIActivityViewController/)
assert.match(swift, /sampleRate/)
assert.match(swift, /currentRoute/)
assert.match(swift, /shortMode/)

const native = read('../src/native/ios-audio-session.ts')
assert.match(native, /shareNativeText/)
assert.match(native, /nativeHardwareSampleRate/)
assert.match(native, /sessionEpoch/)

console.log('audio-device-log: ok')
