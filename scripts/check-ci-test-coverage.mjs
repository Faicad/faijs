#!/usr/bin/env node
/**
 * check-ci-test-coverage — 「每个 `.test.ts` 文件都必须有明确 CI 执行归属」守卫（D3 / P0-2）。
 *
 * 杜绝：
 *   - 某个包有测试文件，却不在根 vitest projects、也不在 `ci.mjs` 测试清单里；
 *   - 测试文件被 vitest `exclude` 排除后没有任何替代专用套件接管（静默隐藏）；
 *   - 测试文件放在 `src/` 下而包 vitest `include` 只认 `test/**`（孤儿测试）；
 *   - 根 `vitest.config.ts` 的 `projects` 与 manifest 漂移。
 *
 * 判定模型：用 TS AST 读取各包 `vitest.config.ts` 的 `include`/`exclude` 数组与根
 * `vitest.config.ts` 的 `projects` 数组，再用分段 glob 匹配器求文件集合。
 *
 * 用法：node scripts/check-ci-test-coverage.mjs [--self-test]
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { ROOT, TEST_PACKAGES, SPECIAL_TEST_SUITES } from './quality-manifest.mjs'

const norm = (p) => p.split(path.sep).join('/')

/** 分段 glob 匹配：`/` 分隔段，`**` 匹配 0..n 段，段内 `*` 匹配非斜杠任意字符。 */
export function matchGlob(pattern, filePath) {
  const pSegs = norm(pattern).split('/').filter(Boolean)
  const fSegs = norm(filePath).split('/').filter(Boolean)
  const memo = new Map()
  function segMatch(p, s) {
    if (p === s) return true
    const re = new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + '$')
    return re.test(s)
  }
  function solve(i, j) {
    const key = `${i}:${j}`
    if (memo.has(key)) return memo.get(key)
    let ans = false
    if (i === pSegs.length) ans = j === fSegs.length
    else if (pSegs[i] === '**') ans = solve(i + 1, j) || (j < fSegs.length && solve(i, j + 1))
    else ans = j < fSegs.length && segMatch(pSegs[i], fSegs[j]) && solve(i + 1, j + 1)
    memo.set(key, ans)
    return ans
  }
  return solve(0, 0)
}

function extractStringArray(node, sf) {
  if (!node || !ts.isArrayLiteralExpression(node)) return null
  const out = []
  for (const el of node.elements) {
    if (ts.isStringLiteral(el)) out.push(el.text)
  }
  return out
}

/** 用 AST 提取 defineConfig({ test: { include, exclude } }) 或 test.include 字段。 */
export function parseVitestArrays(configPath) {
  const src = fs.readFileSync(configPath, 'utf8')
  const sf = ts.createSourceFile(configPath, src, ts.ScriptTarget.Latest, true)
  const result = { include: null, exclude: null, projects: null, allowOnly: null, testTimeout: null }
  const visit = (n) => {
    if (ts.isPropertyAssignment(n) && ts.isIdentifier(n.name)) {
      const key = n.name.text
      if (key === 'include' && result.include === null) result.include = extractStringArray(n.initializer, sf)
      else if (key === 'exclude' && result.exclude === null) result.exclude = extractStringArray(n.initializer, sf)
      else if (key === 'projects' && result.projects === null) result.projects = extractStringArray(n.initializer, sf)
      else if (key === 'allowOnly' && n.initializer.kind === ts.SyntaxKind.FalseKeyword) result.allowOnly = false
      else if (key === 'testTimeout' && ts.isNumericLiteral(n.initializer)) result.testTimeout = Number(n.initializer.text)
    }
    ts.forEachChild(n, visit)
  }
  visit(sf)
  return result
}

function walkAllTestFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '_test-kernels', '.git', 'coverage', 'bench', '.trash-tmp-probes'].includes(e.name)) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkAllTestFiles(p, out)
    else if (/\.test\.tsx?$/.test(e.name)) out.push(p)
  }
  return out
}

