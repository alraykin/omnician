const MAX_EVENTS = 80

const listeners = new Set<() => void>()

let events: string[] = []

function stamp(): string {
  const d = new Date()
  const pad = (n: number, w = 2) => String(n).padStart(w, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}

function notify(): void {
  for (const listener of listeners) listener()
}

/** Ring buffer of AVAudioSession / AudioContext / mic / Play events for the hidden Audio log. */
export function noteAudioEvent(msg: string): void {
  events.push(`${stamp()} ${msg}`)
  if (events.length > MAX_EVENTS) events = events.slice(-MAX_EVENTS)
  notify()
}

export function audioEventLog(): string[] {
  return events.slice()
}

export function audioEventLine(): string {
  return events.length ? events.join(' · ') : '—'
}

export function subscribeAudioLog(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function resetAudioEventsForTests(): void {
  events = []
}

export function audioLogCapacity(): number {
  return MAX_EVENTS
}
