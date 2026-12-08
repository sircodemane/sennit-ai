import type { DiffFile, DiffLine } from '../../shared/workflow.ts'

export const MAX_FILE_LINES = 2000

type Hunk = DiffFile['hunks'][number]

function stripPrefix(p: string, prefix: 'a/' | 'b/'): string {
  const clean = p.replace(/\t.*$/, '')
  return clean.startsWith(prefix) ? clean.slice(2) : clean
}

// "diff --git a/X b/Y": names can contain spaces, so prefer the symmetric split (same name both sides).
function headerPaths(rest: string): { oldPath: string; newPath: string } {
  if (rest.length % 2 === 1) {
    const half = (rest.length - 1) / 2
    if (rest[half] === ' ') {
      const a = rest.slice(0, half)
      const b = rest.slice(half + 1)
      if (a.startsWith('a/') && b.startsWith('b/') && a.slice(2) === b.slice(2)) return { oldPath: a.slice(2), newPath: b.slice(2) }
    }
  }
  const i = rest.lastIndexOf(' b/')
  if (i < 0) return { oldPath: stripPrefix(rest, 'a/'), newPath: stripPrefix(rest, 'a/') }
  return { oldPath: stripPrefix(rest.slice(0, i), 'a/'), newPath: stripPrefix(rest.slice(i + 1), 'b/') }
}

export function parseDiff(text: string, maxFileLines = MAX_FILE_LINES): DiffFile[] {
  const out: DiffFile[] = []
  let file: DiffFile | null = null
  let oldPath = ''
  let renameFrom: string | undefined
  let renameTo: string | undefined
  let devNullOld = false
  let devNullNew = false
  let hunk: Hunk | null = null
  let hunkLines = 0

  const finish = () => {
    if (!file) return
    if (renameFrom !== undefined && renameTo !== undefined) {
      file.status = 'renamed'
      file.oldPath = renameFrom
      file.path = renameTo
    } else if (devNullOld) file.status = 'added'
    else if (devNullNew) {
      file.status = 'deleted'
      file.path = oldPath
    }
    out.push(file)
    file = null
  }

  for (const raw of text.split('\n')) {
    const line: string = raw.endsWith('\r') && !hunk ? raw.slice(0, -1) : raw
    if (line.startsWith('diff --git ')) {
      finish()
      const p = headerPaths(line.slice('diff --git '.length))
      oldPath = p.oldPath
      renameFrom = renameTo = undefined
      devNullOld = devNullNew = false
      hunk = null
      hunkLines = 0
      file = { path: p.newPath, status: 'modified', added: 0, removed: 0, binary: false, tooLarge: false, hunks: [] }
      continue
    }
    if (!file) continue

    if (line.startsWith('@@')) {
      hunk = { header: line, lines: [] }
      if (!file.tooLarge) file.hunks.push(hunk)
      continue
    }
    if (hunk) {
      const kind = line[0]
      if (kind !== '+' && kind !== '-' && kind !== ' ') continue // "\ No newline at end of file", trailing blank
      if (kind === '+') file.added++
      else if (kind === '-') file.removed++
      if (!file.tooLarge && ++hunkLines > maxFileLines) {
        file.tooLarge = true
        file.hunks = []
      }
      if (!file.tooLarge) hunk.lines.push({ kind, text: line.slice(1) } as DiffLine)
      continue
    }

    // extended headers, before the first hunk
    if (line.startsWith('rename from ')) renameFrom = line.slice('rename from '.length)
    else if (line.startsWith('rename to ')) renameTo = line.slice('rename to '.length)
    else if (line.startsWith('--- ')) {
      if (line === '--- /dev/null') devNullOld = true
      else oldPath = stripPrefix(line.slice(4), 'a/')
    } else if (line.startsWith('+++ ')) {
      if (line === '+++ /dev/null') devNullNew = true
      else file.path = stripPrefix(line.slice(4), 'b/')
    } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) file.binary = true
    else if (line.startsWith('new file mode')) devNullOld = true
    else if (line.startsWith('deleted file mode')) devNullNew = true
  }
  finish()
  return out
}
