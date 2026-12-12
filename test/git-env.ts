// Vitest setup: run every git command in tests with no global or system config,
// as CI does, so a developer's own identity, hooks path or defaults can't make
// a test pass locally that fails on a clean machine.
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'sennit-gitcfg-'))
const emptyConfig = join(dir, 'gitconfig')
writeFileSync(emptyConfig, '')

process.env.GIT_CONFIG_GLOBAL = emptyConfig
process.env.GIT_CONFIG_NOSYSTEM = '1'
