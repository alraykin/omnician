import { useEffect } from 'react'
import { useLocation } from 'react-router-dom'

import { useDuoOuterDisplay } from '@/hooks/useDuoLayout'
import { useFoldChoice, useFoldLayout } from '@/hooks/useFoldMode'
import { applyFoldGeometry, isFoldChoice, readFoldChoice, saveFoldChoice, subscribeFoldHardware } from '@/lib/fold-mode'
import { subscribeViewport } from '@/lib/phone-viewport'
import { startNativePosture } from '@/native/ios-posture'

/** `?fold=` wins so screenshots and QA can force a pose. Otherwise the layout is automatic. */
export function FoldSync() {
  const location = useLocation()
  const choice = useFoldChoice()
  const layout = useFoldLayout()
  const outer = useDuoOuterDisplay()

  useEffect(() => startNativePosture(), [])

  useEffect(() => {
    const raw = new URLSearchParams(location.search).get('fold')
    if (raw == null || raw === '') {
      if (readFoldChoice() !== 'auto') saveFoldChoice('auto')
      return
    }
    if (isFoldChoice(raw) && readFoldChoice() !== raw) saveFoldChoice(raw)
  }, [location.search])

  useEffect(() => {
    const html = document.documentElement
    html.dataset.foldChoice = choice
    html.dataset.foldLayout = layout
    html.dataset.duoDisplay = outer ? 'outer' : 'other'
    return () => {
      delete html.dataset.foldChoice
      delete html.dataset.foldLayout
      delete html.dataset.duoDisplay
    }
  }, [choice, layout, outer])

  useEffect(() => {
    const sync = () => applyFoldGeometry(window.innerWidth, window.innerHeight)
    sync()
    const a = subscribeFoldHardware(sync)
    const b = subscribeViewport(sync)
    return () => {
      a()
      b()
    }
  }, [layout, outer])

  return null
}
