#!/usr/bin/env node
/**
 * api-surface-snapshot — 公开导出表面与类型签名快照守卫（默认只读 `--check`）。
 *
 * 审计缺陷修复：旧脚本每次运行无条件 `writeFileSync` 覆写入库快照（CI 永不 diff），
 * 且只覆盖 14 个子路径、不看 `export type` / 类型签名变化。
 *
 * 本脚本：
 *   - 覆盖 `packages/core/package.json` `exports` 的 **100%** 键：
 *     精确键逐个检查；通配键（如 `./api/*`）按 `default` 模板映射到 `src` 文件展开成
 *     具体子路径逐一记录。
 *   - 用 TypeScript Compiler API 提取每个模块的 `valueExports`、`typeExports` 和
 *     每个导出的**规范化签名串**（函数参数名/可选性/参数类型/返回类型、接口成员结构、
 *     type alias 展开类型、类静态与实例成员）。不 import 执行模块 → 零副作用、无需先 build。
 *   - 校验 `exports` 声明的 `types`/`default` 目标映射到 `src` 的真实 `.ts` 文件。
 *
 * 用法：
 *   node scripts/api-surface-snapshot.mjs [--check]   # 默认：只读，与入库快照 diff（不写文件）
 *   node scripts/api-surface-snapshot.mjs --write     # 显式更新入库快照
 *   node scripts/api-surface-snapshot.mjs --self-test # 守卫自身负向变异测试（用临时夹具）
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SNAPSHOT_REL = 'scripts/api-surface-snapshot.json'

function sha256Short(s) {
  return crypto.createHash('sha256').update(s).digest('hex').slice(0, 16)
}

/**
 * Normalize a serialized type signature so the committed snapshot is machine-independent.
 * TS `checker.typeToString` emits `import("C:/checkout/packages/core/src/index").Foo` with an
 * absolute path; without this normalization every clone at a different drive/root produces
 * hundreds of fake E_API_SIGNATURE_CHANGED diffs (GOTCHA: snapshot must be path-invariant).
 * TS also assigns process-local numeric IDs to unique-symbol private names (`__@AUTHORED_LEAF@109`,
 * `__@dispose@4758`); normalize those to `__@<TAG>@<ID>` so snapshots are deterministic across
 * processes. String-literal unions are emitted in compiler-internal order, so sort pure runs.
 */
export function normalizeSignaturePaths(s) {
  return s
    .replace(/import\("([^"]+)"\)/g, (match, p) => {
      const posix = p.replace(/\\/g, '/')
      const m = posix.match(/^(?:[A-Za-z]:\/|\/)[^"]*?\/((?:packages|node_modules)\/[^"]+)$/)
      return m ? `import("<ROOT>/${m[1]}")` : match
    })
    .replace(/__@([A-Za-z_][A-Za-z0-9_]*)@\d+/g, '__@$1@<ID>')
    .replace(/"(?:[^"\\]|\\.)*"(?:\s*\|\s*"(?:[^"\\]|\\.)*")+/g, (run) =>
      run.split(/\s*\|\s*/).sort().join(' | '))
}

