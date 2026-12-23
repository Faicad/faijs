#!/usr/bin/env node
/**
 * lint-all — 单一事实源驱动的全包 eslint 门禁（读 quality-manifest 的 LINT_TARGETS）。
 * 直接调 node_modules/eslint/bin/eslint.js，避免 Windows npm/shell glob 与内存问题。
 * 用法：node scripts/lint-all.mjs [--fix]
 */

import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ROOT, LINT_TARGETS } from './quality-manifest.mjs'

const eslintBin = path.join(ROOT, 'node_modules/eslint/bin/eslint.js')
const args = ['--max-old-space-size=8192', eslintBin, ...LINT_TARGETS]
if (process.argv.includes('--fix')) args.push('--fix')
const r = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' })
process.exit(r.status ?? 1)
