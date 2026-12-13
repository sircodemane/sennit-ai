import fs from 'node:fs/promises'
import type { SennitTool, ToolHost, ToolResult } from '../claude/connection.ts'
import type { PluginSummary } from '../../shared/plugins.ts'
import { declareAbilities } from './gates.ts'
import { PLUGIN_GUIDE } from './guide.ts'
import type { PluginStore } from './store.ts'
import { fillWork, readWork, workDiffers, workDir } from './work.ts'

const MAX_NAME_CHARS = 60
const MAX_DESCRIPTION_CHARS = 500
const MAX_NOTE_CHARS = 500
const MAX_REF_CHARS = 200

const str = (description: string) => ({ type: 'string', description })

const TOOLS: SennitTool[] = [
  {
    name: 'create_plugin',
    description:
      'Create a new live plugin and its work folder. Returns the folder to edit with your normal tools and a guide to the plugin format. ' +
      'You cannot open the plugin; the person opens it from Sennit.',
    inputSchema: {
      type: 'object',
      properties: { name: str('The plugin name, up to 60 characters.'), description: str('One line about what it does.') },
      required: ['name', 'description'],
      additionalProperties: false,
    },
  },
  {
    name: 'edit_plugin',
    description:
      "Take an existing plugin's work folder to change it. Fills the folder from the current saved version unless it holds unsaved edits " +
      '(pass discard to replace them). Another session may hold the plugin.',
    inputSchema: {
      type: 'object',
      properties: {
        plugin: str('The plugin id or its exact name.'),
        discard: { type: 'boolean', description: 'Replace unsaved edits in the work folder with the current saved version.' },
      },
      required: ['plugin'],
      additionalProperties: false,
    },
  },
  {
    name: 'save_plugin',
    description:
      "Check the plugin's work folder and save it as the next version. Returns every problem found, and keeps the current version, when the folder is not valid.",
    inputSchema: {
      type: 'object',
      properties: { plugin: str('The plugin id or its exact name.'), note: str('One line about what changed.') },
      required: ['plugin', 'note'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_plugins',
    description: 'List the plugins: name, id, description, declared abilities and current version. Read-only.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
]

const fail = (error: string): ToolResult => ({ ok: false, error })
const ok = (text: string): ToolResult => ({ ok: true, text })
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function field(a: Record<string, unknown>, name: string, max: number): string | { error: string } {
  const v = a[name]
  if (typeof v !== 'string' || !v.trim()) return { error: `${name} must be a non-blank string.` }
  if (v.length > max) return { error: `${name} is too long (${v.length} characters; the limit is ${max}).` }
  return v
}

export function pluginTools(deps: { home: string; store: PluginStore; sessionId: string; onChange(): void }): ToolHost {
  const { home, store, sessionId, onChange } = deps

  function find(ref: string): PluginSummary | { error: string } {
    const all = store.list()
    const byId = all.find((p) => p.id === ref)
    if (byId) return byId
    const byName = all.filter((p) => p.name === ref)
    if (byName.length === 1) return byName[0]!
    if (byName.length > 1) return { error: `more than one plugin is named ${ref}; use its id (list_plugins shows them).` }
    return { error: `no plugin with the id or name ${ref}.` }
  }

  const heldElsewhere = (p: PluginSummary): string | undefined =>
    p.work && p.work.holderSessionId !== sessionId ? `held by session ${p.work.holderSessionId}; ask the person to release it` : undefined

  async function create(args: Record<string, unknown>): Promise<ToolResult> {
    const name = field(args, 'name', MAX_NAME_CHARS)
    if (typeof name !== 'string') return fail(name.error)
    const description = field(args, 'description', MAX_DESCRIPTION_CHARS)
    if (typeof description !== 'string') return fail(description.error)
    const p = store.create(name.trim(), description)
    const dir = workDir(home, p.id)
    store.setWork(p.id, { holderSessionId: sessionId, baseVersion: null })
    await fs.mkdir(dir, { recursive: true })
    onChange()
    return ok(`created plugin ${p.name} (id ${p.id})\nwork folder: ${dir}\n\n${PLUGIN_GUIDE}`)
  }

  async function edit(args: Record<string, unknown>): Promise<ToolResult> {
    const ref = field(args, 'plugin', MAX_REF_CHARS)
    if (typeof ref !== 'string') return fail(ref.error)
    if (args.discard !== undefined && typeof args.discard !== 'boolean') return fail('discard must be true or false.')
    const p = find(ref)
    if ('error' in p) return fail(p.error)
    const held = heldElsewhere(p)
    if (held) return fail(held)
    const dir = workDir(home, p.id)
    // A released folder keeps its base, so edits begun before a rollback still count as based on the older version.
    const oldBase = store.workBase(p.id) ?? p.currentVersion
    // Claim the plugin before any await, so two concurrent calls cannot both win.
    store.setWork(p.id, { holderSessionId: sessionId, baseVersion: oldBase })
    let note = ''
    let base = p.currentVersion
    if (p.currentVersion === null) {
      await fs.mkdir(dir, { recursive: true })
    } else {
      const exists = await fs.stat(dir).then(() => true, () => false)
      const hasEdits = exists && oldBase !== null && (await workDiffers(dir, store.files(p.id, oldBase)))
      if (hasEdits && args.discard !== true) {
        base = oldBase // keeping stale edits must not lift a rollback refusal
        note = '\nThe work folder holds unsaved edits, so it was left as it is.'
        if (oldBase !== p.currentVersion) note += ` The plugin was rolled back or changed since those edits began (they are based on version ${oldBase}; the current version is ${p.currentVersion}); call edit_plugin with discard: true to start from the current version.`
        else note += ' Call edit_plugin with discard: true to replace them with the saved version.'
      } else await fillWork(dir, store.files(p.id, p.currentVersion))
    }
    store.setWork(p.id, { holderSessionId: sessionId, baseVersion: base })
    onChange()
    return ok(`work folder for ${p.name} (id ${p.id}): ${dir}${note}\n\n${PLUGIN_GUIDE}`)
  }

  async function save(args: Record<string, unknown>): Promise<ToolResult> {
    const ref = field(args, 'plugin', MAX_REF_CHARS)
    if (typeof ref !== 'string') return fail(ref.error)
    const note = field(args, 'note', MAX_NOTE_CHARS)
    if (typeof note !== 'string') return fail(note.error)
    const p = find(ref)
    if ('error' in p) return fail(p.error)
    if (!p.work || p.work.holderSessionId !== sessionId) {
      return fail(p.work ? heldElsewhere(p)! : 'this session does not hold the plugin; call edit_plugin first')
    }
    if (p.work.baseVersion !== p.currentVersion) return fail('the plugin was rolled back or changed since you started; call edit_plugin with discard')
    const read = await readWork(workDir(home, p.id))
    if (!read.ok) return fail(`the work folder is not valid:\n${read.problems.map((x) => `- ${x}`).join('\n')}`)
    // Declaring first is what gives a first save its default gate settings.
    declareAbilities(store, p.id, read.manifest.abilities)
    // New means not in the version this one follows: a live reload may already have stored their settings.
    const previous = p.currentVersion === null ? null : store.manifestOf(p.id, p.currentVersion).abilities
    const added = previous === null ? [] : read.manifest.abilities.filter((a) => !previous.includes(a))
    const version = store.saveVersion(p.id, read.manifest, read.files, note)
    store.setWork(p.id, { holderSessionId: sessionId, baseVersion: version })
    if (added.length > 0) store.markAbilitiesChanged(p.id, true)
    onChange()
    return ok(`saved version ${version}${added.length > 0 ? `\nnew abilities the person will see: ${added.join(', ')}` : ''}`)
  }

  function list(): ToolResult {
    const all = store.list()
    if (all.length === 0) return ok('No plugins yet.')
    return ok(
      all
        .map((p) => `${p.name} (id ${p.id}): ${p.description || 'no description'}; abilities: ${p.abilities.join(', ') || 'none'}; ${p.currentVersion === null ? 'not saved yet' : `version ${p.currentVersion}`}`)
        .join('\n'),
    )
  }

  return {
    tools: () => TOOLS,
    async call(name, args) {
      if (!TOOLS.some((t) => t.name === name)) return fail(`Sennit has no tool named ${name}.`)
      if (!isObj(args)) return fail(`${name} needs an object of arguments.`)
      switch (name) {
        case 'create_plugin': return create(args)
        case 'edit_plugin': return edit(args)
        case 'save_plugin': return save(args)
        default: return list()
      }
    },
  }
}
