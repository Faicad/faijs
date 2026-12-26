#!/usr/bin/env node
/**
 * P3-2 mutation baseline gate.
 *
 * Reads the Stryker JSON report at out/mutation/stryker-report.json, computes
 * the mutation score for the L0 pure-module scope, and enforces:
 *   - score >= minScore (70%)
 *   - score >= scripts/mutation-baseline.json baselineScore (monotonic)
 *
 * Usage:
 *   node scripts/check-mutation-baseline.mjs
 *   node scripts/check-mutation-baseline.mjs --update   (raise baseline only when score improves)
 *   node scripts/check-mutation-baseline.mjs --self-test
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DEFAULT_REPORT = 'out/mutation/stryker-report.json'
export const DEFAULT_BASELINE = 'scripts/mutation-baseline.json'

export function computeMutationScore(report) {
  let killed = 0
  let timeout = 0
  let survived = 0
  let noCoverage = 0
  let ignored = 0
  let compileErrors = 0
  for (const file of Object.values(report?.files ?? {})) {
    for (const m of file?.mutants ?? []) {
      switch (m.status) {
        case 'Killed': killed++; break
        case 'Timeout': timeout++; break
        case 'Survived': survived++; break
        case 'NoCoverage': noCoverage++; break
        case 'Ignored': ignored++; break
        case 'CompileError': compileErrors++; break
        default: break
      }
    }
  }
  const total = killed + timeout + survived + noCoverage
  const score = total === 0 ? 0 : ((killed + timeout) / total) * 100
  return { killed, timeout, survived, noCoverage, ignored, compileErrors, total, score }
}

export function evaluateMutationBaseline(stats, baseline) {
  const problems = []
  if (typeof baseline?.minScore !== 'number' || typeof baseline?.baselineScore !== 'number') {
    problems.push('E_MUTATION_BASELINE_INVALID: baseline needs numeric minScore and baselineScore')
    return { ok: false, problems }
  }
  if (stats.total === 0) problems.push('E_MUTATION_REPORT_EMPTY: no mutants in report')
  if (stats.score < baseline.minScore) {
    problems.push(`E_MUTATION_SCORE_BELOW_FLOOR: ${stats.score.toFixed(2)}% < minScore ${baseline.minScore}%`)
  }
  if (stats.score + 1e-9 < baseline.baselineScore) {
    problems.push(`E_MUTATION_SCORE_REGRESSED: ${stats.score.toFixed(2)}% < baselineScore ${baseline.baselineScore}%`)
  }
  return { ok: problems.length === 0, problems }
}

function selfTest() {
  const report = {
    files: {
      a: { mutants: [{ status: 'Killed' }, { status: 'Timeout' }, { status: 'Survived' }] },
      b: { mutants: [{ status: 'Ignored' }, { status: 'NoCoverage' }] },
    },
  }
  const stats = computeMutationScore(report)
  // killed+timeout=2, total=2+1+1=4 => 50%
  if (stats.killed !== 1 || stats.timeout !== 1 || stats.survived !== 1 || stats.noCoverage !== 1 || stats.total !== 4) {
    throw new Error('self-test: bad mutant counters')
  }
  if (Math.abs(stats.score - 50) > 1e-9) throw new Error(`self-test: bad score ${stats.score}`)
  const base = { minScore: 70, baselineScore: 50 }
  if (evaluateMutationBaseline(stats, base).ok) throw new Error('self-test: below 70% floor must fail')
  if (!evaluateMutationBaseline({ ...stats, score: 88 }, base).ok) throw new Error('self-test: score above floor/baseline must pass')
  if (evaluateMutationBaseline({ ...stats, score: 60 }, { minScore: 50, baselineScore: 80 }).ok) {
    throw new Error('self-test: regression below baseline must fail')
  }
  if (evaluateMutationBaseline({ total: 0, score: 0 }, base).ok) throw new Error('self-test: empty report must fail')
  process.stdout.write('check-mutation-baseline: self-test OK\n')
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--self-test')) { selfTest(); return }
  const update = argv.includes('--update')
  const reportPath = path.resolve(ROOT, DEFAULT_REPORT)
  const baselinePath = path.resolve(ROOT, DEFAULT_BASELINE)
  if (!fs.existsSync(reportPath)) {
    console.error(`[mutation-baseline] FAILED: report missing at ${DEFAULT_REPORT} (run scripts/run-mutation-baseline.mjs first)`)
    process.exit(1)
  }
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'))
  const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
  const stats = computeMutationScore(report)
  if (update) {
    if (stats.score + 1e-9 < baseline.baselineScore) {
      console.error(`[mutation-baseline] REFUSED: score ${stats.score.toFixed(2)}% is lower than baseline ${baseline.baselineScore}% (monotonic only)`)
      process.exit(1)
    }
    const next = { ...baseline, baselineScore: Number(stats.score.toFixed(2)), calibratedOn: new Date().toISOString().slice(0, 10) }
    fs.writeFileSync(baselinePath, JSON.stringify(next, null, 2) + '\n', 'utf8')
    console.log(`[mutation-baseline] updated baselineScore → ${next.baselineScore}%`)
    return
  }
  const result = evaluateMutationBaseline(stats, baseline)
  console.log(`[mutation-baseline] score=${stats.score.toFixed(2)}% killed=${stats.killed} timeout=${stats.timeout} survived=${stats.survived} noCoverage=${stats.noCoverage} baseline=${baseline.baselineScore}% floor=${baseline.minScore}%`)
  if (!result.ok) {
    for (const p of result.problems) console.error(`[mutation-baseline] ${p}`)
    process.exit(1)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}