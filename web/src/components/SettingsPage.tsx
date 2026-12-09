import { useEffect, useState } from 'react'
import type { AccountInfo, GateRule, Settings } from '../../../shared/types.ts'
import { ApiError, errorMessage, post } from '../api.ts'
import { requestDesktopPermission } from '../attention.ts'
import { displayPath } from '../format.ts'
import { useSennit } from '../store.ts'
import { Button } from '../ui/Button.tsx'
import { AppearancePicker } from './AppearancePicker.tsx'
import styles from './SettingsPage.module.css'
import { cleanRules, GateRulesEditor } from './GateRulesEditor.tsx'
import { useHealthCheck } from './HealthStrip.tsx'
import { WorkflowSettingsEditor } from './WorkflowSettings.tsx'

const TOOL_SUGGESTIONS = ['files', 'shell', 'Bash', 'PowerShell', 'WebFetch', 'Edit', 'Write']

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)

/** The signed-in account as one line: email, organization, plan. Claude sends it only once a session has started. */
function accountLine(account: AccountInfo | null): string {
  const parts = [account?.email, account?.organization, account?.subscriptionType && `${account.subscriptionType} plan`].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : 'Not known yet. It shows once a session has started.'
}

/** The draft as posted: parked patterns on non-shell tools and empty patterns are dropped. */
function toPayload(s: Settings): Settings {
  const projects = Object.fromEntries(Object.entries(s.gates.projects).map(([id, rules]) => [id, cleanRules(rules)]))
  return { ...s, gates: { personal: cleanRules(s.gates.personal), projects } }
}

