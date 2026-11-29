import { formatAudioLogText } from '@/lib/audio-log-report'
import { noteAudioEvent } from '@/lib/audio-log'
import { shareNativeText } from '@/native/ios-audio-session'

const listeners = new Set<(open: boolean) => void>()
let open = false

export function isAudioLogOpen(): boolean {
  return open
}

export function setAudioLogOpen(next: boolean): void {
  if (open === next) return
  open = next
  if (next) noteAudioEvent('ui audio-log open')
  for (const listener of listeners) listener(open)
}

export function openAudioLog(): void {
  setAudioLogOpen(true)
}

export function closeAudioLog(): void {
  setAudioLogOpen(false)
}

export function subscribeAudioLogOpen(listener: (open: boolean) => void): () => void {
  listeners.add(listener)
  listener(open)
  return () => {
    listeners.delete(listener)
  }
}

export async function copyAudioLogText(): Promise<boolean> {
  const text = formatAudioLogText()
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      noteAudioEvent('ui audio-log copied')
      return true
    }
  } catch {
    /* fallback below */
  }
  if (typeof document === 'undefined') return false
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.cssText = 'position:fixed;left:-9999px;top:0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    if (ok) noteAudioEvent('ui audio-log copied')
    return ok
  } catch {
    return false
  }
}

export async function shareAudioLogText(): Promise<boolean> {
  const text = formatAudioLogText()
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      await navigator.share({ title: 'Omnician audio log', text })
      noteAudioEvent('ui audio-log shared')
      return true
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') return false
  }
  const native = await shareNativeText(text)
  if (native) {
    noteAudioEvent('ui audio-log shared-native')
    return true
  }
  return copyAudioLogText()
}
