#!/usr/bin/env node
/**
 * faijs core conformance runner.
 *
 * Runs the shared conformance case set (cases/ops + cases/syntax) against the
 * faijs core runtime (occt-wasm BREP + manifold mesh ports) and writes:
 *   - reports/core.json   (machine-readable report)
 *   - PROGRESS.md         (progress table: passed / failed; gaps are listed as
 *                          temporary and must be resolved — never a final state)
 *
 * Usage (from anywhere):
 *   node packages/tests/conformance/run-core.mjs [--filter <substr>] [--out report.json] [--progress PROGRESS.md]
 */
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime'
import { createNodePorts } from '@faicad/faijs/node'
import { createNodeMeshPorts } from '@faicad/faijs-mesh/node'
import { registerOcctBrepEngine } from '@faicad/faijs/brep/engine/adapters/occt'

const HERE = dirname(fileURLToPath(import.meta.url))
const FAIJS_ROOT = resolve(HERE, '..', '..', '..')
const ASSETS = join(HERE, 'assets')
const DEFAULT_FONT = join(FAIJS_ROOT, 'packages', 'core', 'src', 'assets', 'fonts', 'OpenSans-Regular.ttf')

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const k = argv[i].slice(2)
      const v = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[++i] : true
      out[k] = v
    }
  }
  return out
}
const args = parseArgs(process.argv.slice(2))
const filter = typeof args.filter === 'string' ? args.filter : null
const outPath = resolve(typeof args.out === 'string' ? args.out : join(HERE, 'reports', 'core.json'))
const progressPath = resolve(typeof args.progress === 'string' ? args.progress : join(HERE, 'PROGRESS.md'))

const manifest = JSON.parse(readFileSync(join(HERE, 'manifest.json'), 'utf8'))

/** Collect every diagnostic code carried by a thrown value / failedAt record. */
function collectCodes(err) {
  const codes = new Set()
  const add = (c) => { if (typeof c === 'string' && /^[A-Z][A-Z0-9_]+$/.test(c)) codes.add(c) }
  if (err && typeof err === 'object') {
    add(err.code)
    add(err.ruleId)
    add(err.errorCode)
    const msg = String(err.message ?? '')
    for (const m of msg.matchAll(/\b(?:E|SEC)_[A-Z0-9_]+/g)) add(m[0])
  } else if (typeof err === 'string') {
    for (const m of err.matchAll(/\b(?:E|SEC)_[A-Z0-9_]+/g)) add(m[0])
  }
  return [...codes]
}
function brief(err) {
  const msg = String(err?.message ?? err ?? '').replace(/\s+/g, ' ').trim()
  return msg.length > 220 ? msg.slice(0, 219) + '…' : msg
}

await registerOcctBrepEngine()
// Cases may use repo-relative asset paths (e.g. cad.importStep({ path })); run
// from the faijs repo root so the runner works regardless of caller cwd.
process.chdir(FAIJS_ROOT)

function newRuntime() {
  return createRuntime(
    {
      ...createNodePorts({ assetsDir: ASSETS, defaultFontPath: DEFAULT_FONT }),
      ...createNodeMeshPorts(),
    },
    { mylib: { inc: (x) => x + 1 } },
  )
}

/** Execute one source text; returns { accepted:boolean, codes:string[], detail?:string } */
async function execSource(code) {
  const rt = newRuntime()
  try {
    const r = await rt.execute(code)
    if (r.failedAt) {
      return { accepted: false, codes: collectCodes({ code: r.failedAt.code, message: r.failedAt.message }), detail: `[${r.failedAt.callee}] ${r.failedAt.code ?? ''} ${brief(r.failedAt.message)}` }
    }
    return { accepted: true, codes: [] }
  } catch (e) {
    return { accepted: false, codes: collectCodes(e), detail: `${e?.code ?? 'THROWN'} ${brief(e)}` }
  } finally {
    try { rt.dispose?.() } catch { /* ignore */ }
  }
}

const DEFAULT_LIBS = new Set(['registered-lib'])

