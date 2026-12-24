#!/usr/bin/env node
// scripts/diff-coverage.mjs — P3-1 v8 覆盖率 diff-cover 硬门禁。
//
// 输入：istanbul/v8 格式的 coverage-final.json（由 `vitest --coverage` 产出）与
// `git diff --unified=0` 的变更行集合；按变更行命中的语句与分支计算覆盖率。
//
// 判定：
//   - PR 变更行命中的分支覆盖率 ≥ 85%（默认，可 --branch-threshold 调）；
//   - 纯逻辑目录（`packages/core/src/lang/**`、`units.ts`、`geometry2d/**`）变更可执行行
//     覆盖率 ≥ 90%（默认，可 --line-threshold 调）；
//   - 无可执行的变更行/分支（纯文档、注释、类型声明）→ no-executable-changes 放行；
//   - 覆盖率文件缺失 → E_COVERAGE_MISSING 判红（杜绝静默跳过）。
//
// 用法：
//   node scripts/diff-coverage.mjs --self-test
//   node scripts/diff-coverage.mjs --coverage=out/coverage/core/coverage-final.json --base=origin/main
//   node scripts/diff-coverage.mjs --coverage=<json> --diff=<unified.diff>

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const GIT = process.env.FAIJS_GIT_BIN || 'git'

export const DEFAULT_BRANCH_THRESHOLD = 85
export const DEFAULT_LINE_THRESHOLD = 90
export const DEFAULT_COVERAGE_FILE = 'out/coverage/core/coverage-final.json'
export const PURE_LOGIC_PREFIXES = [
  'packages/core/src/lang/',
  'packages/core/src/units.ts',
  'packages/core/src/geometry2d/',
]

