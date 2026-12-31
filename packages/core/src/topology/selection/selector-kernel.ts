/**
 * topology/selection/selector-kernel — 选择器与位置访问的纯静态 kernel 门禁。
 *
 * 只检查选择器 AST 类型原子（`SELECTOR_KERNEL_OVERRIDES` 静态表）与调用方显式传入的
 * `options.kernel` 声明，以及当前活动 BREP 引擎 id；绝不调用内核或做任何运行时几何探测。
 *
 * 内部模块：不从 `topology/selection/index.ts` 再导出（公共类型 `SelectorKernelOptions`
 * 由函数签名结构化引用，消费方直接从各自入口的 options 参数传入字面量 `{ kernel: 'occt' }`）。
 */

import { getActiveBrepEngineId } from '../../brep/engine/registry'
import { faijsError } from '../../api/faijs-error'
import { parseSelector } from '../../api/cadquery-selectors/grammar'
import type { SelectorExpr } from '../../api/cadquery-selectors/types'
import { topoError } from '../entity/errors'

/** 选择器与位置访问的可选内核声明（字面量仅允许 `'occt'`）。 */
export interface SelectorKernelOptions {
  readonly kernel?: 'occt'
}

/**
 * 跨核行为不一致、仅允许在 OCCT 上运行的类型原子静态表。
 * 值为 `'type:NAME'` → `{ kernel: 'occt' }`，与 `requiredKernelForAst` 查表键一致。
 */
export const SELECTOR_KERNEL_OVERRIDES = {
  'type:BEZIER': { kernel: 'occt' },
  'type:BSPLINE': { kernel: 'occt' },
  'type:REVOLUTION': { kernel: 'occt' },
  'type:EXTRUSION': { kernel: 'occt' },
  'type:OFFSET': { kernel: 'occt' },
  'type:OTHER': { kernel: 'occt' },
  'type:CIRCLE': { kernel: 'occt' },
  'type:ELLIPSE': { kernel: 'occt' },
  'type:HYPERBOLA': { kernel: 'occt' },
  'type:PARABOLA': { kernel: 'occt' },
} as const

/** 选择器 AST 节点类型别名。 */
export type SelectorAst = SelectorExpr

const OCCT_ALLOWED_ENGINES: ReadonlySet<string | null> = new Set(['occt', 'brep_mock', null])

function assertOcctEngineAllowed(context: string): void {
  const active = getActiveBrepEngineId()
  if (OCCT_ALLOWED_ENGINES.has(active)) return
  throw faijsError(
    'E_BREP_UNSUPPORTED',
    `${context}: kernel "occt" is required, but the active BREP engine is ${active ?? '<none>'}`,
    {
      hint: '切换到 occt 引擎运行该选择器，或改用两核一致（common）的选择器。',
    },
  )
}

/**
 * 解析非空选择器字符串并返回 AST；语法错误映射为 `E_SELECTOR_BAD_INPUT`。
 * @param selector - 非空选择器字符串。
 * @returns 解析后的选择器 AST。
 */
export function parseSelectorForKernelCheck(selector: string): SelectorAst {
  try {
    return parseSelector(selector)
  } catch (err) {
    if (err instanceof SyntaxError) {
      throw topoError(
        'E_SELECTOR_BAD_INPUT',
        `invalid selector ${JSON.stringify(selector)}: ${err.message}`,
        '检查选择器语法（[k] 只支持 >A[k] / <A[k] / >>A[k] / <<A[k] 形式）。',
      )
    }
    throw err
  }
}

/**
 * 递归遍历 AST（`atom` / `and` / `or` / `exc` 的 `terms`、`not` 的 `term`），
 * 若任一 `type` 类型原子命中 `SELECTOR_KERNEL_OVERRIDES` 则返回 `'occt'`，否则返回 `undefined`。
 * @param ast - 已解析的选择器 AST。
 * @returns 需要的内核名 `'occt'`，或 common 选择器对应的 `undefined`。
 */
export function requiredKernelForAst(ast: SelectorAst): 'occt' | undefined {
  switch (ast.op) {
    case 'atom': {
      const desc = ast.desc
      if (desc.kind === 'type') {
        const key = `type:${desc.name}` as keyof typeof SELECTOR_KERNEL_OVERRIDES
        if (Object.prototype.hasOwnProperty.call(SELECTOR_KERNEL_OVERRIDES, key)) {
          return SELECTOR_KERNEL_OVERRIDES[key].kernel
        }
      }
      return undefined
    }
    case 'not':
      return requiredKernelForAst(ast.term)
    case 'and':
    case 'or':
    case 'exc': {
      for (const term of ast.terms) {
        const req = requiredKernelForAst(term)
        if (req !== undefined) return req
      }
      return undefined
    }
  }
}

