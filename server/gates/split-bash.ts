// Bash command splitter: command string -> simple commands, for the gate engine.
// Pure, hand-written, no parser dependency. When unsure it reports `unclear` rather than
// guessing "nothing here": a missed command would let a gated call through.

import { MAX_DEPTH, programName, raise } from './tokenize.ts';
import type { SplitResult, Word } from './tokenize.ts';
// Import cycle with split-powershell.ts is deliberate: only function declarations are used,
// and only after both modules have loaded.
import { cmdExe, powershellArgs } from './split-powershell.ts';

export type { SimpleCommand, SplitResult } from './tokenize.ts';

export const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', 'fi', 'done', 'esac', '{', '}', '!']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;

export type OptSpec = {
  /** short options that take a value (rest of the cluster, or the next word) */
  short?: string;
  /** short options that take none */
  flags?: string;
  /** long options that take a value when not written `--opt=value` (lower case) */
  long?: string[];
  /** long options that take none */
  longFlags?: string[];
  /** `-10` style numeric options */
  digits?: boolean;
  bareDash?: boolean;
  /** positional words to skip after the options (timeout DURATION, chrt PRIORITY, ...) */
  positional?: number;
};

const WRAPPERS = new Map<string, OptSpec>([
  ['sudo', { short: 'ughpCDRTrtUac', flags: 'AbEeHiKklnPSsVvBN', long: ['user', 'group', 'host', 'prompt', 'close-from', 'chdir', 'chroot', 'role', 'type', 'other-user', 'command-timeout', 'login-class', 'auth-type'], longFlags: ['preserve-env', 'login', 'shell', 'non-interactive', 'stdin', 'set-home', 'background', 'askpass', 'reset-timestamp', 'remove-timestamp', 'list', 'validate', 'version', 'help', 'edit', 'preserve-groups', 'bell', 'login-class'] }],
  ['doas', { short: 'uC', flags: 'nLs' }],
  ['env', { short: 'uCSP', flags: 'i0v', long: ['unset', 'chdir', 'split-string'], longFlags: ['ignore-environment', 'null', 'debug', 'help', 'version'], bareDash: true }],
  ['command', { flags: 'pvV' }],
  ['builtin', {}],
  ['exec', { short: 'a', flags: 'cl' }],
  ['nohup', {}],
  ['time', { short: 'fo', flags: 'apvqlhVb', long: ['format', 'output'], longFlags: ['append', 'portability', 'verbose', 'quiet', 'help', 'version'] }],
  ['nice', { short: 'n', digits: true, long: ['adjustment'] }],
  ['ionice', { short: 'cnpPu', flags: 't', long: ['class', 'classdata', 'pid', 'pgid', 'uid'], longFlags: ['ignore', 'help', 'version'] }],
  ['chrt', { flags: 'bfiormRDvdaTe', positional: 1 }],
  ['taskset', { flags: 'ac', positional: 1 }],
  ['flock', { short: 'wEc', flags: 'sexunoF', long: ['timeout', 'conflict-exit-code', 'command'], longFlags: ['shared', 'exclusive', 'unlock', 'nonblock', 'nb', 'close', 'no-fork'], positional: 1 }],
  ['setsid', { flags: 'cfw', longFlags: ['ctty', 'fork', 'wait'] }],
  ['unbuffer', { flags: 'p' }],
  ['stdbuf', { short: 'ioe', long: ['input', 'output', 'error'] }],
  ['timeout', { short: 'sk', flags: 'fpv', long: ['signal', 'kill-after'], longFlags: ['foreground', 'preserve-status', 'verbose', 'help', 'version'], positional: 1 }],
  [
    'xargs',
    {
      short: 'adEIJLnPRsS',
      flags: '0oprtxXveil',
      long: ['arg-file', 'delimiter', 'max-args', 'max-procs', 'max-chars', 'process-slot-var'],
      longFlags: ['null', 'interactive', 'no-run-if-empty', 'verbose', 'exit', 'open-tty', 'show-limits', 'version', 'help', 'eof', 'replace', 'max-lines', 'max-replace'],
    },
  ],
]);

