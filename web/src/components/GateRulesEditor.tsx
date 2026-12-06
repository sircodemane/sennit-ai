import type { GateAction, GateRule } from '../../../shared/types.ts'

// Mirrors server/gates/shell-tools.ts (SHELL_TOOLS keys plus the `shell` group); the web cannot import from server/.
const SHELL_RULE_TOOLS = ['shell', 'Bash', 'PowerShell', 'Monitor']
const TOOL_SUGGESTIONS = ['shell', 'Bash', 'PowerShell', 'WebFetch', 'Edit', 'Write']
const ACTIONS: GateAction[] = ['allow', 'ask', 'block']

export const isShellRuleTool = (tool: string): boolean => SHELL_RULE_TOOLS.includes(tool)

// Same key as effectiveRules in server/gates/engine.ts: tool plus whitespace-normalized pattern.
const ruleKey = (r: GateRule): string => `${r.tool}\u0000${(r.pattern ?? '').trim().replace(/\s+/g, ' ')}`

let counter = 0
const newId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `rule-${Date.now()}-${counter++}`

/** An editable list of gate rules. `overrides` (the personal rules) marks project rules that replace one of them. */
export function GateRulesEditor({
  label,
  rules,
  onChange,
  overrides,
}: {
  label: string
  rules: GateRule[]
  onChange: (rules: GateRule[]) => void
  overrides?: GateRule[]
}) {
  const overridden = new Set((overrides ?? []).map(ruleKey))
  const update = (id: string, patch: Partial<GateRule>) =>
    onChange(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)))

  const setTool = (rule: GateRule, tool: string) => {
    if (isShellRuleTool(tool)) update(rule.id, { tool })
    else onChange(rules.map((r) => (r.id === rule.id ? { id: r.id, tool, action: r.action } : r)))
  }
  const setPattern = (rule: GateRule, value: string) => {
    if (value === '') onChange(rules.map((r) => (r.id === rule.id ? { id: r.id, tool: r.tool, action: r.action } : r)))
    else update(rule.id, { pattern: value })
  }

  return (
    <section className="gate-rules" aria-label={label}>
      <datalist id="gate-tool-suggestions">
        {TOOL_SUGGESTIONS.map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>
      {rules.length === 0 && <p className="muted">No rules.</p>}
      {rules.map((rule) => (
        <div className="gate-rule" key={rule.id}>
          <input aria-label="Tool" list="gate-tool-suggestions" value={rule.tool} onChange={(e) => setTool(rule, e.target.value)} />
          <input
            aria-label="Pattern"
            value={rule.pattern ?? ''}
            disabled={!isShellRuleTool(rule.tool)}
            placeholder={isShellRuleTool(rule.tool) ? 'e.g. git push' : 'Patterns apply to shell tools'}
            onChange={(e) => setPattern(rule, e.target.value)}
          />
          <select aria-label="Action" value={rule.action} onChange={(e) => update(rule.id, { action: e.target.value as GateAction })}>
            {ACTIONS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => onChange(rules.filter((r) => r.id !== rule.id))}>
            Remove
          </button>
          {overridden.has(ruleKey(rule)) && <span className="gate-override">overrides your personal rule</span>}
        </div>
      ))}
      <button type="button" onClick={() => onChange([...rules, { id: newId(), tool: '', action: 'ask' }])}>
        Add rule
      </button>
    </section>
  )
}
