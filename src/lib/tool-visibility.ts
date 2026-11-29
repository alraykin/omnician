import { createContext, createElement, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

const ToolVisibleContext = createContext(true)

/** Keep-alive tools wrap their tree with this. Home/Settings stay visible (default true). */
export function ToolVisibilityProvider({
  visible,
  children,
}: {
  visible: boolean
  children: ReactNode
}) {
  return createElement(ToolVisibleContext.Provider, { value: visible }, children)
}

export function useToolVisible(): boolean {
  return useContext(ToolVisibleContext)
}

/** Portals to document.body only while this tool is the visible one. */
export function ToolBodyPortal({ children }: { children: ReactNode }) {
  const visible = useToolVisible()
  if (!visible || typeof document === 'undefined') return null
  return createPortal(children, document.body)
}
