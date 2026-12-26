#!/usr/bin/env node
/**
 * check-perf-budget — 产品性能预算比较器（方案 P3-3）。
 *
 * 判定规则：某场景耗时 > baselineMs * maxRegressionRatio **且** 绝对增量 >
 * minAbsoluteRegressionMs 时判退化（同时防 20% 比例回退与短场景毫秒级抖动误报）。
 * 场景集合、引擎能力缺口 expectedSkipped 与预算基线全部来自 scripts/perf-budget.json，
 * 缺场景 / 多场景 / 跳过集合漂移一律判红，杜绝「静默跳过慢场景让门禁变绿」。
 *
 * 用法：
 *   node scripts/check-perf-budget.mjs --result=out/perf-budget-result.json --budget=scripts/perf-budget.json
 *   node scripts/check-perf-budget.mjs --self-test
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROOT, PERF_BUDGET_FILE } from './quality-manifest.mjs'

const DEFAULT_BUDGET = path.join(ROOT, PERF_BUDGET_FILE)

/** 固定基准机匹配：CPU 型号包含关系 + 内存 ±10%，或显式 FAIJS_BENCHMARK_MACHINE_ID。 */
export function isCalibrationMachine(machine, env = process.env, system = { cpus: os.cpus(), totalmem: os.totalmem() }) {
  if (!machine) return true
  if (env.FAIJS_BENCHMARK_MACHINE_ID) return env.FAIJS_BENCHMARK_MACHINE_ID === machine.id
  const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '')
  const cpu = norm(system.cpus?.[0]?.model)
  const expectedCpu = norm(machine.cpuModel)
  if (!expectedCpu || !cpu.includes(expectedCpu)) return false
  const memGb = system.totalmem / 1024 ** 3
  return machine.memoryGb ? Math.abs(memGb - machine.memoryGb) <= machine.memoryGb * 0.1 : true
}

export function checkPerfBudget(result, budget, options = {}) {
  const violations = []
  if (result?.schemaVersion !== 1) {
    violations.push(`E_PERF_SCHEMA: result schemaVersion=${result?.schemaVersion}, expected 1`)
    return violations
  }
  const cfg = budget?.engines?.[result.engine]
  if (!cfg) {
    violations.push(`E_PERF_ENGINE_UNKNOWN: no budget configured for engine '${result.engine}'`)
    return violations
  }
  const strict = budget.calibrationMachine
    ? (options.machineMatches ?? isCalibrationMachine(budget.calibrationMachine))
    : true
  const ratio = strict ? budget.maxRegressionRatio : (budget.sharedRunnerSentinel?.maxRegressionRatio ?? budget.maxRegressionRatio)
  const minAbs = strict ? budget.minAbsoluteRegressionMs : (budget.sharedRunnerSentinel?.minAbsoluteRegressionMs ?? budget.minAbsoluteRegressionMs)
  if (!(ratio > 1) || !(minAbs >= 0)) {
    violations.push('E_PERF_BUDGET_INVALID: maxRegressionRatio must be > 1 and minAbsoluteRegressionMs >= 0')
    return violations
  }

  const expected = Object.keys(cfg.scenarios || {}).sort()
  const actual = Object.keys(result.scenarios || {}).sort()
  for (const name of expected) {
    const r = result.scenarios?.[name]
    const b = cfg.scenarios[name]?.baselineMs
    if (!r || !Number.isFinite(r.ms) || !Number.isFinite(b)) {
      violations.push(`${name}: E_PERF_MISSING_SCENARIO (expected a measured result)`)
      continue
    }
    const limit = b * ratio
    if (r.ms > limit && r.ms - b > minAbs) {
      violations.push(
        `${name}: E_PERF_REGRESSION ${r.ms.toFixed(1)}ms > ${limit.toFixed(1)}ms ` +
          `(baseline ${b.toFixed(1)}ms, +${((r.ms / b - 1) * 100).toFixed(1)}%)`,
      )
    }
  }
  for (const name of actual) {
    if (!expected.includes(name)) violations.push(`${name}: E_PERF_UNEXPECTED_SCENARIO`)
  }

  const skipped = Object.keys(result.skipped || {}).sort()
  const expectedSkipped = [...(cfg.expectedSkipped || [])].sort()
  if (JSON.stringify(skipped) !== JSON.stringify(expectedSkipped)) {
    violations.push(
      `E_PERF_SKIPPED_DRIFT: skipped=[${skipped.join(', ')}] expected=[${expectedSkipped.join(', ')}]`,
    )
  }
  return violations
}

