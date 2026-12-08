// The one list of shell tools, and how gate rule tool names compare. Used by the server (gate
// engine, settings validation) and the web (rule editor, timeline).

/** Tools that run shell commands, and which splitter(s) each one's command goes through. */
export const SHELL_TOOLS: Readonly<Record<string, 'bash' | 'powershell' | 'both'>> = {
  Bash: 'bash',
  PowerShell: 'powershell',
  Monitor: 'both',
};

/** The file-editing tools the `files` rule group covers. Shell commands that write files are not in it. */
export const FILE_TOOLS: readonly string[] = ['Write', 'Edit', 'NotebookEdit', 'MultiEdit'];

/** Claude Code's built-in tool names, for the rule editor's "unknown tool" warning. */
export const BUILTIN_TOOLS: readonly string[] = [
  'Agent', 'AskUserQuestion', 'Bash', 'BashOutput', 'CronCreate', 'CronDelete', 'CronList', 'Edit', 'EnterPlanMode',
  'EnterWorktree', 'ExitPlanMode', 'ExitWorktree', 'Glob', 'Grep', 'KillShell', 'ListAgents', 'LS', 'Monitor',
  'MultiEdit', 'NotebookEdit', 'PowerShell', 'PushNotification', 'Read', 'RemoteTrigger', 'ScheduleWakeup',
  'SendMessage', 'Skill', 'SlashCommand', 'Task', 'TaskOutput', 'TaskStop', 'TodoWrite', 'ToolSearch', 'WebFetch',
  'WebSearch', 'Workflow', 'Write',
];

const isMcp = (name: string): boolean => name.toLowerCase().startsWith('mcp__');

/**
 * How a tool name compares: trimmed; MCP tool names (`mcp__…`) exactly as written, every other
 * name (built-ins and the `shell` group) case-insensitively.
 */
export function toolKey(name: string): string {
  const t = name.trim();
  return isMcp(t) ? t : t.toLowerCase();
}

const FILE_KEYS = new Set(FILE_TOOLS.map(toolKey));

/** Is this one of the file-editing tools the `files` group covers. */
export function isFileTool(toolName: string): boolean {
  return FILE_KEYS.has(toolKey(toolName));
}

const SHELL_KIND = new Map(Object.entries(SHELL_TOOLS).map(([name, kind]) => [toolKey(name), kind]));

/** Which splitter(s) a tool's command goes through, or undefined for a tool that runs no shell command. */
export function shellToolKind(toolName: string): 'bash' | 'powershell' | 'both' | undefined {
  return SHELL_KIND.get(toolKey(toolName));
}

/** A gate rule's `tool` that can carry a command pattern: the `shell` group or a shell tool name. */
export function isShellRuleTool(tool: string): boolean {
  return toolKey(tool) === 'shell' || shellToolKind(tool) !== undefined;
}

/**
 * The identity a project rule overrides a personal rule by: the tool as it compares, plus the
 * whitespace-normalized pattern. A pattern on a non-shell tool (parked in the editor) is ignored.
 */
export function ruleKey(r: { tool: string; pattern?: string }): string {
  const pattern = isShellRuleTool(r.tool) ? (r.pattern ?? '').trim().replace(/\s+/g, ' ') : '';
  return `${toolKey(r.tool)}\u0000${pattern}`;
}

const KNOWN = new Set(['shell', 'files', ...BUILTIN_TOOLS.map(toolKey)]);

/** Is this a rule tool name that can match something: a built-in, `shell`, an MCP name, or a prefix of a built-in. */
export function isKnownRuleTool(tool: string): boolean {
  const key = toolKey(tool);
  if (!key) return false;
  if (isMcp(key)) return true;
  if (key.endsWith('*')) {
    const prefix = key.slice(0, -1);
    return [...KNOWN].some((k) => k.startsWith(prefix));
  }
  return KNOWN.has(key);
}

const PATH_TOOLS = ['Read', 'Edit', 'Write'];

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** The one-line argument shown in `Name(summary)`. Untruncated; the view truncates. */
export function actionSummary(name: string, input: unknown): string {
  const o = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  let s: string | undefined;
  if (shellToolKind(name)) s = str(o.command); // shell tools (shared/tools.ts) show their command
  else if (PATH_TOOLS.includes(name)) s = str(o.file_path) ?? str(o.path);
  else if (name === 'Agent') s = str(o.description);
  s ??= Object.values(o).find((v): v is string => typeof v === 'string');
  return (s ?? '').replace(/\s+/g, ' ').trim();
}

/**
 * How the text of a skill Claude loaded begins (2.1.337 sends it as a synthetic user message). The server uses it to
 * tell skill text from command output; the web uses it to tidy older logs, where that text was kept as an info notice.
 */
export const SKILL_TEXT_PREFIX = 'Base directory for this skill:'
