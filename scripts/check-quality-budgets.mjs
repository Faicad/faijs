#!/usr/bin/env node
/**
 * check-quality-budgets — 类型逃逸口与裸 `throw new Error` 计数基线守卫（只减不增）。
 *
 * 基线文件 `scripts/quality-budgets.json`（由 `--write` 在计数下降后收紧）：
 *   - `bareThrowNewError`：`packages/core/src/{api,brep}` 中 AST `throw new Error(...)` 计数。
 *     裸 Error 若消息以 `E_XXX:` 开头，建议改用 FaijsError / OpError（本守卫只管计数只减不增）。
 *   - `asUnknownAsInSrc`：所有 `packages 各包 src 目录下` 非测试文件中 `as unknown as T` 双重断言计数。
 *
 * 用法：node scripts/check-quality-budgets.mjs [--write | --self-test]
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { ROOT, QUALITY_BUDGETS_FILE } from './quality-manifest.mjs'

const BUDGET_PATH = path.join(ROOT, QUALITY_BUDGETS_FILE)

function walkTs(dir, filter, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '_test-kernels'].includes(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkTs(p, filter, out)
    else if (filter(e.name)) out.push(p)
  }
  return out
}

export function countEscapeHatchesInSource(content, fileName = 'f.ts') {
  const sf = ts.createSourceFile(fileName, content, ts.ScriptTarget.Latest, true)
  let bareThrowNewError = 0
  let asUnknownAs = 0
  const visit = (n) => {
    if (ts.isThrowStatement(n) && n.expression && ts.isNewExpression(n.expression)) {
      const ex = n.expression.expression
      if (ts.isIdentifier(ex) && ex.text === 'Error') bareThrowNewError++
    }
    if (ts.isAsExpression(n) && ts.isAsExpression(n.expression)) {
      if (n.expression.type.kind === ts.SyntaxKind.UnknownKeyword) asUnknownAs++
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return { bareThrowNewError, asUnknownAs }
}

export function computeBudgetMetrics(root = ROOT) {
  let bareThrowNewError = 0
  let asUnknownAsInSrc = 0
  for (const sub of ['api', 'brep']) {
    for (const f of walkTs(path.join(root, 'packages/core/src', sub), (n) => n.endsWith('.ts') && !n.endsWith('.test.ts'))) {
      bareThrowNewError += countEscapeHatchesInSource(fs.readFileSync(f, 'utf8'), f).bareThrowNewError
    }
  }
  for (const pkg of fs.readdirSync(path.join(root, 'packages'))) {
    for (const f of walkTs(path.join(root, 'packages', pkg, 'src'), (n) => n.endsWith('.ts') && !n.endsWith('.test.ts') && !n.endsWith('.test-d.ts'))) {
      asUnknownAsInSrc += countEscapeHatchesInSource(fs.readFileSync(f, 'utf8'), f).asUnknownAs
    }
  }
  return { bareThrowNewError, asUnknownAsInSrc }
}

export function compareBudgets(current, budget) {
  const problems = []
  const improved = []
  for (const k of ['bareThrowNewError', 'asUnknownAsInSrc']) {
    if (typeof budget[k] !== 'number') { problems.push(`missing budget key ${k}`); continue }
    if (current[k] > budget[k]) problems.push(`${k}: current ${current[k]} exceeds monotonic budget ${budget[k]}`)
    else if (current[k] < budget[k]) improved.push(`${k}: ${budget[k]} -> ${current[k]} (run --write to tighten baseline)`)
  }
  return { problems, improved }
}

/**
 * api-coverage-baseline.json 规模上限（只减不增）：防止 `--generate-baseline`
 * 把新出现的覆盖缺口静默膨胀进基线。L1 缺口数与 L2 未覆盖参数总数都不得超上限。
 */
export function computeApiBaselineSizes(bl) {
  return {
    l1: Array.isArray(bl.l1Missing) ? bl.l1Missing.length : 0,
    l2Params: (Array.isArray(bl.l2Missing) ? bl.l2Missing : []).reduce((s, e) => s + (e.missing?.length ?? 0), 0),
  }
}

