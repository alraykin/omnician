import { useEffect, useState } from 'react'

import {
  closeAudioLog,
  copyAudioLogText,
  isAudioLogOpen,
  shareAudioLogText,
  subscribeAudioLogOpen,
} from '@/lib/audio-log-ui'
import { formatAudioLogText } from '@/lib/audio-log-report'
import { subscribeAudioLog } from '@/lib/audio-log'
import { Button } from '@/components/ui/button'

export function AudioLogOverlay() {
  const [open, setOpen] = useState(() => isAudioLogOpen())
  const [text, setText] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => subscribeAudioLogOpen(setOpen), [])
  useEffect(() => {
    if (!open) return
    const tick = () => setText(formatAudioLogText())
    tick()
    const unsub = subscribeAudioLog(tick)
    const id = window.setInterval(tick, 500)
    return () => {
      unsub()
      window.clearInterval(id)
    }
  }, [open])

  if (!open) return null

  return (
    <div
      data-overlay-host="1"
      data-audio-log="on"
      className="overlay-host fixed inset-0 z-[230] flex items-end justify-center bg-black/55 sm:items-center"
    >
      <aside
        role="dialog"
        aria-labelledby="audio-log-title"
        className="flex max-h-[min(36rem,calc(100dvh-2rem))] w-[min(28rem,calc(100vw-1.5rem))] flex-col overflow-hidden rounded-2xl border border-[#A855F7]/55 bg-[#0B0F1A] px-3 py-3 text-left shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="audio-log-title" className="text-[0.72rem] font-semibold uppercase tracking-[0.16em] text-[#C084FC]">
          Audio log
        </h2>
        <p className="mt-1 text-[0.72rem] leading-5 text-slate-400">
          Hidden diagnostics for this device. Copy or Share the text so we can see the real session, mic, and Play clock.
        </p>
        <pre
          data-audio-log-text
          className="mt-2 min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words rounded-xl bg-black/40 p-2 font-mono text-[0.62rem] leading-4 text-slate-200"
        >
          {text || '…'}
        </pre>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            type="button"
            data-audio-log-copy
            className="flex-1"
            onClick={() => {
              void copyAudioLogText().then((ok) => {
                setCopied(ok)
                window.setTimeout(() => setCopied(false), 1600)
              })
            }}
          >
            {copied ? 'Copied' : 'Copy'}
          </Button>
          <Button type="button" data-audio-log-share className="flex-1" onClick={() => void shareAudioLogText()}>
            Share
          </Button>
          <Button type="button" variant="outline" data-audio-log-close className="flex-1" onClick={() => closeAudioLog()}>
            Close
          </Button>
        </div>
      </aside>
    </div>
  )
}
