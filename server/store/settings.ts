import { randomUUID } from 'node:crypto';
import { ACCENTS, DEFAULT_APPEARANCE } from '../../shared/types.ts';
import type { GateAction, GateRule, Settings } from '../../shared/types.ts';
import { isShellRuleTool, SHELL_TOOLS } from '../../shared/tools.ts';
import { DEFAULT_WORKFLOW_GATES } from '../../shared/workflow.ts';
import type { ProjectWorkflowSettings, WorkflowGates, WorkflowSettings } from '../../shared/workflow.ts';
import type { Db } from '../db/db.ts';

const ACTIONS: GateAction[] = ['allow', 'ask', 'block'];
const THEMES: string[] = ['system', 'light', 'dark'];
const PLAN_REVIEW: string[] = ['ask', 'auto'];
const TASK_REVIEW: string[] = ['off', 'agent', 'human', 'agent_then_human'];
const PUSH_BACK: string[] = ['auto', 'ask', 'off'];
const DEPENDENCY_START: string[] = ['auto', 'ask'];
const ABSORB_CHANGES: string[] = ['auto', 'ask'];
const TASK_REQUESTS: string[] = ['auto', 'ask'];
const STARTER_PATTERNS = ['git push', 'git merge', 'git rebase', 'git reset --hard'];

export function defaultSettings(): Settings {
  return {
    gates: {
      personal: STARTER_PATTERNS.map((pattern) => ({
        id: randomUUID(),
        tool: 'shell',
        pattern,
        action: 'ask' as const,
      })),
      projects: {},
    },
    defaults: {},
    notifications: { desktop: false },
    sleepAfterMinutes: 30,
    claudePath: null,
    cache: { models: null, account: null, cliVersion: null },
    appearance: { ...DEFAULT_APPEARANCE },
    launch: { thinkingSummaries: false, promptSuggestions: false },
    workflow: { gates: { ...DEFAULT_WORKFLOW_GATES }, projects: {} },
  };
}

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/** On load (`lenient`) Sennit's reserved rules are dropped and `reason` stripped, so a person's file never blocks start-up; on save they are rejected. */
function validateRules(x: unknown, where: string, lenient: boolean): GateRule[] {
  if (!Array.isArray(x)) throw new Error(`${where} must be a list of gate rules`);
  const kept = lenient
    ? x.filter((r) => !(isObject(r) && typeof r.id === 'string' && r.id.startsWith('builtin:')))
        .map((r) => { if (!isObject(r) || r.reason === undefined) return r; const { reason: _reason, ...rest } = r; return rest; })
    : x;
  return kept.map((r, i) => {
    const at = `${where}[${i}]`;
    if (!isObject(r)) throw new Error(`${at} must be an object`);
    if (typeof r.id !== 'string' || !r.id) throw new Error(`${at} needs an id`);
    if (typeof r.tool !== 'string' || !r.tool.trim()) throw new Error(`${at} needs a tool`);
    if (!ACTIONS.includes(r.action as GateAction)) {
      throw new Error(`${at} has an unknown action: ${String(r.action)}`);
    }
    if (r.id.startsWith('builtin:')) throw new Error(`${at} has an id starting with builtin:, which is reserved for Sennit's own rules`);
    if (r.reason !== undefined && !lenient) throw new Error(`${at} cannot have a reason; only Sennit's own rules carry one`);
    const tool = r.tool.trim();
    if (r.pattern !== undefined) {
      if (typeof r.pattern !== 'string') throw new Error(`${at} pattern must be text`);
      // An empty or whitespace-only pattern means no pattern (the rule applies to every call of the tool).
      if (r.pattern.trim() === '') {
        const { pattern: _empty, ...rest } = r;
        return { ...rest, tool } as GateRule;
      }
      if (!isShellRuleTool(tool)) {
        throw new Error(`${at} has a pattern, but only shell tools (shell, ${Object.keys(SHELL_TOOLS).join(', ')}) can have one`);
      }
    }
    return { ...r, tool } as GateRule;
  });
}

/** Only the known keys survive; a missing part takes the default (or, for a project, stays unset). */
function validateGates(x: unknown, where: string): Partial<WorkflowGates> {
  if (x === undefined) return {};
  if (!isObject(x)) throw new Error(`${where} must be an object`);
  const out: Partial<WorkflowGates> = {};
  if (x.planReview !== undefined) {
    if (!PLAN_REVIEW.includes(x.planReview as string)) throw new Error(`${where}.planReview must be ask or auto`);
    out.planReview = x.planReview as WorkflowGates['planReview'];
  }
  if (x.taskReview !== undefined) {
    if (!TASK_REVIEW.includes(x.taskReview as string)) throw new Error(`${where}.taskReview must be off, agent, human or agent_then_human`);
    out.taskReview = x.taskReview as WorkflowGates['taskReview'];
  }
  if (x.pushBack !== undefined) {
    if (!PUSH_BACK.includes(x.pushBack as string)) throw new Error(`${where}.pushBack must be auto, ask or off`);
    out.pushBack = x.pushBack as WorkflowGates['pushBack'];
  }
  if (x.dependencyStart !== undefined) {
    if (!DEPENDENCY_START.includes(x.dependencyStart as string)) throw new Error(`${where}.dependencyStart must be auto or ask`);
    out.dependencyStart = x.dependencyStart as WorkflowGates['dependencyStart'];
  }
  if (x.absorbChanges !== undefined) {
    if (!ABSORB_CHANGES.includes(x.absorbChanges as string)) throw new Error(`${where}.absorbChanges must be auto or ask`);
    out.absorbChanges = x.absorbChanges as WorkflowGates['absorbChanges'];
  }
  if (x.taskRequests !== undefined) {
    if (!TASK_REQUESTS.includes(x.taskRequests as string)) throw new Error(`${where}.taskRequests must be auto or ask`);
    out.taskRequests = x.taskRequests as WorkflowGates['taskRequests'];
  }
  return out;
}

