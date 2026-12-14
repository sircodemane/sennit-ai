/**
 * A line that opens a fenced code block (CommonMark): up to three spaces, then three or more backticks or tildes. A
 * backtick fence's info string has no backtick in it.
 */
const OPENER = /^ {0,3}(?:(`{3,})[^`]*|(~{3,}).*)$/

/**
 * Closes a fenced code block left open at the end of a draft, so the block being written renders as code with its
 * closing line already in place. Text with every fence closed comes back unchanged. Inside a block only a closing
 * fence counts (same character, at least as long, nothing but spaces or tabs after it), so a shorter or different
 * fence inside it, such as a ```ts block quoted inside a ````md one, stays part of the block.
 */
export function closeOpenFence(text: string): string {
  let open: string | undefined
  for (const line of text.split('\n')) {
    if (open === undefined) {
      const m = OPENER.exec(line)
      if (m) open = m[1] ?? m[2]
    } else if (closes(line, open)) {
      open = undefined
    }
  }
  if (open === undefined) return text
  // A text already ending in a newline gets only the fence: no blank line at the end of the block.
  return text.endsWith('\n') ? `${text}${open}` : `${text}\n${open}`
}

function closes(line: string, open: string): boolean {
  const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
  return m !== null && m[1][0] === open[0] && m[1].length >= open.length
}
