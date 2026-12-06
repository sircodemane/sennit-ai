// Bash command splitter: command string -> simple commands, for the gate engine.
// Pure, hand-written, no parser dependency. When unsure it reports `unclear` rather than
// guessing "nothing here": a missed command would let a gated call through.

import { MAX_DEPTH, programName, raise } from './tokenize.ts';
import type { SplitResult, Word } from './tokenize.ts';

export type { SimpleCommand, SplitResult } from './tokenize.ts';

const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', 'fi', 'done', 'esac', '{', '}', '!']);
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;

type OptSpec = {
  /** short options that take an argument (the rest of the cluster, or the next word) */
  short: string;
  /** long options that take an argument when not written `--opt=value` */
  long: string[];
  bareDash?: boolean;
};

const WRAPPERS = new Map<string, OptSpec>([
  ['sudo', { short: 'ughpCDRTrtU', long: ['user', 'group', 'host', 'prompt', 'close-from', 'chdir', 'chroot', 'role', 'type', 'other-user', 'command-timeout'] }],
  ['env', { short: 'uCS', long: ['unset', 'chdir', 'split-string'], bareDash: true }],
  ['command', { short: '', long: [] }],
  ['builtin', { short: '', long: [] }],
  ['exec', { short: 'a', long: [] }],
  ['nohup', { short: '', long: [] }],
  ['time', { short: 'fo', long: ['format', 'output'] }],
  ['nice', { short: 'n', long: ['adjustment'] }],
  ['xargs', { short: 'adEILnPsS', long: ['arg-file', 'delimiter', 'eof', 'replace', 'max-lines', 'max-args', 'max-procs', 'max-chars', 'process-slot-var'] }],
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
      } else if (words.length === 1 && inner.trim() === '' && close >= 0) {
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
      // ANSI-C quoting: $'...'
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
          text += s[i + 1];
          i += 2;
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
      text += c;
      i++;
    }
  }
  return { word: { text, expands, quoted, lead: s[start] ?? '' }, next: i, bad };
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

/** Skip leading options of a wrapper; returns the words after them. */
function stripOptions(args: Word[], spec: OptSpec, onOption?: (name: string, value: string | undefined) => void): Word[] {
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
      const name = t.slice(2, eq < 0 ? undefined : eq);
      i++;
      if (eq >= 0) onOption?.(name, t.slice(eq + 1));
      else if (spec.long.includes(name)) {
        onOption?.(name, args[i]?.text);
        i++;
      }
    } else if (t.length > 1 && t.startsWith('-')) {
      i++;
      for (let k = 1; k < t.length; k++) {
        if (!spec.short.includes(t[k]!)) continue;
        if (k === t.length - 1) {
          onOption?.(t[k]!, args[i]?.text);
          i++;
        } else onOption?.(t[k]!, t.slice(k + 1));
        break;
      }
    } else break;
  }
  return args.slice(i);
}

function command(words: Word[], piped: boolean, stdin: boolean, out: SplitResult, depth: number): void {
  let a = words;
  for (let guard = 0; guard < 64; guard++) {
    while (a.length && isAssignment(a[0]!)) a = a.slice(1);
    if (!a.length) return;
    const p = a[0]!;
    if (p.expands) {
      raise(out, 'partial'); // dynamic program word: cannot know what runs, so the command is dropped
      return;
    }
    const rest = a.slice(1);
    if (KEYWORDS.has(p.text)) {
      a = rest;
      continue;
    }
    const name = programName(p.text);
    const wrapper = WRAPPERS.get(name);
    if (wrapper) {
      a = stripOptions(rest, wrapper, (opt, value) => {
        if (name !== 'env' || (opt !== 'S' && opt !== 'split-string')) return;
        raise(out, 'partial');
        if (value) parse(value, out, depth + 1);
      });
      continue;
    }
    out.commands.push({ argv: a.map((w) => w.text) });
    if (name === 'eval') {
      raise(out, 'partial');
      parse(rest.map((w) => w.text).join(' '), out, depth + 1);
    } else if (SHELLS.has(name)) {
      shell(rest, piped || stdin, out, depth);
    }
    return;
  }
  raise(out, 'partial'); // wrapper chain longer than any sane command
}

/** `bash -c '<literal>'` recurses; a shell fed from a pipe or heredoc is opaque to us. */
function shell(args: Word[], fedStdin: boolean, out: SplitResult, depth: number): void {
  let i = 0;
  let hasC = false;
  while (i < args.length) {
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
    if (fedStdin) raise(out, 'partial');
    return;
  }
  const literal = args[i];
  if (!literal) return;
  if (literal.expands) raise(out, 'partial');
  parse(literal.text, out, depth + 1);
}
