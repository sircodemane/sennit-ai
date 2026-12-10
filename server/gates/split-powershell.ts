// PowerShell command splitter: command string -> simple commands, for the gate engine.
// Pure, hand-written, no parser dependency. Escape is the backtick, `\` is a plain character,
// and single quotes double up (`''`). When unsure it reports `unclear` rather than guessing.

import { MAX_DEPTH, programName, raise } from './tokenize.ts';
import type { SplitResult, Word } from './tokenize.ts';
import type { OptSpec } from './split-bash.ts';
// Import cycle with split-bash.ts is deliberate: only function declarations are used, and only
// after both modules have loaded (SHELLS is read inside functions, never at module load).
import { SHELLS, parseBash, quoteJoin, shellArgs, stripOptions } from './split-bash.ts';

const PS_SUDO: OptSpec = { short: 'D', flags: 'N', long: ['chdir'], longFlags: ['newwindow', 'disableinput', 'inline', 'help', 'version'] };
const PS_WSL: OptSpec = { short: 'du', flags: 'e', long: ['distribution', 'user', 'cd', 'distribution-id'], longFlags: ['exec', 'system'] };

export type { SimpleCommand, SplitResult } from './tokenize.ts';

/** Commands that run text or programs we cannot see into. Matched case-insensitively. */
const DYNAMIC = new Set(['invoke-expression', 'iex', 'invoke-command', 'icm', 'start-job']);
const START_PROCESS = new Set(['start-process', 'saps', 'start']);
const ALIAS_DEFINITIONS = new Set(['set-alias', 'new-alias', 'sal', 'nal']);
const POWERSHELLS = new Set(['powershell', 'pwsh']);
/** .NET calls that run script text: `$ExecutionContext.InvokeCommand.InvokeScript('...')` and friends. */
const SCRIPT_INVOKE = /\.\s*InvokeScript\s*\(|\.\s*InvokeCommand\s*\./i;

/** Start-Process parameters that take no value. Any other parameter is assumed to take one. */
const START_PROCESS_SWITCHES = ['loaduserprofile', 'nonewwindow', 'passthru', 'wait', 'usenewenvironment', 'whatif', 'confirm'];

/**
 * The word Start-Process would run: the value of -FilePath (aliases -Path, -PSPath) or the first
 * positional word. Undefined when there is none.
 */
function startProcessFile(args: Word[]): Word | undefined {
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    if (w.quoted || !w.text.startsWith('-') || w.text.length < 2) return w; // first positional
    const colon = w.text.indexOf(':');
    const name = (colon < 0 ? w.text.slice(1) : w.text.slice(1, colon)).toLowerCase();
    if (isAbbrev(name, 'filepath') || name === 'path' || name === 'pspath') {
      if (colon >= 0) return { ...w, text: w.text.slice(colon + 1) };
      return args[i + 1];
    }
    if (colon < 0 && !START_PROCESS_SWITCHES.some((s) => isAbbrev(name, s))) i++; // skip its value
  }
  return undefined;
}

export function splitPowerShell(cmd: string): SplitResult {
  const result: SplitResult = { commands: [], unclear: 'no' };
  parse(cmd, result, 0);
  return result;
}

const isSpace = (c: string): boolean => c === ' ' || c === '\t' || c === '\r';
const isWordBreak = (c: string): boolean => isSpace(c) || c === '\n' || ';|&)}>'.includes(c);
// PowerShell treats typographic quotes as quotes.
const isSingleQuote = (c: string | undefined): boolean => c !== undefined && "'‘’‚‛".includes(c);
const isDoubleQuote = (c: string | undefined): boolean => c !== undefined && '"“”„'.includes(c);

