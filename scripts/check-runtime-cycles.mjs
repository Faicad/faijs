#!/usr/bin/env node
/**
 * check-runtime-cycles — 基于 TS 模块解析的 core 运行时 value-import 循环守卫。
 *
 * 为什么不用 `madge --circular packages/core/src`：
 * 该命令在 madge v8 下只处理 6 个文件就报告「无环」，且默认把 `import type` 也连边。
 * 本守卫直接遍历 `packages/core/src 下全部 .ts` 文件系统真值（不依赖 madge 目录展开），
 * 用 TS AST 过滤 type-only 边、用 `ts.resolveModuleName` 解析真实模块路径并求 Tarjan SCC。
 *
 * 基线策略（只减不增）：
 *   当前每一个运行时 SCC（模块数 ≥ 2）的成员集合，都必须是入库基线中**某一个** SCC
 *   成员集合的子集。这样：新冒出的环会红；旧环长大（加入新模块）会红；两个旧环合并
 *   成更大的环也会红；而环被拆小、拆掉或模块减少则放行并提示收紧基线。
 *
 * 用法：
 *   node scripts/check-runtime-cycles.mjs            # 只读检查
 *   node scripts/check-runtime-cycles.mjs --write    # 用当前更小基线覆写入库 JSON
 *   node scripts/check-runtime-cycles.mjs --self-test
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import { ROOT, RUNTIME_CYCLES_BASELINE_FILE } from './quality-manifest.mjs'

const BASELINE_PATH = path.join(ROOT, RUNTIME_CYCLES_BASELINE_FILE)

export function walkTsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist' || e.name === '_test-kernels' || e.name.startsWith('.')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkTsFiles(p, out)
    else if (e.name.endsWith('.ts') && !e.name.endsWith('.d.ts') && !e.name.endsWith('.test.ts') && !e.name.endsWith('.test-d.ts')) {
      out.push(path.resolve(p))
    }
  }
  return out.sort()
}

const norm = (p) => p.split(path.sep).join('/')

export function buildRuntimeGraph(srcDir, tsconfigPath) {
  const files = walkTsFiles(srcDir)
  const fileSet = new Set(files.map(norm))
  const cfgFile = ts.readConfigFile(tsconfigPath, ts.sys.readFile)
  const cfg = ts.parseJsonConfigFileContent(cfgFile.config || {}, ts.sys, path.dirname(tsconfigPath))
  const edges = new Map(files.map((f) => [norm(f), new Set()]))
  const typeOnlyEdges = new Map(files.map((f) => [norm(f), new Set()]))

  const addDep = (from, specNode, isTypeOnly) => {
    if (!ts.isStringLiteral(specNode)) return
    const resolved = ts.resolveModuleName(specNode.text, from, cfg.options, ts.sys).resolvedModule
    if (!resolved) return
    const target = norm(path.resolve(resolved.resolvedFileName))
    if (!fileSet.has(target) || target === from) return
    if (isTypeOnly) typeOnlyEdges.get(from).add(target)
    else edges.get(from).add(target)
  }

  for (const f of files) {
    const from = norm(f)
    const text = fs.readFileSync(f, 'utf8')
    const sf = ts.createSourceFile(f, text, ts.ScriptTarget.Latest, true)
    const visit = (n) => {
      if (ts.isImportDeclaration(n)) {
        const clause = n.importClause
        let typeOnly = !!clause?.isTypeOnly
        if (
          !typeOnly &&
          clause &&
          !clause.name &&
          clause.namedBindings &&
          ts.isNamedImports(clause.namedBindings) &&
          clause.namedBindings.elements.length > 0 &&
          clause.namedBindings.elements.every((el) => el.isTypeOnly)
        ) {
          typeOnly = true
        }
        addDep(from, n.moduleSpecifier, typeOnly)
      } else if (ts.isExportDeclaration(n) && n.moduleSpecifier) {
        addDep(from, n.moduleSpecifier, !!n.isTypeOnly)
      } else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword) {
        addDep(from, n.arguments[0], false)
      }
      ts.forEachChild(n, visit)
    }
    visit(sf)
  }
  return { files: [...fileSet], edges, typeOnlyEdges }
}

/** Tarjan SCC（迭代版，避免深链爆栈），返回成员数 ≥ 2 的强连通分量。 */
export function computeSccs(nodes, adjacency) {
  let index = 0
  const indices = new Map()
  const lowlink = new Map()
  const onStack = new Set()
  const stack = []
  const sccs = []

  for (const root of nodes) {
    if (indices.has(root)) continue
    const work = [[root, 0]]
    indices.set(root, index)
    lowlink.set(root, index)
    index++
    stack.push(root)
    onStack.add(root)

    while (work.length > 0) {
      const top = work[work.length - 1]
      const [v, edgeIdx] = top
      const neighbors = adjacency.get(v) ? [...adjacency.get(v)] : []
      if (edgeIdx < neighbors.length) {
        top[1]++
        const w = neighbors[edgeIdx]
        if (!indices.has(w)) {
          indices.set(w, index)
          lowlink.set(w, index)
          index++
          stack.push(w)
          onStack.add(w)
          work.push([w, 0])
        } else if (onStack.has(w)) {
          lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)))
        }
      } else {
        work.pop()
        if (work.length > 0) {
          const parent = work[work.length - 1][0]
          lowlink.set(parent, Math.min(lowlink.get(parent), lowlink.get(v)))
        }
        if (lowlink.get(v) === indices.get(v)) {
          const comp = []
          let w
          do {
            w = stack.pop()
            onStack.delete(w)
            comp.push(w)
          } while (w !== v)
          if (comp.length >= 2) sccs.push(comp.sort())
        }
      }
    }
  }
  return sccs.sort((a, b) => (a.length !== b.length ? b.length - a.length : a.join().localeCompare(b.join())))
}

