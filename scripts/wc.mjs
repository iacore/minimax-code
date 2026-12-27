#!/usr/bin/env bun
// Word count (`wc -w`) of non-verification source code: TypeScript, Civet,
// and Lean under packages/, excluding tests, declarations, and build output.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const root = new URL('../packages', import.meta.url).pathname
const files = []

function walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (/^(test|tests|__tests__|dist|node_modules)$/.test(entry.name)) continue
      walk(p)
    } else if (
      /\.(ts|civet|lean)$/.test(entry.name) &&
      !/\.d\.ts$|\.(test|spec)\.(ts|civet)$/.test(entry.name)
    ) {
      files.push(p)
    }
  }
}

walk(root)
let total = 0
for (let i = 0; i < files.length; i += 500) {
  const result = Bun.spawnSync(['wc', '-w', ...files.slice(i, i + 500)], {
    stdout: 'pipe',
    stderr: 'inherit',
  })
  if (result.exitCode !== 0) process.exit(result.exitCode ?? 1)
  const lines = new TextDecoder().decode(result.stdout).trimEnd().split('\n')
  total += Number.parseInt(lines.at(-1), 10)
}
process.stdout.write(`${total}\n`)