/** 将任意绝对路径/反斜杠归一为相对仓库根的 posix 路径；无法识别返回 null。 */
export function normalizeRepoPath(raw, root = ROOT) {
  if (typeof raw !== 'string') return null
  const posix = raw.replace(/\\/g, '/')
  const rootPosix = root.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  const lower = posix.toLowerCase()
  const idx = lower.lastIndexOf(rootPosix + '/')
  if (idx >= 0) return posix.slice(idx + rootPosix.length + 1)
  // 形式如 C:/repo/packages/... 但 root 不同（自测的合成路径）：截取 packages/... 或 scripts/...
  const m = posix.match(/(?:^|\/)((?:packages|scripts|docs)\/[^?#]+)$/)
  return m ? m[1] : null
}

/** 解析 `git diff --unified=0` 文本，返回 Map<repoRelPath, Set<新增行号>>。 */
export function parseUnifiedDiff(diffText) {
  const result = new Map()
  let curFile = null
  let newLine = 0
  for (const line of String(diffText || '').split(/\r?\n/)) {
    if (line.startsWith('+++ ')) {
      const raw = line.slice(4).trim()
      const stripped = raw === '/dev/null' ? null : raw.replace(/^b\//, '')
      curFile = stripped ? normalizeRepoPath(stripped) : null
      if (curFile) result.set(curFile, new Set())
      newLine = 0
      continue
    }
    if (line.startsWith('--- ') || line.startsWith('diff --git ') || line.startsWith('index ')) continue
    const hunk = line.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (hunk) {
      newLine = Number(hunk[1])
      continue
    }
    if (!curFile || !newLine) continue
    if (line.startsWith('+')) {
      result.get(curFile).add(newLine)
      newLine++
    } else if (line.startsWith('-')) {
      // 删除行不消耗新文件行号
    } else if (line.startsWith(' ')) {
      newLine++
    }
  }
  return result
}

/** 语句/分支位置是否覆盖给定行号（istanbul end 可能缺列，容缺处理）。 */
function spanCoversLine(loc, line) {
  if (!loc?.start?.line) return false
  const start = Number(loc.start.line)
  const end = Number(loc.end?.line ?? start)
  return start <= line && line <= end
}

/** 收集 git diff（base..HEAD）文本；base 不可解析时抛明确错误。 */
export function gitChangedDiff(base) {
  const merge = spawnSync(GIT, ['merge-base', 'HEAD', base], { cwd: ROOT, encoding: 'utf8' })
  if (merge.status !== 0) {
    const err = new Error(`E_DIFF_BASE_MISSING: cannot resolve git merge-base HEAD ${base}`)
    err.code = 'E_DIFF_BASE_MISSING'
    throw err
  }
  const baseSha = merge.stdout.trim()
  const diff = spawnSync(GIT, ['diff', '--unified=0', baseSha, 'HEAD', '--'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  if (diff.status !== 0) {
    const err = new Error(`E_DIFF_FAILED: ${(diff.stderr || '').trim()}`)
    err.code = 'E_DIFF_FAILED'
    throw err
  }
  return diff.stdout
}

/**
 * 计算变更行覆盖结果（纯函数，便于 --self-test 与单测复用）。
 *
 * @param {object} args
 * @param {string} args.diffText - `git diff --unified=0` 文本。
 * @param {Record<string, any>} args.coverage - istanbul coverage-final.json 对象。
 * @param {number} [args.branchThreshold=85]
 * @param {number} [args.lineThreshold=90]
 * @param {string[]} [args.pureLogicPrefixes]
 * @returns {object} 覆盖率明细与 problems 列表。
 */
export function computeDiffCoverage({
  diffText,
  coverage,
  branchThreshold = DEFAULT_BRANCH_THRESHOLD,
  lineThreshold = DEFAULT_LINE_THRESHOLD,
  pureLogicPrefixes = PURE_LOGIC_PREFIXES,
}) {
  if (!coverage || typeof coverage !== 'object') {
    const err = new Error('E_COVERAGE_MISSING: coverage-final.json is missing or invalid')
    err.code = 'E_COVERAGE_MISSING'
    throw err
  }
  const changed = parseUnifiedDiff(diffText)
  // 覆盖率文件 key 可能是绝对路径，按仓库相对路径索引
  const byPath = new Map()
  for (const [absPath, entry] of Object.entries(coverage)) {
    const rel = normalizeRepoPath(absPath)
    if (rel) byPath.set(rel, entry)
  }

  let changedLines = 0
  let executableChangedLines = 0
  let coveredLines = 0
  let pureExecutableLines = 0
  let pureCoveredLines = 0
  let totalBranches = 0
  let coveredBranches = 0
  const files = {}

  for (const [rel, lines] of changed) {
    const entry = byPath.get(rel)
    if (!entry) continue // 非 TS/未纳入 coverage include 的文件
    changedLines += lines.size
    const stmts = entry.statementMap || {}
    const countsS = entry.s || {}
    const branches = entry.branchMap || {}
    const countsB = entry.b || {}
    const lineHit = new Map()
    let fileBranches = 0
    let fileCoveredBranches = 0
    let fileExec = 0
    let fileCovered = 0

    for (const [id, loc] of Object.entries(stmts)) {
      const hit = Number(countsS[id] ?? 0) > 0
      for (const line of lines) {
        if (!spanCoversLine(loc, line)) continue
        if (!lineHit.has(line)) lineHit.set(line, false)
        if (hit) lineHit.set(line, true)
      }
    }
    for (const [id, info] of Object.entries(branches)) {
      const hits = countsB[id]
      const hitList = Array.isArray(hits) ? hits : [hits]
      const locations = info.locations || []
      for (let i = 0; i < hitList.length; i++) {
        const loc = locations[i] || info.loc
        const onChanged = [...lines].some((line) => spanCoversLine(loc, line))
        if (!onChanged) continue
        totalBranches++
        fileBranches++
        // 分支位置所在行也是可执行行（即便命中计数为 0）
        for (const line of lines) if (spanCoversLine(loc, line) && !lineHit.has(line)) lineHit.set(line, false)
        if (Number(hitList[i] ?? 0) > 0) {
          coveredBranches++
          fileCoveredBranches++
          for (const line of lines) if (spanCoversLine(loc, line)) lineHit.set(line, true)
        }
      }
    }
    for (const line of lines) {
      if (!lineHit.has(line)) continue // 注释/空行/类型声明，非可执行行
      fileExec++
      executableChangedLines++
      if (lineHit.get(line)) {
        fileCovered++
        coveredLines++
      }
      if (pureLogicPrefixes.some((p) => rel.startsWith(p))) {
        pureExecutableLines++
        if (lineHit.get(line)) pureCoveredLines++
      }
    }
    if (fileExec || fileBranches) {
      files[rel] = {
        executableLines: fileExec,
        coveredLines: fileCovered,
        branches: fileBranches,
        coveredBranches: fileCoveredBranches,
      }
    }
  }

  const pct = (num, den) => (den === 0 ? 100 : Number(((num / den) * 100).toFixed(2)))
  const branchPct = pct(coveredBranches, totalBranches)
  const linePct = pct(coveredLines, executableChangedLines)
  const pureLinePct = pct(pureCoveredLines, pureExecutableLines)
  const problems = []
  if (totalBranches === 0 && executableChangedLines === 0) {
    return {
      status: 'no-executable-changes',
      changedLines,
      executableChangedLines,
      coveredLines,
      linePct,
      pureExecutableLines,
      pureCoveredLines,
      pureLinePct,
      totalBranches,
      coveredBranches,
      branchPct,
      branchThreshold,
      lineThreshold,
      files,
      problems,
    }
  }
  if (branchPct < branchThreshold) {
    problems.push(
      `E_DIFF_BRANCH_COVERAGE: changed-line branch coverage ${branchPct}% < ${branchThreshold}% ` +
        `(${coveredBranches}/${totalBranches})`,
    )
  }
  if (pureExecutableLines > 0 && pureLinePct < lineThreshold) {
    problems.push(
      `E_DIFF_LINE_COVERAGE: pure-logic changed-line coverage ${pureLinePct}% < ${lineThreshold}% ` +
        `(${pureCoveredLines}/${pureExecutableLines})`,
    )
  }
  return {
    status: problems.length === 0 ? 'ok' : 'failed',
    changedLines,
    executableChangedLines,
    coveredLines,
    linePct,
    pureExecutableLines,
    pureCoveredLines,
    pureLinePct,
    totalBranches,
    coveredBranches,
    branchPct,
    branchThreshold,
    lineThreshold,
    files,
    problems,
  }
}

function makeSyntheticCoverage() {
  const rel = 'packages/core/src/lang/example.ts'
  const abs = `C:/fake/root/${rel}`
  const mk = (lines) => ({
    path: abs,
    statementMap: Object.fromEntries(lines.map((l, i) => [String(i), {
      start: { line: l, column: 0 }, end: { line: l, column: 20 },
    }])),
    s: Object.fromEntries(lines.map((l, i) => [String(i), l <= 10 ? 1 : 0])),
    branchMap: {
      0: { type: 'binary-expr', loc: { start: { line: 2, column: 4 } },
        locations: [{ start: { line: 2, column: 4 } }, { start: { line: 2, column: 10 } }] },
    },
    b: { 0: [1, 1] },
  })
  return { abs, rel, coverage: { [abs]: mk([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) } }
}

function makeDiff(rel, lines) {
  return `diff --git a/${rel} b/${rel}\n--- a/${rel}\n+++ b/${rel}\n` +
    lines.map((l) => `@@ -${l},0 +${l},1 @@\n+line ${l}\n`).join('')
}

export function selfTest() {
  const { abs, rel, coverage } = makeSyntheticCoverage()
  // 1. 变更行 1..10 全命中，分支 2/2 命中 → 通过
  const ok = computeDiffCoverage({ diffText: makeDiff(rel, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), coverage })
  if (ok.status !== 'ok' || ok.branchPct !== 100) throw new Error('self-test: full-coverage diff must pass')

  // 2. 变更行 2 的分支只命中 1/2 → 分支覆盖 50% < 85% 判红，即便行覆盖 100%
  const covHalf = structuredClone(coverage)
  covHalf[abs].b[0] = [1, 0]
  const half = computeDiffCoverage({ diffText: makeDiff(rel, [1, 2, 3]), coverage: covHalf })
  if (half.status !== 'failed' || !half.problems.some((p) => p.includes('E_DIFF_BRANCH_COVERAGE'))) {
    throw new Error('self-test: half-covered branch must fail even with 100% line coverage')
  }

  // 3. 纯逻辑目录变更行 8/10 命中 → 行覆盖 80% < 90% 判红（分支不动）
  const lowLine = computeDiffCoverage({ diffText: makeDiff(rel, [1, 2, 3, 4, 5, 6, 7, 8, 11, 12]), coverage })
  if (lowLine.status !== 'failed' || !lowLine.problems.some((p) => p.includes('E_DIFF_LINE_COVERAGE'))) {
    throw new Error('self-test: pure-logic low line coverage must fail')
  }

  // 4. 无可执行变更行（文件未出现在 coverage 中）→ 放行
  const docsOnly = computeDiffCoverage({ diffText: makeDiff('docs/plans/a.md', [1, 2]), coverage })
  if (docsOnly.status !== 'no-executable-changes') throw new Error('self-test: docs-only diff must pass')

  // 5. 覆盖率对象缺失 → E_COVERAGE_MISSING
  let missing = false
  try { computeDiffCoverage({ diffText: makeDiff(rel, [1]), coverage: null }) } catch (e) {
    missing = e.code === 'E_COVERAGE_MISSING'
  }
  if (!missing) throw new Error('self-test: missing coverage must raise E_COVERAGE_MISSING')

  // 6. 解析 unified diff 时忽略删除行与 ---/+++ 头
  const parsed = parseUnifiedDiff(
    `diff --git a/${rel} b/${rel}\n--- a/${rel}\n+++ b/${rel}\n@@ -10,2 +11,2 @@\n ctx\n-removed\n+added1\n+added2\n`,
  )
  if (JSON.stringify([...parsed.get(rel)]) !== '[12,13]') {
    throw new Error(`self-test: unified diff line tracking failed: ${JSON.stringify([...parsed.get(rel)])}`)
  }
  process.stdout.write('diff-coverage: self-test OK\n')
}

function parseArgs(argv) {
  const args = { thresholds: {} }
  for (const a of argv) {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/)
    if (!m) continue
    const [, key, val] = m
    if (key === 'self-test') args.selfTest = true
    else if (key === 'coverage') args.coverage = val
    else if (key === 'diff') args.diff = val
    else if (key === 'base') args.base = val
    else if (key === 'out') args.out = val
    else if (key === 'branch-threshold') args.branchThreshold = Number(val)
    else if (key === 'line-threshold') args.lineThreshold = Number(val)
  }
  return args
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.selfTest) { selfTest(); return }
  const covPath = path.resolve(ROOT, args.coverage || DEFAULT_COVERAGE_FILE)
  if (!fs.existsSync(covPath)) {
    const err = new Error(`E_COVERAGE_MISSING: ${path.relative(ROOT, covPath)} not found; run coverage collection first`)
    err.code = 'E_COVERAGE_MISSING'
    throw err
  }
  const coverage = JSON.parse(fs.readFileSync(covPath, 'utf8'))
  const diffText = args.diff ? fs.readFileSync(path.resolve(ROOT, args.diff), 'utf8') : gitChangedDiff(args.base || 'origin/main')
  const report = computeDiffCoverage({
    diffText,
    coverage,
    branchThreshold: args.branchThreshold ?? DEFAULT_BRANCH_THRESHOLD,
    lineThreshold: args.lineThreshold ?? DEFAULT_LINE_THRESHOLD,
  })
  if (args.out) fs.writeFileSync(path.resolve(ROOT, args.out), JSON.stringify(report, null, 2) + '\n')
  process.stdout.write(
    `[diff-coverage] status=${report.status} branch=${report.branchPct}% (${report.coveredBranches}/${report.totalBranches}) ` +
    `line=${report.linePct}% pureLine=${report.pureLinePct}% files=${Object.keys(report.files).length}\n`,
  )
  if (report.problems.length) {
    for (const p of report.problems) process.stderr.write(`[diff-coverage] ${p}\n`)
    process.exitCode = 1
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