export function computeCoverage({
  allTestFiles, // root-relative posix paths
  packageConfigs, // Map pkgDir -> { include: string[], exclude: string[], pkgBase: string, legacyExclude?: string[], prFiles?: string[] }
  specialSuites, // [{ include, pkgBase, profile }]
  rootProjects, // string[] (root-relative project dirs)
  vitestProjectsFromManifest, // string[] expected root-relative project dirs
}) {
  const problems = []
  // 1. Root vitest projects alignment
  const expectedProjects = [...vitestProjectsFromManifest].sort()
  const actualProjects = [...(rootProjects || [])].sort()
  for (const p of expectedProjects) {
    if (!actualProjects.includes(p)) problems.push(`root vitest projects missing test package '${p}'`)
  }
  for (const p of actualProjects) {
    if (expectedProjects.includes(p)) continue
    // packages 中允许非 TEST_PACKAGES 的 project（若有），但必须在 vitest.config 可读；本仓库应完全一致。
    problems.push(`root vitest projects contains '${p}' which is not in quality-manifest vitestProjects`)
  }

  // 2. Per-package default vitest coverage (respecting include/exclude)
  const coveredPrOrMerge = new Set()
  const coveredAllProfiles = new Set()
  for (const [pkgDir, cfg] of packageConfigs) {
    const matches = allTestFiles.filter((f) => {
      if (!f.startsWith(pkgDir + '/')) return false
      const rel = f.slice(pkgDir.length + 1)
      const inc = cfg.include || ['test/**/*.test.ts']
      const exc = cfg.exclude || []
      return inc.some((g) => matchGlob(g, rel)) && !exc.some((g) => matchGlob(g, rel))
    })
    const legacySet = new Set(
      (cfg.legacyExclude || []).flatMap((g) => matches.filter((f) => matchGlob(g, f.slice(pkgDir.length + 1)))),
    )
    // Legacy excluded files must be claimed by a special suite below; verify below via coveredAllProfiles.
    for (const f of matches) coveredPrOrMerge.add(f)
    // Also account PR inclusion of special suites in coveredPrOrMerge (done below).
  }

  const nightlyOnly = new Set()
  const packSmokeFiles = new Set()
  for (const s of specialSuites) {
    const matched = allTestFiles.filter((f) => {
      if (!f.startsWith(s.pkgBase + '/')) return false
      const rel = f.slice(s.pkgBase.length + 1)
      return s.include.some((g) => matchGlob(g, rel))
    })
    if (matched.length === 0) problems.push(`SPECIAL_TEST_SUITES '${s.profile}' pattern [${s.include.join(',')}] under ${s.pkgBase} matches 0 files`)
    for (const f of matched) {
      coveredAllProfiles.add(f)
      if (s.profile === 'pack-smoke') { packSmokeFiles.add(f); coveredPrOrMerge.add(f) }
      else if (s.profile === 'nightly') nightlyOnly.add(f)
    }
  }

  // Files excluded from package default include/exclude and never claimed by a special suite = uncovered.
  for (const f of allTestFiles) {
    const claimedByDefault = [...packageConfigs.keys()].some((pkgDir) => {
      if (!f.startsWith(pkgDir + '/')) return false
      return coveredPrOrMerge.has(f)
    })
    if (claimedByDefault) continue
    if (coveredAllProfiles.has(f)) continue // claimed by special suite (pack-smoke or nightly)
    problems.push(`test file has NO CI execution suite: ${f}`)
  }

  return { problems, coveredPrOrMerge: [...coveredPrOrMerge].sort(), nightlyOnly: [...nightlyOnly].sort() }
}