function normText(s) {
  return normalizeSignaturePaths(s)
    .replace(/\s+/g, ' ')
    .replace(/\s*,\s*/g, ', ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .trim()
}

/** 将 package.json exports 的 dist 目标映射回 src 源文件（.d.ts → .ts，dist/ → src/）。 */
export function mapDistTargetToSource(target) {
  if (typeof target !== 'string' || target.includes('*')) return null
  const rel = target.replace(/^\.\//, '')
  if (rel.startsWith('dist/')) {
    const srcRel = rel.replace(/^dist\//, 'src/').replace(/\.d\.ts$/, '.ts').replace(/\.js$/, '.ts')
    return srcRel
  }
  return null
}

/** 枚举包 `exports` 的精确子路径与通配键展开结果。 */
export function enumerateSubpaths(pkgDir) {
  const pj = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))
  const exportsObj = pj.exports || {}
  const concrete = new Map() // subpath -> { sourceFile, typesTarget, defaultTarget }
  const wildcards = {}

  for (const [key, val] of Object.entries(exportsObj)) {
    const typesTarget = typeof val === 'string' ? null : val?.types
    const defaultTarget = typeof val === 'string' ? val : val?.default
    if (!key.includes('*')) {
      concrete.set(key, { sourceFile: mapDistTargetToSource(typesTarget || defaultTarget), typesTarget, defaultTarget })
    } else {
      const wildcardStarPos = key.indexOf('*')
      const tpl = defaultTarget || typesTarget
      if (!tpl || !tpl.includes('*')) continue
      // 将 default 目标中的 `dist/` 替换为 `src/`，通配 `*` 对应相对目录下的所有匹配文件
      const prefixTarget = tpl.slice(0, tpl.indexOf('*'))
      const suffixTarget = tpl.slice(tpl.indexOf('*') + 1)
      const prefixSrc = prefixTarget.replace(/^\.\/dist\//, '').replace(/\.js$/, '.ts')
      const suffixSrc = suffixTarget.replace(/\.js$/, '.ts')
      const srcRoot = path.join(pkgDir, 'src')
      const expanded = []
      const scan = (dir) => {
        if (!fs.existsSync(dir)) return
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          if (e.name === 'node_modules') continue
          const full = path.join(dir, e.name)
          if (e.isDirectory()) scan(full)
          else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts') && !e.name.endsWith('.test.ts') && !e.name.endsWith('.test-d.ts')) {
            const relFromSrc = path.relative(srcRoot, full).split(path.sep).join('/')
            if (!relFromSrc.startsWith(prefixSrc) || !relFromSrc.endsWith(suffixSrc)) continue
            const starValue = relFromSrc.slice(prefixSrc.length, relFromSrc.length - suffixSrc.length)
            const sub = key.replace('*', starValue)
            const srcRel = `src/${relFromSrc}`
            // 若该具体子路径已有精确声明，精确声明优先；否则加入通配展开
            if (!concrete.has(sub)) {
              concrete.set(sub, { sourceFile: srcRel, typesTarget, defaultTarget: defaultTarget.replace('*', starValue) })
            }
            expanded.push(sub)
          }
        }
      }
      scan(srcRoot)
      expanded.sort()
      wildcards[key] = expanded
      void wildcardStarPos
    }
  }
  return { concrete, wildcards, exportsObj, packageName: pj.name }
}

/** 序列化函数/构造器/方法签名为稳定文本。 */
function serializeSignature(sig, checker) {
  const params = sig.parameters.map((p) => {
    const t = checker.getTypeOfSymbolAtLocation(p, sig.declaration)
    const pName = p.name
    const decl = p.valueDeclaration || sig.declaration
    const optional = decl && (ts.isParameter(decl) && (decl.questionToken || decl.initializer)) ? '?' : ''
    const isRest = decl && ts.isParameter(decl) && decl.dotDotDotToken ? '...' : ''
    return `${isRest}${pName}${optional}: ${checker.typeToString(t, decl, ts.TypeFormatFlags.NoTruncation)}`
  })
  const ret = sig.getReturnType ? checker.typeToString(sig.getReturnType(), sig.declaration, ts.TypeFormatFlags.NoTruncation) : 'void'
  const tparams = (sig.typeParameters || []).map((tp) => tp.symbol.name).join(', ')
  return normText(`${tparams ? `<${tparams}>` : ''}(${params.join(', ')}) => ${ret}`)
}

function serializeObjectMembers(type, checker) {
  const lines = []
  for (const prop of type.getProperties() || []) {
    const decl = prop.valueDeclaration || prop.declarations?.[0]
    if (!decl) continue
    const pt = checker.getTypeOfSymbolAtLocation(prop, decl)
    const optional = (prop.flags & ts.SymbolFlags.Optional) !== 0 ? '?' : ''
    // 若属性本身是函数，直接输出函数签名避免冗余
    const calls = checker.getSignaturesOfType(pt, ts.SignatureKind.Call)
    if (calls.length > 0 && pt.getProperties().length === 0) {
      for (const c of calls) lines.push(`${prop.name}${optional}${serializeSignature(c, checker)}`)
    } else {
      lines.push(`${prop.name}${optional}: ${checker.typeToString(pt, decl, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias)}`)
    }
  }
  for (const c of type.getCallSignatures()) lines.push(serializeSignature(c, checker))
  for (const c of type.getConstructSignatures()) lines.push('construct ' + serializeSignature(c, checker))
  return lines.sort()
}

