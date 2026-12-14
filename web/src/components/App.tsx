import { useEffect, type ReactNode } from 'react'
import { closeAgentPanel, isAgentPanelOpen } from '../agentPanel.ts'
import { closePlugin } from '../pluginActions.ts'
import { useAttention } from '../attention.ts'
import { useSennit } from '../store.ts'
import { useAppearance } from '../theme.ts'
import { usePanelMode } from '../useWide.ts'
import { Button } from '../ui/Button.tsx'
import { Logo } from '../ui/Logo.tsx'
import styles from './App.module.css'
import { Composer } from './Composer.tsx'
import { Conversation } from './Conversation.tsx'
import { FeatureScreen } from './feature/FeatureScreen.tsx'
import { HealthStrip } from './HealthStrip.tsx'
import { Inbox } from './Inbox.tsx'
import { NeedsYouTab } from './NeedsYouTab.tsx'
import { PluginView } from './PluginView.tsx'
import { SettingsPage } from './SettingsPage.tsx'
import { StreamList } from './StreamList.tsx'

/** A whole-page message on the plain background, with the logo above the text. */
export function PageMessage({ children, role }: { children: ReactNode; role?: 'alert' }) {
  return (
    <div className={styles.pageMessage} role={role}>
      <Logo size={40} />
      <p>{children}</p>
    </div>
  )
}

/** A message that outlives what it was about, such as a clone left behind by a deleted feature. */
export function NoticeStrip() {
  const notice = useSennit((s) => s.featureNotice)
  if (notice === null) return null
  return (
    <div className={styles.notice} role="alert">
      <p>{notice}</p>
      <Button onClick={() => useSennit.setState({ featureNotice: null })}>Dismiss</Button>
    </div>
  )
}

/** Layout A: streams, one conversation, and the inbox. The regions take no props: each reads the store itself. */
export function App() {
  const connection = useSennit((s) => s.connection)
  const stopped = useSennit((s) => s.stopped)
  const view = useSennit((s) => s.view)
  const selectedFeatureId = useSennit((s) => s.selectedFeatureId)
  const mode = usePanelMode()
  const panelOpen = useSennit(isAgentPanelOpen)
  const openPlugin = useSennit((s) => s.openPlugin)
  const besideKnown = useSennit((s) => s.openPlugin?.besideSessionId != null && s.openPlugin.besideSessionId in s.sessions)
  const panelSet = useSennit((s) => s.agentPanel !== null)
  // A plugin beside its session takes Needs you's place: Needs you hides, still mounted, behind a tab.
  const split = openPlugin !== null && besideKnown && view === 'main' && selectedFeatureId === null
  // The subagent panel has Needs you's place the same way (middle widths only), except in a Split, which has no panel.
  const agentsOpen = panelOpen && mode === 'middle' && view === 'main' && selectedFeatureId === null && !split
  const pluginAlone = openPlugin !== null && !split && view === 'main' && selectedFeatureId === null
  useAttention()
  useAppearance()

  // Resizing out of the middle range closes the panel, so wide and narrow look exactly as they do without it.
  useEffect(() => {
    if (mode !== 'middle' && panelSet) closeAgentPanel()
  }, [mode, panelSet])

  if (stopped) return <PageMessage>Sennit has stopped.</PageMessage>

  if (connection === 'restarted') {
    return <PageMessage role="alert">Sennit restarted: open the new link from the terminal.</PageMessage>
  }

  return (
    <div className={styles.app}>
      {connection === 'lost' && <div className={styles.reconnect}>Reconnecting…</div>}
      <HealthStrip />
      <div className={styles.layout} data-agents-open={agentsOpen || split}>
        <StreamList />
        {view === 'settings' ? (
          <SettingsPage />
        ) : (
          <>
            <div className={styles.middle}>
              <NoticeStrip />
              {selectedFeatureId !== null ? (
                <FeatureScreen />
              ) : split ? (
                <div className={styles.split}>
                  {/* No subagent panel: beside the chat's ~520px it would leave the chat a sliver. Agents show inline. */}
                  <div className={styles.splitChat}>
                    <Conversation>
                      <Composer />
                    </Conversation>
                  </div>
                  <PluginView />
                </div>
              ) : pluginAlone ? (
                <PluginView />
              ) : (
                <Conversation subagentPanel>
                  <Composer />
                </Conversation>
              )}
            </div>
            <Inbox hidden={agentsOpen || split} />
            {agentsOpen && <NeedsYouTab />}
            {split && <NeedsYouTab onOpen={closePlugin} />}
          </>
        )}
      </div>
    </div>
  )
}
