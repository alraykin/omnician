import { useEffect, useState } from 'react'

import { A4_HZ } from '@/lib/notes'
import { enterTool, markTunerGesture } from '@/lib/audio-lifecycle'
import {
  getTunerSnapshot,
  setTunerA4,
  stopTuner,
  subscribeTuner,
  warmPitchWorklet,
  type TunerDebugInfo,
  type TunerReading,
  type TunerSnapshot,
  type TunerStatus,
} from '@/lib/tuner-session'

export type { TunerDebugInfo, TunerReading, TunerStatus }

export function useTuner(a4Hz = A4_HZ) {
  const [state, setState] = useState<TunerSnapshot>(getTunerSnapshot)

  useEffect(() => {
    setTunerA4(a4Hz)
  }, [a4Hz])

  useEffect(() => subscribeTuner(setState), [])
  useEffect(() => {
    void warmPitchWorklet()
  }, [])

  return {
    status: state.status,
    reading: state.reading,
    needsGesture: state.needsGesture,
    permission: state.permission,
    debug: state.debug,
    start: () => {
      markTunerGesture()
      enterTool('tuner', { force: true })
    },
    stop: stopTuner,
  }
}
