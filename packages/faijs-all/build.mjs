/**
 * faijs-all umbrella build script (clean + fail-closed + explicit named exports).
 *
 * Guarantees (plan D7 / §4.9.2):
 *  1. Builds core + all SUB_PACKAGES + CLI unless `--no-build-deps` (root topological
 *     build already built them cleanly in order).
 *  2. Refuses to continue if ANY required `dist` directory or entry file is missing
 *     — the old `console.warn(...skipping)` + exit 0 branch is gone.
 *  3. Cleans `dist-bundled/` and `dist-cli/` before copying, rewrites bare imports
 *     (from / import() / side-effect import, in .js and .d.ts) to local bundled copies,
 *     and syncs `LICENSE` from repo root.
 *  4. Generates explicit `index.js` and `index.d.ts` from TS checker module symbols:
 *       - core exports keep their original bare names (`core` wins collisions);
 *       - non-colliding names keep their bare names;
 *       - colliding names get `<prefix><PascalName>` aliases (`meshIsMeshShape`,
 *         `camPointInPolygon`, `sheetmetalPointInPolygon`, ...) while the bare name
 *         is explicitly bound to the first owner — zero ESM star-export ambiguity;
 *       - namespace exports (`core`, `mesh`, `viewer`, `gears`, `fasteners`,
 *         `sheetmetal`, `cam`) for unambiguous access to any sub-package;
 *       - value exports in `.js` and `export type` in `.d.ts` so type-only symbols
 *         never become broken runtime import bindings.
 *  5. Self-verifies `index.js` by importing it in-process: every declared value
 *     export must exist on the module namespace, or build exits non-zero.
 */

import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import { extractModuleSurface } from '../../scripts/api-surface-snapshot.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(__dirname, '..')
const repoRoot = path.resolve(pkgRoot, '..')

const CORE = { short: 'core', pkg: '@faicad/faijs', srcIndex: 'core/src/index.ts', external: true }

const SUB_PACKAGES = [
  { short: 'faijs-mesh', ns: 'mesh', prefix: 'mesh', pkg: '@faicad/faijs-mesh', dir: 'mesh/dist', srcIndex: 'mesh/src/index.ts' },
  { short: 'faijs-viewer', ns: 'viewer', prefix: 'viewer', pkg: '@faicad/faijs-viewer', dir: 'faijs-viewer/dist', srcIndex: 'faijs-viewer/src/index.ts' },
  { short: 'faijs-gears', ns: 'gears', prefix: 'gears', pkg: '@faicad/faijs-gears', dir: 'faijs-gears/dist', srcIndex: 'faijs-gears/src/index.ts' },
  { short: 'faijs-fasteners', ns: 'fasteners', prefix: 'fasteners', pkg: '@faicad/faijs-fasteners', dir: 'faijs-fasteners/dist', srcIndex: 'faijs-fasteners/src/index.ts' },
  { short: 'sheetmetal', ns: 'sheetmetal', prefix: 'sheetmetal', pkg: '@faicad/sheetmetal', dir: 'sheetmetal/dist', srcIndex: 'sheetmetal/src/index.ts' },
  { short: 'cam', ns: 'cam', prefix: 'cam', pkg: '@faicad/cam', dir: 'cam/dist', srcIndex: 'cam/src/index.ts' },
]

const CLI = { pkg: '@faicad/faijs-cli', dir: 'cli/dist' }

const ALL_ENTRY_SRC = [CORE, ...SUB_PACKAGES]

/** Map of `@faicad/<name>` → `dist-bundled/<short>/` for import rewriting. */
const REWRITE_MAP = new Map(SUB_PACKAGES.map((s) => [s.pkg, s.short]))

function toPosix(p) {
  return p.split(path.sep).join('/')
}

function runWorkspaceBuild(name) {
  const isWin = process.platform === 'win32'
  const r = spawnSync('npm', ['run', 'build', '-w', name], {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: isWin,
  })
  if (r.error || r.status !== 0) {
    throw new Error(`E_UMBRELLA_DEP_BUILD_FAILED: ${name} build failed (exit=${r.status ?? r.error?.message})`)
  }
}

