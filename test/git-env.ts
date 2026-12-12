// Vitest setup: run every git command in tests with no global or system config,
// as CI does, so a developer's own identity, hooks path or defaults can't make
// a test pass locally that fails on a clean machine.
import { statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// One fixed, empty file shared by every test file and run, so nothing is left behind per run. It is written only when
// missing or not empty, so test files starting together don't rewrite a file git may be reading.
const emptyConfig = join(tmpdir(), 'sennit-empty-gitconfig')
const size = (() => {
  try {
    return statSync(emptyConfig).size
  } catch {
    return undefined
  }
})()
if (size !== 0) writeFileSync(emptyConfig, '')

process.env.GIT_CONFIG_GLOBAL = emptyConfig
process.env.GIT_CONFIG_NOSYSTEM = '1'
