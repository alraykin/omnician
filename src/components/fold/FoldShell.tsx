import { useEffect, type CSSProperties, type ReactNode } from 'react'

import { ToolBodyPortal, useToolVisible } from '@/lib/tool-visibility'
import { cn } from '@/lib/utils'
import type { FoldLayout } from '@/lib/fold-mode'

let foldShellLocks = 0

function acquireFoldOverlay(layout: string): void {
  const html = document.documentElement
  foldShellLocks += 1
  html.classList.add('fold-overlay')
  html.dataset.foldOverlay = layout
}

function releaseFoldOverlay(): void {
  const html = document.documentElement
  foldShellLocks = Math.max(0, foldShellLocks - 1)
  if (foldShellLocks > 0) return
  html.classList.remove('fold-overlay')
  delete html.dataset.foldOverlay
}

export function FoldShell({
  layout,
  children,
}: {
  layout: Exclude<FoldLayout, 'off'>
  children: ReactNode
}) {
  const visible = useToolVisible()

  useEffect(() => {
    if (!visible) return
    acquireFoldOverlay(layout)
    return () => releaseFoldOverlay()
  }, [layout, visible])

  if (!visible) return null

  return (
    <ToolBodyPortal>
      <div
        data-fold-shell
        data-fold-layout={layout}
        className="fixed inset-0 z-[82] h-[100dvh] w-[100dvw] max-h-[100dvh] max-w-[100dvw] overflow-hidden bg-[#0B0F1A] text-white"
      >
        {children}
      </div>
    </ToolBodyPortal>
  )
}

export function FoldHalf({
  side,
  children,
  className,
  style,
  scroll = false,
}: {
  side: 'top' | 'bottom' | 'left' | 'right'
  children: ReactNode
  className?: string
  style?: CSSProperties
  scroll?: boolean
}) {
  const box =
    side === 'top'
      ? 'absolute inset-x-0 top-0 bottom-[calc(50%+16px)]'
      : side === 'bottom'
        ? 'absolute inset-x-0 top-[calc(50%+16px)] bottom-0'
        : side === 'left'
          ? 'absolute inset-y-0 left-0 right-[calc(100%-var(--fold-hinge-x,50%)+16px)]'
          : 'absolute inset-y-0 left-[calc(var(--fold-hinge-x,50%)+16px)] right-0'
  return (
    <div
      data-fold-half={side}
      data-fold-scroll={scroll ? '1' : undefined}
      className={cn(box, scroll ? 'overflow-x-hidden overflow-y-auto overscroll-contain' : 'overflow-hidden', className)}
      style={style}
    >
      {children}
    </div>
  )
}

/** Invisible hinge gutter. Halves already stop 16px short of center; no drawn line. */
export function FoldCrease({ axis }: { axis: 'horizontal' | 'vertical' }) {
  return (
    <div
      data-fold-crease={axis}
      aria-hidden
      className={
        axis === 'horizontal'
          ? 'pointer-events-none absolute inset-x-0 top-1/2 z-20 h-8 -translate-y-1/2 bg-[#0B0F1A]'
          : 'pointer-events-none absolute inset-y-0 left-[var(--fold-hinge-x,50%)] z-20 w-8 -translate-x-1/2 bg-[#0B0F1A]'
      }
    />
  )
}
