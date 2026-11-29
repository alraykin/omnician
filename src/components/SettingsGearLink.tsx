import { type ReactNode, useRef } from 'react'
import { Link, useLocation } from 'react-router-dom'

import { openAudioLog } from '@/lib/audio-log-ui'
import { cn } from '@/lib/utils'

const LONG_PRESS_MS = 650

/** Settings gear. A long-press opens the hidden Audio log instead of Settings. */
export function SettingsGearLink({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  const location = useLocation()
  const from = `${location.pathname}${location.search}`
  const hold = useRef(0)
  const steal = useRef(false)

  const clearHold = () => {
    if (hold.current) {
      window.clearTimeout(hold.current)
      hold.current = 0
    }
  }

  return (
    <Link
      to={`/settings${location.search}`}
      state={{ from }}
      aria-label="Settings"
      data-settings-gear
      onPointerDown={() => {
        steal.current = false
        clearHold()
        hold.current = window.setTimeout(() => {
          steal.current = true
          hold.current = 0
          openAudioLog()
        }, LONG_PRESS_MS)
      }}
      onPointerUp={clearHold}
      onPointerCancel={clearHold}
      onPointerLeave={clearHold}
      onContextMenu={(event) => {
        event.preventDefault()
      }}
      onClick={(event) => {
        if (!steal.current) return
        event.preventDefault()
        steal.current = false
      }}
      className={cn(className)}
    >
      {children}
    </Link>
  )
}
