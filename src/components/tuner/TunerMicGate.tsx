import { Button } from '@/components/ui/button'
import { canOpenAppSettings, openOmnicianAppSettings } from '@/native/ios-audio-session'
import { isNativeApp } from '@/lib/native-origin'
import type { TunerStatus } from '@/lib/tuner-session'
import { cn } from '@/lib/utils'

export function TunerMicGate({
  status,
  needsGesture,
  onStart,
}: {
  status: TunerStatus
  needsGesture: boolean
  onStart: () => void
}) {
  const listening = status === 'listening' && !needsGesture
  if (listening) return null

  const denied = status === 'denied'
  const starting = status === 'starting'
  const native = isNativeApp()
  const settings = denied && canOpenAppSettings()

  const message = denied
    ? native
      ? 'Turn on Microphone for Omnician in iPhone Settings'
      : 'Microphone is blocked. Allow the mic for this site in your browser, then tap Start tuner.'
    : starting
      ? native
        ? 'Allow the microphone if iPhone asks'
        : 'Asking for microphone access…'
      : status === 'unavailable'
        ? 'Omnician could not find a microphone, or this page is not using a secure connection.'
        : 'Microphone is off — tap to allow'

  return (
    <div
      data-tuner-mic-gate
      data-tuner-mic-status={status}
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
        <Button
          type="button"
          className="flex-1"
          data-tuner-start
          onClick={onStart}
        >
          Start tuner
        </Button>
      </div>
    </div>
  )
}