function describeSymbol(sym, checker, sf) {
  const resolved = sym.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(sym) : sym
  const decls = resolved.declarations || []
  const flags = resolved.flags
  const isValue = (flags & ts.SymbolFlags.Value) !== 0
  const isType = (flags & ts.SymbolFlags.Type) !== 0 || decls.some((d) => ts.isInterfaceDeclaration(d) || ts.isTypeAliasDeclaration(d))

  const parts = []
  if (isValue) {
    if ((flags & ts.SymbolFlags.Function) !== 0 || (flags & ts.SymbolFlags.Method) !== 0) {
      const sigs = []
      for (const d of decls) {
        if (ts.isFunctionLike(d)) sigs.push(checker.getSignatureFromDeclaration(d))
      }
      parts.push('fn: ' + sigs.map((s) => serializeSignature(s, checker)).sort().join(' | '))
    } else if (flags & ts.SymbolFlags.Class) {
      const ctorType = checker.getTypeOfSymbolAtLocation(resolved, decls[0] || sf)
      const instType = checker.getDeclaredTypeOfSymbol(resolved)
      const ctors = ctorType.getConstructSignatures().map((s) => serializeSignature(s, checker)).join(' | ')
      parts.push('class ctor(' + ctors + ') static{' + serializeObjectMembers(ctorType, checker).join('; ') + '} instance{' + serializeObjectMembers(instType, checker).join('; ') + '}')
    } else if (decls.length > 0) {
      const t = checker.getTypeOfSymbolAtLocation(resolved, decls[0])
      parts.push('val: ' + checker.typeToString(t, decls[0], ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias))
    }
  }
  if (isType && decls.length > 0) {
    const d0 = decls[0]
    if (ts.isTypeAliasDeclaration(d0)) {
      const t = checker.getTypeFromTypeNode(d0.type)
      parts.push('type = ' + checker.typeToString(t, d0, ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias))
    } else if (ts.isInterfaceDeclaration(d0)) {
      const t = checker.getDeclaredTypeOfSymbol(resolved)
      parts.push('interface {' + serializeObjectMembers(t, checker).join('; ') + '}')
    } else {
      const t = checker.getDeclaredTypeOfSymbol(resolved)
      parts.push('decl: ' + checker.typeToString(t, d0, ts.TypeFormatFlags.NoTruncation))
    }
  }
  return { isValue, isType, signature: normalizeSignaturePaths(parts.join(' ; ') || '(unclassified)') }
}

/** 对单个源文件模块提取全部导出（区分值与类型）与签名。 */
export function extractModuleSurface(checker, sf) {
  const modSym = checker.getSymbolAtLocation(sf)
  const valueExports = []
  const typeExports = []
  const signatures = {}
  if (!modSym) return { valueExports, typeExports, signatures, missingModuleSymbol: true }

  for (const s of checker.getExportsOfModule(modSym)) {
    if (s.name === 'default') continue
    const info = describeSymbol(s, checker, sf)
    // Explicit `export type { X }` re-exporting a class/const from a .d.ts (e.g. `OcctKernel` from
    // occt-wasm) resolves via alias to a target symbol WITH SymbolFlags.Value, even though THIS
    // module has no runtime value export named X. Export-site `isTypeOnly` is authoritative.
    const typeOnlySite = (s.declarations || []).some((d) =>
      (ts.isExportSpecifier(d) && (d.isTypeOnly || d.parent?.parent?.isTypeOnly)) ||
      (ts.isExportDeclaration(d) && d.isTypeOnly),
    )
    const isValue = info.isValue && !typeOnlySite
    const isType = info.isType || typeOnlySite
    if (isValue) valueExports.push(s.name)
    if (isType && !isValue) typeExports.push(s.name)
    if (isValue || isType) {
      signatures[s.name] = { kind: isValue ? (info.isType ? 'value+type' : 'value') : 'type', sig: info.signature }
    }
  }
  valueExports.sort()
  typeExports.sort()
  const sortedSig = {}
  for (const k of Object.keys(signatures).sort()) sortedSig[k] = signatures[k]
  return { valueExports, typeExports, signatures: sortedSig }
}