function validateWorkflow(x: unknown): WorkflowSettings {
  if (x === undefined) return defaultSettings().workflow;
  if (!isObject(x)) throw new Error('workflow must be an object');
  const gates = { ...DEFAULT_WORKFLOW_GATES, ...validateGates(x.gates, 'workflow.gates') };
  if (x.projects !== undefined && !isObject(x.projects)) throw new Error('workflow.projects must be an object');
  const projects: Record<string, ProjectWorkflowSettings> = {};
  for (const [id, given] of Object.entries(x.projects ?? {})) {
    const at = `workflow.projects.${id}`;
    if (!isObject(given)) throw new Error(`${at} must be an object`);
    const p: ProjectWorkflowSettings = {};
    if (given.gates !== undefined) p.gates = validateGates(given.gates, `${at}.gates`);
    if (given.setupCommand !== undefined) {
      if (typeof given.setupCommand !== 'string') throw new Error(`${at}.setupCommand must be text`);
      p.setupCommand = given.setupCommand;
    }
    projects[id] = p;
  }
  return { gates, projects };
}

export function validateSettings(x: unknown, opts: { lenient?: boolean } = {}): Settings {
  const lenient = opts.lenient === true;
  if (!isObject(x)) throw new Error('Settings must be an object');
  const gates = x.gates;
  if (!isObject(gates)) throw new Error('gates must be an object');
  const personal = validateRules(gates.personal, 'gates.personal', lenient);
  if (!isObject(gates.projects)) throw new Error('gates.projects must be an object');
  const projects: Record<string, GateRule[]> = {};
  for (const [id, rules] of Object.entries(gates.projects)) projects[id] = validateRules(rules, `gates.projects.${id}`, lenient);
  if (!isObject(x.defaults)) throw new Error('defaults must be an object');
  if (!isObject(x.notifications) || typeof x.notifications.desktop !== 'boolean') {
    throw new Error('notifications.desktop must be true or false');
  }
  if (typeof x.sleepAfterMinutes !== 'number' || !Number.isFinite(x.sleepAfterMinutes) || x.sleepAfterMinutes <= 0) {
    throw new Error('sleepAfterMinutes must be a positive number');
  }
  if (x.claudePath !== null && typeof x.claudePath !== 'string') {
    throw new Error('claudePath must be text or null');
  }
  if (!isObject(x.cache)) throw new Error('cache must be an object');
  const appearance = { ...DEFAULT_APPEARANCE, ...(isObject(x.appearance) ? x.appearance : {}) };
  if (!THEMES.includes(appearance.theme)) throw new Error('appearance.theme must be system, light or dark');
  if (!(ACCENTS as readonly string[]).includes(appearance.accent)) {
    throw new Error(`appearance.accent must be ${ACCENTS.slice(0, -1).join(', ')} or ${ACCENTS.at(-1)}`);
  }
  // Only the known options: anything else here would reach how Claude is launched.
  const given = isObject(x.launch) ? x.launch : {};
  const launch = { ...defaultSettings().launch };
  for (const key of ['thinkingSummaries', 'promptSuggestions'] as const) {
    if (given[key] === undefined) continue;
    if (typeof given[key] !== 'boolean') throw new Error(`launch.${key} must be true or false`);
    launch[key] = given[key];
  }
  return { ...(x as Settings), appearance, launch, workflow: validateWorkflow(x.workflow), gates: { ...(gates as object), personal, projects } as Settings['gates'] };
}

export function loadSettings(db: Db): Settings {
  const row = db.prepare('SELECT doc FROM settings WHERE id = 1').get() as { doc: string } | undefined;
  return withDefaults(row ? (JSON.parse(row.doc) as Partial<Settings>) : {});
}

/** Fill whatever `raw` leaves out with the defaults, part by part. The importer uses this on an old settings.json. */
export function withDefaults(raw: Partial<Settings>): Settings {
  const d = defaultSettings();
  return {
    ...d,
    ...raw,
    gates: { ...d.gates, ...(raw.gates ?? {}) },
    notifications: { ...d.notifications, ...(raw.notifications ?? {}) },
    cache: { ...d.cache, ...(raw.cache ?? {}) },
    appearance: { ...d.appearance, ...(raw.appearance ?? {}) },
    launch: { ...d.launch, ...(raw.launch ?? {}) },
    workflow: {
      gates: { ...d.workflow.gates, ...(raw.workflow?.gates ?? {}) },
      projects: { ...d.workflow.projects, ...(raw.workflow?.projects ?? {}) },
    },
  };
}

export function saveSettings(db: Db, s: Settings): void {
  db.prepare('INSERT INTO settings (id, doc) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET doc = excluded.doc').run(JSON.stringify(s));
}

/**
 * One queue for every write of the settings row. Each write saves the settings current when it runs (not when it was
 * asked for), so a slow write can never put back what a later change replaced.
 */
export function settingsWriter(db: Db, current: () => Settings): () => Promise<void> {
  let last: Promise<void> = Promise.resolve();
  return () => {
    const write = last.then(() => saveSettings(db, current()));
    last = write.catch(() => {});
    return write;
  };
}