/** Replaces the main regions while `view === 'settings'`. Edits a local draft; Save posts the whole object. */
export function SettingsPage() {
  const settings = useSennit((s) => s.settings)
  const projects = useSennit((s) => s.projects)
  const health = useSennit((s) => s.health)
  const homeDir = useSennit((s) => s.homeDir)
  const [draft, setDraft] = useState<Settings | null>(settings)
  const [base, setBase] = useState<Settings | null>(settings)
  const [elsewhere, setElsewhere] = useState(false)
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [projectId, setProjectId] = useState('')
  const [confirmLeave, setConfirmLeave] = useState(false)
  const [notifyBlocked, setNotifyBlocked] = useState(false)
  const { busy, failed, check } = useHealthCheck()

  const dirty = draft !== null && base !== null && !same(draft, base)

  // Follow the store: adopt a change when there is nothing unsaved, otherwise flag it and keep the draft.
  // A change to the appearance alone is the picker's own (it saves at once): take it into the draft and base, quietly.
  useEffect(() => {
    if (!settings || same(settings, base)) return
    if (base && same({ ...settings, appearance: null }, { ...base, appearance: null })) {
      setDraft((d) => (d ? { ...d, appearance: settings.appearance } : d))
      setBase(settings)
      return
    }
    if (!dirty || same(settings, draft)) {
      setDraft(settings)
      setBase(settings)
      setElsewhere(false)
    } else {
      setElsewhere(true)
    }
  }, [settings]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!draft) return null
  // Banners belong to unsaved changes: drop them once the draft is clean again.
  const showConfirm = confirmLeave && dirty
  const showElsewhere = elsewhere && dirty

  const edit = (next: Settings) => {
    setDraft(next)
    setSaved(false)
  }

  const save = async () => {
    setSaving(true)
    setSaveError(null)
    try {
      // The draft's appearance may be stale: the picker saves on its own, and the store has the latest choice.
      const appearance = useSennit.getState().settings?.appearance ?? draft.appearance
      const result = await post<Settings>('/api/settings', { ...toPayload(draft), appearance })
      setDraft(result)
      setBase(result)
      setElsewhere(false)
      setSaved(true)
    } catch (err) {
      setSaveError(err instanceof ApiError || err instanceof Error ? errorMessage(err) : String(err))
    } finally {
      setSaving(false)
    }
  }

  const discard = () => {
    if (!settings) return
    setDraft(settings)
    setBase(settings)
    setElsewhere(false)
    setSaveError(null)
    setSaved(false)
  }

  const back = () => {
    if (dirty) setConfirmLeave(true)
    else useSennit.setState({ view: 'main' })
  }

  const toggleNotifications = async (on: boolean) => {
    setNotifyBlocked(false)
    if (on) {
      const permission = await requestDesktopPermission()
      if (permission !== 'granted') {
        setNotifyBlocked(true)
        return
      }
    }
    setDraft((d) => (d ? { ...d, notifications: { ...d.notifications, desktop: on } } : d))
    setSaved(false)
  }

  const project = projects.find((p) => p.id === projectId)
  const projectRules: GateRule[] = (project && draft.gates.projects[project.id]) || []
  const setProjectRules = (rules: GateRule[]) => {
    if (!project) return
    edit({ ...draft, gates: { ...draft.gates, projects: { ...draft.gates.projects, [project.id]: rules } } })
  }

  const noNotification = typeof Notification === 'undefined'

  return (
    <main className={styles.page} aria-label="Settings">
      <div className={styles.column}>
      <header className={styles.header}>
        <Button onClick={back}>Back</Button>
        <h1>Settings</h1>
      </header>
      {showConfirm && (
        <div className={styles.banner} role="alert">
          <span>Discard unsaved changes?</span>
          <Button onClick={() => useSennit.setState({ view: 'main' })}>Yes</Button>
          <Button onClick={() => setConfirmLeave(false)}>No</Button>
        </div>
      )}
      {showElsewhere && (
        <div className={styles.banner}>
          <span>Settings changed elsewhere</span>
          <Button onClick={discard}>Discard my changes</Button>
        </div>
      )}

      <section className={styles.section} aria-labelledby="settings-appearance">
        <h2 id="settings-appearance">Appearance</h2>
        <AppearancePicker />
      </section>

      <datalist id="gate-tool-suggestions">
        {TOOL_SUGGESTIONS.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
      <section className={styles.section}>
      <h2>Tool gates</h2>
      <p className={styles.muted}>
        Gates see the commands Claude runs directly. A script file Claude writes and then runs is opaque to gates; use Claude Code&apos;s sandbox and deny rules for that.
      </p>
      <p className={styles.muted}>
        When several rules match a command, the strictest wins (block, then ask, then allow). A narrower allow rule does not make an exception. A project rule replaces your gate only when its tool and pattern are the same.
      </p>
      <GateRulesEditor
        label="Your tool gates"
        rules={draft.gates.personal}
        onChange={(personal) => edit({ ...draft, gates: { ...draft.gates, personal } })}
      />
      <h3>Per-project overrides</h3>
      <label className={styles.field}>
        Project
        <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
          <option value="">Choose a project</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({displayPath(p.path, homeDir)})
            </option>
          ))}
        </select>
      </label>
      {project && (
        <GateRulesEditor
          label={`Rules for ${project.name} (${displayPath(project.path, homeDir)})`}
          rules={projectRules}
          onChange={setProjectRules}
          overrides={draft.gates.personal}
        />
      )}
      </section>

      <section className={styles.section}>
      <h2>Features</h2>
      <WorkflowSettingsEditor value={draft.workflow} projects={projects} onChange={(workflow) => edit({ ...draft, workflow })} />
      </section>

      <section className={styles.section}>
      <h2>Notifications</h2>
      <label className={`${styles.field} ${styles.check}`}>
        <input
          type="checkbox"
          checked={draft.notifications.desktop}
          disabled={noNotification}
          onChange={(e) => void toggleNotifications(e.target.checked)}
        />
        Desktop notifications
      </label>
      {noNotification && <p className={styles.muted}>This browser does not support desktop notifications.</p>}
      {notifyBlocked && <p role="status">Your browser blocked notifications for this page.</p>}
      </section>

      <section className={styles.section}>
      <h2>Sessions</h2>
      <label className={styles.field}>
        Sleep idle sessions after N minutes
        <input
          type="number"
          min={1}
          step={1}
          value={draft.sleepAfterMinutes || ''}
          onChange={(e) => edit({ ...draft, sleepAfterMinutes: Math.max(0, Math.floor(Number(e.target.value))) })}
        />
      </label>
      <label className={`${styles.field} ${styles.check}`}>
        <input
          type="checkbox"
          checked={draft.launch.thinkingSummaries}
          onChange={(e) => edit({ ...draft, launch: { ...draft.launch, thinkingSummaries: e.target.checked } })}
        />
        Show Claude's thinking summaries
      </label>
      <p className={styles.muted}>Applies to sessions started or woken after the change.</p>
      <label className={`${styles.field} ${styles.check}`}>
        <input
          type="checkbox"
          checked={draft.launch.promptSuggestions}
          onChange={(e) => edit({ ...draft, launch: { ...draft.launch, promptSuggestions: e.target.checked } })}
        />
        Suggest my next message
      </label>
      <p className={styles.muted}>
        After a turn, Claude guesses what you'll send next; → in the empty message box takes it. Each suggestion
        is an extra small request on your account. Applies to sessions started or woken after the change.
      </p>
      </section>

      <section className={styles.section}>
      <h2>Claude Code</h2>
      <label className={styles.field}>
        Path to claude
        <input
          value={draft.claudePath ?? ''}
          placeholder="Find claude on PATH"
          onChange={(e) => edit({ ...draft, claudePath: e.target.value === '' ? null : e.target.value })}
        />
      </label>
      <div className={styles.health}>
        {health && <span>{health.claude.message}</span>}
        {failed && <span> The check failed; try again.</span>}
        <Button onClick={() => void check()} disabled={busy}>
          Check again
        </Button>
      </div>
      {health && (
        <dl className={styles.facts}>
          {health.claude.path && (
            <>
              <dt>Runs</dt>
              <dd className={styles.mono}>{health.claude.path}</dd>
            </>
          )}
          {health.claude.script && (
            <>
              <dt>Script</dt>
              <dd className={styles.mono}>{health.claude.script}</dd>
            </>
          )}
          <dt>Account</dt>
          <dd>{accountLine(health.account)}</dd>
        </dl>
      )}
      </section>

      <div className={styles.actions}>
        <Button variant="primary" onClick={() => void save()} disabled={saving}>
          Save
        </Button>
        {saved && !dirty && <span role="status">Saved</span>}
        {saveError && (
          <span role="alert" className={styles.error}>
            {saveError}
          </span>
        )}
      </div>
      </div>
    </main>
  )
}
