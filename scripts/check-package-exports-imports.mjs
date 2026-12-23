#!/usr/bin/env node
/**
 * check-package-exports-imports — 测试代码的包名导入必须命中目标包 `exports`。
 *
 * 背景：vitest `resolve.alias` 把 `@faicad/faijs/<anything>` 直接拼到 `core/src`，
 * 使测试可以 import `package.json` `exports` 根本没声明的内部路径（审计实测 43 处、
 * 14 个子路径），在 npm 安装态则是 `ERR_PACKAGE_PATH_NOT_EXPORTED`。
 *
 * 规则：
 *   - 扫描 `packages 各包 test 目录下`、`packages/tests/faijs 目录下`、`packages 各包 src 目录下/*.test.ts`
 *     的 `from '...'` / `import('...')` / `import '...'` 静态字符串。
 *   - 若 specifier 指向带 `exports` 的 workspace 包（含 `@faicad/*` 与其它 scope），
 *     则 `subpath`（根为 `.`）必须匹配该包 `exports` 的某个键（精确或含 `*` 模式）。
 *   - 测试要测包内白盒模块时用**相对路径**（`../src/...`），不走包名暗道。
 *
 * 用法：node scripts/check-package-exports-imports.mjs [--self-test]
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { ROOT } from './quality-manifest.mjs'

const norm = (p) => p.split(path.sep).join('/')

export function matchesExportsKey(subpath, exportKeys) {
  if (exportKeys.includes(subpath)) return true
  for (const k of exportKeys) {
    const star = k.indexOf('*')
    if (star === -1) continue
    const prefix = k.slice(0, star)
    const suffix = k.slice(star + 1)
    if (subpath.length >= prefix.length + suffix.length && subpath.startsWith(prefix) && subpath.endsWith(suffix)) {
      return true
    }
  }
  return false
}

export function loadWorkspacePackages(root = ROOT) {
  const rootPj = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const map = new Map()
  for (const ws of rootPj.workspaces || []) {
    const pjPath = path.join(root, ws, 'package.json')
    if (!fs.existsSync(pjPath)) continue
    const pj = JSON.parse(fs.readFileSync(pjPath, 'utf8'))
    if (pj.name && pj.exports) map.set(pj.name, pj.exports)
  }
  return map
}

function walk(dir, filter, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '_test-kernels', '.git', 'coverage'].includes(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, filter, out)
    else if (filter(e.name)) out.push(p)
  }
  return out
}

export function findTestFiles(root = ROOT) {
  const files = []
  const pkgsDir = path.join(root, 'packages')
  for (const pkg of fs.readdirSync(pkgsDir)) {
    const pkgDir = path.join(pkgsDir, pkg)
    if (!fs.existsSync(path.join(pkgDir, 'package.json'))) continue
    walk(path.join(pkgDir, 'test'), (n) => /\.(test|spec)\.tsx?$/.test(n), files)
    walk(path.join(pkgDir, 'src'), (n) => /\.test\.tsx?$/.test(n), files)
  }
  walk(path.join(pkgsDir, 'tests/faijs'), (n) => /\.(test|spec)\.tsx?$/.test(n), files)
  return files
}

export function scanImportsInSource(filePath, content, wsExports) {
  const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, filePath.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const violations = []
  const checkSpec = (specNode) => {
    if (!specNode || !ts.isStringLiteral(specNode)) return
    const spec = specNode.text
    for (const [pkgName, exportsObj] of wsExports) {
      if (spec !== pkgName && !spec.startsWith(pkgName + '/')) continue
      const subpath = spec === pkgName ? '.' : '.' + spec.slice(pkgName.length)
      const keys = typeof exportsObj === 'string' ? ['.'] : Object.keys(exportsObj)
      if (!matchesExportsKey(subpath, keys)) {
        const pos = sf.getLineAndCharacterOfPosition(specNode.getStart(sf))
        violations.push({ line: pos.line + 1, specifier: spec, subpath, packageName: pkgName })
      }
    }
  }
  const visit = (n) => {
    if (ts.isImportDeclaration(n)) checkSpec(n.moduleSpecifier)
    else if (ts.isExportDeclaration(n) && n.moduleSpecifier) checkSpec(n.moduleSpecifier)
    else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) checkSpec(n.arguments[0])
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return violations
}

function selfTest() {
  const ws = new Map([['@x/pkg', { '.': './dist/index.js', './api/*': './dist/api/*.js', './sdk': './dist/sdk.js' }]])
  if (!matchesExportsKey('./api/boolean', Object.keys(ws.get('@x/pkg')))) throw new Error('wildcard match failed')
  const bad = scanImportsInSource('a.test.ts', "import { x } from '@x/pkg/internal/deep'\nimport { sdk } from '@x/pkg/sdk'\n", ws)
  if (bad.length !== 1 || bad[0].subpath !== './internal/deep') throw new Error(`expected 1 violation, got ${JSON.stringify(bad)}`)
  process.stdout.write('check-package-exports-imports: self-test OK\n')
}

function main() {
  if (process.argv.includes('--self-test')) { selfTest(); return }
  const wsExports = loadWorkspacePackages(ROOT)
  const problems = []
  let totalImports = 0
  for (const f of findTestFiles(ROOT)) {
    const rel = norm(path.relative(ROOT, f))
    const v = scanImportsInSource(f, fs.readFileSync(f, 'utf8'), wsExports)
    for (const item of v) {
      totalImports++
      problems.push(`${rel}:${item.line}: '${item.specifier}' is not declared in ${item.packageName} package.json exports`)
    }
  }
  if (problems.length) {
    console.error(`check-package-exports-imports: FAILED — ${problems.length} test import(s) bypass package exports:`)
    for (const p of problems.slice(0, 60)) console.error('  ' + p)
    if (problems.length > 60) console.error(`  ... and ${problems.length - 60} more`)
    console.error('Fix: use a relative ../src/... import for white-box internals, or add a genuine public subpath to package.json exports.')
    process.exit(1)
  }
  process.stdout.write(`check-package-exports-imports: OK (all package-name imports in tests resolve through declared exports)\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