function selfTest() {
  const budget = {
    schemaVersion: 1,
    maxRegressionRatio: 1.2,
    minAbsoluteRegressionMs: 10,
    engines: {
      occt: {
        scenarios: { booleanChain: { baselineMs: 60 }, meshTessellation: { baselineMs: 28 } },
        expectedSkipped: [],
      },
      smlib: {
        scenarios: { booleanChain: { baselineMs: 30 } },
        expectedSkipped: ['stepRoundtrip'],
      },
    },
  }
  const ok = {
    schemaVersion: 1,
    engine: 'occt',
    scenarios: { booleanChain: { ms: 66 }, meshTessellation: { ms: 30 } },
    skipped: {},
  }
  if (checkPerfBudget(ok, budget).length !== 0) throw new Error('clean result should pass')

  const regressed = { ...ok, scenarios: { ...ok.scenarios, booleanChain: { ms: 80 } } }
  if (!checkPerfBudget(regressed, budget).some((v) => v.includes('booleanChain: E_PERF_REGRESSION'))) {
    throw new Error('>20% + >10ms regression must be caught')
  }
  const smallJitter = { ...ok, scenarios: { ...ok.scenarios, meshTessellation: { ms: 30.5 } } }
  if (checkPerfBudget(smallJitter, budget).length !== 0) {
    throw new Error('+20% but <10ms absolute jitter must not be a false positive')
  }
  const missing = { ...ok, scenarios: { booleanChain: { ms: 60 } } }
  if (!checkPerfBudget(missing, budget).some((v) => v.includes('E_PERF_MISSING_SCENARIO'))) {
    throw new Error('missing scenario must be caught')
  }
  const skippedDrift = { ...ok, skipped: { stepRoundtrip: 'suddenly unsupported' } }
  if (!checkPerfBudget(skippedDrift, budget).some((v) => v.includes('E_PERF_SKIPPED_DRIFT'))) {
    throw new Error('new skip must be caught')
  }
  const smlib = {
    schemaVersion: 1,
    engine: 'smlib',
    scenarios: { booleanChain: { ms: 32 } },
    skipped: { stepRoundtrip: 'known gap' },
  }
  if (checkPerfBudget(smlib, budget).length !== 0) throw new Error('declared engine capability gap should pass')

  const machineBudget = {
    ...budget,
    calibrationMachine: { id: 'm1', cpuModel: 'Pentium Gold 6500Y', memoryGb: 8 },
    sharedRunnerSentinel: { maxRegressionRatio: 2.5, minAbsoluteRegressionMs: 50 },
  }
  const mid = { ...ok, scenarios: { ...ok.scenarios, booleanChain: { ms: 100 } } }
  if (checkPerfBudget(mid, machineBudget, { machineMatches: true }).length === 0) {
    throw new Error('calibration machine must use strict budget')
  }
  if (checkPerfBudget(mid, machineBudget, { machineMatches: false }).length !== 0) {
    throw new Error('shared runner must use loose sentinel budget')
  }
  if (!isCalibrationMachine({ cpuModel: 'Intel(R) Pentium(R) CPU GOLD 6500Y', memoryGb: 8 }, {}, { cpus: [{ model: 'Intel(R) Pentium(R) CPU GOLD 6500Y' }], totalmem: 8 * 1024 ** 3 })) {
    throw new Error('calibration machine matching failed')
  }
  process.stdout.write('check-perf-budget: self-test OK\n')
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--self-test')) { selfTest(); return }
  const resultArg = argv.find((a) => a.startsWith('--result='))?.slice('--result='.length)
  const budgetArg = argv.find((a) => a.startsWith('--budget='))?.slice('--budget='.length)
  if (!resultArg) {
    console.error('check-perf-budget: missing --result=<path>')
    process.exit(2)
  }
  const result = JSON.parse(fs.readFileSync(path.resolve(ROOT, resultArg), 'utf8'))
  const budget = JSON.parse(fs.readFileSync(budgetArg ? path.resolve(ROOT, budgetArg) : DEFAULT_BUDGET, 'utf8'))
  const violations = checkPerfBudget(result, budget)
  if (violations.length > 0) {
    console.error(`check-perf-budget: FAILED (${violations.length} violation(s))`)
    for (const v of violations) console.error('  ' + v)
    process.exit(1)
  }
  const summary = Object.entries(result.scenarios || {})
    .map(([k, v]) => `${k}=${v.ms.toFixed(1)}ms`)
    .join(', ')
  process.stdout.write(`check-perf-budget: OK — engine=${result.engine} ${summary}\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (e) { console.error(e); process.exit(1) }
}
