/**
 * `.worktreeinclude` rules: .gitignore syntax. Blank and `#` lines are skipped, `!` negates (last match wins),
 * a trailing `/` matches directories only, a leading or middle `/` anchors to the root, `*` and `?` never cross `/`,
 * `**` crosses, `[...]` classes. Paths are relative to the root and use `/` (as git prints them).
 */
export type IncludeRules = { matches(relPath: string, isDir: boolean): boolean; reaches(dirRelPath: string): boolean }

type Rule = { negate: boolean; dirOnly: boolean; re: RegExp; segments: (RegExp | '**')[] }

const SPECIAL = /[.+^${}()|[\]\\*?]/g

/** Regex source for one path segment's glob (no `/` inside). */
function segmentSource(seg: string): string {
  let out = ''
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i]!
    if (c === '\\' && i + 1 < seg.length) {
      out += seg[++i]!.replace(SPECIAL, '\\$&')
    } else if (c === '*') {
      out += '[^/]*'
    } else if (c === '?') {
      out += '[^/]'
    } else if (c === '[') {
      const close = seg.indexOf(']', i + 2)
      if (close === -1) {
        out += '\\['
        continue
      }
      let body = seg.slice(i + 1, close)
      let negate = false
      if (body.startsWith('!') || body.startsWith('^')) {
        negate = true
        body = body.slice(1)
      }
      out += `[${negate ? '^/' : ''}${body.replace(/[\\\]^]/g, '\\$&')}]`
      i = close
    } else {
      out += c.replace(SPECIAL, '\\$&')
    }
  }
  return out
}

function parseLine(raw: string): Rule | undefined {
  let line = raw.replace(/(?<!\\) +$/, '')
  if (line === '' || line.startsWith('#')) return undefined
  let negate = false
  if (line.startsWith('!')) {
    negate = true
    line = line.slice(1)
  }
  let dirOnly = false
  if (line.endsWith('/')) {
    dirOnly = true
    line = line.replace(/\/+$/, '')
  }
  if (!line.includes('/')) line = `**/${line}`
  line = line.replace(/^\/+/, '')
  if (line === '') return undefined
  const parts = line.split('/').filter((s) => s !== '')
  let source = ''
  parts.forEach((seg, i) => {
    const last = i === parts.length - 1
    if (seg === '**') source += last ? '.*' : '(?:.*/)?'
    else source += segmentSource(seg) + (last ? '' : '/')
  })
  return {
    negate,
    dirOnly,
    re: new RegExp(`^${source}$`),
    segments: parts.map((seg) => (seg === '**' ? '**' : new RegExp(`^${segmentSource(seg)}$`))),
  }
}

/** Can the pattern's leading segments (from `pi`) match the directory's segments (from `di`)? */
function prefixMatches(pat: (RegExp | '**')[], dir: string[], pi: number, di: number): boolean {
  if (di === dir.length) return true
  if (pi === pat.length) return false
  const seg = pat[pi]!
  if (seg === '**') return prefixMatches(pat, dir, pi + 1, di) || prefixMatches(pat, dir, pi, di + 1)
  return seg.test(dir[di]!) && prefixMatches(pat, dir, pi + 1, di + 1)
}

export function parseIncludes(text: string): IncludeRules {
  const rules = text.split(/\r?\n/).map(parseLine).filter((r): r is Rule => r !== undefined)

  const decide = (p: string, isDir: boolean): boolean => {
    let result = false
    for (const r of rules) {
      if (r.dirOnly && !isDir) continue
      if (r.re.test(p)) result = !r.negate
    }
    return result
  }

  return {
    matches(relPath, isDir) {
      const segs = relPath.replace(/\/+$/, '').split('/')
      // As in .gitignore, a path inside a matching directory matches too.
      for (let i = 1; i < segs.length; i++) if (decide(segs.slice(0, i).join('/'), true)) return true
      return decide(segs.join('/'), isDir)
    },
    reaches(dirRelPath) {
      const dir = dirRelPath.replace(/\/+$/, '').split('/')
      return rules.some((r) => {
        if (r.negate) return false
        const pat = r.segments
        const first = pat.findIndex((s) => s !== '**')
        if (first === -1) return true
        // A `**/` pattern reaches the directory when the first name after `**/` is one of its segments.
        if (first > 0) return dir.some((d) => (pat[first] as RegExp).test(d))
        return prefixMatches(pat, dir, 0, 0)
      })
    },
  }
}
