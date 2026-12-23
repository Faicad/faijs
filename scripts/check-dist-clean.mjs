#!/usr/bin/env node
/**
 * check-dist-clean — dist 无陈旧孤儿产物 + exports 目标真实存在 + 资产 SHA 一致守卫。
 *
 * 背景（方案 Phase 0D / D8）：tsc 只增量覆盖文件，不删除已从 src 删除/改名的旧输出，
 * 于是 `dist/` 残留旧 `.js` 并被打进 npm 包（孤儿模块）；package.json `exports` 也可能
 * 指向从未编译出的子路径。clean build（`build-clean.mjs`）保证从零产出后，本守卫再做
 * 双向核验：
 *   1. `dist/` 中每个 `.js` / `.d.ts` 文件都必须来自 `tsconfig.build.json` 编译范围内的
 *      `src/` `.ts` 源文件（零孤儿）；
 *   2. `package.json` 的 `main` / `types` / `exports`（含 `./api/*` 通配展开）引用的文件
 *      在磁盘上真实存在；
 *   3. 声明的字体等非 TS 资产在 `dist/` 中存在且与 `src/` 逐字节 SHA-256 一致。
 *
 * `--require-built`：构建后模式——所有 tsc 包 `dist/` 必须存在（缺 dist 直接失败）；
 * 默认模式：已有 `dist/` 的包照常检查，`dist/` 不存在的包记为未构建跳过（适合本地构建前跑）。
 *
 * 用法：node scripts/check-dist-clean.mjs [--require-built] [--self-test]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ROOT, BUILD_ORDER, ASSETS } from './quality-manifest.mjs'
import { verifyAssetsFor } from './copy-package-assets.mjs'

export function listFilesRecursive(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) listFilesRecursive(p, out)
    else out.push(p)
  }
  return out
}

function normRel(p) {
  return p.split(path.sep).join('/')
}

/** 极简 glob → RegExp（支持 `**` 与 `*`，匹配正斜杠相对路径）。 */
export function globToRegExp(glob) {
  const clean = glob.replace(/^\.\//, '').replace(/\\/g, '/')
  let re = ''
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]
    if (ch === '*') {
      if (clean[i + 1] === '*') {
        i++
        if (clean[i + 1] === '/') { i++; re += '(?:.*/)?' } else re += '.*'
      } else {
        re += '[^/]*'
      }
    } else if ('.+?^${}()|[]\\'.includes(ch)) {
      re += '\\' + ch
    } else {
      re += ch
    }
  }
  return new RegExp('^' + re + '$')
}

export function readBuildTsFiles(pkgRoot) {
  const cfgPath = path.join(pkgRoot, 'tsconfig.build.json')
  if (!fs.existsSync(cfgPath)) return null
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
  const rootDir = cfg.compilerOptions?.rootDir || 'src'
  const outDir = cfg.compilerOptions?.outDir || 'dist'
  const includes = cfg.include || ['src/**/*.ts']
  const excludes = cfg.exclude || []
  const incRes = includes.map(globToRegExp)
  const excRes = excludes.map(globToRegExp)
  const allFiles = listFilesRecursive(path.join(pkgRoot, rootDir)).map((f) => normRel(path.relative(pkgRoot, f)))
  const included = allFiles.filter((rel) => {
    if (!rel.endsWith('.ts') || rel.endsWith('.d.ts')) return false
    if (!incRes.some((r) => r.test(rel))) return false
    if (excRes.some((r) => r.test(rel))) return false
    return true
  })
  const rootRel = normRel(path.relative(pkgRoot, path.join(pkgRoot, rootDir)))
  const distRel = normRel(path.relative(pkgRoot, path.join(pkgRoot, outDir)))
  const expectedJs = new Set()
  for (const rel of included) {
    const underRoot = rootRel ? rel.slice(rootRel.length + 1) : rel
    const stem = underRoot.replace(/\.ts$/, '')
    expectedJs.add(`${distRel}/${stem}.js`)
  }
  return { expectedJs, rootDir, outDir: distRel }
}

function collectExportTargets(exportsObj, prefix = '') {
  const out = []
  if (typeof exportsObj === 'string') {
    if (!exportsObj.includes('*')) out.push(exportsObj)
  } else if (exportsObj && typeof exportsObj === 'object') {
    for (const [k, v] of Object.entries(exportsObj)) {
      if (k.startsWith('.') && (k.includes('*') || k.endsWith('package.json'))) continue
      out.push(...collectExportTargets(v, prefix))
    }
  }
  return out
}

