// Gate engine: pure decision of allow / ask / block for one tool call. When in doubt it asks;
// a wrong "allow" is the failure to avoid.
import type { GateAction, GateRule, GateVerdict } from '../../shared/types.ts';
import { splitBash } from './split-bash.ts';
import { splitPowerShell } from './split-powershell.ts';
import { isFileTool, ruleKey, shellToolKind, toolKey } from '../../shared/tools.ts';
import { PROGRAM_SUFFIXES, programName as program } from './tokenize.ts';
import type { SimpleCommand, SplitResult, Unclear } from './tokenize.ts';

const ACTION_RANK: Record<GateAction, number> = { allow: 0, ask: 1, block: 2 };
const UNCLEAR_RANK: Record<Unclear, number> = { no: 0, partial: 1, opaque: 2 };

function normalizePattern(p: string | undefined): string {
  return (p ?? '').trim().replace(/\s+/g, ' ');
}

function isShellTool(toolName: string): boolean {
  return shellToolKind(toolName) !== undefined;
}

function isShortFlag(w: string): boolean {
  return /^-[A-Za-z]+$/.test(w);
}

/**
 * Index of the subcommand `word` in `args`, or -1. Options before it are skipped. Sennit doesn't know which
 * options take a value (`git -C dir`, `docker -H host`), so a word straight after an option may be that
 * option's value and is skipped too; any other word is the subcommand, and it has to be `word`.
 */
function subcommandAt(args: string[], word: string): number {
  let mayBeValue = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a.startsWith('-')) {
      mayBeValue = !a.includes('='); // `--git-dir=x` carries its value
      continue;
    }
    if (a === word) return i;
    if (!mayBeValue) return -1;
    mayBeValue = false;
  }
  return -1;
}

/**
 * Does this one simple command satisfy the pattern? The program must match; a pattern's first word after it,
 * when it isn't an option, must be the command's subcommand (so `git push` doesn't match `git stash push`);
 * the remaining words must appear later, in order.
 */
export function matchesPattern(cmd: SimpleCommand, pattern: string): boolean {
  const words = normalizePattern(pattern).split(' ').filter(Boolean);
  if (words.length === 0 || cmd.argv.length === 0) return false;
  if (program(cmd.argv[0]) !== program(words[0])) return false;
  const args = cmd.argv.slice(1).map((a) => a.toLowerCase());
  const shortLetters = new Set<string>();
  for (const a of args) if (isShortFlag(a)) for (const ch of a.slice(1)) shortLetters.add(ch);
  let rest = words.slice(1);
  let pos = 0;
  const sub = rest[0]?.toLowerCase();
  if (sub !== undefined && !sub.startsWith('-')) {
    const at = subcommandAt(args, sub);
    if (at < 0) return false;
    pos = at + 1;
    rest = rest.slice(1);
  }
  for (const raw of rest) {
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
  const overridden = new Set(project.map(ruleKey));
  return [...personal.filter((r) => !overridden.has(ruleKey(r))), ...project];
}

function toolMatches(ruleTool: string, toolName: string): boolean {
  const rule = toolKey(ruleTool);
  const tool = toolKey(toolName);
  if (rule === tool) return true;
  if (rule === 'shell') return isShellTool(toolName);
  if (rule === 'files') return isFileTool(toolName);
  return rule.endsWith('*') && tool.startsWith(rule.slice(0, -1));
}

function split(toolName: string, command: unknown): SplitResult {
  // Monitor can watch something other than a command: no command means no shell command to match.
  if (command === undefined && toolKey(toolName) === 'monitor') return { commands: [], unclear: 'no' };
  if (typeof command !== 'string') return { commands: [], unclear: 'opaque' };
  const kind = shellToolKind(toolName);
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
  const re = new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(prog)}(?:\\.(?:${PROGRAM_SUFFIXES.join('|')}))?(?![A-Za-z0-9_-])`, 'i');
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
  const unclear: GateRule[] = []; // rules the command might hit; each one only asks
  for (const rule of rules) {
    if (!toolMatches(rule.tool, call.toolName)) continue;
    let cand: Candidate | null;
    if (!normalizePattern(rule.pattern)) cand = { action: rule.action, rule, unclear: false };
    else if (parsed) cand = shellCandidate(rule, parsed, input.command);
    else continue; // a pattern on a non-shell tool is ignored
    if (!cand) continue;
    if (cand.unclear) unclear.push(rule);
    else if (!best || ACTION_RANK[cand.action] > ACTION_RANK[best.action]) best = cand;
  }
  // A rule that really matched wins over an unclear ask of the same or lower rank.
  if (best && (unclear.length === 0 || ACTION_RANK[best.action] >= ACTION_RANK.ask)) return { action: best.action, rule: best.rule };
  if (unclear.length === 0) return { action: 'allow' };
  // No rule really matched. When nothing could be read, none is named; otherwise the ones it might hit are.
  return parsed?.unclear === 'opaque' ? { action: 'ask', unclear: true } : { action: 'ask', unclear: true, candidates: unclear };
}