export function compareApiCoverageBaselineBudgets(root, caps) {
  const problems = []
  const improved = []
  for (const [dir, cap] of Object.entries(caps || {})) {
    const p = path.join(root, 'packages', dir, 'api-coverage-baseline.json')
    if (!fs.existsSync(p)) { problems.push(`${dir}: api-coverage-baseline.json missing (budget cap exists)`); continue }
    const cur = computeApiBaselineSizes(JSON.parse(fs.readFileSync(p, 'utf8')))
    if (cur.l1 > cap.l1) problems.push(`${dir}: baseline L1 ${cur.l1} exceeds budget cap ${cap.l1} (do not grow baseline)`)
    if (cur.l2Params > cap.l2Params) problems.push(`${dir}: baseline L2 params ${cur.l2Params} exceeds budget cap ${cap.l2Params} (do not grow baseline)`)
    if (cur.l1 < cap.l1 || cur.l2Params < cap.l2Params) improved.push(`${dir}: l1 ${cap.l1}→${cur.l1}, l2Params ${cap.l2Params}→${cur.l2Params} (shrink apiCoverageBaselineMax)`)
  }
  return { problems, improved }
}

function selfTest() {
  const src = `
    // throw new Error('in comment')
    const s = 'throw new Error("in string")'
    throw new Error('real')
    throw new TypeError('not Error')
    const x = v as unknown as string
    const y = v as string
  `
  const r = countEscapeHatchesInSource(src)
  if (r.bareThrowNewError !== 1 || r.asUnknownAs !== 1) throw new Error(`bad AST counts: ${JSON.stringify(r)}`)
  if (compareBudgets({ bareThrowNewError: 5, asUnknownAsInSrc: 5 }, { bareThrowNewError: 4, asUnknownAsInSrc: 6 }).problems.length !== 1) {
    throw new Error('budget increase must fail')
  }
  const bl = { l1Missing: ['a', 'b'], l2Missing: [{ name: 'f', missing: ['x', 'y', 'z'] }] }
  if (computeApiBaselineSizes(bl).l1 !== 2 || computeApiBaselineSizes(bl).l2Params !== 3) throw new Error('bad baseline sizes')
  const capTmp = fs.mkdtempSync(path.join(process.env.TEMP || process.env.TMP || '/tmp', 'faijs-qb-cap-'))
  try {
    fs.mkdirSync(path.join(capTmp, 'packages/p'), { recursive: true })
    fs.writeFileSync(path.join(capTmp, 'packages/p/api-coverage-baseline.json'), JSON.stringify(bl))
    if (compareApiCoverageBaselineBudgets(capTmp, { p: { l1: 1, l2Params: 10 } }).problems.length !== 1) throw new Error('L1 baseline growth must fail cap')
    if (compareApiCoverageBaselineBudgets(capTmp, { p: { l1: 2, l2Params: 2 } }).problems.length !== 1) throw new Error('L2 param baseline growth must fail cap')
    if (compareApiCoverageBaselineBudgets(capTmp, { p: { l1: 2, l2Params: 3 } }).problems.length !== 0) throw new Error('exact cap should pass')
  } finally {
    fs.rmSync(capTmp, { recursive: true, force: true })
  }
  process.stdout.write('check-quality-budgets: self-test OK\n')
}

function main() {
  if (process.argv.includes('--self-test')) { selfTest(); return }
  const current = computeBudgetMetrics(ROOT)
  const existing = fs.existsSync(BUDGET_PATH) ? JSON.parse(fs.readFileSync(BUDGET_PATH, 'utf8')) : {}
  if (process.argv.includes('--write')) {
    fs.writeFileSync(BUDGET_PATH, JSON.stringify({ schemaVersion: 1, ...current, apiCoverageBaselineMax: existing.apiCoverageBaselineMax }, null, 2) + '\n', 'utf8')
    process.stdout.write(`check-quality-budgets: wrote baseline ${JSON.stringify(current)}\n`)
    return
  }
  const { problems, improved } = compareBudgets(current, existing)
  const capRes = compareApiCoverageBaselineBudgets(ROOT, existing.apiCoverageBaselineMax || {})
  problems.push(...capRes.problems)
  improved.push(...capRes.improved)
  if (problems.length) {
    console.error('check-quality-budgets: FAILED')
    for (const p of problems) console.error('  ' + p)
    process.exit(1)
  }
  process.stdout.write(`check-quality-budgets: OK — ${JSON.stringify(current)}${improved.length ? ' | ' + improved.join('; ') : ''}\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (e) { console.error(e); process.exit(1) }
}
