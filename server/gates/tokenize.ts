// Shared types and tiny helpers for the shell splitters. The two splitters keep their own
// scanning rules (quoting, escapes and operators differ); only these are common.

/**
 * `dynamicArgs` is set when some argument is only known at run time: an unquoted expansion in a
 * non-program word, or arguments supplied on stdin (xargs). It does not raise `unclear`; the gate
 * engine treats a rule-matching program with `dynamicArgs` as an ask for that rule.
 */
export type SimpleCommand = { argv: string[]; dynamicArgs?: true };
export type Unclear = 'no' | 'partial' | 'opaque';
export type SplitResult = { commands: SimpleCommand[]; unclear: Unclear };

/**
 * A word after quote removal. `lead` is the first source character of the word. `glob` is set
 * when the word holds an unquoted pattern character (`*`, `?`, or a `[...]` class), so the text
 * as written is not what runs.
 */
export type Word = { text: string; expands: boolean; quoted: boolean; lead: string; glob?: boolean };

export const MAX_DEPTH = 24;

const RANK: Record<Unclear, number> = { no: 0, partial: 1, opaque: 2 };

/** Raise `result.unclear` to at least `level` (never lowers it). */
export function raise(result: SplitResult, level: Unclear): void {
  if (RANK[level] > RANK[result.unclear]) result.unclear = level;
}

/** Executable suffixes a program name is compared without (case-insensitive). */
export const PROGRAM_SUFFIXES = ['exe', 'cmd', 'bat', 'com'];
const SUFFIX = new RegExp(`\\.(?:${PROGRAM_SUFFIXES.join('|')})$`);

/**
 * Lower-cased program name without directory or an executable suffix: `C:\x\Git.EXE` -> `git`.
 * The one helper for this: the splitters and the gate engine must agree on it.
 */
export function programName(text: string): string {
  const base = text.slice(Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\')) + 1).toLowerCase();
  return base.replace(SUFFIX, '');
}
