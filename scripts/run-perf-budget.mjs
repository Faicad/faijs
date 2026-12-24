#!/usr/bin/env node
/**
 * run-perf-budget — 运行产品性能基准并校验预算（P3-3 nightly 门禁入口）。
 *
 * 先跑 `packages/core/bench/product-budget.ts`（显式引擎 + 解析真值断言）产出
 * `out/perf-budget-result*.json`，再交给 `scripts/check-perf-budget.mjs` 判退化。
 * 基准与预算分离：基准结果写 gitignore 的 out/ 目录，预算 JSON 入库。
 *
 * 用法：
 *   node scripts/run-perf-budget.mjs [--engine=occt|smlib]
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ROOT, PERF_BUDGET_FILE } from './quality-manifest.mjs'
import { checkPerfBudget } from './check-perf-budget.mjs'

const TSX_CLI = path.join(ROOT, 'node_modules/tsx/dist/cli.mjs')
const BENCH = path.join(ROOT, 'packages/core/bench/product-budget.ts')

function main() {
  const argv = process.argv.slice(2)
  const engine = argv.find((a) => a.startsWith('--engine='))?.slice('--engine='.length) || 'occt'
  if (engine !== 'occt' && engine !== 'smlib') {
    console.error(`run-perf-budget: unsupported --engine=${engine}`)
    process.exit(2)
  }
  const resultRel = engine === 'occt' ? 'out/perf-budget-result.json' : `out/perf-budget-result-${engine}.json`
  const resultPath = path.join(ROOT, resultRel)
  fs.mkdirSync(path.dirname(resultPath), { recursive: true })

  const run = spawnSync(process.execPath, [TSX_CLI, BENCH, `--engine=${engine}`, `--out=${resultPath}`], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  })
  if (run.status !== 0) {
    console.error(`run-perf-budget: benchmark FAILED (exit=${run.status})`)
    process.stderr.write((run.stdout || '') + (run.stderr || '') + '\n')
    process.exit(1)
  }

  const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'))
  const budget = JSON.parse(fs.readFileSync(path.join(ROOT, PERF_BUDGET_FILE), 'utf8'))
  const violations = checkPerfBudget(result, budget)
  if (violations.length > 0) {
    console.error(`run-perf-budget: FAILED (${violations.length} violation(s), result=${resultRel})`)
    for (const v of violations) console.error('  ' + v)
    process.exit(1)
  }
  const summary = Object.entries(result.scenarios || {})
    .map(([k, v]) => `${k}=${v.ms.toFixed(1)}ms`)
    .join(', ')
  process.stdout.write(`run-perf-budget: OK — engine=${engine} ${summary} (budget=${PERF_BUDGET_FILE})\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (e) { console.error(e); process.exit(1) }
}
