import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { connectEvents, initToken } from './api.ts'
import { App, PageMessage } from './components/App.tsx'
import { DEFAULT_APPEARANCE } from '../../shared/types.ts'
import { applyAppearance, storedAppearance } from './theme.ts'
import { handleServerEvent, setDisconnect, useSennit } from './store.ts'
import './styles/tokens.css'
import './styles/global.css'
import './styles.css'

const root = createRoot(document.getElementById('root')!)
applyAppearance(storedAppearance() ?? DEFAULT_APPEARANCE)
const token = initToken(window.location, window.sessionStorage)

if (token === null) {
  root.render(<PageMessage>Open Sennit from the link printed in the terminal.</PageMessage>)
} else {
  setDisconnect(
    connectEvents(handleServerEvent, (connection) => {
      if (!useSennit.getState().stopped) useSennit.setState({ connection })
    }),
  )
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}