export function compareSccsToBaseline(currentSccs, baselineSccs, srcDir, rootDir = ROOT) {
  // currentSccs 来自文件系统遍历（绝对路径）；baselineSccs 来自入库 JSON（相对 rootDir 的路径）。
  // 二者都先以 rootDir 为锚归一，否则从非仓库根 cwd 调用时 relative() 会把相对基线路径按 cwd 解析，
  // 造成基线完全不匹配的所有 SCC 假红（GOTCHA: 守卫自身必须不依赖调用者 cwd）。
  const rel = (list) =>
    list.map((f) => {
      const abs = path.isAbsolute(f) ? f : path.resolve(rootDir, f)
      return norm(path.relative(rootDir, abs))
    })
  const cur = currentSccs.map(rel)
  const base = (baselineSccs || []).map(rel)
  const problems = []

  for (const comp of cur) {
    const contained = base.some((bComp) => comp.every((m) => bComp.includes(m)))
    if (!contained) {
      // 找出与哪个旧基线重叠，给出可执行提示
      const overlap = base.filter((b) => comp.some((m) => b.includes(m)))
      problems.push(
        `new or grown runtime cycle SCC (${comp.length} modules): [${comp.join(', ')}]` +
          (overlap.length ? ` — not a subset of any baseline SCC (overlaps ${overlap.length} baseline SCC(s))` : ' — no baseline SCC overlaps'),
      )
    }
  }

  const matchedBaseline = new Set()
  for (const comp of cur) {
    base.forEach((b, i) => {
      if (comp.every((m) => b.includes(m))) matchedBaseline.add(i)
    })
  }
  const closedCount = base.length - matchedBaseline.size
  return { current: cur, baseline: base, problems, closedCount }
}

function isSubsetCycleFree() {
  // pure logic self-test
  const b = [['a', 'b'], ['c', 'd', 'e']]
  if (compareSccsToBaseline([['a', 'b']], b).problems.length !== 0) return 'shrunk SCC should pass'
  if (compareSccsToBaseline([], b).problems.length !== 0) return 'removed SCC should pass'
  if (compareSccsToBaseline([['a', 'b', 'x']], b).problems.length === 0) return 'grown SCC must fail'
  if (compareSccsToBaseline([['a', 'b'], ['c', 'd'], ['x', 'y']], b).problems.length === 0) return 'brand new SCC must fail'
  // 真实调用形态：current 为绝对路径、baseline 为相对 rootDir 的路径；不得依赖调用者 cwd。
  const fakeRoot = path.join(ROOT, 'cycle-selftest-root')
  const relBase = [['packages/core/src/a.ts', 'packages/core/src/b.ts']]
  const absCur = [[path.join(fakeRoot, 'packages/core/src/a.ts'), path.join(fakeRoot, 'packages/core/src/b.ts')]]
  if (compareSccsToBaseline(absCur, relBase, path.join(fakeRoot, 'packages/core/src'), fakeRoot).problems.length !== 0) {
    return 'absolute current + relative baseline must match regardless of cwd'
  }
  return null
}