function parse(src: string, out: SplitResult, depth: number): void {
  if (depth > MAX_DEPTH) {
    raise(out, 'partial');
    return;
  }
  if (SCRIPT_INVOKE.test(src)) raise(out, 'partial');
  const n = src.length;
  let i = 0;
  let words: Word[] = [];
  let callOp = false; // the command started with `&`
  let piped = false;

  const flush = (): void => {
    if (!words.length) return;
    command(words, callOp, piped, out, depth);
    words = [];
    callOp = false;
    piped = false;
  };

  while (i < n) {
    const c = src[i]!;
    if (isSpace(c)) {
      i++;
    } else if (c === '`' && (src[i + 1] === '\n' || (src[i + 1] === '\r' && src[i + 2] === '\n'))) {
      i += src[i + 1] === '\r' ? 3 : 2;
    } else if (c === '<' && src[i + 1] === '#') {
      const end = src.indexOf('#>', i + 2);
      if (end < 0) raise(out, 'partial');
      i = end < 0 ? n : end + 2;
    } else if (c === '#') {
      const end = src.indexOf('\n', i);
      i = end < 0 ? n : end;
    } else if (c === '\n' || c === ';') {
      flush();
      i++;
    } else if (c === '|') {
      const len = src[i + 1] === '|' ? 2 : 1;
      flush();
      piped = len === 1;
      i += len;
    } else if (c === '&') {
      if (src[i + 1] === '&') {
        flush();
        i += 2;
      } else if (words.length === 0 && !callOp) {
        callOp = true;
        i++;
      } else {
        flush(); // trailing `&` (background job) separates like `;`
        i++;
      }
    } else if (c === '>') {
      let j = i + 1;
      if (src[j] === '>') j++;
      if (src[j] === '&') j++;
      while (j < n && isSpace(src[j]!)) j++;
      i = j;
      if (j < n && !isWordBreak(src[j]!)) {
        const r = readWord(src, j, out, depth);
        if (r.bad) raise(out, 'partial');
        i = r.next > j ? r.next : j + 1;
      }
    } else if (c === ')' || c === '}') {
      flush();
      raise(out, 'partial'); // stray closer
      i++;
    } else {
      const r = readWord(src, i, out, depth);
      if (r.bad) raise(out, 'partial');
      i = r.next > i ? r.next : i + 1;
      if (!r.word.quoted && /^(\d+|\*)$/.test(r.word.text) && src[i] === '>') continue; // `2>` / `*>`
      words.push(r.word);
    }
  }
  flush();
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

  /** Consume a bracketed group opening at s[open]; recurse into it as commands or just scan it. */
  const group = (open: number, close: string, asCommands: boolean): void => {
    const j = matchClose(s, open + 1, s[open]!, close);
    if (j < 0) {
      bad = true;
      raise(out, 'partial');
    }
    const inner = s.slice(open + 1, j < 0 ? n : j);
    if (asCommands) parse(inner, out, depth + 1);
    else scanExpansions(inner, out, depth);
    text += s.slice(i, j < 0 ? n : j + 1);
    i = j < 0 ? n : j + 1;
  };

  /** A `$` at s[i] outside single quotes: subexpression, ${name}, or a variable. */
  const dollar = (): void => {
    const d = s[i + 1];
    if (d === '(') {
      expands = true;
      group(i + 1, ')', true);
    } else if (d === '{') {
      expands = true;
      const j = s.indexOf('}', i + 2);
      if (j < 0) bad = true;
      text += s.slice(i, j < 0 ? n : j + 1);
      i = j < 0 ? n : j + 1;
    } else {
      if (d !== undefined && /[A-Za-z_?$^]/.test(d)) expands = true;
      text += '$';
      i++;
    }
  };

  while (i < n) {
    const c = s[i]!;
    if (c === '`') {
      if (s[i + 1] === '\n') i += 2;
      else if (i + 1 < n) {
        text += s[i + 1];
        quoted = true;
        i += 2;
      } else i++;
    } else if (isSingleQuote(c)) {
      quoted = true;
      i++;
      for (;;) {
        if (i >= n) {
          bad = true;
          break;
        }
        if (isSingleQuote(s[i])) {
          if (isSingleQuote(s[i + 1])) {
            text += "'";
            i += 2;
            continue;
          }
          i++;
          break;
        }
        text += s[i];
        i++;
      }
    } else if (isDoubleQuote(c)) {
      quoted = true;
      i++;
      for (;;) {
        if (i >= n) {
          bad = true;
          break;
        }
        const d = s[i]!;
        if (isDoubleQuote(d)) {
          if (isDoubleQuote(s[i + 1])) {
            text += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        if (d === '`') {
          if (i + 1 < n) text += s[i + 1];
          i += 2;
        } else if (d === '$') dollar();
        else {
          text += d;
          i++;
        }
      }
    } else if (c === '$') {
      dollar();
    } else if (c === '@') {
      const d = s[i + 1];
      const here = hereStringAt(s, i);
      if (here) {
        quoted = true;
        if (here.expand) scanExpansions(here.body, out, depth);
        text += here.body;
        i = here.end;
      } else if (d === '(') {
        expands = true;
        group(i + 1, ')', true);
      } else if (d === '{') {
        group(i + 1, '}', false);
      } else {
        if (d !== undefined && /[A-Za-z_]/.test(d)) expands = true; // splatting
        text += c;
        i++;
      }
    } else if (c === '(') {
      expands = true;
      group(i, ')', true);
    } else if (c === '{') {
      group(i, '}', true);
    } else if (isWordBreak(c)) {
      break;
    } else {
      text += c;
      i++;
    }
  }
  return { word: { text, expands, quoted, lead: s[start] ?? '' }, next: i, bad };
}

/** `@'` / `@"` here-string starting at s[i]: body text and the index after the closing `'@`. */
function hereStringAt(s: string, i: number): { body: string; expand: boolean; end: number } | null {
  const q = s[i + 1];
  if (!isSingleQuote(q) && !isDoubleQuote(q)) return null;
  let j = i + 2;
  while (j < s.length && isSpace(s[j]!)) j++;
  if (s[j] !== '\n') return null;
  const bodyStart = j + 1;
  const sameQuote = isSingleQuote(q) ? isSingleQuote : isDoubleQuote;
  for (let k = bodyStart - 1; k < s.length; ) {
    // k is at a newline; a terminator is newline + quote + @
    if (sameQuote(s[k + 1]) && s[k + 2] === '@') {
      return { body: s.slice(bodyStart, Math.max(bodyStart, k)).replace(/\r$/, ''), expand: isDoubleQuote(q), end: k + 3 };
    }
    const next = s.indexOf('\n', k + 1);
    if (next < 0) break;
    k = next;
  }
  // unterminated: take everything
  return { body: s.slice(bodyStart), expand: isDoubleQuote(q), end: s.length };
}

/** Recurse into `$( ... )` found in text that is not itself a command line. */
function scanExpansions(text: string, out: SplitResult, depth: number): void {
  let i = 0;
  while (i < text.length) {
    if (text[i] === '`') i += 2;
    else if (text[i] === '$' && text[i + 1] === '(') {
      const j = matchClose(text, i + 2, '(', ')');
      if (j < 0) raise(out, 'partial');
      parse(text.slice(i + 2, j < 0 ? text.length : j), out, depth + 1);
      i = j < 0 ? text.length : j + 1;
    } else i++;
  }
}

/** Index of the bracket closing the one just before `from`, or -1. Skips strings and comments. */
function matchClose(s: string, from: number, open: string, close: string): number {
  let depth = 1;
  let i = from;
  while (i < s.length) {
    const c = s[i]!;
    if (c === '`') i += 2;
    else if (isSingleQuote(c)) {
      i++;
      while (i < s.length && !isSingleQuote(s[i])) i++;
      if (i >= s.length) return -1;
      i++;
    } else if (isDoubleQuote(c)) {
      i = skipDouble(s, i + 1);
      if (i < 0) return -1;
    } else if (c === '@' && hereStringAt(s, i)) {
      i = hereStringAt(s, i)!.end;
    } else if (c === '<' && s[i + 1] === '#') {
      const j = s.indexOf('#>', i + 2);
      if (j < 0) return -1;
      i = j + 2;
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

/** Index just past the closing quote of a double-quoted string whose body starts at `from`, or -1. */
function skipDouble(s: string, from: number): number {
  let i = from;
  while (i < s.length) {
    const c = s[i]!;
    if (c === '`') i += 2;
    else if (isDoubleQuote(c)) return i + 1;
    else if (c === '$' && s[i + 1] === '(') {
      const j = matchClose(s, i + 2, '(', ')');
      if (j < 0) return -1;
      i = j + 1;
    } else i++;
  }
  return -1;
}

// ---------------------------------------------------------------------------------------
// Simple commands

const VARIABLE_ASSIGN = /^\$[\w:{}.]+[+\-*/%]?=(.*)$/s;

function command(words: Word[], callOp: boolean, piped: boolean, out: SplitResult, depth: number): void {
  let a = words;
  let call = callOp;
  for (let guard = 0; guard < 64; guard++) {
    if (!a.length) return;
    const p = a[0]!;
    // `$x = git push`: the right-hand side is the command
    if (a.length >= 2 && !p.quoted && /^\$[\w:{}.]+$/.test(p.text) && /^[+\-*/%]?=$/.test(a[1]!.text)) {
      a = a.slice(2);
      call = false;
      continue;
    }
    if (!p.quoted && p.lead === '$') {
      const m = VARIABLE_ASSIGN.exec(p.text);
      if (m) {
        if (m[1] === '') {
          a = a.slice(1);
          call = false;
          continue;
        }
        raise(out, 'partial'); // `$x=git push`: attached form, cannot cleanly separate the command
        return;
      }
    }
    if (p.text === '.' && !p.quoted && a.length > 1) {
      a = a.slice(1); // dot-sourcing, like the call operator
      call = true;
      continue;
    }
    if (p.expands) {
      // `$x args` / `(expr).Foo` / `"text $x"` is an expression statement, not an invocation, unless called
      // with & or `.`. A `$(...)` inside the string was already parsed as commands when the word was read.
      const expression = !call && (p.lead === '$' || p.lead === '(' || p.lead === '@' || isDoubleQuote(p.lead));
      if (!expression) raise(out, 'opaque'); // program to run is unknown
      return;
    }
    const rest = a.slice(1);
    const name = programName(p.text);
    if (name === 'sudo') {
      a = stripOptions(rest, PS_SUDO, out); // Windows sudo
      call = true; // what follows sudo is a command name, never an expression statement
      continue;
    }
    const dynamicArgs = rest.some((w) => w.expands);
    out.commands.push(dynamicArgs ? { argv: a.map((w) => w.text), dynamicArgs: true } : { argv: a.map((w) => w.text) });
    if (SHELLS.has(name)) {
      shellArgs(rest, piped, out, depth, false);
    } else if (name === 'wsl') {
      raise(out, 'partial');
      parseBash(quoteJoin(stripOptions(rest, PS_WSL, out)), out, depth + 1);
    } else if (name === 'iex' || name === 'invoke-expression') {
      raise(out, rest.some((w) => w.expands) ? 'opaque' : 'partial');
      parse(rest.map((w) => w.text).join(' '), out, depth + 1);
    } else if (START_PROCESS.has(name)) {
      raise(out, startProcessFile(rest)?.expands ? 'opaque' : 'partial');
    } else if (DYNAMIC.has(name)) {
      raise(out, 'partial');
    } else if (ALIAS_DEFINITIONS.has(name)) {
      raise(out, 'partial'); // a new name for some program: later words may run it under that name
    } else if (POWERSHELLS.has(name)) {
      powershellArgs(rest, piped, out, depth);
    } else if (name === 'cmd') {
      cmdExe(rest, piped, out, depth);
    }
    return;
  }
  raise(out, 'partial');
}

/** Parameter names are case-insensitive and abbreviable down to a unique prefix. */
const isAbbrev = (given: string, full: string, minLen = 1): boolean => given.length >= minLen && full.startsWith(given);

/** Options of powershell/pwsh that take a value (full name, shortest accepted abbreviation). */
const PS_VALUE_OPTIONS: Array<[string, number]> = [
  ['executionpolicy', 2],
  ['ep', 2],
  ['workingdirectory', 2],
  ['wd', 2],
  ['inputformat', 2],
  ['if', 2],
  ['outputformat', 1],
  ['of', 2],
  ['windowstyle', 1],
  ['version', 1],
  ['configurationname', 2],
  ['cn', 2],
  ['settingsfile', 2],
  ['psconsolefile', 2],
];

export function powershellArgs(args: Word[], piped: boolean, out: SplitResult, depth: number): void {
  let i = 0;
  while (i < args.length) {
    const t = args[i]!.text;
    if (t.length < 2 || (t[0] !== '-' && t[0] !== '/')) break; // first positional word starts the command text
    const colon = t.indexOf(':');
    const name = (colon < 0 ? t.slice(1) : t.slice(1, colon)).toLowerCase();
    if (isAbbrev(name, 'encodedcommand') || isAbbrev(name, 'encodedarguments', 2) || name === 'ec') {
      raise(out, 'opaque'); // base64 payload: nothing to inspect
      return;
    }
    if (isAbbrev(name, 'command')) {
      i++;
      break;
    }
    if (isAbbrev(name, 'file')) return; // runs a script file: not inspected
    i += PS_VALUE_OPTIONS.some(([full, min]) => isAbbrev(name, full, min)) && colon < 0 ? 2 : 1;
  }
  const body = args.slice(i);
  if (!body.length || (body.length === 1 && body[0]!.text === '-')) {
    if (piped || body.length) raise(out, 'partial'); // reads the script from stdin
    return;
  }
  if (body.some((w) => w.expands)) raise(out, 'opaque');
  parse(body.map((w) => w.text).join(' '), out, depth + 1);
}

/**
 * `cmd /c ...`: a different syntax again, so never fully trusted; inner text is still scanned.
 * `%VAR%` / `!VAR!` expansions make the text unknowable (opaque); cmd reading its commands from a
 * pipe or redirect is partial.
 */
export function cmdExe(args: Word[], fedStdin: boolean, out: SplitResult, depth: number): void {
  for (let i = 0; i < args.length; i++) {
    const m = /^\/{1,2}[ckr](.*)$/is.exec(args[i]!.text); // /c, //c, /k, attached /cgit
    if (!m) continue;
    raise(out, 'partial');
    const text = [m[1]!, ...args.slice(i + 1).map((w) => w.text)].filter((s) => s !== '').join(' ');
    if (/%[^%\s]+%|![^!\s]+!/.test(text)) raise(out, 'opaque');
    parse(text, out, depth + 1);
    return;
  }
  if (fedStdin) raise(out, 'partial');
}
