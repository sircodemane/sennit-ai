#!/usr/bin/env node
// The `sennit` command. Only checks the Node.js version, then loads the rest: the rest imports node:sqlite, which an
// older Node lacks or has in another shape, and a static import would fail before any check here could run.
import { nodeTooOld } from './node-version.ts'

const tooOld = nodeTooOld(process.versions.node)
if (tooOld) {
  console.error(tooOld)
  process.exitCode = 1
} else {
  const { run } = await import('./cli-main.ts')
  await run()
}