function selfTest() {
  const logicErr = isSubsetCycleFree()
  if (logicErr) throw new Error(`self-test logic failed: ${logicErr}`)

  // AST + module resolution fixture in os tmpdir: verify `import type` is NOT a cycle edge.
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'faijs-cycle-selftest-'))
  try {
    fs.writeFileSync(path.join(tmp, 'tsconfig.json'), JSON.stringify({ compilerOptions: { moduleResolution: 'bundler', module: 'ESNext', target: 'ES2022' }, include: ['src/**/*.ts'] }))
    fs.mkdirSync(path.join(tmp, 'src'))
    fs.writeFileSync(path.join(tmp, 'src/a.ts'), "export type { B } from './b'\nimport type { B } from './b'\nexport const a = 1\n")
    fs.writeFileSync(path.join(tmp, 'src/b.ts'), "import type { a } from './a'\nexport type B = typeof a\n")
    let g = buildRuntimeGraph(path.join(tmp, 'src'), path.join(tmp, 'tsconfig.json'))
    if (computeSccs(g.files, g.edges).length !== 0) throw new Error('type-only edges must not count as runtime cycles')

    fs.writeFileSync(path.join(tmp, 'src/b.ts'), "import { a } from './a'\nexport const b = a + 1\n")
    fs.writeFileSync(path.join(tmp, 'src/a.ts'), "export const a = 1\nimport { b } from './b'\nexport const c = b\n")
    g = buildRuntimeGraph(path.join(tmp, 'src'), path.join(tmp, 'tsconfig.json'))
    const sccs = computeSccs(g.files, g.edges)
    if (sccs.length !== 1 || sccs[0].length !== 2) throw new Error('expected a 2-module runtime cycle')

    // Also verify combined cycle count would catch 18-file graph
    for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(tmp, 'src', `n${i}.ts`), `export const n${i} = ${i}\n`)
    g = buildRuntimeGraph(path.join(tmp, 'src'), path.join(tmp, 'tsconfig.json'))
    if (g.files.length < 20) throw new Error(`expected >=20 files discovered, got ${g.files.length}`)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  process.stdout.write('check-runtime-cycles: self-test OK\n')
}

function main() {
  const argv = process.argv.slice(2)
  if (argv.includes('--self-test')) { selfTest(); return }

  const srcDir = path.join(ROOT, 'packages/core/src')
  const tsconfig = path.join(srcDir, '../tsconfig.json')
  const graph = buildRuntimeGraph(srcDir, tsconfig)
  const onDisk = walkTsFiles(srcDir).length
  if (graph.files.length < Math.ceil(onDisk * 0.95)) {
    console.error(`check-runtime-cycles: scanned ${graph.files.length} modules (<95% of ${onDisk} source files) — guard is running blind`)
    process.exit(1)
  }
  const sccs = computeSccs(graph.files, graph.edges)
  const write = argv.includes('--write')
  if (write) {
    const payload = {
      schemaVersion: 1,
      description: 'Known runtime value-import SCCs in packages/core/src (monotonically non-increasing; SCC member sets may only shrink).',
      sourceModuleCount: graph.files.length,
      sccs: sccs.map((c) => c.map((f) => norm(path.relative(ROOT, f)))),
    }
    fs.writeFileSync(BASELINE_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf8')
    process.stdout.write(`check-runtime-cycles: wrote baseline (${sccs.length} SCCs, ${sccs.reduce((a, c) => a + c.length, 0)} modules)\n`)
    return
  }

  if (!fs.existsSync(BASELINE_PATH)) {
    console.error(`check-runtime-cycles: missing baseline ${RUNTIME_CYCLES_BASELINE_FILE} (run with --write once)`)
    process.exit(1)
  }
  const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8'))
  const cmp = compareSccsToBaseline(sccs, baseline.sccs, srcDir, ROOT)
  if (cmp.problems.length > 0) {
    console.error(`check-runtime-cycles: FAILED (${cmp.problems.length} problem(s), scanned ${graph.files.length} modules)`)
    for (const p of cmp.problems) console.error('  ' + p)
    process.exit(1)
  }
  process.stdout.write(
    `check-runtime-cycles: OK — scanned ${graph.files.length} modules, ${cmp.current.length} baseline runtime SCC(s)` +
      (cmp.closedCount > 0 ? ` (${cmp.closedCount} baseline SCC(s) fully broken — run --write to tighten baseline!)` : '') + '\n',
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (e) { console.error(e); process.exit(1) }
}
