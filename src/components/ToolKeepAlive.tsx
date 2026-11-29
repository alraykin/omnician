import { useLayoutEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'

import { tabFromPath } from '@/components/AppTabBar'
import { enterTool, tabToTool } from '@/lib/audio-lifecycle'
import { ToolVisibilityProvider } from '@/lib/tool-visibility'
import { RhythmPage } from '@/pages/RhythmPage'
import { TunerPage } from '@/pages/TunerPage'

/**
 * Keep Tuner and Click/Drums mounted after first visit so tab switches only
 * hide/show and run enterTool (sync). Hidden trees are inert and must not
 * portal overlays or own orientation/fold layout.
 */
export function ToolKeepAlive() {
  const { pathname } = useLocation()
  const tab = tabFromPath(pathname)
  const tunerOn = tab === 'tuner'
  const rhythmOn = tab === 'click' || tab === 'drums'
  const [seenTuner, setSeenTuner] = useState(tunerOn)
  const [seenRhythm, setSeenRhythm] = useState(rhythmOn)

  useLayoutEffect(() => {
    if (tunerOn) setSeenTuner(true)
    if (rhythmOn) setSeenRhythm(true)
    enterTool(tabToTool(tab))
  }, [rhythmOn, tab, tunerOn])

  return (
    <>
      {seenTuner ? (
        <ToolVisibilityProvider visible={tunerOn}>
          <div
            hidden={!tunerOn}
            inert={!tunerOn}
            aria-hidden={!tunerOn}
            data-tool-keep="tuner"
            data-tool-active={tunerOn ? '1' : '0'}
          >
            <TunerPage />
          </div>
        </ToolVisibilityProvider>
      ) : null}
      {seenRhythm ? (
        <ToolVisibilityProvider visible={rhythmOn}>
          <div
            hidden={!rhythmOn}
            inert={!rhythmOn}
            aria-hidden={!rhythmOn}
            data-tool-keep="rhythm"
            data-tool-active={rhythmOn ? '1' : '0'}
          >
            <RhythmPage />
          </div>
        </ToolVisibilityProvider>
      ) : null}
    </>
  )
}