export function splitBash(cmd: string): SplitResult {
  const result: SplitResult = { commands: [], unclear: 'no' };
  parse(cmd, result, 0);
  return result;
}

const isSpace = (c: string): boolean => c === ' ' || c === '\t' || c === '\r';
const isWordBreak = (c: string): boolean => isSpace(c) || c === '\n' || ';&|()<>'.includes(c);

type Heredoc = { delim: string; strip: boolean; expand: boolean };

function parse(src: string, out: SplitResult, depth: number): void {
  if (depth > MAX_DEPTH) {
    raise(out, 'partial');
    return;
  }
  const n = src.length;
  let i = 0;
  let words: Word[] = [];
  let piped = false; // current command is on the right of a pipe
  let stdin = false; // current command has a heredoc / here-string / `<` redirect
  const heredocs: Heredoc[] = [];

  const flush = (): void => {
    if (!words.length) return;
    command(words, piped, stdin, out, depth);
    words = [];
    piped = false;
    stdin = false;
  };

  const readHeredocBodies = (): void => {
    for (const h of heredocs.splice(0)) {
      let body = '';
      let found = false;
      while (i < n) {
        const end = src.indexOf('\n', i);
        const line = src.slice(i, end < 0 ? n : end);
        i = end < 0 ? n : end + 1;
        if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) {
          found = true;
          break;
        }
        body += line + '\n';
      }
      if (!found) raise(out, 'partial');
      if (h.expand) scanExpansions(body, out, depth);
    }
  };

  /** Consume a redirection operator and its target word, starting at src[i]. */
  const redirect = (): void => {
    if (src.startsWith('<<<', i)) {
      stdin = true;
      i = skipWord(i + 3);
      return;
    }
    if (src.startsWith('<<', i)) {
      let j = i + 2;
      const strip = src[j] === '-';
      if (strip) j++;
      while (j < n && isSpace(src[j]!)) j++;
      const r = readWord(src, j, out, depth);
      if (r.bad) raise(out, 'partial');
      heredocs.push({ delim: r.word.text, strip, expand: !r.word.quoted });
      stdin = true;
      i = r.next > j ? r.next : j + 1;
      return;
    }
    const c = src[i]!;
    let j = i;
    if (c === '&') j++; // &> and &>>
    const op = src[j]!;
    j++;
    if (src[j] === op) j++;
    else if (src[j] === '|' || src[j] === '&' || (op === '<' && src[j] === '>')) j++;
    if (op === '<') stdin = true;
    i = skipWord(j);
  };

  /** Read and discard one word (a redirect target), keeping its substitutions. */
  const skipWord = (from: number): number => {
    let j = from;
    while (j < n && isSpace(src[j]!)) j++;
    if (j >= n || isWordBreak(src[j]!)) return j;
    const r = readWord(src, j, out, depth);
    if (r.bad) raise(out, 'partial');
    return r.next > j ? r.next : j + 1;
  };

  while (i < n) {
    const c = src[i]!;
    if (isSpace(c)) {
      i++;
    } else if (c === '\\' && src[i + 1] === '\n') {
      i += 2;
    } else if (c === '#') {
      const end = src.indexOf('\n', i);
      i = end < 0 ? n : end;
    } else if (c === '\n') {
      flush();
      i++;
      readHeredocBodies();
    } else if (c === '&' && src[i + 1] === '>') {
      redirect();
    } else if (c === ';' || c === '&' || c === '|') {
      let len = 1;
      let isPipe = false;
      if (c === '|') {
        if (src[i + 1] === '|') len = 2;
        else if (src[i + 1] === '&') {
          len = 2;
          isPipe = true;
        } else isPipe = true;
      } else if (c === '&') {
        if (src[i + 1] === '&') len = 2;
      } else if (src[i + 1] === ';') len = src[i + 2] === '&' ? 3 : 2;
      else if (src[i + 1] === '&') len = 2;
      flush();
      piped = isPipe;
      i += len;
    } else if (c === '(') {
      const close = matchClose(src, i + 1, '(', ')');
      const inner = src.slice(i + 1, close < 0 ? n : close);
      if (words.every((w) => KEYWORDS.has(w.text))) {
        // subshell
        if (close < 0) raise(out, 'partial');
        parse(inner, out, depth + 1);
      } else if ((words.length === 1 || words[0]?.text === 'function') && inner.trim() === '' && close >= 0) {
        words = []; // function definition `name()`: the body follows as a `{ ... }` group
      } else {
        if (close < 0) raise(out, 'partial');
        parse(inner, out, depth + 1);
      }
      i = close < 0 ? n : close + 1;
    } else if (c === ')') {
      flush(); // stray `)`, e.g. a case pattern `a)`
      raise(out, 'partial');
      i++;
    } else if ((c === '<' || c === '>') && src[i + 1] !== '(') {
      redirect();
    } else {
      const r = readWord(src, i, out, depth);
      if (r.bad) raise(out, 'partial');
      i = r.next > i ? r.next : i + 1;
      if (!r.word.quoted && /^\d+$/.test(r.word.text) && (src[i] === '<' || src[i] === '>')) continue; // fd prefix
      words.push(r.word);
    }
  }
  flush();
  readHeredocBodies();
}

