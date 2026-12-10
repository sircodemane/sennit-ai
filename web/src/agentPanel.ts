import { useSennit } from './store.ts'
import type { State } from './store.ts'

/**
 * The subagent panel at middle window widths, where it takes Needs you's place (see usePanelMode). It is open for the
 * session it was opened in only, so switching session hides it without every selector having to know about it.
 */

/** The element that opened the panel, for focus to return to. Kept here, not in the store: it is not state to render. */
let panelOpener: Element | null = null

/** Whether the panel is open for the session on screen. */
export const isAgentPanelOpen = (s: State): boolean => s.agentPanel !== null && s.agentPanel.sessionId === s.selectedSessionId

/** Opens the panel for `sessionId`. Focus stays where it is; `opener` is where it returns on a close with restoreFocus. */
export function openAgentPanel(sessionId: string, opener: Element | null): void {
  panelOpener = opener
  useSennit.setState({ agentPanel: { sessionId } })
}

/**
 * Closes the panel. With restoreFocus (× and Esc), focus goes back to the opener if it is still on the page, else to
 * the message box.
 */
export function closeAgentPanel(opts?: { restoreFocus?: boolean }): void {
  const back = panelOpener
  panelOpener = null
  useSennit.setState({ agentPanel: null })
  if (!opts?.restoreFocus) return
  if (back instanceof HTMLElement && back.isConnected) back.focus()
  else document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]')?.focus()
}

/** Closes the panel when the session, Settings or a feature screen is switched to. Mount once (useAttention). */
export function watchAgentPanel(): () => void {
  return useSennit.subscribe((s, prev) => {
    if (s.agentPanel === null) return
    if (s.selectedSessionId !== prev.selectedSessionId || s.view !== prev.view || s.selectedFeatureId !== prev.selectedFeatureId) {
      closeAgentPanel()
    }
  })
}