function rewriteImports(content, fromRoot, fileDir, isDts = false) {
  const matchTarget = (pkgName, subpath, quote) => {
    const short = REWRITE_MAP.get(pkgName)
    if (!short) return null // e.g. `@faicad/faijs` stays external dependency

    const candidates = subpath
      ? isDts
        ? [`${short}${subpath}.d.ts`, `${short}${subpath}/index.d.ts`]
        : [`${short}${subpath}.js`, `${short}${subpath}/index.js`]
      : [`${short}/index.${isDts ? 'd.ts' : 'js'}`]
    let relTarget = null
    for (const cand of candidates) {
      const relPosix = cand.replace(/\.(d\.)?ts$/, (m) => (m === '.d.ts' ? '.d.ts' : '.js'))
      const candidateAbs = path.join(fromRoot, cand)
      if (fs.existsSync(candidateAbs) || !isDts) {
        relTarget = relPosix
        if (fs.existsSync(candidateAbs)) break
      }
    }
    if (!relTarget) return null
    let rel = toPosix(path.relative(fileDir, fromRoot))
    if (!rel.startsWith('.')) rel = './' + rel
    const fullSpec = `${rel}/${relTarget}`
    return `${quote}${fullSpec}${quote}`
  }

  // from '...' or export ... from '...'
  content = content.replace(/(\bfrom\s*)(['"])(@faicad\/[^'"]+)\2/g, (m, pre, q, spec) => {
    const pkgName = spec.split('/').slice(0, 2).join('/')
    const subpath = spec.length > pkgName.length ? spec.slice(pkgName.length) : ''
    const replacement = matchTarget(pkgName, subpath, q)
    return replacement ? `${pre}${replacement}` : m
  })
  // dynamic import('...') or side-effect import '...'
  content = content.replace(/(\bimport\s*\(\s*|\bimport\s+)(['"])(@faicad\/[^'"]+)\2/g, (m, pre, q, spec) => {
    const pkgName = spec.split('/').slice(0, 2).join('/')
    const subpath = spec.length > pkgName.length ? spec.slice(pkgName.length) : ''
    const replacement = matchTarget(pkgName, subpath, q)
    return replacement ? `${pre}${replacement}` : m
  })
  return content
}

function rewriteDir(dir, fromRoot) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) rewriteDir(fullPath, fromRoot)
    else if (entry.name.endsWith('.js') || entry.name.endsWith('.d.ts')) {
      const content = fs.readFileSync(fullPath, 'utf8')
      const rewritten = rewriteImports(content, fromRoot, dir, entry.name.endsWith('.d.ts'))
      if (rewritten !== content) fs.writeFileSync(fullPath, rewritten)
    }
  }
}

function pascal(name) {
  if (!name) return ''
  // Preserve leading snake_case readable: contractVersion -> ContractVersion, INCH -> INCH (keep all-caps acronyms readable)
  const parts = name.split(/[_\-\s]+/).filter(Boolean)
  if (parts.length === 1) {
    const p = parts[0]
    if (/^[A-Z0-9]+$/.test(p)) return p
    return p[0].toUpperCase() + p.slice(1)
  }
  return parts.map((p) => (p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1))).join('')
}

function collectAllModuleSurfaces() {
  const rootTsconfig = JSON.parse(fs.readFileSync(path.join(repoRoot, 'tsconfig.json'), 'utf8'))
  const paths = { ...(rootTsconfig.compilerOptions.paths || {}) }
  const extra = {
    '@faicad/cam': ['packages/cam/src/index.ts'],
    '@faicad/cam/*': ['packages/cam/src/*'],
    '@faicad/faijs-gears/*': ['packages/faijs-gears/src/*'],
    '@faicad/sheetmetal/*': ['packages/sheetmetal/src/*'],
    '@faicad/faijs-fasteners/*': ['packages/faijs-fasteners/src/*'],
  }
  for (const [k, v] of Object.entries(extra)) {
    paths[k] = v.map((s) => './' + s)
  }
  const rootFiles = ALL_ENTRY_SRC.map((m) => path.join(pkgRoot, m.srcIndex))
  const prog = ts.createProgram(rootFiles, {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    esModuleInterop: true,
    skipLibCheck: true,
    strict: true,
    baseUrl: repoRoot,
    paths,
  })
  const checker = prog.getTypeChecker()
  return ALL_ENTRY_SRC.map((m) => {
    const sf = prog.getSourceFile(path.join(pkgRoot, m.srcIndex))
    return { ...m, surface: extractModuleSurface(checker, sf) }
  })
}

