import { createContext } from 'react'

/** How agent rows behave: open in place (inline), or pick the agent shown in a side panel. */
export type AgentView = { mode: 'inline' } | { mode: 'panel'; selectedId: string | undefined; select(id: string): void }

export const AgentViewContext = createContext<AgentView>({ mode: 'inline' })
