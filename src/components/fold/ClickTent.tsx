import { ClickPendulum } from '@/components/fold/ClickPendulum'
import { FoldShell } from '@/components/fold/FoldShell'
import { FoldTempoColumn } from '@/components/fold/FoldTempoColumn'
import { ClickBeatCircles } from '@/components/rhythm/ClickBeatCircles'
import { type PlayheadStore, type TransportClock } from '@/hooks/useRhythmEngine'
import { meterLabel, type RhythmBar } from '@/lib/rhythm'

export function ClickTent({
  bpm,
  liveBpm,
  playing,
  bar,
  barIndex,
  playheadStore,
  getClock,
  onTogglePlay,
  onBpm,
  onTap,
  onCycleAccent,
}: {
  bpm: number
  liveBpm: number
  playing: boolean
  bar: RhythmBar
  barIndex: number
  playheadStore: PlayheadStore
  getClock: () => TransportClock
  onTogglePlay: () => void
  onBpm: (next: number, tick?: boolean) => void
  onTap: () => void
  onCycleAccent: (beat: number) => void
}) {
  const shownBpm = Math.round(liveBpm || bpm)

  return (
    <FoldShell layout="tent">
      <div
        data-fold-tent
        className="relative flex h-full min-h-0 w-full flex-col"
        style={{
          paddingTop: 'max(0.75rem, calc(var(--fold-safe-top) + 0.5rem))',
          paddingLeft: 'max(0.75rem, var(--fold-safe-left))',
          paddingRight: 'max(6.25rem, calc(var(--fold-status-right) + 0.75rem))',
          paddingBottom: 'max(0.75rem, var(--fold-safe-bottom))',
        }}
      >
        <div className="flex shrink-0 items-start">
          <div className="min-w-0 flex-1 px-2 text-center">
            <p
              data-fold-tent-bpm-label
              className="text-[0.62rem] font-semibold uppercase tracking-[0.18em] text-[#C084FC]"
            >
              BPM
            </p>
            <p
              data-fold-tent-bpm
              className="text-[clamp(1.6rem,7dvh,3rem)] font-extrabold leading-none tabular-nums text-white"
            >
              {shownBpm}
            </p>
            <p
              data-fold-tent-caption
              className="mt-1.5 text-[0.72rem] leading-4 text-slate-500"
            >
              {playing
                ? `${meterLabel(bar.beats, bar.beatUnit)} · tap pendulum to stop`
                : `${meterLabel(bar.beats, bar.beatUnit)} · tap a number to accent`}
            </p>
          </div>
        </div>

        <ClickPendulum
          playing={playing}
          bar={bar}
          bpm={liveBpm || bpm}
          playheadStore={playheadStore}
          getClock={getClock}
          onTogglePlay={onTogglePlay}
          className="mt-2 min-h-0 flex-1"
        />

        <div data-fold-tent-accents className="mx-auto w-full shrink-0 pt-2">
          <ClickBeatCircles
            bar={bar}
            barIndex={barIndex}
            playing={playing}
            playheadStore={playheadStore}
            onCycleAccent={onCycleAccent}
          />
        </div>

        <div
          data-fold-tent-wheel
          className="absolute top-1/2 z-30 -translate-y-1/2"
          style={{ right: 'max(0.35rem, var(--fold-safe-right))' }}
        >
          <FoldTempoColumn
            bpm={bpm}
            liveBpm={liveBpm}
            onBpm={onBpm}
            onTap={onTap}
            className="w-[8.5rem] gap-2 pt-0 sm:gap-2 sm:pt-0"
          />
        </div>
      </div>
    </FoldShell>
  )
}