function selfTest() {
  if (!matchGlob('test/**/*.test.ts', 'test/foo.test.ts')) throw new Error('glob ** zero dir failed')
  if (!matchGlob('test/**/*.test.ts', 'test/a/b/foo.test.ts')) throw new Error('glob ** nested failed')
  if (matchGlob('test/**/*.test.ts', 'src/foo.test.ts')) throw new Error('glob must not cross root dir')
  const all = ['packages/x/test/a.test.ts', 'packages/x/src/b.test.ts', 'packages/y/faijs/c.test.ts']
  const pc = new Map([
    ['packages/x', { include: ['test/**/*.test.ts'], exclude: [], pkgBase: 'packages/x' }],
    ['packages/y', { include: ['faijs/**/*.test.ts'], exclude: [], pkgBase: 'packages/y' }],
  ])
  const res = computeCoverage({
    allTestFiles: all, packageConfigs: pc,
    specialSuites: [], rootProjects: ['packages/x', 'packages/y'], vitestProjectsFromManifest: ['packages/x', 'packages/y'],
  })
  if (res.problems.length !== 1 || !res.problems[0].includes('src/b.test.ts')) {
    throw new Error(`self-test expected orphan src/b.test.ts detection, got ${JSON.stringify(res.problems)}`)
  }
  // Missing project check
  const res2 = computeCoverage({
    allTestFiles: all, packageConfigs: pc,
    specialSuites: [{ pkgBase: 'packages/x', include: ['src/b.test.ts'], profile: 'pack-smoke' }],
    rootProjects: ['packages/x'], vitestProjectsFromManifest: ['packages/x', 'packages/y'],
  })
  if (!res2.problems.some((p) => p.includes("missing test package 'packages/y'"))) throw new Error('expected missing project error')
  process.stdout.write('check-ci-test-coverage: self-test OK\n')
}

function main() {
  if (process.argv.includes('--self-test')) { selfTest(); return }
  const problems = []
  const allTestFiles = walkAllTestFiles(path.join(ROOT, 'packages')).map((f) => norm(path.relative(ROOT, f))).sort()
  const packageConfigs = new Map()
  for (const tp of TEST_PACKAGES) {
    const pkgDir = `packages/${tp.dir}`
    const cfgPath = path.join(ROOT, pkgDir, 'vitest.config.ts')
    if (!fs.existsSync(cfgPath)) {
      problems.push(`missing vitest.config.ts for test package ${pkgDir}`)
      continue
    }
    const parsed = parseVitestArrays(cfgPath)
    if (parsed.allowOnly !== false) {
      problems.push(`${pkgDir}/vitest.config.ts must set test.allowOnly: false`)
    }
    packageConfigs.set(pkgDir, {
      include: parsed.include || ['test/**/*.test.ts'],
      exclude: parsed.exclude || ['node_modules/**'],
      pkgBase: pkgDir,
      legacyExclude: tp.legacyExclude || [],
    })
  }
  // Check orphan src test files in packages without src include
  for (const f of allTestFiles) {
    const m = f.match(/^packages\/([^/]+)\/src\/.+\.test\.tsx?$/)
    if (m) {
      const cfg = packageConfigs.get(`packages/${m[1]}`)
      const rel = f.slice(`packages/${m[1]}/`.length)
      if (!cfg || !cfg.include.some((g) => matchGlob(g, rel))) {
        problems.push(`orphan test under src/ never executed by vitest: ${f}`)
      }
    }
  }

  const rootVitestPath = path.join(ROOT, 'vitest.config.ts')
  const rootCfg = parseVitestArrays(rootVitestPath)
  const expectedProjects = TEST_PACKAGES.filter((t) => t.vitestProject).map((t) => `packages/${t.dir}`)

  const res = computeCoverage({
    allTestFiles,
    packageConfigs,
    specialSuites: SPECIAL_TEST_SUITES.map((s) => ({ pkgBase: s.pkgDir, include: s.include, profile: s.profile })),
    rootProjects: rootCfg.projects || [],
    vitestProjectsFromManifest: expectedProjects,
  })
  problems.push(...res.problems)

  if (problems.length) {
    console.error(`check-ci-test-coverage: FAILED (${problems.length} issue(s); total test files=${allTestFiles.length})`)
    for (const p of [...new Set(problems)]) console.error('  ' + p)
    process.exit(1)
  }
  process.stdout.write(
    `check-ci-test-coverage: OK — ${allTestFiles.length} test files all have CI ownership ` +
      `(PR+merge queue: ${res.coveredPrOrMerge.length}, explicit nightly-only legacy: ${res.nightlyOnly.length}, root projects: ${rootCfg.projects.length})\n`,
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
