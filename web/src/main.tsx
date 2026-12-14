import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { connectEvents, initToken, post } from './api.ts'
import { startAnnouncing } from './plugins/announce.ts'
import { App, PageMessage } from './components/App.tsx'
import { DEFAULT_APPEARANCE } from '../../shared/types.ts'
import { applyAppearance, storedAppearance } from './theme.ts'
import { handleServerEvent, setDisconnect, useSennit } from './store.ts'
import './styles/tokens.css'
import './styles/global.css'

const root = createRoot(document.getElementById('root')!)
applyAppearance(storedAppearance() ?? DEFAULT_APPEARANCE)
const token = initToken(window.location, window.sessionStorage)

if (token === null) {
  root.render(<PageMessage>Open Sennit from the link printed in the terminal.</PageMessage>)
} else {
  const announcing = startAnnouncing({ post, current: () => useSennit.getState().openPlugin, subscribe: (listener) => useSennit.subscribe(listener) })
  setDisconnect(
    connectEvents(handleServerEvent, (connection) => {
      if (!useSennit.getState().stopped) useSennit.setState({ connection })
      if (connection === 'open') announcing.connected()
    }),
  )
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}
