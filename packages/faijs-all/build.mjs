/**
 * faijs-all umbrella build script.
 *
 * Step 1: copy each publish-frozen sub-package's `dist/` into
 *         `dist-bundled/<pkg-short-name>/`.
 * Step 2: rewrite bare-import specifiers inside the copied dist so that
 *         `@faicad/faijs-mesh`, `@faicad/faijs-gears`, etc. resolve to the
 *         local bundled copies instead of the npm registry.
 *         `@faicad/faijs` (the only still-published family member) is left
 *         untouched — it stays a real `dependencies` entry.
 * Step 3: copy the CLI dist into `dist-cli/` (same as before).
 * Step 4: rewrite bare-imports in `dist-cli/` too.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(__dirname, '..')

/**
 * @typedef {{ short: string, pkg: string, dir: string }} SubPkg
 * `short`  — directory name under dist-bundled/ (e.g. `faijs-mesh`)
 * `pkg`    — full npm package name (e.g. `@faicad/faijs-mesh`)
 * `dir`    — source dist directory relative to packages/
 */
const SUB_PACKAGES = [
  { short: 'faijs-mesh',      pkg: '@faicad/faijs-mesh',      dir: 'mesh/dist' },
  { short: 'faijs-viewer',    pkg: '@faicad/faijs-viewer',    dir: 'faijs-viewer/dist' },
  { short: 'faijs-gears',     pkg: '@faicad/faijs-gears',     dir: 'faijs-gears/dist' },
  { short: 'faijs-fasteners', pkg: '@faicad/faijs-fasteners', dir: 'faijs-fasteners/dist' },
  { short: 'sheetmetal',      pkg: '@faicad/sheetmetal',      dir: 'sheetmetal/dist' },
  { short: 'cam',             pkg: '@faicad/cam',             dir: 'cam/dist' },
]

/** Map of `@faicad/<name>` → `dist-bundled/<short>/` for import rewriting. */
const REWRITE_MAP = new Map(SUB_PACKAGES.map((s) => [s.pkg, s.short]))

/**
 * Rewrite bare-import specifiers in a single JS file.
 *
 * Replaces `from '@faicad/faijs-mesh'`        → `from './faijs-mesh/index.js'`
 * Replaces `from '@faicad/faijs-mesh/browser'` → `from './faijs-mesh/browser.js'`
 * Replaces `from '@faicad/faijs-mesh/node'`    → `from './faijs-mesh/node.js'`
 *
 * `@faicad/faijs` (and its subpaths like `@faicad/faijs/api`) are left intact.
 *
 * @param {string} content  — file content
 * @param {string} fromRoot — absolute path to the dist-bundled/ dir (for relative path calc)
 * @param {string} fileDir  — absolute path to the directory containing the file being rewritten
 * @returns {string} rewritten content
 */
function rewriteImports(content, fromRoot, fileDir) {
  // Match: from '@faicad/<pkg-name>'  or  from '@faicad/<pkg-name>/<subpath>'
  // Capture group 1 = full package name (@faicad/xxx), group 2 = optional subpath
  return content.replace(
    /from\s+['"](@faicad\/[^'"/]+)(\/[^'"]*)?['"]/g,
    (match, pkgName, subpath) => {
      const short = REWRITE_MAP.get(pkgName)
      if (!short) return match // not a bundled package (e.g. @faicad/faijs — keep as-is)

      // Target: dist-bundled/<short>/<subpath or index.js>
      const targetFile = subpath
        ? `${short}${subpath}.js`
        : `${short}/index.js`

      // Calculate relative path from fileDir to fromRoot
      let rel = path.relative(fileDir, fromRoot)
      if (!rel.startsWith('.')) rel = './' + rel
      // Normalize to forward slashes (Windows)
      rel = rel.replace(/\\/g, '/')

      return match.replace(`'${pkgName}${subpath || ''}'`, `'${rel}/${targetFile}'`)
                 .replace(`"${pkgName}${subpath || ''}"`, `"${rel}/${targetFile}"`)
    },
  )
}

/** Recursively rewrite all .js files in a directory. */
function rewriteDir(dir, fromRoot) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      rewriteDir(fullPath, fromRoot)
    } else if (entry.name.endsWith('.js')) {
      const content = fs.readFileSync(fullPath, 'utf8')
      const rewritten = rewriteImports(content, fromRoot, dir)
      if (rewritten !== content) {
        fs.writeFileSync(fullPath, rewritten)
      }
    }
  }
}

// ── Step 1: copy sub-package dists ───────────────────────────────────────────
const bundledDir = path.resolve(__dirname, 'dist-bundled')
fs.rmSync(bundledDir, { recursive: true, force: true })
fs.mkdirSync(bundledDir, { recursive: true })

for (const sub of SUB_PACKAGES) {
  const src = path.resolve(pkgRoot, sub.dir)
  const dst = path.resolve(bundledDir, sub.short)
  if (!fs.existsSync(src)) {
    console.warn(`[faijs-all build] WARNING: ${sub.pkg} dist not found at ${src}, skipping`)
    continue
  }
  fs.cpSync(src, dst, { recursive: true })
  console.log(`[faijs-all build] copied ${sub.pkg} → dist-bundled/${sub.short}/`)
}

// ── Step 2: rewrite bare imports in dist-bundled/ ────────────────────────────
rewriteDir(bundledDir, bundledDir)
console.log('[faijs-all build] rewrote bare imports in dist-bundled/')

// ── Step 3: copy CLI dist into dist-cli/ ─────────────────────────────────────
const cliSrc = path.resolve(pkgRoot, 'cli/dist')
const cliDst = path.resolve(__dirname, 'dist-cli')
if (fs.existsSync(cliSrc)) {
  fs.rmSync(cliDst, { recursive: true, force: true })
  fs.cpSync(cliSrc, cliDst, { recursive: true })
  console.log('[faijs-all build] copied CLI dist → dist-cli/')

  // ── Step 4: rewrite bare imports in dist-cli/ ──────────────────────────────
  rewriteDir(cliDst, bundledDir)
  console.log('[faijs-all build] rewrote bare imports in dist-cli/')
} else {
  console.warn('[faijs-all build] WARNING: faijs-cli dist not found, dist-cli/ not updated')
}
