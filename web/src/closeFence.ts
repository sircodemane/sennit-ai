/** A line that opens or closes a fenced code block: up to three spaces, then three or more backticks or tildes. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/

/**
 * Closes a fenced code block left open at the end of a draft, so the block being written renders as code with its
 * closing line already in place. Text with every fence closed comes back unchanged.
 */
export function closeOpenFence(text: string): string {
  let open: string | undefined
  let count = 0
  for (const line of text.split('\n')) {
    const m = FENCE.exec(line)
    if (!m) continue
    count++
    open = m[1]
  }
  return count % 2 === 1 ? `${text}\n${open!}` : text
}
