#!/usr/bin/env node
/**
 * P3-5 downstream contract smoke (publish prerequisite).
 *
 * Packs the LOCAL built tarballs of @faicad/faijs and @faicad/faijs-all,
 * installs them into an isolated temp consumer, and runs the shared consumer
 * smoke contract (BREP/STEP/font text/umbrella/CLI). This catches "repo green,
 * packed consumer red" regressions before publishing; publish-all.ps1 invokes
 * it as a hard gate for both dry-run and real publish.
 *
 * Usage:
 *   node scripts/test-downstream-smoke.mjs [--keep] [--no-build-check]
 *   node scripts/test-downstream-smoke.mjs --self-test
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { CONSUMER_SMOKE_MJS, resolveNpmCli } from './pack-smoke.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function run(cmd, args, cwd, timeout = 600_000) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', shell: false, timeout })
  if (r.error || r.status !== 0) {
    throw new Error(`${path.basename(cmd)} ${args.join(' ')} failed (exit=${r.status ?? r.error?.message}):\n${(r.stdout || '').slice(-3000)}\n${(r.stderr || '').slice(-3000)}`)
  }
  return r
}

export function assertBuiltDist(root = ROOT) {
  const required = [
    'packages/core/dist/index.js',
    'packages/faijs-all/index.js',
    'packages/faijs-all/dist-cli/bin.js',
  ]
  for (const rel of required) {
    if (!fs.existsSync(path.join(root, rel))) {
      throw new Error(`E_DOWNSTREAM_SMOKE_NOT_BUILT: missing ${rel} (run a clean build first)`)
    }
  }
}

export function runDownstreamSmoke({ root = ROOT, keep = false, checkBuild = true } = {}) {
  if (checkBuild) assertBuiltDist(root)
  const npmCli = resolveNpmCli()
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'faijs-downstream-smoke-'))
  try {
    fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({
      name: 'faijs-downstream-smoke-consumer',
      version: '1.0.0',
      private: true,
      type: 'module',
    }, null, 2))

    // Pack local built packages into the temp dir (does not dirty package dirs).
    run(process.execPath, [npmCli, 'pack', '--ignore-scripts', '--loglevel=error', path.join(root, 'packages/core')], tmp)
    run(process.execPath, [npmCli, 'pack', '--ignore-scripts', '--loglevel=error', path.join(root, 'packages/faijs-all')], tmp)
    const tgz = fs.readdirSync(tmp).filter((f) => f.endsWith('.tgz'))
    if (tgz.length !== 2) throw new Error(`E_DOWNSTREAM_SMOKE_PACK: expected 2 tarballs, got ${tgz.join(', ')}`)

    run(process.execPath, [
      npmCli, 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error', ...tgz,
    ], tmp)

    fs.writeFileSync(path.join(tmp, 'smoke.mjs'), CONSUMER_SMOKE_MJS, 'utf8')
    const smoke = run(process.execPath, ['smoke.mjs'], tmp, 300_000)
    const summary = (smoke.stdout || '').trim().split(/\r?\n/).pop()
    console.log(`[downstream-smoke] OK tarballs=${tgz.join(', ')} ${summary}`)
    return { tmp, tgz, summary }
  } finally {
    if (!keep) fs.rmSync(tmp, { recursive: true, force: true })
  }
}

function selfTest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'faijs-downstream-selftest-'))
  try {
    let threw = false
    try { assertBuiltDist(tmp) } catch (e) { threw = String(e).includes('E_DOWNSTREAM_SMOKE_NOT_BUILT') }
    if (!threw) throw new Error('self-test: missing dist must fail with E_DOWNSTREAM_SMOKE_NOT_BUILT')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  process.stdout.write('test-downstream-smoke: self-test OK\n')
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  if (process.argv.includes('--self-test')) {
    selfTest()
  } else {
    try {
      runDownstreamSmoke({ keep: process.argv.includes('--keep'), checkBuild: !process.argv.includes('--no-build-check') })
    } catch (e) {
      console.error('[downstream-smoke] FAILED:', e?.message || e)
      process.exit(1)
    }
  }
}