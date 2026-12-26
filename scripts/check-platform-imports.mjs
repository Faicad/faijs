/**
 * check-platform-imports — 平台 import 隔离守卫（narrowing plan Phase 8 / §1.1）
 *
 * 平台特定代码的约束（硬，§1.1）：
 *   判定「某段代码是不是平台特定代码」的唯一判据：它是否 import 了平台模块
 *   （occt-kernel/* 或 brepkit-kernel/*）。是 → 平台特定；否 → 只能用 L1，能力靠 L3 声明。
 *
 * 本脚本三条规则：
 *   规则 1（平台隔离）：中立模块集合（不含 @platform 标注的文件）不得 import
 *     `occt-kernel/*` / `smlib-kernel/*` / `brepkit-kernel/*`——保护小程序 bundle（静态 import 平台模块
 *     会 404 / 拖入整个 wasm 加载链）。
 *   规则 2（平台身份自证）：标注 `@platform occt` / `@platform smlib` 的文件，
 *     若含 defineOp 调用，必须声明对应的 `kernel: '<engine>'`（D11：import 了平台模块的 op
 *     必须把内核归属写进定义，拦截发生在执行期 dispatchPath，不依赖注册期校验）。
 *   规则 3（防回流）：`packages/* /src`、`packages/core/scripts`、`scripts` 中不允许再出现
 *     `engines:` / `engines =` 形式的能力声明（性能预算表等非声明项走 allowlist）。
 *
 * 豁免（平台文件集合，不受规则 1 约束）：
 *   - 头注释带 @platform 标注的文件；
 *   - 平台模块自身的实现文件（路径含 occt-kernel/、smlib-kernel/ 或 brepkit-kernel/）；
 *   - 适配器目录 brep/engine/adapters/（occt.ts / brepkit.ts / brep-mock.ts 的
 *     职责就是包装平台实例，接口完整性由 _Assert* 编译期断言兜底）。
 *
 * 用法：node scripts/check-platform-imports.mjs [--self-test]
 * 退出码：0 = 通过；1 = 发现违规
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as ts from 'typescript'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PLATFORM_MODULE_RE = /(?:^|\/)(?:occt|smlib|brepkit)-kernel\//
const PLATFORM_ANNOTATION_RE = /@platform\s+(occt|smlib|brepkit)/
const KERNEL_DECL_RE = /kernel\s*:\s*['"]%ENGINE%['"]/
const DEFINE_OP_RE = /\bdefineOp\s*\(/
// 能力声明写法：`engines: [...]` / `engines = [...]`（已彻底删除，统一用 kernel）。
const REMOVED_ENGINES_NAME = 'engines'
// 非能力声明的合法 `engines` 用途（按仓库相对路径 allowlist）。
const DECL_GUARD_ALLOWLIST = new Set([
  // 性能预算表按引擎 id 分组的顶层键，不是 op/函数能力声明。
  'scripts/perf-budget.json',
  'scripts/check-perf-budget.mjs',
  // 本守卫自身需要携带检测逻辑与自测样例。
  'scripts/check-platform-imports.mjs',
])

/** 用 TS AST 查找 removed `engines` 声明（忽略注释与普通字符串）；返回命中行号或 null。 */
function findRemovedEnginesDecl(code) {
  const sf = ts.createSourceFile('probe.ts', code, ts.ScriptTarget.ES2022, true)
  let hitLine = null
  const nameIsEngines = (name) => {
    if (!name) return false
    if (ts.isIdentifier(name)) return name.text === REMOVED_ENGINES_NAME
    if (ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
      return name.text === REMOVED_ENGINES_NAME
    }
    return false
  }
  const visit = (node) => {
    if (hitLine !== null) return
    if (
      (ts.isPropertyAssignment(node) || ts.isPropertySignature(node) || ts.isPropertyDeclaration(node)) &&
      nameIsEngines(node.name)
    ) {
      // `x as { engines?: unknown }` 是迁移守卫读取旧字段的断言类型，不是声明。
      if (
        ts.isPropertySignature(node) &&
        node.parent &&
        ts.isTypeLiteralNode(node.parent) &&
        node.parent.parent &&
        (ts.isAsExpression(node.parent.parent) || ts.isTypeAssertionExpression(node.parent.parent))
      ) {
        return
      }
      hitLine = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
      return
    }
    if (ts.isShorthandPropertyAssignment(node) && node.name.text === REMOVED_ENGINES_NAME) {
      hitLine = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
      return
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === REMOVED_ENGINES_NAME
    ) {
      hitLine = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return hitLine
}

/** 收集目录下所有 .ts/.tsx/.mjs/.js 文件（不含 node_modules/dist） */
function collectFiles(dir, out = []) {
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue
      collectFiles(full, out)
    } else if (/\.(?:ts|tsx|mjs|js)$/.test(entry.name)) {
      out.push(full)
    }
  }
  return out
}