// ── ops ──────────────────────────────────────────────────────────────────────
const opsDir = join(HERE, 'cases', 'ops')
const caseFiles = new Set(existsSync(opsDir) ? readdirSync(opsDir).filter((f) => f.endsWith('.fai.js')).map((f) => f.replace(/\.fai\.js$/, '')) : [])
const manifestOps = new Set(manifest.ops)
const missingCases = manifest.ops.filter((n) => !caseFiles.has(n))
const extraCases = [...caseFiles].filter((n) => !manifestOps.has(n))

const opsItems = []
for (const name of manifest.ops) {
  if (filter && !name.includes(filter) && !`ops/${name}`.includes(filter)) continue
  const file = join(opsDir, `${name}.fai.js`)
  if (!existsSync(file)) {
    opsItems.push({ id: `ops/${name}`, name, status: 'failed', detail: 'missing case file' })
    continue
  }
  const t0 = Date.now()
  const r = await execSource(readFileSync(file, 'utf8'))
  opsItems.push({
    id: `ops/${name}`,
    name,
    status: r.accepted ? 'passed' : 'failed',
    detail: r.accepted ? '' : r.detail,
    ms: Date.now() - t0,
  })
  if (!args.quiet) console.log(`${r.accepted ? 'PASS' : 'FAIL'} ops/${name}${r.accepted ? '' : ' :: ' + r.detail}`)
}

// ── syntax ───────────────────────────────────────────────────────────────────
const synDir = join(HERE, 'cases', 'syntax')
const synIds = existsSync(synDir) ? readdirSync(synDir).filter((f) => f.endsWith('.fai.js')).map((f) => f.replace(/\.fai\.js$/, '')).sort() : []
const syntaxItems = []
for (const id of synIds) {
  if (filter && !id.includes(filter)) continue
  const meta = JSON.parse(readFileSync(join(synDir, `${id}.json`), 'utf8'))
  const code = readFileSync(join(synDir, `${id}.fai.js`), 'utf8')
  const unsupportedReq = (meta.requires ?? []).find((r) => !DEFAULT_LIBS.has(r))
  if (unsupportedReq) {
    syntaxItems.push({ id: `syntax/${id}`, id0: id, feature: meta.feature, kind: meta.kind, doc: meta.doc, status: 'gap', detail: `requires ${unsupportedReq}`, expect: meta.expect })
    continue
  }
  const t0 = Date.now()
  const r = await execSource(code)
  let status = 'passed'
  let detail = ''
  if (meta.expect.rejected) {
    if (r.accepted) {
      status = 'failed'
      detail = `expected rejection (${(meta.expect.codes ?? []).join('|') || 'any diagnostic'}) but script was accepted`
    } else if (meta.expect.codes && meta.expect.codes.length > 0 && !meta.expect.codes.some((c) => r.codes.includes(c))) {
      status = 'failed'
      detail = `expected ${meta.expect.codes.join('|')} but got ${r.codes.join('|') || '(no code)'} — ${r.detail ?? ''}`
    } else {
      detail = r.codes.join('|')
    }
  } else if (!r.accepted) {
    status = 'failed'
    detail = r.detail ?? 'rejected'
  }
  syntaxItems.push({ id: `syntax/${id}`, id0: id, feature: meta.feature, kind: meta.kind, doc: meta.doc, status, detail, expect: meta.expect, ms: Date.now() - t0 })
  if (!args.quiet) console.log(`${status.toUpperCase()} syntax/${id}${status === 'passed' ? '' : ' :: ' + detail}`)
}

// ── report ───────────────────────────────────────────────────────────────────
const countBy = (items) => ({
  total: items.length,
  passed: items.filter((i) => i.status === 'passed').length,
  failed: items.filter((i) => i.status === 'failed').length,
  gap: items.filter((i) => i.status === 'gap').length,
})
const opsSummary = countBy(opsItems)
const syntaxSummary = countBy(syntaxItems)
const totalSummary = {
  total: opsSummary.total + syntaxSummary.total,
  passed: opsSummary.passed + syntaxSummary.passed,
  failed: opsSummary.failed + syntaxSummary.failed,
  gap: opsSummary.gap + syntaxSummary.gap,
}
const report = {
  project: 'faijs-core',
  faijsVersion: manifest.faijsVersion,
  generatedAt: new Date().toISOString(),
  filter,
  coverage: { manifestOps: manifest.ops.length, missingCases, extraCases },
  summary: { total: totalSummary, ops: opsSummary, syntax: syntaxSummary },
  ops: { summary: opsSummary, items: opsItems },
  syntax: { summary: syntaxSummary, items: syntaxItems },
}
mkdirSync(dirname(outPath), { recursive: true })
writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n')

