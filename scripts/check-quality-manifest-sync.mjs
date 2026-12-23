#!/usr/bin/env node
/**
 * check-quality-manifest-sync — 校验 CI / npm scripts / 工作流 / lefthook 与 SSOT 清单同步。
 *
 * 防三份清单各自漂移：
 *   - 根 package.json build/typecheck/lint/ci 脚本与 `quality-manifest.mjs` 一致；
 *   - 各 tsc 包 build 脚本走 clean build（删净 dist → tsc → 补扩展名 → 字体资产拷贝）；
 *   - apiCoverage=true 的包 `check:api-coverage` 指向正确包目录（杜绝 `--package=.` 空转）；
 *   - `ci.ps1` / `ci.sh` 是调用 `scripts/ci.mjs` 的薄壳（行数有限，无自带守卫清单）；
 *   - `.github/workflows/ci.yml` 通过 `scripts/ci.mjs` 执行门禁，不再硬编码包列表；
 *   - `lefthook.yml` eslint glob 覆盖所有包的 src 与 test（不只 core/src）。
 *
 * 用法：node scripts/check-quality-manifest-sync.mjs [--self-test]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ROOT,
  TEST_PACKAGES,
  TSC_BUILD_PACKAGES,
  LINT_TARGETS,
  buildNpmScript,
  tscBuildScriptFor,
} from './quality-manifest.mjs'

export function validateManifestSync({ rootFiles, pkgJsons, rootPkg, tsconfigs, ciPs1, ciSh, workflowYml, lefthookYml }) {
  const problems = []
  const s = rootPkg.scripts || {}
  if (s.build !== buildNpmScript()) problems.push('root package.json scripts.build differs from quality-manifest buildNpmScript()')
  if (s.typecheck !== 'node scripts/typecheck-all.mjs') problems.push('root package.json scripts.typecheck must be "node scripts/typecheck-all.mjs"')
  if (s.lint !== 'node scripts/check-lib-layering.mjs && node scripts/lint-all.mjs') problems.push('root package.json scripts.lint must call check-lib-layering + lint-all.mjs')

  for (const p of TSC_BUILD_PACKAGES) {
    const pj = pkgJsons[p.dir]
    if (!pj) { problems.push(`missing package.json for TSC_BUILD_PACKAGES ${p.dir}`); continue }
    if (pj.scripts?.build !== tscBuildScriptFor(p.dir)) problems.push(`${p.dir}: scripts.build must be clean build "${tscBuildScriptFor(p.dir)}"`)
  }

  for (const tp of TEST_PACKAGES) {
    const pj = pkgJsons[tp.dir]
    if (!pj) continue
    if (tp.apiCoverage) {
      const cov = pj.scripts?.['check:api-coverage'] || ''
      if (!cov.includes(`--package=${tp.dir}`)) problems.push(`${tp.dir}: check:api-coverage must pass --package=${tp.dir} (got "${cov}")`)
    }
    if (tp.dir !== 'tests') {
      const ts = tsconfigs[tp.dir]
      if (!ts || !Array.isArray(ts.include) || ts.include.length === 0) problems.push(`${tp.dir}: tsconfig include missing`)
    }
  }

  if (!ciPs1.includes('scripts/ci.mjs') || ciPs1.split(/\r?\n/).length > 60) problems.push('scripts/ci.ps1 must be a thin wrapper calling scripts/ci.mjs')
  if (!ciSh.includes('scripts/ci.mjs') || ciSh.split(/\r?\n/).length > 60) problems.push('scripts/ci.sh must be a thin wrapper calling scripts/ci.mjs')
  if (!workflowYml.includes('scripts/ci.mjs')) problems.push('.github/workflows/ci.yml must run scripts/ci.mjs')
  if (/gears_subset|testPackages\s*\(/.test(workflowYml) || /api-surface-snapshot\.mjs(?!.*--check)/.test(workflowYml)) {
    problems.push('.github/workflows/ci.yml still contains hardcoded package subset or legacy api-surface invocation')
  }
  if (!lefthookYml.includes('packages/*/src') || !lefthookYml.includes('packages/*/test')) {
    problems.push('lefthook.yml eslint glob must cover packages/*/src and packages/*/test')
  }
  void rootFiles
  void LINT_TARGETS
  return problems
}

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf8'))
}

function loadAndValidate(root = ROOT) {
  const pkgJsons = {}
  const tsconfigs = {}
  for (const d of new Set([...TSC_BUILD_PACKAGES.map((p) => p.dir), ...TEST_PACKAGES.map((p) => p.dir)])) {
    pkgJsons[d] = readJson(path.join(root, 'packages', d, 'package.json'))
    tsconfigs[d] = readJson(path.join(root, 'packages', d, 'tsconfig.json'))
  }
  return validateManifestSync({
    rootFiles: new Set(),
    pkgJsons,
    rootPkg: readJson(path.join(root, 'package.json')),
    tsconfigs,
    ciPs1: fs.readFileSync(path.join(root, 'scripts/ci.ps1'), 'utf8'),
    ciSh: fs.readFileSync(path.join(root, 'scripts/ci.sh'), 'utf8'),
    workflowYml: fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8'),
    lefthookYml: fs.readFileSync(path.join(root, 'lefthook.yml'), 'utf8'),
  })
}

function selfTest() {
  const tmp = path.join(process.env.TEMP || '/tmp', `manifest-sync-selftest-${Date.now()}`)
  const mk = (over = {}) => {
    const pkgJsons = {}
    const tsconfigs = {}
    for (const p of TSC_BUILD_PACKAGES) {
      pkgJsons[p.dir] = { scripts: { build: tscBuildScriptFor(p.dir) } }
      tsconfigs[p.dir] = { include: ['src/**/*.ts', 'test/**/*.ts'] }
    }
    for (const tp of TEST_PACKAGES) {
      pkgJsons[tp.dir] = pkgJsons[tp.dir] || { scripts: {} }
      pkgJsons[tp.dir].scripts['check:api-coverage'] = `tsx ../../scripts/check-api-test-coverage.ts --package=${tp.dir}`
      tsconfigs[tp.dir] = { include: ['src/**/*.ts', 'test/**/*.ts'] }
    }
    const base = {
      rootFiles: new Set(),
      pkgJsons,
      rootPkg: {
        scripts: {
          build: buildNpmScript(),
          typecheck: 'node scripts/typecheck-all.mjs',
          lint: 'node scripts/check-lib-layering.mjs && node scripts/lint-all.mjs',
        },
      },
      tsconfigs,
      ciPs1: 'node scripts/ci.mjs\n',
      ciSh: 'node scripts/ci.mjs\n',
      workflowYml: 'run: node scripts/ci.mjs --profile=pr-fast\n',
      lefthookYml: "glob: '{packages/*/src,packages/*/test}/**/*.{ts,tsx}'\n",
    }
    return { ...base, ...over }
  }
  void tmp
  if (validateManifestSync(mk()).length !== 0) throw new Error('clean synthetic manifest-sync fixture must pass')
  const bad1 = mk()
  bad1.pkgJsons.core.scripts.build = 'tsc -p tsconfig.build.json'
  if (!validateManifestSync(bad1).some((p) => p.includes('core: scripts.build'))) throw new Error('non-clean core build must fail')

  const bad2 = mk()
  bad2.pkgJsons.sheetmetal.scripts['check:api-coverage'] = 'tsx ../../scripts/check-api-test-coverage.ts --package=.'
  if (!validateManifestSync(bad2).some((p) => p.includes('check:api-coverage'))) throw new Error('--package=. must fail')

  const bad3 = mk()
  bad3.workflowYml = 'run: node scripts/api-surface-snapshot.mjs\n'
  if (validateManifestSync(bad3).length === 0) throw new Error('workflow without ci.mjs must fail')

  const bad4 = mk()
  bad4.ciPs1 = Array.from({ length: 200 }, (_, i) => `Write-Host step${i}`).join('\n') + '\n# scripts/ci.mjs\n'
  if (!validateManifestSync(bad4).some((p) => p.includes('ci.ps1'))) throw new Error('fat ci.ps1 wrapper must fail')

  process.stdout.write('check-quality-manifest-sync: self-test OK\n')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--self-test')) {
    try { selfTest() } catch (e) { console.error(e); process.exit(1) }
  } else {
    const problems = loadAndValidate(ROOT)
    if (problems.length) {
      console.error(`check-quality-manifest-sync: FAILED (${problems.length})`)
      for (const p of problems) console.error('  ' + p)
      process.exit(1)
    }
    process.stdout.write('check-quality-manifest-sync: OK — package.json scripts, thin CI wrappers, workflow and lefthook aligned with manifest\n')
  }
}
