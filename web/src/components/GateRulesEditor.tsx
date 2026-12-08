import { Button } from '../ui/Button.tsx'
import styles from './SettingsPage.module.css'
import { isKnownRuleTool, isShellRuleTool, ruleKey, toolKey } from '../../../shared/tools.ts'
import type { GateAction, GateRule } from '../../../shared/types.ts'

const ACTIONS: GateAction[] = ['allow', 'ask', 'block']

/** Rules as the server wants them: a pattern only on shell tools, and none when empty. */
export function cleanRules(rules: GateRule[]): GateRule[] {
  return rules.map(({ pattern, ...rest }) => (isShellRuleTool(rest.tool) && (pattern ?? '').trim() ? { ...rest, pattern } : rest))
}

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

  return (
    <section className={styles.rules} aria-label={label}>
      {rules.length === 0 && <p className={styles.muted}>No rules.</p>}
      {rules.map((rule) => (
        <div className={styles.rule} key={rule.id}>
          <input aria-label="Tool" list="gate-tool-suggestions" value={rule.tool} onChange={(e) => update(rule.id, { tool: e.target.value })} />
          <input
            aria-label="Pattern"
            value={rule.pattern ?? ''}
            disabled={!isShellRuleTool(rule.tool)}
            placeholder={isShellRuleTool(rule.tool) ? 'e.g. git push' : 'Patterns apply to shell tools'}
            onChange={(e) => update(rule.id, { pattern: e.target.value })}
          />
          <select aria-label="Action" value={rule.action} onChange={(e) => update(rule.id, { action: e.target.value as GateAction })}>
            {ACTIONS.map((a) => (
              <option key={a} value={a}>
                {a}
              </option>
            ))}
          </select>
          <Button onClick={() => onChange(rules.filter((r) => r.id !== rule.id))}>
            Remove
          </Button>
          {isShellRuleTool(rule.tool) && !(rule.pattern ?? '').trim() && (
            <span className={styles.note}>No pattern: applies to every {toolKey(rule.tool) === 'shell' ? 'shell' : rule.tool.trim()} command.</span>
          )}
          {toolKey(rule.tool) === 'files' && (
            <span className={styles.note}>Covers Write, Edit, NotebookEdit and MultiEdit. Shell commands can still write files; add shell rules for those.</span>
          )}
          {rule.tool.trim() !== '' && !isKnownRuleTool(rule.tool) && (
            <span className={styles.warning}>Unknown tool: this rule may never match</span>
          )}
          {overridden.has(ruleKey(rule)) && <span className={styles.note}>overrides your personal rule</span>}
        </div>
      ))}
      <p className={styles.note}>
        Patterns match the words as written: <code>rm -rf</code> does not match <code>rm --recursive --force</code>.
      </p>
      <Button onClick={() => onChange([...rules, { id: newId(), tool: '', action: 'ask' }])}>
        Add rule
      </Button>
    </section>
  )
}
