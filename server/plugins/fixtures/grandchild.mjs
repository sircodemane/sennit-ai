// Starts a grandchild that never exits, writes its pid to the file argv[2] (whole, by rename), then never exits itself.
import { spawn } from 'node:child_process'
import { renameSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const file = process.argv[2]
const grandchild = spawn(process.execPath, [fileURLToPath(new URL('./forever.mjs', import.meta.url))], { stdio: 'ignore' })
grandchild.on('spawn', () => {
  writeFileSync(`${file}.tmp`, String(grandchild.pid))
  renameSync(`${file}.tmp`, file)
})
setInterval(() => {}, 1_000_000)