// ── progress markdown ────────────────────────────────────────────────────────
function mdTable(headers, rows) {
  const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')
  return [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`),
  ].join('\n')
}
const lines = []
lines.push(`# faijs core conformance 进度表`)
lines.push('')
lines.push(`- 生成时间: ${report.generatedAt}`)
lines.push(`- faijs 版本: ${manifest.faijsVersion}`)
lines.push(`- 运行器: \`packages/tests/conformance/run-core.mjs\`（occt-wasm BREP + manifold mesh ports + assetsDir + 默认字体）`)
lines.push(`- 口径: 通过 = 用例执行成功（无 failedAt / 无抛出），负向语法用例 = 被拒绝且诊断码符合语言契约（\`docs/language-design.md\` §2）；**gap 只是暂时的、必须解决的待办，不是合法终态**`)
lines.push('')
lines.push(`## 总览`)
lines.push('')
lines.push(mdTable(['集合', '总数', '已通过', '失败', '暂时 gap'], [
  ['ops (204 API 最小案例)', opsSummary.total, opsSummary.passed, opsSummary.failed, opsSummary.gap],
  ['syntax (语法特性正/负向)', syntaxSummary.total, syntaxSummary.passed, syntaxSummary.failed, syntaxSummary.gap],
  ['合计', totalSummary.total, totalSummary.passed, totalSummary.failed, totalSummary.gap],
]))
lines.push('')
if (missingCases.length || extraCases.length) {
  lines.push(`- manifest 与用例文件不一致: missing=[${missingCases.join(', ')}] extra=[${extraCases.join(', ')}]`)
  lines.push('')
}
const opsFailed = opsItems.filter((i) => i.status !== 'passed')
lines.push(`## ops 失败 / 暂时 gap（${opsFailed.length}）`)
lines.push('')
if (opsFailed.length === 0) lines.push('无。204 个符号的最小案例全部通过。')
else lines.push(mdTable(['用例', '状态', '诊断'], opsFailed.map((i) => [i.id, i.status === 'gap' ? '暂时 gap' : '失败', i.detail])))
lines.push('')
const synFailed = syntaxItems.filter((i) => i.status !== 'passed')
lines.push(`## syntax 失败 / 暂时 gap（${synFailed.length}）`)
lines.push('')
if (synFailed.length === 0) lines.push('无。全部语法特性正/负向案例通过。')
else lines.push(mdTable(['用例', '特性', '期望', '状态', '诊断'], synFailed.map((i) => [
  i.id,
  i.feature,
  i.expect?.rejected ? `拒绝 ${(i.expect.codes ?? []).join('|') || '(任意诊断)'}` : '接受并执行',
  i.status === 'gap' ? '暂时 gap' : '失败',
  i.detail,
])))
lines.push('')
lines.push(`## syntax 通过明细（${syntaxSummary.passed}）`)
lines.push('')
lines.push(mdTable(['用例', '类型', '特性', '契约出处'], syntaxItems.filter((i) => i.status === 'passed').map((i) => [
  i.id, i.kind === 'positive' ? '正向' : '负向', i.feature, i.doc,
])))
lines.push('')
lines.push(`## ops 通过明细（${opsSummary.passed}）`)
lines.push('')
lines.push(mdTable(['API', '用例', '结果'], opsItems.filter((i) => i.status === 'passed').map((i) => [i.name, i.id, '通过'])))
lines.push('')
mkdirSync(dirname(progressPath), { recursive: true })
writeFileSync(progressPath, lines.join('\n'))

console.log(`\n== faijs-core: total=${totalSummary.total} pass=${totalSummary.passed} fail=${totalSummary.failed} gap=${totalSummary.gap}`)
console.log(`report: ${outPath}`)
console.log(`progress: ${progressPath}`)
process.exitCode = totalSummary.failed > 0 ? 1 : 0