/**
 * check-no-three-published — 发布包 zero-three 依赖门禁。
 *
 * 规则：可发布包（package.json 非 private）不得在**发布产物**里携带 three.js：
 *
 *   1. package.json 的 dependencies / peerDependencies / optionalDependencies /
 *      keywords 不得出现 `three` / `@types/three` / `three-162`（npm 别名指向 three）。
 *      —— devDependencies 是开发期依赖，不进消费者依赖树，不在本门禁范围（测试
 *         基准 three-162 与 demo 的 three 按项目约定属于合法使用）。
 *   2. src/ 与 dist/ 的 .js/.ts/.d.ts 不得有 `from 'three'`、`require('three')`、
 *      `import('three')` 静态引用（覆盖 `three/examples/**` 子路径与别名 three-162）。
 *
 * 白名单（同名而非 three.js，不误报）：
 *   - `threemf-*` / `ThreeMF*` —— 3MF 文件格式导出。
 *   - 注释与字符串里的 "no THREE"、"groups of three"、"three outcomes" 等英文/说明
 *     文字：只匹配真实 import/声明语法，不做全文 "three" 子串扫描。
 *
 * 边界：`packages/demo`（private）与 private 包整体跳过；root 聚合器（private）跳过。
 *
 * Usage: node scripts/check-no-three-published.mjs [--self-test]
 * Exit code: 0 = pass; 1 = violations found.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const BANNED_DEPS = new Set(['three', '@types/three', 'three-162'])
const DEP_SECTIONS = ['dependencies', 'peerDependencies', 'optionalDependencies']
const SRC_DIRS = ['src', 'dist']
const CODE_EXT = /\.(?:js|mjs|cjs|ts|tsx|d\.ts)$/
// 只匹配真实模块语法，避免命中注释/散文里的 "three"。
const IMPORT_RE = /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*)['"]three(?:-162)?(?:\/[^'"]*)?['"]/g

/** 读取一个 JSON 文件；不存在返回 null。 */
function readJson(path) {
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

/** 递归收集目录下指定扩展名的文件。 */
function walk(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, ent.name)
    if (ent.isDirectory()) walk(p, out)
    else if (CODE_EXT.test(ent.name)) out.push(p)
  }
  return out
}

/**
 * 纯规则引擎：给定包描述符，返回违例字符串数组。
 * @param {{name:string, pj:object, codeFiles:Array<{path:string,text:string}>}} pkg
 */
export function collectViolations(pkg) {
  const violations = []
  const { name, pj, codeFiles = [] } = pkg

  for (const section of DEP_SECTIONS) {
    for (const dep of Object.keys(pj[section] || {})) {
      if (BANNED_DEPS.has(dep)) {
        violations.push(`${name}: ${section} 含 three 依赖 "${dep}"`)
      }
    }
  }
  for (const kw of pj.keywords || []) {
    if (typeof kw === 'string' && BANNED_DEPS.has(kw)) {
      violations.push(`${name}: keywords 含 "${kw}"`)
    }
  }
  for (const file of codeFiles) {
    IMPORT_RE.lastIndex = 0
    const hits = [...file.text.matchAll(IMPORT_RE)]
    for (const hit of hits) {
      const line = file.text.slice(0, hit.index).split('\n').length
      violations.push(`${name}: ${file.path}:${line} 静态引用 ${JSON.stringify(hit[0].trim())}`)
    }
  }
  return violations
}

/** 发现所有可发布 workspace 包（root workspaces 数组，排除 private）。 */
function discoverPublishable() {
  const root = readJson(join(ROOT, 'package.json')) || {}
  const dirs = root.workspaces || []
  const pkgs = []
  for (const pattern of dirs) {
    // workspaces 形如 "packages/core" —— 直接当相对目录处理，支持通配尾段。
    const base = pattern.replace(/\/\*$/, '')
    if (!pattern.endsWith('/*')) {
      const pj = readJson(join(ROOT, base, 'package.json'))
      if (pj && !pj.private) pkgs.push({ dir: join(ROOT, base), pj })
    } else {
      if (!existsSync(join(ROOT, base))) continue
      for (const ent of readdirSync(join(ROOT, base), { withFileTypes: true })) {
        if (!ent.isDirectory()) continue
        const pj = readJson(join(ROOT, base, ent.name, 'package.json'))
        if (pj && !pj.private) pkgs.push({ dir: join(ROOT, base, ent.name), pj })
      }
    }
  }
  // 去重（workspaces 数组可能同时列目录与通配符）。
  const seen = new Set()
  return pkgs.filter((p) => (seen.has(p.dir) ? false : (seen.add(p.dir), true)))
}

