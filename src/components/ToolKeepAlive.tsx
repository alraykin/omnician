import { useLayoutEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'

import { tabFromPath } from '@/components/AppTabBar'
import { enterTool, tabToTool } from '@/lib/audio-lifecycle'
import { RhythmPage } from '@/pages/RhythmPage'
import { TunerPage } from '@/pages/TunerPage'

/**
 * Keep Tuner and Click/Drums mounted after first visit so tab switches only
 * hide/show and run enterTool (sync). Home and other routes still remount.
 */
export function ToolKeepAlive() {
  const { pathname } = useLocation()
  const tab = tabFromPath(pathname)
  const [seenTuner, setSeenTuner] = useState(tab === 'tuner')
  const [seenRhythm, setSeenRhythm] = useState(tab === 'click' || tab === 'drums')

  useLayoutEffect(() => {
    if (tab === 'tuner') setSeenTuner(true)
    if (tab === 'click' || tab === 'drums') setSeenRhythm(true)
    enterTool(tabToTool(tab))
  }, [tab])

  return (
    <>
      {seenTuner ? (
        <div
          hidden={tab !== 'tuner'}
          aria-hidden={tab !== 'tuner'}
          data-tool-keep="tuner"
        >
          <TunerPage />
        </div>
      ) : null}
      {seenRhythm ? (
        <div
          hidden={tab !== 'click' && tab !== 'drums'}
          aria-hidden={tab !== 'click' && tab !== 'drums'}
          data-tool-keep="rhythm"
        >
          <RhythmPage />
        </div>
      ) : null}
    </>
  )
}