/** 构建完整快照对象（不读取旧快照，不写文件）。 */
export function buildSnapshot(root = DEFAULT_ROOT) {
  const pkgDir = path.join(root, 'packages/core')
  const { concrete, wildcards, packageName } = enumerateSubpaths(pkgDir)
  const tsconfigPath = path.join(pkgDir, 'tsconfig.json')
  const cfgRead = ts.readConfigFile(tsconfigPath, ts.sys.readFile)
  const cfg = ts.parseJsonConfigFileContent(cfgRead.config, ts.sys, pkgDir)

  const sourceFiles = new Map()
  const missingSources = []
  for (const [sub, meta] of concrete) {
    if (!meta.sourceFile) {
      missingSources.push(`${sub}: cannot map exports target to src/*.ts (${meta.defaultTarget || meta.typesTarget})`)
      continue
    }
    const full = path.join(pkgDir, meta.sourceFile)
    if (!fs.existsSync(full)) missingSources.push(`${sub}: source file not found: packages/core/${meta.sourceFile}`)
    else sourceFiles.set(sub, full)
  }

  const prog = ts.createProgram([...sourceFiles.values()], { ...cfg.options, noEmit: true })
  const checker = prog.getTypeChecker()
  const subpaths = {}
  for (const [sub, file] of [...sourceFiles.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const sf = prog.getSourceFile(file)
    subpaths[sub] = sf ? extractModuleSurface(checker, sf) : { error: 'source file not in program' }
  }
  return {
    schemaVersion: 2,
    packageName,
    exportKeys: Object.keys(JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).exports || {}).sort(),
    wildcards,
    missingSources: missingSources.sort(),
    subpathCount: Object.keys(subpaths).length,
    subpaths,
  }
}

/** 对比两份快照，返回人类可读差异列表（空数组 = 完全一致）。 */
export function diffSnapshots(expected, actual) {
  const diffs = []
  if (!expected || expected.schemaVersion !== 2) return ['baseline file is not schemaVersion=2 — run --write once to upgrade']

  for (const k of expected.exportKeys || []) {
    if (!actual.exportKeys?.includes(k)) diffs.push(`E_API_SUBPATH_REMOVED: package.json exports key '${k}' was removed`)
  }
  for (const k of actual.exportKeys || []) {
    if (!expected.exportKeys?.includes(k)) diffs.push(`E_API_SUBPATH_ADDED: package.json exports key '${k}' was added (review public contract and run --write)`)
  }
  if (JSON.stringify(actual.missingSources || []) !== JSON.stringify(expected.missingSources || [])) {
    diffs.push(`E_API_MISSING_SOURCES: ${JSON.stringify(actual.missingSources)}`)
  }

  const allSubs = new Set([...Object.keys(expected.subpaths || {}), ...Object.keys(actual.subpaths || {})])
  for (const sub of [...allSubs].sort()) {
    const a = expected.subpaths?.[sub]
    const b = actual.subpaths?.[sub]
    if (!a) { diffs.push(`${sub}: new subpath in snapshot`); continue }
    if (!b) { diffs.push(`${sub}: subpath missing in current source`); continue }
    const va = new Set(a.valueExports || [])
    const vb = new Set(b.valueExports || [])
    for (const x of va) if (!vb.has(x)) diffs.push(`${sub}: E_API_EXPORT_REMOVED value export '${x}' removed`)
    for (const x of vb) if (!va.has(x)) diffs.push(`${sub}: E_API_EXPORT_ADDED value export '${x}' added`)
    const ta = new Set(a.typeExports || [])
    const tb = new Set(b.typeExports || [])
    for (const x of ta) if (!tb.has(x)) diffs.push(`${sub}: E_API_TYPE_EXPORT_REMOVED type export '${x}' removed`)
    for (const x of tb) if (!ta.has(x)) diffs.push(`${sub}: E_API_TYPE_EXPORT_ADDED type export '${x}' added`)

    const sigKeys = new Set([...Object.keys(a.signatures || {}), ...Object.keys(b.signatures || {})])
    for (const k of [...sigKeys].sort()) {
      const sa = a.signatures?.[k]?.sig
      const sb = b.signatures?.[k]?.sig
      if (sa !== undefined && sb !== undefined && sa !== sb) {
        diffs.push(`${sub}: E_API_SIGNATURE_CHANGED export '${k}' signature changed\n      old: ${sa.slice(0, 220)}\n      new: ${sb.slice(0, 220)}`)
      }
    }
  }
  void sha256Short
  return diffs
}

