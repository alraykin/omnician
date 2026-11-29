import { audioEventLog } from '@/lib/audio-log'
import { getAudioDebugSnapshot } from '@/lib/audio-context'
import { getAudioLifecycle } from '@/lib/audio-lifecycle'
import { isNativeApp } from '@/lib/native-origin'
import { formatNativeSession, peekNativeAudioSession } from '@/native/ios-audio-session'
import { getTunerSnapshot } from '@/lib/tuner-session'
import { APP_NAME, APP_VERSION } from '@/lib/app-info'

function ua(): string {
  if (typeof navigator === 'undefined') return '—'
  return navigator.userAgent
}

/** Plain text Alex can Copy / Share from the hidden Audio log screen. */
export function formatAudioLogText(): string {
  const snap = getAudioDebugSnapshot()
  const life = getAudioLifecycle()
  const tuner = getTunerSnapshot()
  const lines = [
    `${APP_NAME} audio log ${APP_VERSION}`,
    `when ${new Date().toISOString()}`,
    `native ${isNativeApp() ? 'yes' : 'no'}`,
    `ua ${ua()}`,
    `tool ${life.tool} phase ${life.phase} gen ${life.generation}`,
    `playback ${snap.playbackState} sr=${snap.playbackRate ?? '—'} t=${snap.playbackTime.toFixed(4)} advancing=${snap.timeAdvancing ? '1' : '0'}`,
    `capture ${snap.captureState} sr=${snap.captureRate ?? '—'}`,
    `navSession ${snap.sessionType} wanted ${snap.wantedSession} write ${snap.sessionWrite}`,
    formatNativeSession(peekNativeAudioSession()),
    `mic tracks=${snap.micTracks} live=${snap.micLive} captureUsed=${snap.captureUsed ? '1' : '0'}`,
    `tuner ${tuner.status} perm=${tuner.permission} gesture=${tuner.needsGesture ? '1' : '0'} engine=${tuner.debug.engine} rms=${tuner.debug.rms.toFixed(4)} hz=${tuner.debug.rawHz.toFixed(2)} muted=${tuner.debug.muted ? '1' : '0'} track=${tuner.debug.trackState}`,
    `recover ${snap.lastRecovery} n=${snap.recoveries} lastError ${snap.lastError}`,
    `stop ${snap.lastStop}`,
    '--- events ---',
    ...(audioEventLog().length ? audioEventLog() : ['(empty)']),
  ]
  return `${lines.join('\n')}\n`
}