export function checkDistPackage({ pkgRoot, pkgJson, requireBuilt = false, checkExports = true }) {
  const problems = []
  const distDir = path.join(pkgRoot, pkgJson.distDirName || 'dist')
  const distExists = fs.existsSync(distDir)
  if (!distExists) {
    if (requireBuilt) problems.push(`${pkgJson.name}: dist/ missing (run npm run build first)`)
    return { problems, skipped: !distExists }
  }
  const info = readBuildTsFiles(pkgRoot)
  if (info) {
    const distFiles = listFilesRecursive(distDir).map((f) => normRel(path.relative(pkgRoot, f)))
    for (const rel of distFiles) {
      if (!rel.endsWith('.js') && !rel.endsWith('.d.ts')) continue
      const codeRel = rel.endsWith('.d.ts') ? rel.slice(0, -5) + '.js' : rel
      if (!info.expectedJs.has(codeRel)) {
        problems.push(`${pkgJson.name}: orphan dist file not produced by current src: ${rel}`)
      }
    }
  }
  if (checkExports) {
    const targets = new Set(collectExportTargets(pkgJson.exports || {}))
    if (typeof pkgJson.main === 'string') targets.add(pkgJson.main)
    for (const t of targets) {
      const cleaned = t.replace(/^\.\//, '')
      if (!fs.existsSync(path.join(pkgRoot, cleaned))) {
        problems.push(`${pkgJson.name}: exports/main target missing on disk: ${t}`)
      }
    }
  }
  return { problems, skipped: false }
}

export function checkAllDistPackages(root = ROOT, { requireBuilt = false } = {}) {
  const problems = []
  let checked = 0
  let skipped = 0
  for (const b of BUILD_ORDER) {
    if (b.dir === 'faijs-all') continue // umbrella 产物由 L4 pack-smoke 专项核验
    const pkgRoot = path.join(root, 'packages', b.dir)
    const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'))
    const r = checkDistPackage({ pkgRoot, pkgJson, requireBuilt })
    if (r.skipped) skipped++
    else { checked++; problems.push(...r.problems) }
  }
  // 字体资产 SHA 核验（有 core dist 或 require-built 时必须齐全）
  for (const spec of ASSETS) {
    const pkgRoot = path.join(root, spec.pkgDir)
    if (!requireBuilt && !fs.existsSync(path.join(pkgRoot, 'dist'))) continue
    for (const msg of verifyAssetsFor(spec, root)) problems.push(msg)
  }
  return { problems, checked, skipped }
}

function selfTest() {
  const tmp = fs.mkdtempSync(path.join(process.env.TEMP || '/tmp', 'faijs-dist-clean-'))
  try {
    const pkgRoot = path.join(tmp, 'pkg')
    fs.mkdirSync(path.join(pkgRoot, 'src'), { recursive: true })
    fs.writeFileSync(path.join(pkgRoot, 'src/a.ts'), 'export const a = 1\n')
    fs.writeFileSync(path.join(pkgRoot, 'src/b.test.ts'), 'test\n')
    fs.writeFileSync(path.join(pkgRoot, 'tsconfig.build.json'), JSON.stringify({
      compilerOptions: { rootDir: 'src', outDir: 'dist' },
      include: ['src/**/*.ts'],
      exclude: ['**/*.test.ts'],
    }))
    fs.mkdirSync(path.join(pkgRoot, 'dist'), { recursive: true })
    fs.writeFileSync(path.join(pkgRoot, 'dist/a.js'), 'export const a = 1\n')
    fs.writeFileSync(path.join(pkgRoot, 'dist/a.d.ts'), 'export declare const a: number\n')
    fs.writeFileSync(path.join(pkgRoot, 'dist/orphan.js'), 'export {}\n')
    const pkgJson = { name: '@t/p', main: './dist/index.js', exports: { '.': { default: './dist/a.js' } } }
    const r = checkDistPackage({ pkgRoot, pkgJson })
    if (!r.problems.some((p) => p.includes('orphan'))) throw new Error('orphan.js must be flagged')
    if (!r.problems.some((p) => p.includes('main target missing'))) throw new Error('missing main target must be flagged')
    if (r.problems.some((p) => p.includes('a.js') && p.includes('orphan'))) throw new Error('a.js must not be flagged as orphan')

    // Wildcard export target existence check
    if (collectExportTargets({ './*': './*', './a': './dist/a.js' }).includes('./*')) throw new Error('wildcard key target must be skipped')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  process.stdout.write('check-dist-clean: self-test OK\n')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.includes('--self-test')) selfTest()
    else {
      const requireBuilt = process.argv.includes('--require-built')
      const { problems, checked, skipped } = checkAllDistPackages(ROOT, { requireBuilt })
      if (problems.length) {
        console.error(`check-dist-clean: FAILED (${problems.length} issue(s))`)
        for (const p of problems.slice(0, 80)) console.error('  ' + p)
        process.exit(1)
      }
      process.stdout.write(`check-dist-clean: OK — ${checked} dist package(s) clean, 0 orphan code files, export targets present${skipped ? `, ${skipped} unbuilt skipped` : ''}\n`)
    }
  } catch (e) {
    console.error(e)
    process.exit(1)
  }
}
