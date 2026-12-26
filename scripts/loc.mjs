#!/usr/bin/env node
// Source-size gate: non-test TypeScript + Civet lines across packages/.
// Target (goal): under one third of the pre-overhaul baseline (863,095 lines).
import { readdirSync, statSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const BASELINE = 863232
const TARGET = Math.floor(BASELINE / 3)
const root = new URL('../packages', import.meta.url).pathname

const lines = new Map()
function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (/^(test|tests|__tests__|dist|node_modules)$/.test(entry.name)) continue
      walk(p)
    } else if (/\.(ts|civet)$/.test(entry.name) && !/\.d\.ts$|\.test\.ts$/.test(entry.name)) {
      lines.set(p, readFileSync(p, 'utf8').split('\n').length - 1)
    }
  }
}
walk(root)

const total = [...lines.values()].reduce((a, b) => a + b, 0)
const byPackage = new Map()
for (const [path, count] of lines) {
  const pkg = path.slice(root.length + 1).split('/')[0]
  byPackage.set(pkg, (byPackage.get(pkg) ?? 0) + count)
}
console.log(`source lines: ${total} / baseline ${BASELINE} (target < ${TARGET})`)
console.log(`progress: ${(100 * (1 - total / BASELINE)).toFixed(1)}% reduced`)
for (const [pkg, count] of [...byPackage].sort((a, b) => b[1] - a[1]).slice(0, 12))
  console.log(`  ${String(count).padStart(7)} ${pkg}`)
if (process.argv.includes('--gate') && total >= TARGET) {
  console.error(`LOC gate failed: ${total} >= ${TARGET}`)
  process.exitCode = 1
}
