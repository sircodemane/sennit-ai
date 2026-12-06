// Shared types and tiny helpers for the shell splitters. The two splitters keep their own
// scanning rules (quoting, escapes and operators differ); only these are common.

export type SimpleCommand = { argv: string[] };
export type Unclear = 'no' | 'partial' | 'opaque';
export type SplitResult = { commands: SimpleCommand[]; unclear: Unclear };

/** A word after quote removal. `lead` is the first source character of the word. */
export type Word = { text: string; expands: boolean; quoted: boolean; lead: string };

export const MAX_DEPTH = 24;

const RANK: Record<Unclear, number> = { no: 0, partial: 1, opaque: 2 };

/** Raise `result.unclear` to at least `level` (never lowers it). */
export function raise(result: SplitResult, level: Unclear): void {
  if (RANK[level] > RANK[result.unclear]) result.unclear = level;
}

/** Lower-cased program name without directory or `.exe`: `C:\x\Git.EXE` -> `git`. */
export function programName(text: string): string {
  const base = text.slice(Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\')) + 1).toLowerCase();
  return base.endsWith('.exe') ? base.slice(0, -4) : base;
}
