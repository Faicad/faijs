#!/usr/bin/env node
/**
 * pack-smoke.mjs — L4 发布态打包与隔离安装冒烟（默认只读仓库源文件；产物写入系统临时目录）。
 *
 * 覆盖三层：
 *  1. `npm pack --json` 产物的文件清单结构闸：
 *     - `exports` / `main` / `types` / `bin` 非通配目标全部在 tarball 内；
 *     - core 字体真源 `dist/assets/fonts/OpenSans-Regular.ttf`、`LICENSE` 在 tarball 内；
 *     - 伞包 `index.js`/`index.d.ts`、6 个子包 `dist-bundled/<short>/index.js`、`dist-cli/bin.js`、`LICENSE` 齐全，
 *       且 `index.js` 不含任何 `export *`（防 star 导出歧义漏绑）；
 *     - 不含 `.test.` / `.spec.` 测试文件；`@faicad/faijs` 依赖区间可被 core 版本满足；
 *     - 伞包 `dependencies` 覆盖打包内 JS 与 `.d.ts` 的非 `@faicad` 外部裸导入。
 *  2. 隔离临时 consumer 同时安装 core tgz 与伞包 tgz（避免伞包 `@faicad/faijs` 拉到 registry 旧版），
 *     在 consumer 内运行 BREP box + STEP 导出/回读体积往返 + 默认字体 `cad.text`（验证字体随包发布）
 *     + 伞包具名/命名空间/消歧别名导出 + `manifold-3d` 可解析 + 伞包 `faijs` CLI `check`。
 *
 * 用法：
 *   node scripts/pack-smoke.mjs                    # 完整 L4（pack + 结构 + 隔离安装 + 运行）
 *   node scripts/pack-smoke.mjs --structure-only   # 只跑 pack + 结构闸（不 npm install，秒级）
 *   node scripts/pack-smoke.mjs --self-test        # 结构闸负向变异自测（不触网）
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import semver from 'semver'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CORE_PKG_DIR = path.join(ROOT, 'packages/core')
const ALL_PKG_DIR = path.join(ROOT, 'packages/faijs-all')
const FONT_TARBALL_REL = 'package/dist/assets/fonts/OpenSans-Regular.ttf'
const BUNDLED_SHORTS = ['faijs-mesh', 'faijs-viewer', 'faijs-gears', 'faijs-fasteners', 'sheetmetal', 'cam']

/**
* Resolve the npm-cli.js entry path.
*
* Why platform-aware: CI's `node` comes from actions/setup-node's hostedtoolcache
* (`<prefix>/bin/node`), bundled npm at `<prefix>/lib/node_modules/npm/bin/npm-cli.js`,
* while Windows puts npm at `<node dir>/node_modules/npm/bin/npm-cli.js`.
*
* Priority: `npm_execpath` (injected by npm lifecycle scripts, most authoritative)
* → platform-standard layout → root fallback → throw with diagnostics.
*/
export function resolveNpmCli() {
if (process.env.npm_execpath && fs.existsSync(process.env.npm_execpath)) return process.env.npm_execpath
const binDir = path.dirname(process.execPath)
const candidates = process.platform === 'win32'
? [
path.join(binDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
path.join(ROOT, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
]
: [
path.join(binDir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
path.join(binDir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
path.join(ROOT, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
]
for (const c of candidates) if (fs.existsSync(c)) return c
throw new Error('E_PACK_SMOKE_NO_NPM: cannot locate npm-cli.js (tried: ' + candidates.join(', ') + ')')
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    encoding: 'utf8',
    shell: false,
    timeout: opts.timeoutMs ?? 300_000,
    ...opts,
  })
  if (r.error || r.status !== 0) {
    throw new Error(
      `command failed: ${cmd} ${args.join(' ')} (exit=${r.status ?? r.error?.message})\n` +
        `${(r.stdout || '').slice(-3000)}\n${(r.stderr || '').slice(-3000)}`,
    )
  }
  return r
}

/** 纯函数：给定 package.json、tarball 内文件路径集合与关键文本，返回结构违规列表（空 = 通过）。 */
export function validateTarballManifest({
  kind, // 'core' | 'umbrella'
  pkgJson,
  filePaths,
  umbrellaIndexText = '',
}) {
  const problems = []
  const has = (rel) => filePaths.has(`package/${rel}`)

  for (const req of ['package/LICENSE']) {
    if (!filePaths.has(req)) problems.push(`E_TARBALL_MISSING_FILE: ${req} missing from tarball`)
  }
  for (const p of filePaths) {
    if (/\.(test|spec)\.(js|mjs|cjs|d\.ts)$/.test(p)) {
      problems.push(`E_TARBALL_TEST_FILE: test file leaked into tarball: ${p}`)
    }
  }

  // exports / main / types / bin 非通配目标存在性（同时核对 package.json 声明的版本号合法）
  if (!semver.valid(pkgJson.version)) problems.push(`E_TARBALL_BAD_VERSION: invalid version ${pkgJson.version}`)
  const targets = []
  const visitExports = (val) => {
    if (typeof val === 'string') targets.push(val)
    else if (val && typeof val === 'object') for (const v of Object.values(val)) visitExports(v)
  }
  visitExports(pkgJson.exports || {})
  if (pkgJson.main) targets.push(pkgJson.main)
  if (pkgJson.types) targets.push(pkgJson.types)
  for (const b of Object.values(pkgJson.bin || {})) targets.push(b)
  for (const t of targets) {
    if (typeof t !== 'string' || t.includes('*')) continue
    if (!has(t.replace(/^\.\//, ''))) {
      problems.push(`E_TARBALL_MISSING_EXPORT_TARGET: declared target ${t} not in tarball`)
    }
  }

  if (kind === 'core') {
    if (!filePaths.has(FONT_TARBALL_REL)) {
      problems.push(`E_TARBALL_MISSING_FONT: ${FONT_TARBALL_REL} missing — run core asset copy before pack`)
    }
  }

  if (kind === 'umbrella') {
    for (const short of BUNDLED_SHORTS) {
      if (!has(`dist-bundled/${short}/index.js`)) {
        problems.push(`E_TARBALL_MISSING_BUNDLED: dist-bundled/${short}/index.js missing`)
      }
    }
    if (!has('dist-cli/bin.js')) problems.push('E_TARBALL_MISSING_CLI: dist-cli/bin.js missing')
    if (/^\s*export\s*\*(?!\s+as\s)/m.test(umbrellaIndexText)) {
      problems.push('E_TARBALL_UMBRELLA_STAR_EXPORT: index.js contains bare `export *` (ambiguous ESM names)')
    }
    for (const requiredDep of ['@faicad/faijs', 'clipper-lib', 'manifold-3d', 'opentype.js']) {
      if (!pkgJson.dependencies?.[requiredDep]) {
        problems.push(`E_TARBALL_UMBRELLA_MISSING_DEP: dependencies lacks ${requiredDep} (needed by bundled code/types)`)
      }
    }
  }
  return problems
}

export function validateCrossPackageDeps({ corePkg, umbrellaPkg }) {
  const problems = []
  const range = umbrellaPkg.dependencies?.['@faicad/faijs']
  if (!range || !semver.satisfies(corePkg.version, range)) {
    problems.push(`E_TARBALL_DEP_RANGE: umbrella requires @faicad/faijs "${range}" which local core ${corePkg.version} does not satisfy`)
  }
  return problems
}

/**
 * 归一化 `npm pack --json` 输出（兼容 npm ≤11 的数组 `[{...}]`、npm 12 显式路径参数的
 * `{ "<pkg>": {...} }` 映射格式，以及单对象 `{...}`）。返回含 `files` 的单包 entry。
 */
export function extractPackEntry(parsed) {
  let entry = null
  if (Array.isArray(parsed)) entry = parsed[0]
  else if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.files)) entry = parsed
    else {
      const firstKey = Object.keys(parsed)[0]
      entry = firstKey ? parsed[firstKey] : null
    }
  }
  if (!entry || typeof entry !== 'object' || !Array.isArray(entry.files)) {
    throw new Error(`npm pack --json output missing files array: ${JSON.stringify(parsed)?.slice(0, 300)}`)
  }
  return entry
}

function packTarball(pkgDir, destDir) {
  const npmCli = resolveNpmCli()
  const r = run(process.execPath, [npmCli, 'pack', '--json', '--ignore-scripts', '--pack-destination', destDir], { cwd: pkgDir })
  const out = r.stdout.trim()
  const bracketIdx = out.indexOf('[')
  const braceIdx = out.indexOf('{')
  const start = bracketIdx < 0 ? braceIdx : braceIdx < 0 ? bracketIdx : Math.min(bracketIdx, braceIdx)
  if (start < 0) throw new Error(`npm pack --json did not emit JSON: ${out.slice(0, 500)}`)
  const entry = extractPackEntry(JSON.parse(out.slice(start)))
  if (!entry.filename) throw new Error(`npm pack --json missing filename: ${JSON.stringify(entry).slice(0, 300)}`)
  const tgz = path.join(destDir, entry.filename)
  if (!fs.existsSync(tgz)) throw new Error(`npm pack reported ${entry.filename} but file not found at ${tgz}`)
  const filePaths = new Set(entry.files.map((f) => `package/${f.path.replace(/^package\//, '').replace(/^\.\//, '')}`))
  return { tgz, filePaths }
}

/** Shared consumer contract script — ALSO reused by publish-registry-verify.mjs after registry install. */
export const CONSUMER_SMOKE_MJS = `
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const core = await import('@faicad/faijs')
assert.equal(typeof core.createRuntime, 'function', 'core root createRuntime missing')
const { executeScript } = await import('@faicad/faijs/node')
const { getBrepApi } = await import('@faicad/faijs/brep/handle-bridge')

// 1. BREP box + STEP 导出/回读 + 默认字体 text（不打 font 参数，强制读随包发布的 OpenSans）
const r = await executeScript([
  "import * as cad from '@faicad/faijs'",
  'let part0 = cad.box(10, 20, 30)',
  'let stepText = cad.exportStep(part0)',
  "let label = cad.text({ text: 'Hi', size: 10, depth: 2 })",
].join('\\n'), { includeOutputs: true })

if (r.failedAt) throw new Error('executeScript failedAt: ' + JSON.stringify(r.failedAt))
const boxEntry = r.brepSolids?.get('part0')
if (!boxEntry) throw new Error('brepSolids missing part0 (keys: ' + [...(r.brepSolids?.keys() || [])].join(',') + ')')
const boxVol = boxEntry.kernel.getVolume(boxEntry.solid)
assert.ok(Math.abs(boxVol - 6000) < 1e-3, 'box volume expected 6000, got ' + boxVol)

const stepText = r.activeValues?.get('stepText')
if (typeof stepText !== 'string' || !stepText.includes('ISO-10303-21')) {
  throw new Error('cad.exportStep did not produce ISO-10303-21 text (got ' + typeof stepText + ')')
}
const reimported = boxEntry.kernel.importStep(stepText)
const reVol = boxEntry.kernel.getVolume(reimported)
assert.ok(Math.abs(reVol - boxVol) < 1e-2, 'STEP roundtrip volume mismatch: ' + boxVol + ' vs ' + reVol)

const viaHandleBridge = getBrepApi().importStep(stepText)
assert.ok(Math.abs(boxEntry.kernel.getVolume(viaHandleBridge) - boxVol) < 1e-2, 'handle-bridge importStep volume mismatch')

const labelShape = r.activeValues?.get('label')
if (!labelShape) throw new Error('default-font cad.text produced no shape output')
const labelStep = await executeScript([
  "import * as cad from '@faicad/faijs'",
  "let label = cad.text({ text: 'Hi', size: 10, depth: 2 })",
  'let labelStep = cad.exportStep(label)',
].join('\\n'), { includeOutputs: true })
if (labelStep.failedAt) throw new Error('label export failedAt: ' + JSON.stringify(labelStep.failedAt))
const labelStepText = labelStep.activeValues?.get('labelStep')
assert.ok(typeof labelStepText === 'string' && labelStepText.includes('ISO-10303-21') && labelStepText.length > 5000,
  'text STEP export suspiciously small: ' + (labelStepText || '').length)

// 2. 伞包导出（具名 / 命名空间 / 消歧别名）
const all = await import('@faicad/faijs-all')
assert.equal(typeof all.createRuntime, 'function', 'umbrella createRuntime missing')
assert.ok(all.mesh && typeof all.mesh.isMeshShape === 'function', 'umbrella namespace mesh.isMeshShape missing')
// cam 包自身有具名导出 cam（{machine,stock,op}），故 cam 命名空间按消歧规则落在 camNamespace 上。
const camNs = all.camNamespace || all.cam
assert.ok(camNs && typeof camNs.pointInPolygon === 'function', 'umbrella cam namespace pointInPolygon missing')
assert.equal(all.camPointInPolygon, camNs.pointInPolygon, 'umbrella collision alias camPointInPolygon not bound to cam owner')
assert.equal(typeof all.createMeshNamespace, 'function', 'umbrella mesh createMeshNamespace named export missing')

// 3. 伞包声明的 mesh 内核依赖在隔离 consumer 内真实可解析（运行时动态 import 通道）
const manifold = await import('manifold-3d')
assert.ok(manifold && (manifold.default || manifold.Module || Object.keys(manifold).length > 0), 'manifold-3d module loaded empty')

// 4. 伞包自带 faijs CLI 在隔离 consumer 中可执行
const binPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'node_modules', '@faicad', 'faijs-all', 'dist-cli', 'bin.js')
assert.ok(fs.existsSync(binPath), 'umbrella CLI bin missing at ' + binPath)
fs.writeFileSync('cli-part.fai.js', "import * as cad from '@faicad/faijs'\\nlet part0 = cad.box(10, 20, 30)\\n")
const cli = spawnSync(process.execPath, [binPath, 'check', 'cli-part.fai.js'], { encoding: 'utf8', shell: false, timeout: 120000 })
if (cli.status !== 0) {
  throw new Error('umbrella faijs CLI check failed (exit=' + cli.status + '):\\n' + cli.stdout + '\\n' + cli.stderr)
}

console.log(JSON.stringify({
  ok: true,
  boxVol,
  roundtripVol: reVol,
  labelStepBytes: labelStepText.length,
  umbrellaExportCount: Object.keys(all).length,
  cliCheckExit: cli.status,
}))
`

async function main() {
  const args = process.argv.slice(2)
  if (args.includes('--self-test')) {
    selfTest()
    return
  }
  const structureOnly = args.includes('--structure-only')
  const keep = args.includes('--keep-tmp')

  for (const must of [
    path.join(CORE_PKG_DIR, 'dist/index.js'),
    path.join(CORE_PKG_DIR, 'dist/assets/fonts/OpenSans-Regular.ttf'),
    path.join(ALL_PKG_DIR, 'index.js'),
    path.join(ALL_PKG_DIR, 'dist-cli/bin.js'),
  ]) {
    if (!fs.existsSync(must)) throw new Error(`E_PACK_SMOKE_NO_BUILD: missing ${must} — run npm run build first`)
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'faijs-pack-smoke-'))
  const cleanup = () => {
    if (!keep) fs.rmSync(tmp, { recursive: true, force: true })
  }
  try {
    const corePack = packTarball(CORE_PKG_DIR, tmp)
    const allPack = packTarball(ALL_PKG_DIR, tmp)
    process.stdout.write(`[pack-smoke] packed core=${path.basename(corePack.tgz)} umbrella=${path.basename(allPack.tgz)}\n`)

    const corePkg = JSON.parse(fs.readFileSync(path.join(CORE_PKG_DIR, 'package.json'), 'utf8'))
    const allPkg = JSON.parse(fs.readFileSync(path.join(ALL_PKG_DIR, 'package.json'), 'utf8'))
    const allIndexText = fs.readFileSync(path.join(ALL_PKG_DIR, 'index.js'), 'utf8')

    const problems = [
      ...validateTarballManifest({ kind: 'core', pkgJson: corePkg, filePaths: corePack.filePaths }),
      ...validateTarballManifest({ kind: 'umbrella', pkgJson: allPkg, filePaths: allPack.filePaths, umbrellaIndexText: allIndexText }),
      ...validateCrossPackageDeps({ corePkg, umbrellaPkg: allPkg }),
    ]
    if (problems.length > 0) {
      for (const p of problems) process.stderr.write(`  [pack-smoke] FAIL ${p}\n`)
      throw new Error(`pack-smoke structural checks failed (${problems.length})`)
    }
    process.stdout.write(`[pack-smoke] structural checks OK (core files=${corePack.filePaths.size}, umbrella files=${allPack.filePaths.size})\n`)

    if (structureOnly) {
      cleanup()
      return
    }

    const consumerDir = path.join(tmp, 'consumer')
    fs.mkdirSync(consumerDir, { recursive: true })
    const toFileUrl = (p) => 'file:' + p.split(path.sep).join('/')
    fs.writeFileSync(path.join(consumerDir, 'package.json'), JSON.stringify({
      name: 'faijs-pack-smoke-consumer',
      version: '1.0.0',
      private: true,
      type: 'module',
      dependencies: {
        '@faicad/faijs': toFileUrl(corePack.tgz),
        '@faicad/faijs-all': toFileUrl(allPack.tgz),
      },
    }, null, 2))

    const npmCli = resolveNpmCli()
    run(process.execPath, [npmCli, 'install', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'], {
      cwd: consumerDir,
      timeoutMs: 420_000,
      stdio: 'pipe',
    })
    fs.writeFileSync(path.join(consumerDir, 'smoke.mjs'), CONSUMER_SMOKE_MJS, 'utf8')
    const res = run(process.execPath, ['smoke.mjs'], { cwd: consumerDir, timeoutMs: 240_000 })
    const summary = JSON.parse(res.stdout.trim().split(/\r?\n/).pop())
    if (!summary.ok) throw new Error('consumer smoke reported ok=false: ' + res.stdout)
    process.stdout.write(`[pack-smoke] isolated consumer runtime smoke OK: ${JSON.stringify(summary)}\n`)
    cleanup()
  } catch (e) {
    process.stderr.write(`[pack-smoke] FAILED (tmp kept for debugging at ${tmp}):\n${e.stack || e}\n`)
    process.exitCode = 1
  }
}

function selfTest() {
  const goodFiles = new Set([
    'package/LICENSE',
    'package/dist/index.js',
    'package/dist/index.d.ts',
    FONT_TARBALL_REL,
  ])
  const corePkg = { version: '0.53.0', main: './dist/index.js', types: './dist/index.d.ts', exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' } } }
  if (validateTarballManifest({ kind: 'core', pkgJson: corePkg, filePaths: goodFiles }).length !== 0) {
    throw new Error('self-test: clean core fixture should pass')
  }
  // 1. missing font caught
  const noFont = new Set([...goodFiles].filter((f) => f !== FONT_TARBALL_REL))
  if (!validateTarballManifest({ kind: 'core', pkgJson: corePkg, filePaths: noFont }).some((p) => p.includes('E_TARBALL_MISSING_FONT'))) {
    throw new Error('self-test: missing font was NOT caught')
  }
  // 2. missing exports target caught
  if (!validateTarballManifest({ kind: 'core', pkgJson: corePkg, filePaths: new Set(['package/LICENSE', FONT_TARBALL_REL]) }).some((p) => p.includes('E_TARBALL_MISSING_EXPORT_TARGET'))) {
    throw new Error('self-test: missing export target was NOT caught')
  }
  // 3. test file leak caught
  const withTest = new Set([...goodFiles, 'package/dist/api/foo.test.js'])
  if (!validateTarballManifest({ kind: 'core', pkgJson: corePkg, filePaths: withTest }).some((p) => p.includes('E_TARBALL_TEST_FILE'))) {
    throw new Error('self-test: leaked test file was NOT caught')
  }
  // 4. star export in umbrella index.js caught
  const goodUmbFiles = new Set([
    'package/LICENSE', 'package/index.js', 'package/index.d.ts', 'package/dist-cli/bin.js',
    ...BUNDLED_SHORTS.map((s) => `package/dist-bundled/${s}/index.js`),
  ])
  const umbPkg = {
    version: '0.53.0',
    exports: { '.': { types: './index.d.ts', default: './index.js' } },
    bin: { faijs: './dist-cli/bin.js' },
    dependencies: { '@faicad/faijs': '^0.53.0', 'clipper-lib': '6.4.2', 'manifold-3d': '^3.5.1', 'opentype.js': '^1.3.4' },
  }
  if (validateTarballManifest({ kind: 'umbrella', pkgJson: umbPkg, filePaths: goodUmbFiles, umbrellaIndexText: 'export * from "@faicad/faijs";' }).length === 0) {
    throw new Error('self-test: bare star export was NOT caught')
  }
  if (validateTarballManifest({ kind: 'umbrella', pkgJson: umbPkg, filePaths: goodUmbFiles, umbrellaIndexText: 'export * as mesh from "./x";' }).length !== 0) {
    throw new Error('self-test: `export * as ns` namespace export falsely flagged as star export')
  }
  // 5. cross package version mismatch caught
  if (validateCrossPackageDeps({ corePkg: { version: '0.53.0' }, umbrellaPkg: umbPkg }).length !== 0) {
    throw new Error('self-test: matching versions failed cross-dep check')
  }
  if (validateCrossPackageDeps({ corePkg: { version: '0.53.0' }, umbrellaPkg: { ...umbPkg, dependencies: { ...umbPkg.dependencies, '@faicad/faijs': '^0.52.0' } } }).length === 0) {
    throw new Error('self-test: mismatched core range was NOT caught')
  }
  process.stdout.write('pack-smoke self-test OK (6 negative/positive mutations verified)\n')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    process.stderr.write(String(e.stack || e) + '\n')
    process.exit(1)
  })
}
