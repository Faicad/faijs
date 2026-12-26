#!/usr/bin/env node
/**
 * P3-1 full coverage monotonic baseline gate.
 *
 * Reads the core v8 coverage artifact (out/coverage/core/coverage-final.json),
 * computes line/branch/function percentages over packages/core/src, and fails
 * when any metric drops below scripts/coverage-baseline.json.
 *
 * `--write` raises the baseline when metrics improve; it refuses to lower any
 * metric so the baseline is monotonic by construction.
 *
 * Usage:
 *   node scripts/check-coverage-baseline.mjs
 *   node scripts/check-coverage-baseline.mjs --write
 *   node scripts/check-coverage-baseline.mjs --self-test
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DEFAULT_ARTIFACT = 'out/coverage/core/coverage-final.json'
export const DEFAULT_BASELINE = 'scripts/coverage-baseline.json'
export const METRICS = ['lines', 'branches', 'functions', 'statements']

export function computeCoverageMetrics(coverage) {
  let lines = 0, linesCovered = 0
  let branches = 0, branchesCovered = 0
  let functions = 0, functionsCovered = 0
  let statements = 0, statementsCovered = 0
  let files = 0
  for (const [file, data] of Object.entries(coverage ?? {})) {
    const normalized = String(file).replace(/\\/g, '/')
    if (!normalized.includes('/packages/core/src/')) continue
    files++
    for (const hit of Object.values(data.s ?? {})) {
      statements++
      if (hit > 0) statementsCovered++
    }
    for (const hit of Object.values(data.f ?? {})) {
      functions++
      if (hit > 0) functionsCovered++
    }
    for (const counts of Object.values(data.b ?? {})) {
      for (const hit of counts ?? []) {
        branches++
        if (hit > 0) branchesCovered++
      }
    }
    // Istanbul line coverage: a line is covered when at least one statement starting on it ran.
    const lineHits = new Map()
    for (const [id, loc] of Object.entries(data.statementMap ?? {})) {
      const hit = data.s?.[id] ?? 0
      lineHits.set(loc.start.line, Math.max(lineHits.get(loc.start.line) ?? 0, hit))
    }
    for (const hit of lineHits.values()) {
      lines++
      if (hit > 0) linesCovered++
    }
  }
  const pct = (covered, total) => (total === 0 ? 0 : Number(((covered / total) * 100).toFixed(2)))
  return {
    files,
    lines: pct(linesCovered, lines),
    branches: pct(branchesCovered, branches),
    functions: pct(functionsCovered, functions),
    statements: pct(statementsCovered, statements),
    raw: { lines: [linesCovered, lines], branches: [branchesCovered, branches], functions: [functionsCovered, functions], statements: [statementsCovered, statements] },
  }
}

export function compareCoverageBaseline(metrics, baseline) {
  const problems = []
  if (!baseline || typeof baseline !== 'object') return ['E_COVERAGE_BASELINE_INVALID: baseline must be an object']
  for (const key of METRICS) {
    if (typeof baseline[key] !== 'number') { problems.push(`E_COVERAGE_BASELINE_INVALID: missing numeric '${key}'`); continue }
    if (metrics[key] + 1e-9 < baseline[key]) {
      problems.push(`E_COVERAGE_REGRESSED: ${key} ${metrics[key]}% < baseline ${baseline[key]}%`)
    }
  }
  return problems
}

function selfTest() {
  const coverage = {
    'C:/repo/packages/core/src/a.ts': {
      statementMap: { 0: { start: { line: 1 } }, 1: { start: { line: 2 } }, 2: { start: { line: 2 } } },
      s: { 0: 1, 1: 1, 2: 0 },
      f: { 0: 1, 1: 0 },
      b: { 0: [1, 0] },
    },
    'C:/repo/packages/core/test/a.test.ts': { statementMap: {}, s: {}, f: {}, b: {} },
  }
  const m = computeCoverageMetrics(coverage)
  if (m.files !== 1) throw new Error('self-test: only core/src files must count')
  if (m.lines !== 100 || m.branches !== 50 || m.functions !== 50 || m.statements !== 66.67) {
    throw new Error(`self-test: unexpected metrics ${JSON.stringify(m)}`)
  }
  if (compareCoverageBaseline(m, { lines: 90, branches: 50, functions: 50, statements: 60 }).length !== 0) {
    throw new Error('self-test: metrics above baseline must pass')
  }
  if (compareCoverageBaseline(m, { lines: 90, branches: 60, functions: 50, statements: 60 }).length !== 1) {
    throw new Error('self-test: branch regression must fail')
  }
  process.stdout.write('check-coverage-baseline: self-test OK\n')
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--self-test')) { selfTest(); return }
  const write = argv.includes('--write')
  const artifactPath = path.resolve(ROOT, DEFAULT_ARTIFACT)
  const baselinePath = path.resolve(ROOT, DEFAULT_BASELINE)
  if (!fs.existsSync(artifactPath)) {
    console.error(`[coverage-baseline] FAILED: artifact missing at ${DEFAULT_ARTIFACT}`)
    process.exit(1)
  }
  const metrics = computeCoverageMetrics(JSON.parse(fs.readFileSync(artifactPath, 'utf8')))
  if (write) {
    const existing = fs.existsSync(baselinePath) ? JSON.parse(fs.readFileSync(baselinePath, 'utf8')) : null
    if (existing) {
      const regressions = compareCoverageBaseline(metrics, existing)
      if (regressions.length > 0) {
        for (const r of regressions) console.error(`[coverage-baseline] REFUSED: ${r}`)
        process.exit(1)
      }
    }
    const next = {
      schemaVersion: 1,
      scope: 'packages/core/src (v8 coverage, full core/src denominator)',
      lines: metrics.lines,
      branches: metrics.branches,
      functions: metrics.functions,
      statements: metrics.statements,
      calibratedOn: new Date().toISOString().slice(0, 10),
    }
    const note = argv.find((a) => a.startsWith('--note='))?.slice('--note='.length)
    if (note) next.note = note
    fs.writeFileSync(baselinePath, JSON.stringify(next, null, 2) + '\n', 'utf8')
    console.log(`[coverage-baseline] wrote baseline ${JSON.stringify(next)}`)
    return
  }
  const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8'))
  const problems = compareCoverageBaseline(metrics, baseline)
  console.log(`[coverage-baseline] lines=${metrics.lines}% branches=${metrics.branches}% functions=${metrics.functions}% statements=${metrics.statements}% (files=${metrics.files})`)
  if (problems.length > 0) {
    for (const p of problems) console.error(`[coverage-baseline] ${p}`)
    process.exit(1)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}