function selfTest() {
  // Path-invariance: snapshots committed on one machine must not drift on another checkout root.
  const a = normalizeSignaturePaths('import("d:/Faicad/faijs/packages/core/src/index").Foo')
  const b = normalizeSignaturePaths('import("C:/my/faijs/packages/core/src/index").Foo')
  if (a !== b || !a.includes('import("<ROOT>/packages/core/src/index").Foo')) {
    throw new Error('absolute checkout path leaked into signature snapshot')
  }
  const d1 = normalizeSignaturePaths('__@dispose@4758() => void')
  const d2 = normalizeSignaturePaths('__@dispose@4759() => void')
  if (d1 !== d2 || !d1.includes('__@dispose@<ID>')) {
    throw new Error('TS process-local private symbol id leaked into signature snapshot')
  }
  const l1 = normalizeSignaturePaths('type = "length" | "angle" | "mass"')
  const l2 = normalizeSignaturePaths('type = "angle" | "length" | "mass"')
  if (l1 !== l2 || l1 !== 'type = "angle" | "length" | "mass"') {
    throw new Error('string-literal union order leaked into signature snapshot')
  }

  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'faijs-api-snap-selftest-'))
  try {
    const pkgDir = path.join(tmp, 'packages/core')
    fs.mkdirSync(path.join(pkgDir, 'src/api'), { recursive: true })
    fs.mkdirSync(path.join(tmp, 'scripts'), { recursive: true })
    fs.writeFileSync(path.join(pkgDir, 'tsconfig.json'), JSON.stringify({
      compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', strict: true, skipLibCheck: true },
      include: ['src/**/*.ts'],
    }))
    fs.writeFileSync(path.join(pkgDir, 'src/index.ts'), 'export function box(w: number, h?: string): number { return w }\nexport type Point = { x: number; y: number }\n')
    fs.writeFileSync(path.join(pkgDir, 'src/api/box.ts'), 'export const roundBox = 1\n')
    const pj = {
      name: '@faicad/faijs', type: 'module',
      exports: { '.': { types: './dist/index.d.ts', default: './dist/index.js' }, './api/*': { types: './dist/api/*.d.ts', default: './dist/api/*.js' } },
    }
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify(pj, null, 2))

    const snap1 = buildSnapshot(tmp)
    const snapPath = path.join(tmp, SNAPSHOT_REL)
    fs.writeFileSync(snapPath, JSON.stringify(snap1, null, 2) + '\n')
    if (snap1.subpaths['./api/box'] === undefined) throw new Error('wildcard ./api/* was not expanded')
    if (Object.keys(snap1.subpaths).length !== 2) throw new Error('expected 2 expanded subpaths')
    for (const [sub, info] of Object.entries(snap1.subpaths)) {
      for (const [name, s] of Object.entries(info.signatures || {})) {
        if (/import\("[A-Za-z]:\//.test(s.sig)) {
          throw new Error(`absolute checkout path leaked into ${sub}#${name}: ${s.sig.slice(0, 120)}`)
        }
      }
    }

    const writeOut = process.argv.filter((a) => a !== '--self-test')
    const beforeContent = fs.readFileSync(snapPath, 'utf8')
    const code = (args) => {
      const r = runCli(tmp, args)
      return r
    }
    void writeOut
    if (code(['--check']).code !== 0) throw new Error('clean fixture should pass --check')
    if (fs.readFileSync(snapPath, 'utf8') !== beforeContent) throw new Error('--check must NEVER write snapshot file')

    // Mutation 1: change parameter type string (h?: string -> h?: number)
    fs.writeFileSync(path.join(pkgDir, 'src/index.ts'), 'export function box(w: number, h?: number): number { return w }\nexport type Point = { x: number; y: number }\n')
    const m1 = code(['--check'])
    if (m1.code !== 1 || !m1.output.includes('E_API_SIGNATURE_CHANGED')) throw new Error('signature mutation was not caught by --check')

    // Mutation 2: delete an export
    fs.writeFileSync(path.join(pkgDir, 'src/index.ts'), 'export function box(w: number, h?: string): number { return w }\n')
    const m2 = code(['--check'])
    if (m2.code !== 1 || !m2.output.includes("type export 'Point' removed")) throw new Error('type export removal was not caught')

    // Mutation 3: remove an exports key from package.json
    fs.writeFileSync(path.join(pkgDir, 'src/index.ts'), 'export function box(w: number, h?: string): number { return w }\nexport type Point = { x: number; y: number }\n')
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ ...pj, exports: { '.': pj.exports['.'] } }, null, 2))
    const m3 = code(['--check'])
    if (m3.code !== 1 || !m3.output.includes('E_API_SUBPATH_REMOVED')) throw new Error('exports key removal was not caught')

    // Regression: `export type { SomeClass }` re-exporting a value-bearing class symbol must be a
    // type-only export (never emitted in valueExports, or umbrella ESM import link fails).
    fs.writeFileSync(path.join(pkgDir, 'src/lib.d.ts'), 'export declare class KernelClass { run(): void }\n')
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify(pj, null, 2))
    fs.writeFileSync(path.join(pkgDir, 'src/index.ts'),
      'export function box(w: number, h?: string): number { return w }\n' +
      'import type { KernelClass as KC } from "./lib"\n' +
      'export type { KC as OcctKernel }\n')
    const snapTypeOnly = buildSnapshot(tmp)
    const surf = snapTypeOnly.subpaths['.']
    if (surf.valueExports.includes('OcctKernel') || !surf.typeExports.includes('OcctKernel')) {
      throw new Error(`export type of class misclassified as value export: ${JSON.stringify({ v: surf.valueExports, t: surf.typeExports })}`)
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  process.stdout.write('api-surface-snapshot: self-test OK (clean pass; signature/type/subpath removal mutations all caught)\n')
}

