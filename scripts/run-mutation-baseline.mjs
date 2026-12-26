#!/usr/bin/env node
/**
 * P3-2 run Stryker for the L0 pure-module scope and enforce the monotonic
 * mutation-score baseline.
 *
 * Usage:
 *   node scripts/run-mutation-baseline.mjs
 *   node scripts/run-mutation-baseline.mjs --update   (raise baseline when improved)
 */
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const NODE = process.execPath
const STRYKER = path.join(ROOT, 'node_modules/@stryker-mutator/core/bin/stryker.js')

const run = spawnSync(NODE, [STRYKER, 'run', 'stryker.config.mjs'], {
  cwd: ROOT,
  stdio: 'inherit',
  env: { ...process.env },
})
if (run.status !== 0) process.exit(run.status ?? 1)

const args = [path.join(ROOT, 'scripts/check-mutation-baseline.mjs')]
if (process.argv.includes('--update')) args.push('--update')
const check = spawnSync(NODE, args, { cwd: ROOT, stdio: 'inherit', env: process.env })
process.exit(check.status ?? 1)