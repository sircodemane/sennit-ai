/**
 * Hand-run benchmark: how many events per second `SessionLog.append` sustains against a real
 * on-disk database. Not part of the test suite (a timing assertion is flaky on shared CI runners).
 * Run with `npm run bench:session-log`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { openDb, dbFile } from '../server/db/db.ts'
import { migrate } from '../server/db/migrations.ts'
import { SessionLog } from '../server/store/session-log.ts'

const APPENDS = 5000

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sennit-bench-'))
const db = openDb(dbFile(home))
migrate(db, null)
const log = await SessionLog.create(db, home, {
  id: 'bench',
  projectId: 'p1',
  title: 'bench',
  cwd: '/x',
  model: 'm',
  permissionMode: 'default',
  createdAt: '2026-01-01T00:00:00.000Z',
  lastActiveAt: '2026-01-01T00:00:00.000Z',
})
const start = performance.now()
for (let i = 0; i < APPENDS; i++) log.append({ type: 'state', state: 'running' })
const ms = performance.now() - start
console.log(`${APPENDS} appends: ${ms.toFixed(0)} ms (${Math.round((APPENDS / ms) * 1000)} appends/s)`)
await log.close()
db.close()
fs.rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
