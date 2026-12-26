/**
 * P1-2 收口守卫：核心与 cad_mesh 的每一处内部错误构造都必须自带场景化
 * `hint` / `suggestion`，不得再依赖运行时 `FALLBACK_HINTS` 兜底。
 *
 * 覆盖的错误构造形态：
 * - `FaijsError` / `faijsError` / `FaiProfileError`：第 3 参选项对象含 `hint`（或 `suggestion`）；
 * - `OpError`：第 4 参选项对象含 `hint`（或 `suggestion`）；
 * - `kernelError` / `validationError` / `ioError` / `queryError` / `unsupportedError` /
 *   `computationError` / `typeCastError` / `sketcherStateError` / `moduleInitError`：第 5 参 `suggestion` 非空；
 * - `BrepUnsupportedError` / `HostUnsupportedError`：第 3 参 `hint` 非空。
 *
 * 选项对象若来自变量（非字面量）或展开属性，视为已提供（运行时由调用方保证）。
 */
import { describe, expect, it } from 'vitest'
import ts from 'typescript'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGES_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
const SCAN_DIRS = [join(PACKAGES_ROOT, 'core', 'src'), join(PACKAGES_ROOT, 'mesh', 'src')]

const OPTION_ERROR_FACTORIES: Record<string, number> = {
  FaijsError: 2,
  faijsError: 2,
  FaiProfileError: 2,
  OpError: 3,
}

const SUGGESTION_FACTORIES = new Set([
  'kernelError',
  'validationError',
  'ioError',
  'queryError',
  'unsupportedError',
  'computationError',
  'typeCastError',
  'sketcherStateError',
  'moduleInitError',
])

const HINT_CLASSES = new Set(['BrepUnsupportedError', 'HostUnsupportedError'])

function collectTsFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) collectTsFiles(full, out)
    else if (name.endsWith('.ts') && !name.endsWith('.d.ts') && !name.endsWith('.test.ts')) out.push(full)
  }
  return out
}

function isNonEmptyStringLiteral(node: ts.Expression | undefined): boolean {
  return node !== undefined && ts.isStringLiteralLike(node) && node.text.trim().length > 0
}

function optionObjectProvidesHint(arg: ts.Expression | undefined): boolean {
  if (arg === undefined) return false
  if (!ts.isObjectLiteralExpression(arg)) return true // variable / spread: caller-owned options
  return arg.properties.some((prop) => {
    if (ts.isSpreadAssignment(prop)) return true
    if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) return false
    const name = ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : undefined
    if (name !== 'hint' && name !== 'suggestion') return false
    if (ts.isShorthandPropertyAssignment(prop)) return true
    const init = prop.initializer
    if (ts.isStringLiteralLike(init)) return isNonEmptyStringLiteral(init)
    return !ts.isIdentifier(init) || init.text !== 'undefined'
  })
}

function argProvidesString(arg: ts.Expression | undefined): boolean {
  if (arg === undefined) return false
  if (ts.isIdentifier(arg)) return arg.text !== 'undefined'
  if (ts.isStringLiteralLike(arg)) return arg.text.trim().length > 0
  return true // template / call / ternary — non-empty checked by unit tests of the factory
}

function violationsInSource(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const out: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
      const callee = node.expression
      const name = ts.isIdentifier(callee) ? callee.text : undefined
      if (name !== undefined) {
        const args = node.arguments ?? []
        const optIdx = OPTION_ERROR_FACTORIES[name]
        let ok = true
        if (optIdx !== undefined) {
          ok = optionObjectProvidesHint(args[optIdx])
        } else if (SUGGESTION_FACTORIES.has(name)) {
          ok = argProvidesString(args[4])
        } else if (HINT_CLASSES.has(name)) {
          ok = argProvidesString(args[2])
        }
        if (!ok) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
          out.push(`${relative(PACKAGES_ROOT, file)}:${line} ${name}`)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return out
}

describe('P1-2 explicit hint coverage', () => {
  it('every internal error construction carries an explicit hint/suggestion', () => {
    const violations: string[] = []
    let scannedFiles = 0
    for (const dir of SCAN_DIRS) {
      for (const file of collectTsFiles(dir)) {
        scannedFiles++
        violations.push(...violationsInSource(file, readFileSync(file, 'utf8')))
      }
    }
    expect(scannedFiles).toBeGreaterThan(500)
    expect(violations).toEqual([])
  })

  it('recognises missing hints in synthetic error constructions', () => {
    const sample = `
      throw new FaijsError('E_X', 'msg')
      throw new FaijsError('E_X', 'msg', { hint: '怎么改' })
      throw new OpError('op', 'E_X', 'msg')
      throw new OpError('op', 'E_X', 'msg', { hint: '怎么改' })
      throw new FaiProfileError('E_X', 'msg')
      throw new FaiProfileError('E_X', 'msg', { hint: '怎么改' })
      const a = kernelError('E_X', 'msg')
      const b = kernelError('E_X', 'msg', undefined, undefined, '怎么改')
      throw new BrepUnsupportedError('E_X', undefined, '怎么改')
      throw new HostUnsupportedError('E_X')
    `
    const sampleFile = join(PACKAGES_ROOT, 'core', 'synthetic.ts')
    const prefix = relative(PACKAGES_ROOT, sampleFile)
    expect(violationsInSource(sampleFile, sample)).toEqual([
      `${prefix}:2 FaijsError`,
      `${prefix}:4 OpError`,
      `${prefix}:6 FaiProfileError`,
      `${prefix}:8 kernelError`,
      `${prefix}:11 HostUnsupportedError`,
    ])
  })
})