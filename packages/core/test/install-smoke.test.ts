/**
 * install-smoke — publish-state npm install smoke test (§8 of the sketch plan).
 *
 * Packs `@faicad/faijs` into a tarball, installs it into an isolated temp
 * directory, and runs the consumer script that exercises the full sketch solve
 * pipeline. This catches publish-state traps that src-level tests miss: missing
 * export subpaths (`./sketch`, `./sketch/node`), missing dist files, ghost deps
 * that only surface outside the monorepo, un-fixed import extensions, and wasm
 * resolution from an installed location.
 *
 * History: the 2026-10-13 merge (commit 68b53f0) moved `test:install` from the
 * deleted `@faicad/faijs-sketch` package to core — in both CI pipelines and in
 * the plan text — but the script, its config and this test were deleted with
 * the package and never re-added, so 4/9 `test:install` could only fail with
 * "Missing script". Restored here for the merged layout (single core tarball).
 *
 * Run via `npm run test:install -w @faicad/faijs` (not in the default suite —
 * it packs and installs, so it is slow).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execFile } from 'node:child_process'

import { existsSync, mkdtempSync, mkdirSync, cpSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

const here = dirname(fileURLToPath(import.meta.url))
const pkgDir = join(here, '..')
const consumerScript = join(pkgDir, 'smoke', 'install-smoke-consumer.mjs')

/** Route npm via npm-cli.js + process.execPath with shell:false (no DEP0190, no Program Files space split). */
const NPM_CLI_CANDIDATES = [
  process.env.npm_execpath,
  join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js'),
].filter((p): p is string => Boolean(p))
const NPM_CLI = NPM_CLI_CANDIDATES.find((p) => existsSync(p))!
const NPM_CMD = process.execPath

const KEEP = process.env.FAIJS_SMOKE_KEEP === '1'
let tmpDir: string

describe('npm install smoke — @faicad/faijs publish state', () => {
beforeAll(async () => {
  // 1. pre-assert: dist/ must exist (CI runs build before tests)
  if (!existsSync(join(pkgDir, 'dist', 'index.js'))) {
    throw new Error('E_SMOKE_NO_DIST: run `npm run build -w @faicad/faijs` first')
  }

  tmpDir = mkdtempSync(join(tmpdir(), 'faijs-install-smoke-'))

  // 2. pack the published tarball into the temp dir
  const pack = await execFileAsync(NPM_CMD, [NPM_CLI, 'pack', '--pack-destination', tmpDir], {
    cwd: pkgDir,
    encoding: 'utf8',
  })
  const tgz = join(tmpDir, pack.stdout.trim().split('\n').pop()!)

  // 3. isolated consumer dir
  const consumerDir = join(tmpDir, 'consumer')
  mkdirSync(consumerDir, { recursive: true })
  writeFileSync(
    join(consumerDir, 'package.json'),
    JSON.stringify(
      {
        name: 'faijs-install-smoke-consumer',
        type: 'module',
        private: true,
        dependencies: { '@faicad/faijs': `file:${tgz}` },
      },
      null,
      2,
    ),
  )

  // 4. npm install (real registry fetch for the tarball's dependencies —
  //    that is the point: ghost deps and unresolvable wasm paths die here)
  await execFileAsync(NPM_CMD, [NPM_CLI, 'install', '--no-audit', '--no-fund', '--loglevel=error'], {
    cwd: consumerDir,
    timeout: 300000,
    encoding: 'utf8',
  })

  // 5. copy consumer script into the install dir (so node resolves node_modules
  //    from the install dir, not the repo root)
  cpSync(consumerScript, join(consumerDir, 'install-smoke-consumer.mjs'))
}, 600000)

afterAll(() => {
  if (tmpDir) {
    if (KEEP) {
      console.log(`SMOKE: kept temp dir at ${tmpDir}`)
    } else {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  }
})
  it('installed package solves a rectangle sketch correctly', async () => {
    const consumerDir = join(tmpDir, 'consumer')
    const { stdout, stderr } = await execFileAsync(process.execPath, ['install-smoke-consumer.mjs'], {
      cwd: consumerDir,
      timeout: 120000,
      encoding: 'utf8',
    })
    expect(stderr).toBe('')
    const summary = JSON.parse(stdout.trim())
    expect(summary.converged).toBe(true)
    expect(summary.bottomLenOk).toBe(true)
    expect(summary.leftLenOk).toBe(true)
    expect(summary.bottomLen).toBeCloseTo(50, 4)
    expect(summary.leftLen).toBeCloseTo(40, 4)
  }, 180000)

  it('installed package builds BREP box, roundtrips STEP, and renders default-font text from packed assets', async () => {
    const consumerDir = join(tmpDir, 'consumer')
    const { stdout, stderr } = await execFileAsync(process.execPath, ['install-smoke-consumer.mjs'], {
      cwd: consumerDir,
      timeout: 180000,
      encoding: 'utf8',
    })
    expect(stderr).toBe('')
    const summary = JSON.parse(stdout.trim().split(/\r?\n/).pop()!)
    expect(summary.boxOk).toBe(true)
    expect(summary.roundtripOk).toBe(true)
    expect(summary.boxVol).toBeCloseTo(6000, 3)
    expect(summary.defaultFontTextOk).toBe(true)
  }, 240000)
})
