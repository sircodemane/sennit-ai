import type { ReactNode } from 'react'
import { useAttention } from '../attention.ts'
import { useSennit } from '../store.ts'
import { useAppearance } from '../theme.ts'
import { Button } from '../ui/Button.tsx'
import { Logo } from '../ui/Logo.tsx'
import styles from './App.module.css'
import { Composer } from './Composer.tsx'
import { Conversation } from './Conversation.tsx'
import { FeatureScreen } from './feature/FeatureScreen.tsx'
import { HealthStrip } from './HealthStrip.tsx'
import { Inbox } from './Inbox.tsx'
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
  useAttention()
  useAppearance()

  if (stopped) return <PageMessage>Sennit has stopped.</PageMessage>

  if (connection === 'restarted') {
    return <PageMessage role="alert">Sennit restarted: open the new link from the terminal.</PageMessage>
  }

  return (
    <div className={styles.app}>
      {connection === 'lost' && <div className={styles.reconnect}>Reconnecting…</div>}
      <HealthStrip />
      <div className={styles.layout}>
        <StreamList />
        {view === 'settings' ? (
          <SettingsPage />
        ) : (
          <>
            <div className={styles.middle}>
              <NoticeStrip />
              {selectedFeatureId !== null ? (
                <FeatureScreen />
              ) : (
                <Conversation subagentPanel>
                  <Composer />
                </Conversation>
              )}
            </div>
            <Inbox />
          </>
        )}
      </div>
    </div>
  )
}