// ---------------------------------------------------------------------------------------
// Words

type ReadWord = { word: Word; next: number; bad: boolean };

function readWord(s: string, start: number, out: SplitResult, depth: number): ReadWord {
  const n = s.length;
  let i = start;
  let text = '';
  let expands = false;
  let quoted = false;
  let bad = false;
  let glob = false;
  let bracket = false;

  while (i < n) {
    const c = s[i]!;
    if (c === '\\') {
      if (s[i + 1] === '\n') i += 2;
      else if (i + 1 < n) {
        text += s[i + 1];
        quoted = true;
        i += 2;
      } else i++;
    } else if (c === "'") {
      quoted = true;
      const j = s.indexOf("'", i + 1);
      if (j < 0) {
        text += s.slice(i + 1);
        bad = true;
        i = n;
      } else {
        text += s.slice(i + 1, j);
        i = j + 1;
      }
    } else if (c === '"') {
      quoted = true;
      i++;
      for (;;) {
        if (i >= n) {
          bad = true;
          break;
        }
        const d = s[i]!;
        if (d === '"') {
          i++;
          break;
        }
        if (d === '\\') {
          const e = s[i + 1];
          if (e === '\n') i += 2;
          else if (e !== undefined && '$`"\\'.includes(e)) {
            text += e;
            i += 2;
          } else {
            text += d;
            i++;
          }
          continue;
        }
        if (d === '$' || d === '`') {
          const x = expansionAt(s, i, out, depth);
          if (x) {
            text += s.slice(i, x);
            expands = true;
            i = x;
            continue;
          }
        }
        text += d;
        i++;
      }
    } else if (c === '$' && s[i + 1] === "'") {
      // ANSI-C quoting: $'...', escapes decoded as Bash does
      quoted = true;
      i += 2;
      for (;;) {
        if (i >= n) {
          bad = true;
          break;
        }
        const d = s[i]!;
        if (d === "'") {
          i++;
          break;
        }
        if (d === '\\' && i + 1 < n) {
          const esc = ansiEscape(s, i);
          if (esc === null) expands = true; // cannot decode: treat the word as unknown
          else text += esc.text;
          i = esc === null ? i + 2 : esc.next;
        } else {
          text += d;
          i++;
        }
      }
    } else if (c === '$' && s[i + 1] === '"') {
      i++; // locale string: the double-quote branch takes it from here
    } else if (c === '$' || c === '`') {
      const x = expansionAt(s, i, out, depth);
      if (x) {
        text += s.slice(i, x);
        expands = true;
        i = x;
      } else {
        text += c;
        i++;
      }
    } else if ((c === '<' || c === '>') && s[i + 1] === '(') {
      // process substitution
      const close = matchClose(s, i + 2, '(', ')');
      if (close < 0) {
        bad = true;
        raise(out, 'partial');
      }
      parse(s.slice(i + 2, close < 0 ? n : close), out, depth + 1);
      const end = close < 0 ? n : close + 1;
      text += s.slice(i, end);
      expands = true;
      i = end;
    } else if (c === '(' && text.endsWith('=')) {
      // array assignment: a=(x y)
      const close = matchClose(s, i + 1, '(', ')');
      if (close < 0) bad = true;
      const end = close < 0 ? n : close + 1;
      scanExpansions(s.slice(i + 1, close < 0 ? n : close), out, depth);
      text += s.slice(i, end);
      i = end;
    } else if (c === '{') {
      // brace expansion such as {a,b} or {1..3}
      let k = i + 1;
      while (k < n && !isSpace(s[k]!) && s[k] !== '\n' && s[k] !== '}') k++;
      if (s[k] === '}' && /,|\.\./.test(s.slice(i + 1, k))) expands = true;
      text += c;
      i++;
    } else if (isWordBreak(c)) {
      break;
    } else {
      // Unquoted pattern characters: the word is matched against file names before it runs.
      if (c === '*' || c === '?') glob = true;
      else if (c === '[') bracket = true;
      else if (c === ']' && bracket) glob = true;
      text += c;
      i++;
    }
  }
  const word: Word = { text, expands, quoted, lead: s[start] ?? '' };
  if (glob) word.glob = true;
  return { word, next: i, bad };
}

