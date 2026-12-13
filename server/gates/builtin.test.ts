import { describe, it, expect } from 'vitest'
import type { GateRule } from '../../shared/types.ts'
import { evaluateGate } from './engine.ts'
import { builtinRules, rulesFor } from './builtin.ts'

const call = (toolName: string) => ({ toolName, toolInput: {}, toolUseId: 't' })

describe('built-in workflow gates', () => {
  it('plain sessions get no built-in rules', () => expect(builtinRules(undefined)).toEqual([]))
  it('every role blocks Skill; read-only roles also block files', () => {
    expect(evaluateGate(call('Skill'), rulesFor([], [], 'implementer')).action).toBe('block')
    expect(evaluateGate(call('Edit'), rulesFor([], [], 'implementer')).action).toBe('allow')
    for (const role of ['requirements', 'planning', 'reviewer'] as const) expect(evaluateGate(call('Write'), rulesFor([], [], role)).action).toBe('block')
  })
  it('a personal Skill block still yields the built-in reason', () => {
    const personal: GateRule[] = [{ id: 'mine', tool: 'Skill', action: 'block' }]
    const r = evaluateGate(call('Skill'), rulesFor(personal, [], 'implementer'))
    expect(r.action).toBe('block')
    expect(JSON.stringify(r)).toContain('Follow your Sennit brief')
  })
  it('a project rule cannot replace a built-in rule', () => {
    const project: GateRule[] = [{ id: 'p', tool: 'Skill', action: 'allow' }]
    expect(evaluateGate(call('Skill'), rulesFor([], project, 'planning')).action).toBe('block')
  })
})

describe('plugin tools in a plain session', () => {
  it('the default settings do not gate mcp__sennit__ tools', async () => {
    const { defaultSettings } = await import('../store/settings.ts')
    const rules = rulesFor(defaultSettings().gates.personal, [], undefined)
    for (const name of ['create_plugin', 'edit_plugin', 'save_plugin', 'list_plugins']) {
      expect(evaluateGate(call(`mcp__sennit__${name}`), rules).action).toBe('allow')
    }
  })
})
