#!/usr/bin/env node
/**
 * Guard: brepkit has been removed from faijs. Active source, tests, scripts and
 * current contract docs must not mention it. Historical records under
 * docs/plans/, docs/analysis/ and docs/bugs/ are excluded.
 *
 * Usage: node scripts/check-no-brepkit.mjs [--self-test]
 */
import { readdirSync, readFileSync, statSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const PATTERN = /brepkit/i
const EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.yaml', '.yml', '.ps1', '.sh', '.rs', '.toml', '.txt', '.html', '.css'])
const SKIP_DIRS = new Set(['node_modules', 'dist', 'out', '.git', '_test-kernels', 'coverage'])
const SKIP_FILES = new Set(['package-lock.json', 'check-no-brepkit.mjs', 'quality-manifest.mjs'])

function scan(root) {
  const hits = []
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      const rel = relative(root, p).replace(/\\/g, '/')
      if (rel === 'docs/plans' || rel === 'docs/analysis' || rel === 'docs/bugs') continue
      const st = statSync(p)
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(name) || name.startsWith('.')) continue
        if (rel === 'scripts/api-surface-snapshot.json') continue
        walk(p)
        continue
      }
      if (SKIP_FILES.has(name)) continue
      if (rel.startsWith('packages/faijs-all/dist-bundled/')) continue
      const ext = name.slice(name.lastIndexOf('.')).toLowerCase()
      if (!EXTS.has(ext)) continue
      if (rel.startsWith('docs/') && rel !== 'docs/' && !/^docs\/[^/]+$/.test(rel)) continue
      if (rel === 'docs/plans' ) continue
      const lines = readFileSync(p, 'utf-8').split(/\r?\n/)
      lines.forEach((line, i) => {
        if (PATTERN.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim().slice(0, 160)}`)
      })
    }
  }
  walk(root)
  return hits
}

function selfTest() {
  const dir = mkdtempSync(join(tmpdir(), 'no-brepkit-'))
  try {
    mkdirSync(join(dir, 'packages/core/src'), { recursive: true })
    mkdirSync(join(dir, 'docs/plans'), { recursive: true })
    writeFileSync(join(dir, 'packages/core/src/ok.ts'), 'export const x = 1\n')
    writeFileSync(join(dir, 'docs/plans/old.md'), 'brepkit historical\n')
    let hits = scan(dir)
    if (hits.length !== 0) throw new Error(`negative case failed: ${hits.join('; ')}`)
    writeFileSync(join(dir, 'packages/core/src/bad.ts'), '// legacy brepkit branch\n')
    hits = scan(dir)
    if (hits.length !== 1) throw new Error(`positive case failed: ${hits.length}`)
    console.log('[check-no-brepkit] self-test ok')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

if (process.argv.includes('--self-test')) {
  selfTest()
  process.exit(0)
}

const hits = scan(ROOT)
if (hits.length > 0) {
  console.error(`[check-no-brepkit] found ${hits.length} reference(s):`)
  for (const h of hits) console.error('  ' + h)
  process.exit(1)
}
console.log('[check-no-brepkit] ok (0 references)')
