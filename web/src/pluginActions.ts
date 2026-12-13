import type { PluginSummary } from '../../shared/plugins.ts'
import type { NewSessionRequest, PermissionMode, SessionSummary } from '../../shared/types.ts'
import { post } from './api.ts'
import { showSession } from './sessionActions.ts'
import { useSennit } from './store.ts'

/** The project new things go in: the selected session's, else the first project's. */
export function currentProjectId(): string | undefined {
  const { sessions, selectedSessionId, projects } = useSennit.getState()
  return (selectedSessionId !== null ? sessions[selectedSessionId]?.projectId : undefined) ?? projects[0]?.id
}

/** Show a plugin in the middle, with no session, in the current project. */
export function openPluginOnItsOwn(pluginId: string): void {
  const projectId = currentProjectId()
  if (projectId === undefined) return
  useSennit.setState({
    openPlugin: { pluginId, projectId, besideSessionId: null },
    selectedSessionId: null,
    selectedFeatureId: null,
    view: 'main',
  })
}

/** Show a plugin beside a session's chat; the session stays selected. */
export function openPluginBeside(pluginId: string, sessionId: string): void {
  const projectId = useSennit.getState().sessions[sessionId]?.projectId
  if (projectId === undefined) return
  useSennit.setState({
    openPlugin: { pluginId, projectId, besideSessionId: sessionId },
    selectedSessionId: sessionId,
    selectedFeatureId: null,
    view: 'main',
  })
  showSession(sessionId)
}

export function closePlugin(): void {
  useSennit.setState({ openPlugin: null })
}

/** A new session in the project, with its defaults, started on `prompt`; known to the store before it is returned. */
async function startSession(projectId: string, prompt: string): Promise<SessionSummary> {
  const { projects, settings } = useSennit.getState()
  const project = projects.find((p) => p.id === projectId)
  if (project === undefined) throw new Error('That project is gone.')
  const defaults = settings?.defaults[projectId]
  const mode: PermissionMode = defaults && (defaults.permissionMode as string) !== 'bypassPermissions' ? defaults.permissionMode : 'default'
  const request: NewSessionRequest = {
    projectId, cwd: project.path, model: defaults?.model ?? 'default', permissionMode: mode,
    ...(defaults?.effort ? { effort: defaults.effort } : {}),
    prompt,
  }
  const created = await post<SessionSummary>('/api/sessions', request)
  // The server broadcasts the session too; make sure it is known before it is selected.
  useSennit.setState((s) => (created.id in s.sessions ? {} : { sessions: { ...s.sessions, [created.id]: created } }))
  return created
}

/** Create a plugin, then a session in `projectId` that builds it, and show the plugin beside that session. */
export async function newPlugin(name: string, projectId: string): Promise<void> {
  const plugin = await post<PluginSummary>('/api/plugins', { name, description: '' })
  const session = await startSession(
    projectId,
    `Build a live plugin called "${name}" (id ${plugin.id}). Call edit_plugin with that id first, then ask me what it should do.`,
  )
  openPluginBeside(plugin.id, session.id)
}

/**
 * Show the plugin beside a session that changes it: the session holding its work folder if there is one (another
 * session's edit_plugin would be refused), else a new session.
 */
export async function editWithAgent(pluginId: string): Promise<void> {
  const { plugins, openPlugin, sessions } = useSennit.getState()
  const plugin = plugins[pluginId]
  const holder = plugin?.work?.holderSessionId
  if (holder !== undefined && holder in sessions) {
    openPluginBeside(pluginId, holder)
    return
  }
  const projectId = openPlugin?.projectId ?? currentProjectId()
  if (plugin === undefined || projectId === undefined) return
  const session = await startSession(
    projectId,
    `Change the live plugin "${plugin.name}" (id ${pluginId}). Call edit_plugin first, then ask me what to change.`,
  )
  openPluginBeside(pluginId, session.id)
}