const SIMPLE_ESCAPES: Record<string, string> = {
  a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v',
  '\\': '\\', "'": "'", '"': '"', '?': '?',
};

/**
 * Decode the `$'...'` escape whose backslash is at s[i]: the decoded text and the index after it,
 * or null when it cannot be decoded with confidence.
 */
function ansiEscape(s: string, i: number): { text: string; next: number } | null {
  const e = s[i + 1]!;
  if (Object.hasOwn(SIMPLE_ESCAPES, e)) return { text: SIMPLE_ESCAPES[e]!, next: i + 2 };
  const digits = (from: number, re: RegExp, max: number): string => {
    let j = from;
    while (j < s.length && j - from < max && re.test(s[j]!)) j++;
    return s.slice(from, j);
  };
  const code = (hex: string, radix: number, at: number): { text: string; next: number } | null => {
    if (!hex) return null;
    const cp = parseInt(hex, radix);
    if (!Number.isFinite(cp) || cp > 0x10ffff) return null;
    return { text: String.fromCodePoint(cp), next: at + hex.length };
  };
  if (/[0-7]/.test(e)) return code(digits(i + 1, /[0-7]/, 3), 8, i + 1);
  if (e === 'x') return code(digits(i + 2, /[0-9A-Fa-f]/, 2), 16, i + 2);
  if (e === 'u') return code(digits(i + 2, /[0-9A-Fa-f]/, 4), 16, i + 2);
  if (e === 'U') return code(digits(i + 2, /[0-9A-Fa-f]/, 8), 16, i + 2);
  if (e === 'c') return null; // control characters: never part of a program name we know
  return { text: `\\${e}`, next: i + 2 }; // unknown escapes are kept as written
}

/**
 * If s[i] starts an expansion ($(...), $((...)), ${...}, $name, `...`), recurse into any
 * commands it contains and return the index just past it; otherwise return null.
 */