function runCli(root, argv) {
  // 进程内执行主逻辑用于 self-test 捕获输出
  let output = ''
  const cap = (chunk) => { output += String(chunk); return true }
  const origOut = process.stdout.write.bind(process.stdout)
  const origErr = process.stderr.write.bind(process.stderr)
  let code = 0
  process.stdout.write = cap
  process.stderr.write = cap
  try {
    const c = executeMain(root, argv)
    code = c
  } catch (e) {
    output += String(e && e.stack ? e.stack : e)
    code = 1
  } finally {
    process.stdout.write = origOut
    process.stderr.write = origErr
  }
  return { code, output }
}

function executeMain(root, argv) {
  const modeWrite = argv.includes('--write')
  const snap = buildSnapshot(root)
  const snapPath = path.join(root, SNAPSHOT_REL)
  if (modeWrite) {
    fs.writeFileSync(snapPath, JSON.stringify(snap, null, 2) + '\n', 'utf8')
    process.stdout.write(`[api-surface-snapshot] --write: wrote ${snap.exportKeys.length} export keys (${snap.subpathCount} expanded concrete subpaths, wildcards=${JSON.stringify(Object.fromEntries(Object.entries(snap.wildcards).map(([k, v]) => [k, v.length])))})\n`)
    return 0
  }
  if (!fs.existsSync(snapPath)) {
    process.stderr.write(`[api-surface-snapshot] missing snapshot ${SNAPSHOT_REL} — run with --write once and review the diff\n`)
    return 1
  }
  const expected = JSON.parse(fs.readFileSync(snapPath, 'utf8'))
  const diffs = diffSnapshots(expected, snap)
  if (diffs.length > 0) {
    process.stderr.write(`[api-surface-snapshot] FAILED — public surface drift (${diffs.length} diff(s), default --check mode never writes):\n`)
    for (const d of diffs.slice(0, 40)) process.stderr.write('  ' + d + '\n')
    if (diffs.length > 40) process.stderr.write(`  ... ${diffs.length - 40} more diff(s)\n`)
    process.stderr.write('If intentional: run `node scripts/api-surface-snapshot.mjs --write`, commit snapshot, and declare BREAKING CHANGE impact in PR.\n')
    return 1
  }
  process.stdout.write(`[api-surface-snapshot] --check OK — ${snap.exportKeys.length}/${snap.exportKeys.length} exports keys covered (${snap.subpathCount} concrete subpaths incl. wildcard expansion, value+type signatures)\n`)
  return 0
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2)
  if (argv.includes('--self-test')) {
    try { selfTest() } catch (e) { process.stderr.write(String(e.stack || e) + '\n'); process.exit(1) }
  } else {
    process.exit(executeMain(DEFAULT_ROOT, argv))
  }
}