function generateEntryFiles(bundledDir) {
  const modules = collectAllModuleSurfaces()
  const jsLines = [
    '/** AUTO-GENERATED by packages/faijs-all/build.mjs — do not hand-edit. */',
  ]
  const dtsLines = [
    '/** AUTO-GENERATED by packages/faijs-all/build.mjs — do not hand-edit. */',
  ]
  const expectedJsExports = new Set()
  const usedNames = new Set()
  const collisionNotes = []

  for (let i = 0; i < modules.length; i++) {
    const m = modules[i]
    const isCore = i === 0
    const spec = isCore ? '@faicad/faijs' : `./dist-bundled/${m.short}/index.js`
    // Ensure bundled target actually exists for non-core modules
    if (!isCore && !fs.existsSync(path.join(bundledDir, m.short, 'index.js'))) {
      throw new Error(`E_UMBRELLA_MISSING_DIST: bundled entry missing for ${m.pkg}: dist-bundled/${m.short}/index.js`)
    }

    const valueDirect = []
    const valueAlias = [] // { orig, alias }
    const typeDirect = []
    const typeAlias = []

    for (const name of m.surface.valueExports) {
      if (!usedNames.has(name)) {
        valueDirect.push(name)
        usedNames.add(name)
        expectedJsExports.add(name)
      } else {
        const alias = `${m.prefix}${pascal(name)}`
        if (usedNames.has(alias)) throw new Error(`E_UMBRELLA_ALIAS_COLLISION: alias ${alias} already used`)
        valueAlias.push({ orig: name, alias })
        usedNames.add(alias)
        expectedJsExports.add(alias)
        collisionNotes.push(`${spec}: '${name}' kept on its first owner; ${m.pkg} exposed as '${alias}'`)
      }
    }
    for (const name of m.surface.typeExports) {
      if (usedNames.has(name)) {
        const alias = `${m.prefix}${pascal(name)}`
        if (!usedNames.has(alias)) {
          typeAlias.push({ orig: name, alias })
          usedNames.add(alias)
          continue
        }
      }
      // Either unused bare name, or alias already claimed above -> emit bare type (if free) or alias
      if (!usedNames.has(name)) {
        typeDirect.push(name)
        usedNames.add(name)
      } else {
        const alias = `${m.prefix}${pascal(name)}`
        if (usedNames.has(alias)) throw new Error(`E_UMBRELLA_TYPE_ALIAS_COLLISION: ${alias}`)
        typeAlias.push({ orig: name, alias })
        usedNames.add(alias)
      }
    }

    if (valueDirect.length) jsLines.push(`export { ${valueDirect.join(', ')} } from '${spec}';`)
    for (const { orig, alias } of valueAlias) jsLines.push(`export { ${orig} as ${alias} } from '${spec}';`)
    if (typeDirect.length) dtsLines.push(`export type { ${typeDirect.join(', ')} } from '${spec}';`)
    // For .d.ts, declare value re-exports too so consumers see value types
    if (valueDirect.length) dtsLines.push(`export { ${valueDirect.join(', ')} } from '${spec}';`)
    for (const { orig, alias } of valueAlias) dtsLines.push(`export { ${orig} as ${alias} } from '${spec}';`)
    for (const { orig, alias } of typeAlias) dtsLines.push(`export type { ${orig} as ${alias} } from '${spec}';`)
  }

  // Namespace exports (`all.core`, `all.mesh`, ...) for deterministic sub-package access
  for (const m of modules) {
    const nsName = isCoreShort(m) ? 'core' : m.ns
    const spec = m.external ? '@faicad/faijs' : `./dist-bundled/${m.short}/index.js`
    const finalNs = usedNames.has(nsName) ? `${nsName}Namespace` : nsName
    usedNames.add(finalNs)
    expectedJsExports.add(finalNs)
    jsLines.push(`export * as ${finalNs} from '${spec}';`)
    dtsLines.push(`export * as ${finalNs} from '${spec}';`)
  }

  for (const n of collisionNotes) {
    jsLines.push(`// disambiguated: ${n}`)
    dtsLines.push(`// disambiguated: ${n}`)
  }
  jsLines.push('')
  dtsLines.push('')

  fs.writeFileSync(path.join(__dirname, 'index.js'), jsLines.join('\n'), 'utf8')
  fs.writeFileSync(path.join(__dirname, 'index.d.ts'), dtsLines.join('\n'), 'utf8')
  return { expectedJsExports, collisionNotes }
}

