// Gate engine: pure decision of allow / ask / block for one tool call. When in doubt it asks;
// a wrong "allow" is the failure to avoid.
import type { GateAction, GateRule, GateVerdict } from '../../shared/types.ts';
import { splitBash } from './split-bash.ts';
import { splitPowerShell } from './split-powershell.ts';
import type { SimpleCommand, SplitResult, Unclear } from './tokenize.ts';

export const SHELL_TOOLS: Record<string, 'bash' | 'powershell' | 'both'> = {
  Bash: 'bash',
  PowerShell: 'powershell',
  Monitor: 'both',
};

const ACTION_RANK: Record<GateAction, number> = { allow: 0, ask: 1, block: 2 };
const UNCLEAR_RANK: Record<Unclear, number> = { no: 0, partial: 1, opaque: 2 };

function normalizePattern(p: string | undefined): string {
  return (p ?? '').trim().replace(/\s+/g, ' ');
}

function isShellTool(toolName: string): boolean {
  return Object.hasOwn(SHELL_TOOLS, toolName);
}

/** Lower-cased program name without directory or a `.exe`/`.cmd`/`.bat` suffix. */
function program(text: string): string {
  const base = text.slice(Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\')) + 1).toLowerCase();
  return base.replace(/\.(exe|cmd|bat)$/, '');
}

function isShortFlag(w: string): boolean {
  return /^-[A-Za-z]+$/.test(w);
}

/** Does this one simple command satisfy the pattern (program, then remaining words in order)? */
export function matchesPattern(cmd: SimpleCommand, pattern: string): boolean {
  const words = normalizePattern(pattern).split(' ').filter(Boolean);
  if (words.length === 0 || cmd.argv.length === 0) return false;
  if (program(cmd.argv[0]) !== program(words[0])) return false;
  const args = cmd.argv.slice(1).map((a) => a.toLowerCase());
  const shortLetters = new Set<string>();
  for (const a of args) if (isShortFlag(a)) for (const ch of a.slice(1)) shortLetters.add(ch);
  let pos = 0;
  for (const raw of words.slice(1)) {
    const w = raw.toLowerCase();
    const at = args.findIndex(
      (a, i) => i >= pos && (a === w || (w.startsWith('-') && a.startsWith(`${w}=`))),
    );
    if (at >= 0) {
      pos = at + 1;
    } else if (!(isShortFlag(w) && [...w.slice(1)].every((ch) => shortLetters.has(ch)))) {
      return false;
    }
  }
  return true;
}

export function effectiveRules(personal: GateRule[], project: GateRule[]): GateRule[] {
  const key = (r: GateRule) => `${r.tool}\u0000${normalizePattern(r.pattern)}`;
  const overridden = new Set(project.map(key));
  return [...personal.filter((r) => !overridden.has(key(r))), ...project];
}

function toolMatches(ruleTool: string, toolName: string): boolean {
  if (ruleTool === toolName) return true;
  if (ruleTool === 'shell') return isShellTool(toolName);
  return ruleTool.endsWith('*') && toolName.startsWith(ruleTool.slice(0, -1));
}

function split(toolName: string, command: unknown): SplitResult {
  if (typeof command !== 'string') return { commands: [], unclear: 'opaque' };
  const kind = SHELL_TOOLS[toolName];
  const results: SplitResult[] = [];
  if (kind !== 'powershell') results.push(splitBash(command));
  if (kind !== 'bash') results.push(splitPowerShell(command));
  return {
    commands: results.flatMap((r) => r.commands),
    unclear: results.reduce<Unclear>((w, r) => (UNCLEAR_RANK[r.unclear] > UNCLEAR_RANK[w] ? r.unclear : w), 'no'),
  };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Program word appears as a whole word anywhere in the raw command (also with path or suffix). */
function mentionsProgram(raw: string, pattern: string): boolean {
  const prog = program(normalizePattern(pattern).split(' ')[0] ?? '');
  if (!prog) return false;
  const re = new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(prog)}(?:\\.(?:exe|cmd|bat))?(?![A-Za-z0-9_-])`, 'i');
  return re.test(raw);
}

type Candidate = { action: GateAction; rule: GateRule; unclear: boolean };

function shellCandidate(rule: GateRule, parsed: SplitResult, raw: unknown): Candidate | null {
  const pattern = normalizePattern(rule.pattern);
  if (parsed.commands.some((c) => matchesPattern(c, pattern))) {
    return { action: rule.action, rule, unclear: false };
  }
  if (rule.action === 'allow') return null;
  const progWord = program(pattern.split(' ')[0]);
  const dynamic = parsed.commands.some((c) => c.dynamicArgs && c.argv.length > 0 && program(c.argv[0]) === progWord);
  const unclear =
    parsed.unclear === 'opaque' ||
    (parsed.unclear === 'partial' && typeof raw === 'string' && mentionsProgram(raw, pattern));
  return dynamic || unclear ? { action: 'ask', rule, unclear: true } : null;
}

export function evaluateGate(call: { toolName: string; toolInput: unknown }, rules: GateRule[]): GateVerdict {
  const shell = isShellTool(call.toolName);
  const input =
    typeof call.toolInput === 'object' && call.toolInput !== null ? (call.toolInput as Record<string, unknown>) : {};
  const parsed = shell ? split(call.toolName, input.command) : null;
  let best: Candidate | null = null;
  for (const rule of rules) {
    if (!toolMatches(rule.tool, call.toolName)) continue;
    let cand: Candidate | null;
    if (!normalizePattern(rule.pattern)) cand = { action: rule.action, rule, unclear: false };
    else if (parsed) cand = shellCandidate(rule, parsed, input.command);
    else continue; // a pattern on a non-shell tool is ignored
    if (!cand) continue;
    if (
      !best ||
      ACTION_RANK[cand.action] > ACTION_RANK[best.action] ||
      (cand.action === best.action && best.unclear && !cand.unclear)
    ) {
      best = cand;
    }
  }
  if (!best) return { action: 'allow' };
  return best.unclear ? { action: best.action, rule: best.rule, unclear: true } : { action: best.action, rule: best.rule };
}
