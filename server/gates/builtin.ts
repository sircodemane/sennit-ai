import type { GateRule } from '../../shared/types.ts'
import type { WorkflowRole } from '../../shared/workflow.ts'
import { effectiveRules } from './engine.ts'

export type { WorkflowRole }
export const READ_ONLY_ROLES: ReadonlySet<WorkflowRole> = new Set(['requirements', 'planning', 'reviewer', 'assessor'])

const SKILL_RULE: GateRule = {
  id: 'builtin:skill', tool: 'Skill', action: 'block',
  reason: 'Sennit workflow sessions do not use skills. Follow your Sennit brief and use the mcp__sennit__ tools it names.',
}
const FILES_RULE: GateRule = {
  id: 'builtin:files', tool: 'files', action: 'block',
  reason: 'This Sennit role does not change files. Report what should change instead.',
}

/** Rules Sennit applies to a workflow role. Never stored in settings. */
export function builtinRules(role: WorkflowRole | undefined): GateRule[] {
  if (!role) return []
  return READ_ONLY_ROLES.has(role) ? [{ ...SKILL_RULE }, { ...FILES_RULE }] : [{ ...SKILL_RULE }]
}

/** The built-ins first, then the person's rules: on a tie the first match wins, so a built-in's reason is the one Claude sees. */
export function rulesFor(personal: GateRule[], project: GateRule[], role: WorkflowRole | undefined): GateRule[] {
  return [...builtinRules(role), ...effectiveRules(personal, project)]
}