function isCoreShort(m) {
  return m.short === 'core'
}

async function verifyGeneratedIndex(expectedJsExports) {
  const url = pathToFileURL(path.join(__dirname, 'index.js')).href + `?v=${Date.now()}`
  let mod
  try {
    mod = await import(url)
  } catch (e) {
    throw new Error(`E_UMBRELLA_INDEX_LOAD_FAILED: generated index.js failed to import/link: ${e.message}`)
  }
  const missing = [...expectedJsExports].filter((k) => !(k in mod))
  if (missing.length > 0) {
    throw new Error(`E_UMBRELLA_INDEX_MISSING_EXPORTS: generated index.js lacks ${missing.length} declared export(s): ${missing.slice(0, 10).join(', ')}`)
  }
  return Object.keys(mod).length
}

async function main() {
  const args = process.argv.slice(2)
  const skipDepBuild = args.includes('--no-build-deps')

  if (!skipDepBuild) {
    const order = ['@faicad/faijs', ...SUB_PACKAGES.map((s) => s.pkg), CLI.pkg]
    for (const name of order) {
      process.stdout.write(`[faijs-all build] building ${name} ...\n`)
      runWorkspaceBuild(name)
    }
  }

  // Strict dist presence checks (zero warn-skip).
  for (const sub of [...SUB_PACKAGES]) {
    const src = path.resolve(pkgRoot, sub.dir)
    if (!fs.existsSync(path.join(src, 'index.js'))) {
      throw new Error(`E_UMBRELLA_MISSING_DIST: ${sub.pkg} dist/index.js missing at ${src} — build failed or --no-build-deps used before build`)
    }
  }
  const cliSrc = path.resolve(pkgRoot, CLI.dir)
  if (!fs.existsSync(path.join(cliSrc, 'bin.js'))) {
    throw new Error(`E_UMBRELLA_MISSING_DIST: CLI dist/bin.js missing at ${cliSrc}`)
  }

  // Clean destinations
  const bundledDir = path.resolve(__dirname, 'dist-bundled')
  const cliDst = path.resolve(__dirname, 'dist-cli')
  fs.rmSync(bundledDir, { recursive: true, force: true })
  fs.rmSync(cliDst, { recursive: true, force: true })
  fs.mkdirSync(bundledDir, { recursive: true })
  fs.mkdirSync(cliDst, { recursive: true })

  // Copy + rewrite sub-package dists
  for (const sub of SUB_PACKAGES) {
    const src = path.resolve(pkgRoot, sub.dir)
    const dst = path.join(bundledDir, sub.short)
    fs.cpSync(src, dst, { recursive: true })
    process.stdout.write(`[faijs-all build] copied ${sub.pkg} → dist-bundled/${sub.short}/\n`)
  }
  rewriteDir(bundledDir, bundledDir)

  // Copy + rewrite CLI dist
  fs.cpSync(cliSrc, cliDst, { recursive: true })
  rewriteDir(cliDst, bundledDir)

  // Sync LICENSE from repo root so files:['LICENSE'] is always real.
  const rootLicense = path.join(repoRoot, 'LICENSE')
  if (!fs.existsSync(rootLicense)) throw new Error('E_UMBRELLA_LICENSE_MISSING: root LICENSE not found')
  fs.copyFileSync(rootLicense, path.join(__dirname, 'LICENSE'))

  // Generate explicit disambiguated index.js + index.d.ts and verify runtime linkage.
  const { expectedJsExports, collisionNotes } = generateEntryFiles(bundledDir)
  const runtimeCount = await verifyGeneratedIndex(expectedJsExports)
  process.stdout.write(
    `[faijs-all build] generated explicit index.js/index.d.ts — runtime exports=${runtimeCount}, ` +
      `expected named=${expectedJsExports.size}, disambiguated aliases=${collisionNotes.length}\n`,
  )
  for (const n of collisionNotes) process.stdout.write(`  disambiguated: ${n}\n`)
}

main().catch((e) => {
  process.stderr.write(`${e.stack || e.message || String(e)}\n`)
  process.exit(1)
})
