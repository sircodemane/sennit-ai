import { useAttention } from '../attention.ts'
import { useSennit } from '../store.ts'
import { useAppearance } from '../theme.ts'
import { Composer } from './Composer.tsx'
import { Conversation } from './Conversation.tsx'
import { HealthStrip } from './HealthStrip.tsx'
import { Inbox } from './Inbox.tsx'
import { SettingsPage } from './SettingsPage.tsx'
import { StreamList } from './StreamList.tsx'

/** Layout A: streams, one conversation, and the inbox. The regions take no props: each reads the store itself. */
export function App() {
  const connection = useSennit((s) => s.connection)
  const stopped = useSennit((s) => s.stopped)
  const view = useSennit((s) => s.view)
  useAttention()
  useAppearance()

  if (stopped) return <div className="page-message">Sennit has stopped.</div>

  if (connection === 'restarted') {
    return (
      <div className="page-message" role="alert">
        Sennit restarted: open the new link from the terminal.
      </div>
    )
  }

  return (
    <div className="app">
      {connection === 'lost' && <div className="reconnect-bar">Reconnecting…</div>}
      <HealthStrip />
      <div className="layout-a">
        <StreamList />
        {view === 'settings' ? (
          <SettingsPage />
        ) : (
          <>
            <Conversation>
              <Composer />
            </Conversation>
            <Inbox />
          </>
        )}
      </div>
    </div>
  )
}