/**
 * 校验 options 本身合法性：必须是普通非数组对象（或 undefined），`kernel` 只允许 `'occt'` 或 `undefined`。
 * @param options - 待校验的 options 值。
 * @returns 合法化后的 `SelectorKernelOptions`（未传时返回 `{}`）。
 */
export function assertSelectorKernelOptions(options: unknown): SelectorKernelOptions {
  if (options === undefined) return {}
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    throw topoError(
      'E_SELECTOR_BAD_INPUT',
      `options must be an object like { kernel: 'occt' } (got ${options === null ? 'null' : Array.isArray(options) ? 'array' : typeof options})`,
    )
  }
  const kernel = (options as { kernel?: unknown }).kernel
  if (kernel !== undefined && kernel !== 'occt') {
    throw topoError(
      'E_SELECTOR_BAD_INPUT',
      `options.kernel must be 'occt' (got ${JSON.stringify(kernel)})`,
      '跨核选择器省略 options；仅 OCCT 支持的选择器显式传 { kernel: \'occt\' }。',
    )
  }
  return options as SelectorKernelOptions
}

/**
 * 字符串选择器入口门禁：空串/纯空白仅校验 options 后放行；否则解析 AST 后执行静态 kernel 门禁。
 * @param selector - 选择器字符串。
 * @param options - 可选内核声明。
 * @returns 无返回值（不允许时抛错）。
 */
export function assertSelectorKernelAllowed(selector: string, options: unknown): void {
  const opts = assertSelectorKernelOptions(options)
  if (selector.trim() === '') return
  assertSelectorAstKernelAllowed(parseSelectorForKernelCheck(selector), opts)
}

/**
 * 已解析 AST 入口门禁（避免调用方重复 parse）：
 * occt-only 类型原子要求显式声明 `{ kernel: 'occt' }`（未声明 `E_SELECTOR_KERNEL_REQUIRED`）；
 * 凡声明 `{ kernel: 'occt' }`（含 common 选择器）都限定只能在 occt（或测试豁免引擎）上运行。
 * @param ast - 已解析的选择器 AST。
 * @param options - 可选内核声明。
 * @returns 无返回值（不允许时抛错）。
 */
export function assertSelectorAstKernelAllowed(ast: SelectorAst, options: unknown): void {
  const opts = assertSelectorKernelOptions(options)
  const required = requiredKernelForAst(ast)
  const declared = opts.kernel === 'occt'
  if (required === 'occt' && !declared) {
    throw topoError(
      'E_SELECTOR_KERNEL_REQUIRED',
      'selector uses OCCT-only type atoms; pass { kernel: \'occt\' } explicitly to run it on OCCT',
      '该 %TYPE 类型在 OCCT 与 SMLib 上语义不一致：如确认只在 OCCT 运行，显式传 { kernel: \'occt\' }；否则改用 PLANE/CYLINDER/CONE/SPHERE/TORUS/LINE 类型原子或方向谓词。',
    )
  }
  if (declared) {
    assertOcctEngineAllowed('selector options.kernel="occt"')
  }
}

/**
 * `Selection.nth` / `first` / `items` 位置访问门禁：必须显式声明 `{ kernel: 'occt' }` 且在 occt 引擎运行。
 * @param options - 可选内核声明。
 * @returns 无返回值（不允许时抛错）。
 */
export function assertPositionalKernelOptions(options: unknown): void {
  const opts = assertSelectorKernelOptions(options)
  if (opts.kernel !== 'occt') {
    throw topoError(
      'E_SELECTOR_KERNEL_REQUIRED',
      'Selection positional access (nth/first/items) depends on engine enumeration order; pass { kernel: \'occt\' } explicitly to run on OCCT',
      '跨核可移植代码请用唯一选择器 + .unique()、.count，或用 .explain() 查看选择过程（默认不含几何摘要）；需要按选择取几何请用 cad.selectionGeometry(sel)；确需按位置取值时显式传 { kernel: \'occt\' }。',
    )
  }
  assertOcctEngineAllowed('Selection positional access')
}