function expansionAt(s: string, i: number, out: SplitResult, depth: number): number | null {
  const n = s.length;
  if (s[i] === '`') {
    const j = findBacktick(s, i + 1);
    if (j < 0) raise(out, 'partial');
    const inner = s.slice(i + 1, j < 0 ? n : j).replace(/\\([`$\\])/g, '$1');
    parse(inner, out, depth + 1);
    return j < 0 ? n : j + 1;
  }
  const d = s[i + 1];
  if (d === '(') {
    const j = matchClose(s, i + 2, '(', ')');
    if (j < 0) raise(out, 'partial');
    const inner = s.slice(i + 2, j < 0 ? n : j);
    if (inner.startsWith('(') && matchClose(inner, 1, '(', ')') === inner.length - 1) {
      scanExpansions(inner, out, depth); // arithmetic $(( ... ))
    } else {
      parse(inner, out, depth + 1);
    }
    return j < 0 ? n : j + 1;
  }
  if (d === '{') {
    const j = matchClose(s, i + 2, '{', '}');
    if (j < 0) raise(out, 'partial');
    scanExpansions(s.slice(i + 2, j < 0 ? n : j), out, depth);
    return j < 0 ? n : j + 1;
  }
  if (d !== undefined && /[A-Za-z_]/.test(d)) {
    let j = i + 1;
    while (j < n && /\w/.test(s[j]!)) j++;
    return j;
  }
  if (d !== undefined && /[0-9@*#?$!-]/.test(d)) return i + 2;
  return null;
}

/** Recurse into every command substitution inside text that is not itself a command line. */
function scanExpansions(text: string, out: SplitResult, depth: number): void {
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '\\') i += 2;
    else if (c === '$' || c === '`') i = expansionAt(text, i, out, depth) ?? i + 1;
    else i++;
  }
}

function findBacktick(s: string, from: number): number {
  for (let i = from; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === '`') return i;
  }
  return -1;
}

/** Index of the bracket closing the one just before `from`, or -1. Skips quotes and comments. */
function matchClose(s: string, from: number, open: string, close: string): number {
  let depth = 1;
  let i = from;
  while (i < s.length) {
    const c = s[i]!;
    if (c === '\\') i += 2;
    else if (c === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) return -1;
      i = j + 1;
    } else if (c === '"') {
      i = skipDouble(s, i + 1);
      if (i < 0) return -1;
    } else if (c === '`') {
      const j = findBacktick(s, i + 1);
      if (j < 0) return -1;
      i = j + 1;
    } else if (c === '#' && (i === from || /\s/.test(s[i - 1]!))) {
      const j = s.indexOf('\n', i);
      if (j < 0) return -1;
      i = j;
    } else {
      if (c === open) depth++;
      else if (c === close && --depth === 0) return i;
      i++;
    }
  }
  return -1;
}

/** Index just past the closing `"` of a double-quoted string whose body starts at `from`, or -1. */
function skipDouble(s: string, from: number): number {
  let i = from;
  while (i < s.length) {
    const c = s[i]!;
    if (c === '\\') i += 2;
    else if (c === '"') return i + 1;
    else if (c === '$' && s[i + 1] === '(') {
      const j = matchClose(s, i + 2, '(', ')');
      if (j < 0) return -1;
      i = j + 1;
    } else if (c === '`') {
      const j = findBacktick(s, i + 1);
      if (j < 0) return -1;
      i = j + 1;
    } else i++;
  }
  return -1;
}

// ---------------------------------------------------------------------------------------
// Simple commands: strip assignments and wrappers, handle shells and eval

function isAssignment(w: Word): boolean {
  return ASSIGNMENT.test(w.text);
}

/**
 * Skip a wrapper's leading options and positionals; returns the words after them. An option the
 * spec does not list raises `partial`: it could swallow the next word and shift the program.
 */
export function stripOptions(
  args: Word[],
  spec: OptSpec,
  out: SplitResult,
  onOption?: (name: string, value: string | undefined) => void,
): Word[] {
  const short = spec.short ?? '';
  const flags = spec.flags ?? '';
  const long = spec.long ?? [];
  const longFlags = spec.longFlags ?? [];
  let i = 0;
  while (i < args.length) {
    const t = args[i]!.text;
    if (t === '--') {
      i++;
      break;
    }
    if (spec.bareDash && t === '-') {
      i++;
    } else if (t.startsWith('--')) {
      const eq = t.indexOf('=');
      const name = t.slice(2, eq < 0 ? undefined : eq).toLowerCase();
      i++;
      if (eq >= 0) {
        if (!long.includes(name) && !longFlags.includes(name)) raise(out, 'partial');
        onOption?.(name, t.slice(eq + 1));
      } else if (long.includes(name)) {
        onOption?.(name, args[i]?.text);
        i++;
      } else if (!longFlags.includes(name)) raise(out, 'partial');
    } else if (t.length > 1 && t.startsWith('-')) {
      i++;
      if (spec.digits && /^-\d+$/.test(t)) continue;
      for (let k = 1; k < t.length; k++) {
        const ch = t[k]!;
        if (short.includes(ch)) {
          if (k === t.length - 1) {
            onOption?.(ch, args[i]?.text);
            i++;
          } else onOption?.(ch, t.slice(k + 1));
          break;
        }
        if (!flags.includes(ch)) raise(out, 'partial');
      }
    } else break;
  }
  return args.slice(Math.min(args.length, i + (spec.positional ?? 0)));
}

/** Run the text of a `-c` style argument as a command line; an expansion inside makes it partial. */
function literalCommand(w: Word | undefined, out: SplitResult, depth: number): void {
  if (!w) return;
  if (w.expands) raise(out, 'opaque');
  parse(w.text, out, depth + 1);
}

/** Rebuild a command line from words, re-quoting the ones that need it (expansions stay live). */
export function quoteJoin(words: Word[]): string {
  return words
    .map((w) => (w.expands || /^[\w@%+=:,./-]+$/.test(w.text) ? w.text : `'${w.text.replace(/'/g, `'\\''`)}'`))
    .join(' ');
}

function emit(argv: Word[], out: SplitResult, dynamic: boolean): void {
  const dynamicArgs = dynamic || argv.slice(1).some((w) => w.expands);
  out.commands.push(dynamicArgs ? { argv: argv.map((w) => w.text), dynamicArgs: true } : { argv: argv.map((w) => w.text) });
}

export function parseBash(src: string, out: SplitResult, depth: number): void {
  parse(src, out, depth);
}

function command(words: Word[], piped: boolean, stdin: boolean, out: SplitResult, depth: number): void {
  let a = words;
  let dynamic = false; // arguments will also come from stdin (xargs)
  for (let guard = 0; guard < 64; guard++) {
    while (a.length && isAssignment(a[0]!)) a = a.slice(1);
    if (!a.length) return;
    const p = a[0]!;
    if (p.expands || p.glob) {
      raise(out, 'opaque'); // dynamic or pattern program word: cannot know what runs, so the command is dropped
      return;
    }
    const rest = a.slice(1);
    if (KEYWORDS.has(p.text)) {
      a = rest;
      continue;
    }
    if (p.text === 'coproc') {
      // `coproc cmd args` or `coproc NAME { ... }`: the command (or group) follows
      a = rest.length > 1 && rest[1]!.text === '{' && !rest[1]!.quoted ? rest.slice(1) : rest;
      continue;
    }
    if (p.text === 'function') {
      a = rest.slice(1); // drop the keyword and the function name; the `{ ... }` body follows
      continue;
    }
    const name = programName(p.text);
    const wrapper = WRAPPERS.get(name);
    if (wrapper) {
      a = stripOptions(rest, wrapper, out, (opt, value) => {
        if (name === 'env' && (opt === 'S' || opt === 'split-string')) {
          raise(out, 'partial');
          if (value) parse(value, out, depth + 1);
        }
        if (name === 'flock' && opt === 'c') literalCommand(value === undefined ? undefined : { text: value, expands: false, quoted: true, lead: '' }, out, depth);
      });
      if (name === 'xargs') dynamic = true;
      if (name === 'flock' && (a[0]?.text === '-c' || a[0]?.text === '--command')) {
        literalCommand(a[1], out, depth);
        return;
      }
      continue;
    }
    emit(a, out, dynamic);
    switch (name) {
      case 'eval':
        raise(out, rest.some((w) => w.expands) ? 'opaque' : 'partial');
        parse(rest.map((w) => w.text).join(' '), out, depth + 1);
        break;
      case 'trap': {
        // `trap 'cmd' SIGNAL` runs cmd later; the handler is the first non-option word
        const handler = rest.find((w) => !w.text.startsWith('-'));
        if (handler) {
          raise(out, handler.expands ? 'opaque' : 'partial');
          parse(handler.text, out, depth + 1);
        }
        break;
      }
      case 'su': {
        for (let k = 0; k < rest.length; k++) {
          const t = rest[k]!.text;
          if (t === '-c' || t === '--command') literalCommand(rest[k + 1], out, depth);
          else if (t.startsWith('--command=')) literalCommand({ ...rest[k]!, text: t.slice(10) }, out, depth);
          else if (t.startsWith('-c') && !t.startsWith('--') && t.length > 2) literalCommand({ ...rest[k]!, text: t.slice(2) }, out, depth);
          else continue;
          break;
        }
        break;
      }
      case 'watch': {
        raise(out, 'partial');
        const body = stripOptions(rest, { short: 'n', flags: 'bcdeghpqtvx', long: ['interval'], longFlags: ['beep', 'color', 'differences', 'errexit', 'exec', 'help', 'no-color', 'no-title', 'precise', 'chgexit', 'equexit', 'version'] }, out);
        parse(body.map((w) => w.text).join(' '), out, depth + 1);
        break;
      }
      case 'find': {
        for (let k = 0; k < rest.length; k++) {
          if (!/^-(exec|execdir|ok|okdir)$/.test(rest[k]!.text)) continue;
          let e = k + 1;
          while (e < rest.length && rest[e]!.text !== ';' && rest[e]!.text !== '+') e++;
          raise(out, 'partial');
          command(rest.slice(k + 1, e), false, false, out, depth + 1);
          k = e;
        }
        break;
      }
      case 'ssh': {
        const remote = stripOptions(rest, { short: 'bcDEeFIiJLlmOopQRSWw', flags: '1246AaCfGgKkMNnqsTtVvXxYy', positional: 1 }, out);
        if (remote.length) {
          raise(out, 'partial');
          parse(remote.map((w) => w.text).join(' '), out, depth + 1);
        }
        break;
      }
      case 'powershell':
      case 'pwsh':
        powershellArgs(rest, piped || stdin, out, depth);
        break;
      case 'cmd':
        cmdExe(rest, piped || stdin, out, depth);
        break;
      case 'source':
        shellArgs(rest, piped || stdin, out, depth, true);
        break;
      default:
        if (p.text === '.') shellArgs(rest, piped || stdin, out, depth, true);
        else if (SHELLS.has(name)) shellArgs(rest, piped || stdin, out, depth, false);
    }
    return;
  }
  raise(out, 'partial'); // wrapper chain longer than any sane command
}

const stdinLike = (w: Word | undefined): boolean => !!w && (/^(<\(|\/dev\/stdin$|\/dev\/fd\/)/.test(w.text) || w.text === '-');

/**
 * `bash -c '<literal>'` recurses. A shell (or `source`) whose script comes from stdin, a pipe,
 * a heredoc or a process substitution is opaque to us, so it is partial.
 */
export function shellArgs(args: Word[], fedStdin: boolean, out: SplitResult, depth: number, isSource: boolean): void {
  let i = 0;
  let hasC = false;
  while (i < args.length && !isSource) {
    const t = args[i]!.text;
    if (t === '--') {
      i++;
      break;
    }
    if (t.startsWith('--')) {
      i += t === '--rcfile' || t === '--init-file' ? 2 : 1;
    } else if ((t.startsWith('-') || t.startsWith('+')) && t.length > 1) {
      if (t.startsWith('-') && t.includes('c')) hasC = true;
      i += t.endsWith('o') || t.endsWith('O') ? 2 : 1; // -o name / -O shopt
    } else break;
  }
  if (!hasC) {
    if (fedStdin || stdinLike(args[i])) raise(out, 'partial');
    return;
  }
  literalCommand(args[i], out, depth);
}