/** 真实仓库扫描。 */
function scan() {
  const all = []
  for (const { dir, pj } of discoverPublishable()) {
    const codeFiles = []
    for (const sub of SRC_DIRS) {
      for (const path of walk(join(dir, sub))) {
        codeFiles.push({ path: path.slice(ROOT.length + 1), text: readFileSync(path, 'utf8') })
      }
    }
    all.push({ name: pj.name, pj, codeFiles })
  }
  return all
}

/** 规则引擎自测：合成包集钉住 pass/fail 边界。 */
function selfTest() {
  const cases = [
    {
      title: '干净包通过',
      pkg: {
        name: 'clean',
        pj: { dependencies: { fflate: '*' }, peerDependencies: { occt: '*' }, keywords: ['cad'] },
        codeFiles: [{ path: 'src/index.ts', text: "import { f } from 'fflate'\n// no THREE here\n" }],
      },
      expect: 0,
    },
    {
      title: 'peer 里的 three 被拦',
      pkg: { name: 'bad-peer', pj: { peerDependencies: { three: '^0.184.0' } }, codeFiles: [] },
      expect: 1,
    },
    {
      title: 'devDeps 里的 three-162 放行（测试基准合法）',
      pkg: { name: 'dev-ok', pj: { devDependencies: { 'three-162': 'npm:three@^0.162.0' } }, codeFiles: [] },
      expect: 0,
    },
    {
      title: 'keywords 里的 three 被拦',
      pkg: { name: 'bad-kw', pj: { keywords: ['three'] }, codeFiles: [] },
      expect: 1,
    },
    {
      title: '子路径 import 被拦',
      pkg: {
        name: 'bad-import',
        pj: {},
        codeFiles: [{ path: 'src/x.js', text: "import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'" }],
      },
      expect: 1,
    },
    {
      title: '注释/散文里的 three 不误报',
      pkg: {
        name: 'prose',
        pj: {},
        codeFiles: [{ path: 'dist/types.d.ts', text: '/** no THREE, groups of three, three outcomes */\n' }],
      },
      expect: 0,
    },
    {
      title: 'three-162 静态 import 被拦',
      pkg: {
        name: 'bad-alias',
        pj: {},
        codeFiles: [{ path: 'src/x.ts', text: "import * as THREE from 'three-162'" }],
      },
      expect: 1,
    },
  ]
  const failed = []
  for (const c of cases) {
    const got = collectViolations(c.pkg).length > 0 ? 1 : 0
    if (got !== c.expect) failed.push(`${c.title}: expected ${c.expect}, got ${got}`)
  }
  return failed
}

const invokedDirectly = process.argv[1] === fileURLToPath(import.meta.url)

if (invokedDirectly && process.argv.includes('--self-test')) {
  const failed = selfTest()
  if (failed.length) {
    console.error('check-no-three-published self-test FAILED:\n' + failed.map((f) => '  - ' + f).join('\n'))
    process.exit(1)
  }
  console.log(`check-no-three-published: self-test passed (7 cases)`)
  process.exit(0)
}

if (invokedDirectly && process.argv.includes('--list')) {
  for (const { pj } of discoverPublishable()) console.log(pj.name)
  process.exit(0)
}

if (invokedDirectly) {
  const violations = scan().flatMap(collectViolations)
  if (violations.length) {
    console.error('check-no-three-published: publishable packages carry three.js:\n' + violations.map((v) => '  - ' + v).join('\n'))
    process.exit(1)
  }
  console.log('check-no-three-published: no three.js in any publishable package')
}
