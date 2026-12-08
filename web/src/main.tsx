import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { connectEvents, initToken } from './api.ts'
import { App } from './components/App.tsx'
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
  root.render(<div className="page-message">Open Sennit from the link printed in the terminal.</div>)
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
