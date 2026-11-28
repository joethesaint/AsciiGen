// The one standard check (npm run check): syntax-check web_interface/app.js and web_interface/engine/*.js
// with `node --check`, then run `npm test`. Stops at the first failure. Plain Node, so it runs the
// same on Windows and Linux (the glob is expanded here, not by the shell).
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const isWin = process.platform === 'win32'
const engine = readdirSync(path.join(root, 'web_interface', 'engine')).filter(f => f.endsWith('.js')).sort()
const files = ['web_interface/app.js', ...engine.map(f => `web_interface/engine/${f}`)]

const run = (label, cmd, args, shell = false) => {
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell })
  if (r.status !== 0) { console.log(`[check] ${label}: FAIL (exit ${r.status ?? r.signal}). Stopped at the first failure.`); process.exit(1) }
}

for (const f of files) run(`node --check ${f}`, process.execPath, ['--check', f])
console.log(`[check] node --check: PASS (${files.length} files: app.js + engine/*.js)`)
run('npm test', isWin ? 'npm.cmd' : 'npm', ['test'], isWin)
console.log('[check] ALL PASSED: node --check, npm test')
