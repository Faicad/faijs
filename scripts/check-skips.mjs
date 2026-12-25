#!/usr/bin/env node
/**
 * check-skips — 聚焦/跳过测试门禁（D5）。
 *
 * 硬规则：
 *   1. `.only` / `fit(` / `fdescribe(` 零容忍（任何情况下都失败，不进台账）。
 *   2. 所有 `.skip`（it/test/describe.skip）必须用 AST 识别（注释里的 `.skip` 不算），
 *      且其稳定签名 `file + callee + 第一个参数文本` 在 `scripts/skipped-tests-baseline.json`
 *      台账中的出现次数 ≥ 当前代码出现次数。
 *   3. 台账中每条目必须有 `reviewBy`（YYYY-MM-DD）、`rootCauseCode`、`planRef`；台账外
 *      或超额的 `.skip` 直接失败。
 *   4. 所有 vitest 配置文件必须显式 `allowOnly: false`（由 check-quality-manifest-sync 或本守卫校验）。
 *
 * 用法：node scripts/check-skips.mjs [--self-test] [--init-baseline]
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { ROOT, SKIPPED_TESTS_BASELINE_FILE } from './quality-manifest.mjs'

const norm = (p) => p.split(path.sep).join('/')
const BASELINE_PATH = path.join(ROOT, SKIPPED_TESTS_BASELINE_FILE)
const SKIP_KEY = (e) => `${e.file} :: ${e.callee} :: ${e.argText}`
const CROSS_REPO_LEDGER_PATH = path.join(ROOT, 'scripts/cross-repo-contract-ledger.json')
const CROSS_REPO_TARGETS = new Set(['faijs', 'faijs-freecad', 'app_faicad', 'brepkit', 'upstream-FreeCAD'])
const LEDGER_CATEGORIES = new Set(['capability', 'host-contract', 'upstream-skipped', 'deprecated-kernel'])

function walkTestFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '_test-kernels', 'coverage', '.trash-tmp-probes'].includes(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkTestFiles(p, out)
    else if (/\.(test|spec)\.(ts|tsx)$/.test(e.name)) out.push(p)
  }
  return out
}

/** 纯函数：解析一个测试文件源码，返回 { only: [...], skips: [...] }（用于守卫自测与全仓扫描）。 */
export function scanTestSource(fileRel, content) {
  const sf = ts.createSourceFile(fileRel, content, ts.ScriptTarget.Latest, true, fileRel.endsWith('tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const only = []
  const skips = []
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const expr = node.expression
      let isOnly = false
      let isSkip = false
      let calleeText = expr.getText(sf)
      if (ts.isPropertyAccessExpression(expr) && (expr.name.text === 'only' || expr.name.text === 'skip')) {
        isOnly = expr.name.text === 'only'
        isSkip = expr.name.text === 'skip'
      } else if (ts.isIdentifier(expr) && (expr.text === 'fit' || expr.text === 'fdescribe')) {
        isOnly = true
        calleeText = expr.text
      }
      if (isOnly || isSkip) {
        const first = node.arguments[0]
        const argText = first ? first.getText(sf).replace(/\s+/g, ' ').slice(0, 160) : ''
        const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf))
        let emptyBody = false
        if (isSkip) {
          const cb = [...node.arguments].reverse().find((a) => ts.isArrowFunction(a) || ts.isFunctionExpression(a))
          if (cb && cb.body && ts.isBlock(cb.body)) emptyBody = cb.body.statements.length === 0
        }
        const item = { file: norm(fileRel), callee: calleeText, argText, line: pos.line + 1, emptyBody }
        if (isOnly) only.push(item)
        else skips.push(item)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return { only, skips }
}

export function evaluateSkips(currentSkips, onlyItems, baselineEntries, { checkReviewDate = false, today = new Date() } = {}) {
  const errors = []
  for (const o of onlyItems) {
    errors.push(`E_TEST_ONLY_FORBIDDEN: ${o.file}:${o.line} uses forbidden focus ${o.callee}(${o.argText})`)
  }
  const budget = new Map()
  for (const e of baselineEntries || []) {
    const k = SKIP_KEY(e)
    budget.set(k, (budget.get(k) || 0) + 1)
    if (checkReviewDate) {
      if (!e.reviewBy || !/^\d{4}-\d{2}-\d{2}$/.test(e.reviewBy)) errors.push(`E_SKIP_LEDGER_FIELD: bad reviewBy on ${k}`)
      else if (new Date(e.reviewBy + 'T23:59:59Z') < today) errors.push(`E_SKIP_LEDGER_EXPIRED: ${k} reviewBy=${e.reviewBy} overdue`)
      if (!e.rootCauseCode || !e.planRef) errors.push(`E_SKIP_LEDGER_FIELD: missing rootCauseCode/planRef on ${k}`)
    }
  }
  const used = new Map()
  for (const s of currentSkips) {
    if (s.emptyBody) {
      errors.push(`E_EMPTY_SKIPPED_BODY: ${s.file}:${s.line} ${s.callee}(${s.argText}) has an empty callback — port it, migrate it to scripts/cross-repo-contract-ledger.json, or delete it`)
    }
    const k = SKIP_KEY(s)
    const n = used.get(k) || 0
    used.set(k, n + 1)
    if (n >= (budget.get(k) || 0)) {
      errors.push(`E_SKIP_UNREGISTERED: new or over-budget .skip at ${s.file}:${s.line} ${s.callee}(${s.argText})`)
    }
  }
  return errors
}

function scanRepo() {
  const only = []
  const skips = []
  for (const dir of ['packages']) {
    for (const f of walkTestFiles(path.join(ROOT, dir))) {
      const r = scanTestSource(norm(path.relative(ROOT, f)), fs.readFileSync(f, 'utf8'))
      only.push(...r.only)
      skips.push(...r.skips)
    }
  }
  return { only, skips }
}

function initBaseline(currentSkips) {
  // 合并连续出现的同签名条目计数，保留最近的代码行与上下文根因注释作为台账字段。
  const grouped = new Map()
  for (const s of currentSkips) {
    const abs = path.join(ROOT, s.file)
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/)
    const ctx = lines.slice(Math.max(0, s.line - 6), s.line).map((l) => l.trim()).filter(Boolean).join(' ')
    const rcMatch = ctx.match(/(BLOCKED:[A-Za-z0-9-]+|GOTCHA:[^ \n]*|AUTO-CONSTRAIN:[^ \n]*|brepkit)/i)
    const rootCauseCode = rcMatch ? rcMatch[1] : 'HISTORICAL_SKIP_DEBT'
    const key = SKIP_KEY(s)
    const prev = grouped.get(key)
    if (prev) prev.count++
    else {
      grouped.set(key, {
        file: s.file,
        callee: s.callee,
        argText: s.argText,
        count: 1,
        rootCauseCode,
        planRef: 'docs/plans/2026-12-23-test-and-quality-system-improvement-plan.md#p0-6',
        owner: 'faijs-maintainers',
        reviewBy: '2027-03-31',
      })
    }
  }
  const entries = []
  for (const e of [...grouped.values()].sort((a, b) => a.file.localeCompare(b.file))) {
    for (let i = 0; i < e.count; i++) {
      const { count, ...single } = e
      entries.push(single)
    }
  }
  const payload = {
    schemaVersion: 1,
    note: 'Monotonic skip budget ledger (D5). Every .skip must match an entry by (file, callee, argText) count. Do NOT add entries to silence new skips; close tests or obtain maintainer approval with reviewBy.',
    maxSkipCount: currentSkips.length,
    reviewBy: '2027-03-31',
    entries,
  }
  fs.writeFileSync(BASELINE_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8')
  return entries.length
}

function validateCrossRepoLedger(today = new Date()) {
  const errors = []
  if (!fs.existsSync(CROSS_REPO_LEDGER_PATH)) {
    errors.push('E_CROSS_REPO_LEDGER_MISSING: scripts/cross-repo-contract-ledger.json not found')
    return errors
  }
  let parsed
  try { parsed = JSON.parse(fs.readFileSync(CROSS_REPO_LEDGER_PATH, 'utf8')) } catch (e) {
    return [`E_CROSS_REPO_LEDGER_JSON: ${e instanceof Error ? e.message : String(e)}`]
  }
  for (const [i, e] of (parsed.entries || []).entries()) {
    const tag = `entries[${i}] ${e.faijsCase ?? '(missing faijsCase)'}`
    for (const f of ['sourceTest', 'faijsCase', 'targetRepo', 'reason', 'owner', 'hostTestPath', 'reviewBy', 'planRef']) {
      if (!e[f] || typeof e[f] !== 'string') errors.push(`E_CROSS_REPO_LEDGER_FIELD: missing ${f} on ${tag}`)
    }
    if (e.targetRepo && !CROSS_REPO_TARGETS.has(e.targetRepo)) errors.push(`E_CROSS_REPO_LEDGER_FIELD: invalid targetRepo=${e.targetRepo} on ${tag}`)
    if (e.reviewBy && !/^\d{4}-\d{2}-\d{2}$/.test(e.reviewBy)) errors.push(`E_CROSS_REPO_LEDGER_FIELD: bad reviewBy on ${tag}`)
    else if (e.reviewBy && new Date(e.reviewBy + 'T23:59:59Z') < today) errors.push(`E_CROSS_REPO_LEDGER_EXPIRED: ${tag} reviewBy=${e.reviewBy} overdue`)
    if (e.planRef) {
      const rel = e.planRef.split('#')[0]
      if (!fs.existsSync(path.join(ROOT, rel))) errors.push(`E_CROSS_REPO_LEDGER_FIELD: planRef file missing (${rel}) on ${tag}`)
    }
    if (e.status === 'ported-in-host' && e.hostTestPath && !fs.existsSync(path.join(ROOT, e.hostTestPath))) {
      errors.push(`E_CROSS_REPO_LEDGER_FIELD: status=ported-in-host but hostTestPath missing on ${tag}`)
    }
  }
  return errors
}

function validateLedgerFields(entries) {
  const errors = []
  for (const e of entries) {
    const k = SKIP_KEY(e)
    if (e.category !== undefined && !LEDGER_CATEGORIES.has(e.category)) errors.push(`E_SKIP_LEDGER_FIELD: invalid category=${e.category} on ${k}`)
    if (e.targetRepo !== undefined && !CROSS_REPO_TARGETS.has(e.targetRepo)) errors.push(`E_SKIP_LEDGER_FIELD: invalid targetRepo=${e.targetRepo} on ${k}`)
  }
  return errors
}

function selfTest() {
  const base = [{ file: 'test/a.test.ts', callee: 'it.skip', argText: "'known'", count: 1 }]
  const good = scanTestSource('test/a.test.ts', "it.skip('known', () => { expect(1).toBe(1) })\n// it.skip('comment ignored', () => {})\n")
  if (good.skips.length !== 1) throw new Error('comment .skip should not be counted')
  if (evaluateSkips(good.skips, good.only, base).length !== 0) throw new Error('registered skip should pass')
  const empty = scanTestSource('test/a.test.ts', "it.skip('known', () => {})\n")
  if (!evaluateSkips(empty.skips, empty.only, base).some((e) => e.startsWith('E_EMPTY_SKIPPED_BODY'))) throw new Error('empty skip callback must fail')
  const extra = scanTestSource('test/a.test.ts', "it.skip('known', () => { expect(1).toBe(1) })\nit.skip('new', () => { expect(1).toBe(1) })\n")
  if (evaluateSkips(extra.skips, extra.only, base).length === 0) throw new Error('extra skip must fail')
  const only = scanTestSource('test/a.test.ts', "it.only('focused', () => {})\nfit('f', () => {})\n")
  if (only.only.length !== 2 || evaluateSkips([], only.only, base).length !== 2) throw new Error('.only / fit must fail')
  process.stdout.write('check-skips: self-test OK\n')
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--self-test')) { selfTest(); return }
  const { only, skips } = scanRepo()
  if (argv.includes('--init-baseline')) {
    if (BASELINE_PATH && fs.existsSync(BASELINE_PATH) && !argv.includes('--force-rebaseline')) {
      console.error('refuse to overwrite existing scripts/skipped-tests-baseline.json without --force-rebaseline (baseline is monotonic)')
      process.exit(1)
    }
    if (only.length) { console.error('refuse to baseline while .only exists'); process.exit(1) }
    const n = initBaseline(skips)
    process.stdout.write(`check-skips: wrote baseline with ${n} skip entries\n`)
    return
  }
  const baselineDoc = fs.existsSync(BASELINE_PATH)
    ? JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'))
    : { entries: [] }
  const baseline = baselineDoc.entries || []
  // 到期校验开启（台账 reviewBy 为未来合理日期）。
  const errs = evaluateSkips(skips, only, baseline, { checkReviewDate: true, today: new Date() })
  errs.push(...validateLedgerFields(baseline))
  errs.push(...validateCrossRepoLedger())
  if (typeof baselineDoc.maxSkipCount !== 'number' || baselineDoc.maxSkipCount !== baseline.length) {
    errs.push(`E_SKIP_LEDGER_MAX_COUNT: maxSkipCount (${baselineDoc.maxSkipCount}) must equal entries total (${baseline.length})`)
  }
  if (skips.length > (baselineDoc.maxSkipCount ?? baseline.length)) {
    errs.push(`E_SKIP_BUDGET_EXCEEDED: actual skips (${skips.length}) > maxSkipCount (${baselineDoc.maxSkipCount})`)
  }
  if (errs.length) {
    console.error(`check-skips: FAILED (${errs.length} violation(s); current skip count=${skips.length})`)
    for (const e of errs.slice(0, 50)) console.error('  ' + e)
    process.exit(1)
  }
  const actualEmpty = skips.filter((s) => s.emptyBody).length
  process.stdout.write(`check-skips: OK — ${skips.length} registered skip(s) (${actualEmpty} empty-body, target 0), 0 focused tests, budget=${baseline.length}, cross-repo-ledger=${JSON.parse(fs.readFileSync(CROSS_REPO_LEDGER_PATH, 'utf8')).entries.length}\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (e) { console.error(e); process.exit(1) }
}
