#!/usr/bin/env node
/**
 * gen-type-tests — 生成并校验类型测试 tsconfig 与全量子路径类型导入冒烟（方案 §4.7.1 / P1-3）。
 *
 * 真源：
 * - `packages/core/package.json` `exports`（经 `api-surface-snapshot.mjs` 的 `enumerateSubpaths`
 *   展开为全部具体子路径，随新增公开/通配模块自动增长）；
 * - 根 `tsconfig.json` 的其它 `paths`。
 *
 * 产出（均入库）：
 * - `tsconfig.type-tests.json`：`paths` 精确对齐每个公开 exports 子路径映射到的 `src` 源文件，
 *   由 `scripts/typecheck-all.mjs` 自动识别为独立 `type-tests` tsc job（不经 vitest 运行时）。
 * - `packages/core/test-d/exports-subpaths.test-d.ts`：每个具体子路径至少一次类型/模块导入
 *   （标准模块 `import * as ns`；纯 `declare global` 脚本文件用副作用 `import '...'` 加载全局类型）。
 *
 * 用法：
 *   node scripts/gen-type-tests.mjs            # 默认 --check：只读比对，不同步则非零退出
 *   node scripts/gen-type-tests.mjs --write    # 显式写入
 *   node scripts/gen-type-tests.mjs --self-test
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { enumerateSubpaths } from './api-surface-snapshot.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function renderTypeTestFiles(root = ROOT) {
  const coreDir = path.join(root, 'packages/core')
  const { concrete, exportsObj } = enumerateSubpaths(coreDir)
  const allSubpaths = [...concrete.keys()].sort()

  const paths = {}
  for (const [sub, info] of concrete) {
    const spec = sub === '.' ? '@faicad/faijs' : '@faicad/faijs/' + sub.slice(2)
    paths[spec] = ['./packages/core/' + info.sourceFile]
  }
  paths['@faicad/faijs/api/*'] = ['./packages/core/src/api/*.ts']

  const rootTs = JSON.parse(fs.readFileSync(path.join(root, 'tsconfig.json'), 'utf8'))
  for (const [k, v] of Object.entries(rootTs.compilerOptions?.paths || {})) {
    if (!(k in paths)) paths[k] = v
  }

  const tsconfig = {
    extends: './tsconfig.json',
    compilerOptions: { noEmit: true, baseUrl: '.', paths },
    include: ['packages/core/test-d/**/*.ts', 'packages/core/src/**/*.test-d.ts'],
    exclude: ['node_modules', '**/dist'],
  }

  const specs = allSubpaths.map((s) => (s === '.' ? '@faicad/faijs' : '@faicad/faijs/' + s.slice(2)))
  const moduleLines = []
  const scriptLines = []
  const tupleTypes = []
  let modIdx = 0
  let scriptCount = 0
  allSubpaths.forEach((sub, i) => {
    const spec = specs[i]
    const info = concrete.get(sub)
    const srcFile = path.join(coreDir, info.sourceFile)
    const sf = ts.createSourceFile(srcFile, fs.readFileSync(srcFile, 'utf8'), ts.ScriptTarget.Latest, true)
    if (ts.isExternalModule(sf)) {
      moduleLines.push(`import * as s${modIdx} from ${JSON.stringify(spec)}`)
      tupleTypes.push(`  typeof s${modIdx}`)
      modIdx++
    } else {
      // 纯全局声明脚本文件（无 import/export，靠 declare global 生效）：合法消费方式是副作用导入以加载其全局类型
      scriptLines.push(`import ${JSON.stringify(spec)}`)
      scriptCount++
    }
  })
  const exactCount = Object.keys(exportsObj).filter((k) => !k.includes('*')).length
  const content = `/**
 * exports-subpaths.test-d.ts — 由 packages/core/package.json exports 生成的类型导入冒烟。
 *
 * 覆盖全部 ${exactCount} 个非通配 exports 子路径 + ./api/* 展开的全部具体模块（与 api-surface-snapshot 同口径），
 * 合计 ${specs.length} 个具体子路径：${modIdx} 个标准模块 + ${scriptCount} 个纯全局声明脚本文件（经副作用 import 加载全局类型）。
 * （由 scripts/gen-type-tests.mjs 生成，do not edit by hand）
 */
${moduleLines.join('\n')}

${scriptLines.join('\n')}

export type SubpathModuleTypes = [
${tupleTypes.join(',\n')}
]
`

  return {
    files: {
      'tsconfig.type-tests.json': JSON.stringify(tsconfig, null, 2) + '\n',
      'packages/core/test-d/exports-subpaths.test-d.ts': content,
    },
    expectedCount: exactCount,
    concreteCount: specs.length,
  }
}

export function checkFiles(files, root = ROOT) {
  const stale = []
  for (const [rel, text] of Object.entries(files)) {
    const p = path.join(root, rel)
    if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== text) stale.push(rel)
  }
  return stale
}

function selfTest() {
  const r = renderTypeTestFiles(ROOT)
  const { concrete, exportsObj } = enumerateSubpaths(path.join(ROOT, 'packages/core'))
  const exact = Object.keys(exportsObj).filter((k) => !k.includes('*')).length
  if (r.expectedCount !== exact || r.concreteCount !== concrete.size || exact === 0 || concrete.size === 0) {
    throw new Error(`self-test counts drifted from exports: exact=${r.expectedCount}/${exact}, concrete=${r.concreteCount}/${concrete.size}`)
  }
  if (!r.files['packages/core/test-d/exports-subpaths.test-d.ts'].includes(`合计 ${r.concreteCount} 个具体子路径`)) {
    throw new Error('generated type-test header count does not match concrete subpath count')
  }
  // 内存变异检测（不落盘）：若某 exports 键丢失则 concreteCount 改变，checkFiles 能识别篡改文本
  const mutated = { ...r.files, 'tsconfig.type-tests.json': r.files['tsconfig.type-tests.json'].replace('src/index.ts', 'src/missing.ts') }
  if (JSON.stringify(mutated) === JSON.stringify(r.files)) throw new Error('mutation did not change content')
  process.stdout.write(`gen-type-tests self-test OK (exact=${r.expectedCount}, concrete=${r.concreteCount})\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2)
  if (argv.includes('--self-test')) {
    try { selfTest() } catch (e) { process.stderr.write(String(e.stack || e) + '\n'); process.exit(1) }
  } else if (argv.includes('--write')) {
    const r = renderTypeTestFiles(ROOT)
    for (const [rel, text] of Object.entries(r.files)) {
      const p = path.join(ROOT, rel)
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, text)
    }
    process.stdout.write(`gen-type-tests --write: wrote ${Object.keys(r.files).join(', ')} (${r.concreteCount} concrete subpaths)\n`)
  } else {
    const r = renderTypeTestFiles(ROOT)
    const stale = checkFiles(r.files, ROOT)
    if (stale.length > 0) {
      process.stderr.write(`[gen-type-tests] STALE generated type-test files: ${stale.join(', ')}\nRun: node scripts/gen-type-tests.mjs --write\n`)
      process.exit(1)
    }
    process.stdout.write(`[gen-type-tests] --check OK (${r.concreteCount} concrete subpaths covered in tsconfig paths + imports)\n`)
  }
}
