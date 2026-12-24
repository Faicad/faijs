#!/usr/bin/env node
/**
 * gen-bare-error-allowlist — keep `scripts/no-bare-error-allowlist.json` in sync
 * with the actual per-file bare `throw new Error` counts in `packages/core/src/{api,brep}`.
 *
 * Usage:
 *   node scripts/gen-bare-error-allowlist.mjs --write   # recompute (only use after converting call sites)
 *   node scripts/gen-bare-error-allowlist.mjs           # check that every entry matches actual count
 */

import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { ROOT } from './quality-manifest.mjs'

const ALLOWLIST = path.join(ROOT, 'scripts', 'no-bare-error-allowlist.json')
const DIRS = ['packages/core/src/api', 'packages/core/src/brep']

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts')) out.push(p)
  }
  return out
}

export function computeBareErrorCounts(root = ROOT) {
  const counts = {}
  for (const sub of DIRS) {
    for (const f of walk(path.join(root, sub))) {
      const sf = ts.createSourceFile(f, fs.readFileSync(f, 'utf8'), ts.ScriptTarget.Latest, true)
      let n = 0
      const visit = (node) => {
        if (
          ts.isThrowStatement(node) &&
          node.expression &&
          ts.isNewExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === 'Error'
        ) n++
        ts.forEachChild(node, visit)
      }
      visit(sf)
      if (n > 0) counts[path.relative(root, f).split(path.sep).join('/')] = n
    }
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)))
}

const current = computeBareErrorCounts()
if (process.argv.includes('--write')) {
  fs.writeFileSync(ALLOWLIST, JSON.stringify(current, null, 2) + '\n')
  console.log(`gen-bare-error-allowlist: wrote ${Object.keys(current).length} files, ${Object.values(current).reduce((a, b) => a + b, 0)} sites`)
} else {
  const old = JSON.parse(fs.readFileSync(ALLOWLIST, 'utf8'))
  const problems = []
  for (const [k, v] of Object.entries(old)) if (current[k] !== v) problems.push(`${k}: allowlist ${v} vs actual ${current[k] ?? 0}`)
  for (const k of Object.keys(current)) if (!(k in old)) problems.push(`${k}: missing allowlist entry (actual ${current[k]})`)
  if (problems.length) {
    console.error(`gen-bare-error-allowlist: ${problems.length} mismatch(es)\n  ` + problems.join('\n  '))
    process.exit(1)
  }
  console.log(`gen-bare-error-allowlist: OK — ${Object.keys(current).length} files, ${Object.values(current).reduce((a, b) => a + b, 0)} sites`)
}
