import { Button } from '@/components/ui/button'
import { canOpenAppSettings, openOmnicianAppSettings } from '@/native/ios-audio-session'
import { isNativeApp } from '@/lib/native-origin'
import type { TunerPermission, TunerStatus } from '@/lib/tuner-session'
import { cn } from '@/lib/utils'

export function TunerMicGate({
  status,
  permission,
  onStart,
}: {
  status: TunerStatus
  permission: TunerPermission
  needsGesture?: boolean
  onStart: () => void
}) {
  if (status === 'listening' || status === 'starting') return null
  if (
    (permission === 'granted' || permission === 'unknown') &&
    status !== 'denied' &&
    status !== 'error' &&
    status !== 'unavailable'
  ) {
    return null
  }

  const denied = status === 'denied' || permission === 'denied'
  const native = isNativeApp()
  const settings = denied && canOpenAppSettings()
  const undetermined = !denied && permission === 'undetermined'

  if (!denied && !undetermined && status !== 'unavailable' && status !== 'error') return null

  const message = denied
    ? native
      ? 'Turn on Microphone for Omnician in iPhone Settings'
      : 'Microphone is blocked. Allow the mic for this site in your browser, then tap Start tuner.'
    : status === 'unavailable'
      ? 'Omnician could not find a microphone, or this page is not using a secure connection.'
      : status === 'error'
        ? 'Tuner could not start. Tap Start tuner to try again.'
        : 'Microphone is off — tap to allow'

  return (
    <div
      data-tuner-mic-gate
      data-tuner-mic-status={status}
      data-tuner-mic-permission={permission}
      className={cn(
        'pointer-events-auto mx-auto flex w-full max-w-md flex-col items-center gap-2 rounded-2xl border px-4 py-3 text-center',
        denied ? 'border-amber-400/40 bg-[#1A1408]/95' : 'border-white/12 bg-[#141A28]/95',
      )}
    >
      <p data-tuner-hint className="text-sm leading-5 text-slate-200">
        {message}
      </p>
      <div className="flex w-full flex-col gap-2 sm:flex-row">
        {settings ? (
          <Button
            type="button"
            variant="outline"
            className="flex-1"
            data-tuner-open-settings
            onClick={() => {
              void openOmnicianAppSettings()
            }}
          >
            Open iPhone Settings
          </Button>
        ) : null}
        {denied && settings ? null : (
          <Button
            type="button"
            className="flex-1"
            data-tuner-start
            onClick={onStart}
          >
            Start tuner
          </Button>
        )}
      </div>
    </div>
  )
}
