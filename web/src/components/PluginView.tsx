import { Fragment, useEffect, useState } from 'react'
import { ABILITIES, ABILITY_DEFAULTS, formatArgv } from '../../../shared/plugins.ts'
import type { Ability, PluginVersionInfo } from '../../../shared/plugins.ts'
import type { GateAction } from '../../../shared/types.ts'
import { errorMessage, get, post } from '../api.ts'
import { closePlugin, editWithAgent } from '../pluginActions.ts'
import { useSennit } from '../store.ts'
import { Button } from '../ui/Button.tsx'
import { ErrorLine } from '../ui/ErrorLine.tsx'
import { PluginAskCard } from './PluginAskCard.tsx'
import { PluginFrame } from './PluginFrame.tsx'
import styles from './PluginView.module.css'

const ACTIONS: GateAction[] = ['allow', 'ask', 'block']

/** Sennit's bar, the ask strip and the plugin's frame: the middle on its own, or the right of a Split. */
export function PluginView() {
  const open = useSennit((s) => s.openPlugin)
  const plugin = useSennit((s) => (s.openPlugin === null ? undefined : s.plugins[s.openPlugin.pluginId]))
  const asks = useSennit((s) => s.pluginAsks)
  const projects = useSennit((s) => s.projects)
  const revision = useSennit((s) => (s.openPlugin === null ? 0 : (s.workRevision[s.openPlugin.pluginId] ?? 0)))
  // A session that is gone or still loading counts as no session: the plugin is on its own.
  const besideKnown = useSennit((s) => s.openPlugin?.besideSessionId != null && s.openPlugin.besideSessionId in s.sessions)
  const [menu, setMenu] = useState<'abilities' | 'versions' | null>(null)
  const [versions, setVersions] = useState<PluginVersionInfo[]>([])
  const [reloads, setReloads] = useState(0)
  const [error, setError] = useState<string | null>(null)
  // The abilities the work folder's manifest declares, as the frame last loaded it.
  const [workAbilities, setWorkAbilities] = useState<Ability[]>([])

  const pluginId = open?.pluginId
  const holder = plugin?.work?.holderSessionId ?? null
  const besideHolder = besideKnown && holder !== null && holder === open?.besideSessionId

  useEffect(() => {
    setWorkAbilities([])
  }, [besideHolder, pluginId])

  // A watcher never outlives the view: unwatch on unmount and when the page goes.
  useEffect(() => {
    if (!besideHolder || pluginId === undefined) return
    const stop = () => void post(`/api/plugins/${pluginId}/unwatch`).catch(() => {})
    void post(`/api/plugins/${pluginId}/watch`).catch(() => {})
    window.addEventListener('pagehide', stop)
    return () => {
      window.removeEventListener('pagehide', stop)
      stop()
    }
  }, [besideHolder, pluginId])

  const currentVersion = plugin?.currentVersion ?? null
  useEffect(() => {
    if (menu !== 'versions' || pluginId === undefined) return
    let live = true
    get<PluginVersionInfo[]>(`/api/plugins/${pluginId}/versions`)
      .then((v) => live && setVersions(v))
      .catch((err) => live && setError(errorMessage(err)))
    return () => {
      live = false
    }
  }, [menu, pluginId, currentVersion])

  if (open === null || plugin === undefined) return null

  const run = async (path: string, body?: unknown) => {
    setError(null)
    try {
      await post(`/api/plugins/${plugin.id}/${path}`, body)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  const toggleAbilities = () => {
    const next = menu === 'abilities' ? null : 'abilities'
    setMenu(next)
    if (next !== null && plugin.abilitiesChanged) void run('seen')
  }

  // Beside its holder the plugin runs from the work folder, so a draft's abilities are listed too.
  const listed = ABILITIES.filter((a) => plugin.abilities.includes(a) || (besideHolder && workAbilities.includes(a)))
  // A declared ability with no setting yet starts at its default before the first save, and at ask after it.
  const setting = (a: Ability): GateAction => plugin.gates[a] ?? (plugin.currentVersion === null ? ABILITY_DEFAULTS[a] : 'ask')

  const mine = asks.filter((a) => a.pluginId === plugin.id)
  const onItsOwn = open.besideSessionId === null || !besideKnown
  const nothingSaved = plugin.currentVersion === null && !besideHolder

  return (
    <section className={styles.view} aria-label={`Plugin ${plugin.name}`}>
      <header className={styles.bar}>
        <h2 className={styles.name}>{plugin.name}</h2>
        {onItsOwn && (
          <select
            className={styles.picker}
            aria-label="Project"
            value={open.projectId}
            onChange={(e) => useSennit.setState({ openPlugin: { ...open, projectId: e.target.value } })}
          >
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        <div className={styles.actions}>
          <Button aria-expanded={menu === 'abilities'} onClick={toggleAbilities}>Abilities</Button>
          <Button aria-expanded={menu === 'versions'} onClick={() => setMenu(menu === 'versions' ? null : 'versions')}>Versions</Button>
          <Button onClick={() => void editWithAgent(plugin.id).catch((err) => setError(errorMessage(err)))}>Edit with agent</Button>
          <Button onClick={() => setReloads((n) => n + 1)}>Reload</Button>
          {plugin.work !== null && !besideHolder && <Button onClick={() => void run('release')}>Release</Button>}
          <Button aria-label="Close plugin" title="Close" onClick={closePlugin}>×</Button>
        </div>
      </header>
      {menu === 'abilities' && (
        <div className={styles.menu}>
          {listed.length === 0 && <p className={styles.note}>This plugin asks for no abilities.</p>}
          {listed.map((a: Ability) => (
            <Fragment key={a}>
              <label className={styles.menuRow}>
                <span>{a}</span>
                <select
                  aria-label={a}
                  value={setting(a)}
                  onChange={(e) => void run('gates', { ability: a, action: e.target.value })}
                >
                  {ACTIONS.map((x) => <option key={x} value={x}>{x}</option>)}
                </select>
              </label>
              {a === 'commands' && plugin.commands.length > 0 && (
                <ul className={styles.commands}>
                  {plugin.commands.map((c) => (
                    <li key={c.name} className={styles.command}>
                      <span>{c.name}</span>
                      <code className={styles.argv}>{formatArgv(c.argv)}</code>
                      <span className={styles.approval}>{c.approved ? 'approved' : 'asks before its first run'}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Fragment>
          ))}
        </div>
      )}
      {menu === 'versions' && (
        <div className={styles.menu}>
          {versions.length === 0 && <p className={styles.note}>No versions saved yet.</p>}
          {versions.map((v) => (
            <div key={v.number} className={styles.menuRow}>
              <span>
                {`Version ${v.number}`}
                {v.number === plugin.currentVersion ? ' (current)' : ''}
                {v.note !== '' ? `: ${v.note}` : ''}
              </span>
              {v.number !== plugin.currentVersion && (
                <Button aria-label={`Roll back to ${v.number}`} onClick={() => void run('rollback', { version: v.number })}>Roll back</Button>
              )}
            </div>
          ))}
        </div>
      )}
      {error !== null && <ErrorLine message={error} onDismiss={() => setError(null)} />}
      {mine.length > 0 && (
        <div className={styles.strip}>
          {mine.map((a) => <PluginAskCard key={a.id} ask={a} />)}
        </div>
      )}
      <div className={styles.body}>
        {nothingSaved ? (
          <p className={styles.empty}>Nothing saved yet</p>
        ) : (
          <PluginFrame
            key={reloads}
            pluginId={plugin.id}
            projectId={open.projectId}
            source={besideHolder ? 'work' : 'version'}
            revision={revision}
            onManifest={besideHolder ? setWorkAbilities : undefined}
          />
        )}
      </div>
    </section>
  )
}