/** 用 TS AST 提取全部 import specifier（含相对路径；天然排除注释与字符串）。 */
function allImportSpecifiers(code) {
  const out = new Set()
  const sf = ts.createSourceFile('probe.ts', code, ts.ScriptTarget.ES2022, true)
  const visit = (node) => {
    let spec
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      spec = node.moduleSpecifier.text
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      spec = node.arguments[0].text
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      spec = node.moduleSpecifier.text
    }
    if (spec) out.add(spec)
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

/** 文件是否属于豁免的平台文件集合（标注 / 平台实现 / 适配器目录 / 测试 / 平台入口）。 */
function isPlatformFile(relPath, code) {
  if (PLATFORM_ANNOTATION_RE.test(code)) return true
  if (PLATFORM_MODULE_RE.test(relPath)) return true
  if (relPath.includes('brep/engine/adapters/')) return true
  if (relPath.endsWith('.test.ts') || relPath.endsWith('.test.tsx')) return true
  // 平台装配/桥接入口：引擎聚合入口与 node 宿主（小程序 bundle 从 weapp.ts 进，
  // 不会经过这些装配点；测试替身、CLI 同理不在约束对象内）。
  if (
    [
      'packages/core/src/index.ts',
      'packages/core/src/browser.ts',
      'packages/core/src/node.ts',
      'packages/core/src/weapp.ts',
      'packages/core/src/csg.ts',
      'packages/core/src/sdf.ts',
      'packages/core/src/sdk.ts',
    ].includes(relPath)
  ) return true
  if (relPath.startsWith('packages/core/src/node-host/')) return true
  if (relPath.startsWith('packages/core/src/fcstd/')) return true
  return false
}

/** 单文件规则判定（主流程与自测共用）。 */
function checkSource(rel, code) {
  const violations = []
  const isPlatform = isPlatformFile(rel, code)

  // 规则 1：中立文件不得静态 import 平台模块。
  if (!isPlatform) {
    for (const spec of allImportSpecifiers(code)) {
      if (PLATFORM_MODULE_RE.test(spec)) {
        violations.push(`[R1] ${rel}: neutral module must not import platform module "${spec}"`)
      }
    }
  }

  // 规则 2：@platform 标注文件若有 defineOp，必须声明对应 kernel。
  const ann = code.match(PLATFORM_ANNOTATION_RE)
  if (ann && DEFINE_OP_RE.test(code)) {
    const engine = ann[1]
    const expected = new RegExp(KERNEL_DECL_RE.source.replaceAll('%ENGINE%', engine))
    if (!expected.test(code)) {
      violations.push(`[R2] ${rel}: @platform ${engine} file with defineOp must declare kernel: '${engine}'`)
    }
  }

  return violations
}

function runSelfTest() {
  const cases = [
    {
      name: 'neutral module importing platform module → R1 fail',
      rel: 'packages/core/src/neutral.ts',
      code: `import { x } from '../occt-kernel/kernel'\nexport const y = x\n`,
      expectFail: true,
    },
    {
      name: '@platform occt defineOp declaring only engines → R2 fail',
      rel: 'packages/core/src/api/demo.ts',
      code: `/** @platform occt */\nexport const demo = defineOp({ name: 'demo', engines: ['occt'], brep: fn })\n`,
      expectFail: true,
    },
    {
      name: '@platform occt defineOp declaring kernel occt → pass',
      rel: 'packages/core/src/api/demo.ts',
      code: `/** @platform occt */\nexport const demo = defineOp({ name: 'demo', kernel: 'occt', brep: fn })\n`,
      expectFail: false,
    },
    {
      name: '@platform smlib defineOp declaring wrong kernel → R2 fail',
      rel: 'packages/core/src/api/demo.ts',
      code: `/** @platform smlib */\nexport const demo = defineOp({ name: 'demo', kernel: 'occt', brep: fn })\n`,
      expectFail: true,
    },
    {
      name: '@platform smlib defineOp declaring kernel smlib → pass',
      rel: 'packages/core/src/api/demo.ts',
      code: `/** @platform smlib */\nexport const demo = defineOp({ name: 'demo', kernel: 'smlib', brep: fn })\n`,
      expectFail: false,
    },
  ]
  let failures = 0
  for (const c of cases) {
    const got = checkSource(c.rel, c.code)
    const failed = got.length > 0
    if (failed !== c.expectFail) {
      failures++
      console.error(`[self-test] FAIL: ${c.name} (expected ${c.expectFail ? 'violation' : 'pass'}, got ${JSON.stringify(got)})`)
    }
  }
  // 规则 3 自测：源文件里的 engines 声明必须被拒；注释/普通文案不算声明。
  if (findRemovedEnginesDecl(`defineOp({ name: 'demo', engines: ['occt'], brep: fn })`) === null) {
    failures++
    console.error('[self-test] FAIL: R3 must reject removed engines object declaration')
  }
  if (findRemovedEnginesDecl(`;(fn as { engines?: readonly string[] }).engines = ['occt']`) === null) {
    failures++
    console.error('[self-test] FAIL: R3 must reject removed engines property assignment')
  }
  if (findRemovedEnginesDecl(`interface X { engines?: readonly string[] }`) === null) {
    failures++
    console.error('[self-test] FAIL: R3 must reject removed engines type member')
  }
  if (findRemovedEnginesDecl(`// engines: ['occt'] is removed\nconst s = "engines: old"`) !== null) {
    failures++
    console.error('[self-test] FAIL: R3 must ignore comments and ordinary strings')
  }
  if (KERNEL_DECL_RE.test(`engines: ['occt']`) && !KERNEL_DECL_RE.test(`kernel: 'occt'`)) {
    failures++
    console.error('[self-test] FAIL: kernel declaration regex must ignore engines-only declaration')
  }
  if (failures > 0) {
    console.error(`[check-platform-imports] self-test failed: ${failures} case(s)`)
    process.exitCode = 1
  } else {
    console.log(`[check-platform-imports] self-test OK — ${cases.length + 2} cases`)
  }
}

const selfTest = process.argv.includes('--self-test')
if (selfTest) {
  runSelfTest()
} else {
  const violations = []
  let checkedFiles = 0
  let platformFiles = 0
  let declCheckedFiles = 0

  const roots = ['packages/core/src']
  for (const root of roots) {
    const absRoot = join(repoRoot, root)
    for (const file of collectFiles(absRoot).filter((f) => /\.tsx?$/.test(f))) {
      checkedFiles++
      const rel = file
        .replace(repoRoot + '\\', '')
        .replace(repoRoot + '/', '')
        .replace(/\\/g, '/')
      const code = readFileSync(file, 'utf-8')
      const isPlatform = isPlatformFile(rel, code)
      if (isPlatform) platformFiles++
      violations.push(...checkSource(rel, code))
    }
  }

  // 规则 3：防回流扫描（packages/*/src、packages/core/scripts、scripts）。
  const declRoots = new Set(['packages/core/src', 'packages/core/scripts', 'scripts'])
  for (const pkgDir of readdirSync(join(repoRoot, 'packages'), { withFileTypes: true })) {
    if (!pkgDir.isDirectory()) continue
    const src = `packages/${pkgDir.name}/src`
    if (existsSync(join(repoRoot, src))) declRoots.add(src)
  }
  for (const root of declRoots) {
    const absRoot = join(repoRoot, root)
    for (const file of collectFiles(absRoot)) {
      const rel = file
        .replace(repoRoot + '\\', '')
        .replace(repoRoot + '/', '')
        .replace(/\\/g, '/')
      if (DECL_GUARD_ALLOWLIST.has(rel)) continue
      declCheckedFiles++
      const code = readFileSync(file, 'utf-8')
      const hitLine = findRemovedEnginesDecl(code)
      if (hitLine !== null) {
        violations.push(`[R3] ${rel}:${hitLine}: removed 'engines' declaration — declare kernel: 'common' | 'occt' | 'smlib' instead`)
      }
    }
  }

  if (violations.length > 0) {
    console.error(`[check-platform-imports] ${violations.length} violation(s):`)
    for (const v of violations) console.error('  ' + v)
    process.exitCode = 1
  } else {
    console.log(
      `[check-platform-imports] OK — ${checkedFiles} platform files checked (${platformFiles} platform), ${declCheckedFiles} declaration files checked, no violations`
    )
  }
}