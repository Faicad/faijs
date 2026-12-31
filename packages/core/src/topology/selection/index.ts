/**
 * topology/selection — 当前态选择器薄封装。
 *
 * 选择器只读取当前 Shape 的子形状枚举与几何谓词，绝不访问 lineage 或任何历史数据。
 * 输出为 owner Shape 的 0 基 ordinal 升序去重列表。
 * 错误判定顺序：BREP（E_TOPO_MESH_UNSUPPORTED）→ kind（E_SELECTOR_BAD_KIND）→
 * selector 类型与语法（E_SELECTOR_BAD_INPUT）与 kernel 声明（E_SELECTOR_BAD_INPUT /
 * E_SELECTOR_KERNEL_REQUIRED / E_BREP_UNSUPPORTED）→ 几何枚举与求值（E_SELECTOR_BAD_INPUT / E_ENTITY_STALE）。
 */

import type { Shape } from '../../shape/types'
import { brepOf, hasBrep, isShape } from '../../shape'
import { getBrepApi } from '../../brep/handle-bridge'
import type { BrepHandle } from '../../brep/engine/types'
import type { EntityKind } from '../entity/types'
import { isEntityKind, handlesToOwnerOrdinals } from '../entity/ref'
import { topoError } from '../entity/errors'
import type { SelectorExpr } from '../../api/cadquery-selectors/types'
import {
  assertSelectorAstKernelAllowed,
  assertSelectorKernelOptions,
  parseSelectorForKernelCheck,
  type SelectorKernelOptions,
} from './selector-kernel'
import {
  EmptyNthError,
  evaluateHandlesTrace,
  type StepTrace,
} from '../../api/cadquery-selectors/resolve'

/**
 * 校验目标为 BREP Shape 并返回其 BREP 句柄（`!== undefined` 判断，brepkit 0 句柄合法）。
 * @param shape - 待校验的值（须为带 BREP 的 Shape）。
 * @param what - 错误消息上下文名称。
 * @returns Shape 的 BREP 句柄。
 */
export function requireBrepOwner(shape: unknown, what: string): BrepHandle {
  if (!isShape(shape) || !hasBrep(shape) || brepOf(shape) === undefined) {
    throw topoError(
      'E_TOPO_MESH_UNSUPPORTED',
      `${what}: selector queries are BREP-only; mesh shapes do not carry selector topology`,
      'pass a cad (BREP) Shape',
    )
  }
  return brepOf(shape) as BrepHandle
}

/**
 * 校验 EntityKind（非法抛 E_SELECTOR_BAD_KIND）。
 * @param kind - 待校验的种类值。
 * @returns 合法 EntityKind。
 */
export function requireEntityKind(kind: unknown): EntityKind {
  if (!isEntityKind(kind)) {
    throw topoError('E_SELECTOR_BAD_KIND', `kind must be 'face' | 'edge' | 'vertex' (got ${String(kind)})`)
  }
  return kind
}

/**
 * 校验 selector 为字符串（允许 `''`/纯空白表示多选全集；非字符串抛 E_SELECTOR_BAD_INPUT）。
 * @param selector - 待校验的选择器值。
 * @returns 合法字符串选择器。
 */
export function requireSelectorString(selector: unknown): string {
  if (typeof selector !== 'string') {
    throw topoError('E_SELECTOR_BAD_INPUT', `selector must be a string (got ${typeof selector})`)
  }
  return selector
}

/**
 * 在给定 owner Shape 的候选 ordinal 集上求值选择器表达式，返回 owner 0 基 ordinal 与 trace。
 *
 * @param shape - owner Shape 快照。
 * @param kind - 目标实体种类。
 * @param selector - 选择器表达式（`trim()===''` 表示候选全集不过滤）。
 * @param candidateOrdinals - 可选候选 ordinal 子集（如链式 Selection 映射回的 owner ordinal 集合）；省略为全部。
 * @param options - 可选内核声明（仅 OCCT 支持的选择器须显式传 `{ kernel: 'occt' }`）。
 * @returns 升序去重的 owner ordinal 与单步 trace。
 */
export function evaluateSelectorOrdinals(
  shape: Shape,
  kind: EntityKind,
  selector: string,
  candidateOrdinals?: readonly number[],
  options?: SelectorKernelOptions,
): { ordinals: number[]; step: StepTrace } {
  const ownerHandle = requireBrepOwner(shape, 'selection')
  const validKind = requireEntityKind(kind)
  const sel = requireSelectorString(selector)
  let ast: SelectorExpr | undefined
  if (sel.trim() !== '') {
    ast = parseSelectorForKernelCheck(sel)
    assertSelectorAstKernelAllowed(ast, options)
  } else {
    assertSelectorKernelOptions(options)
  }

  let allHandles: BrepHandle[]
  try {
    allHandles = getBrepApi().getSubShapes(ownerHandle, validKind)
  } catch {
    throw topoError('E_ENTITY_STALE', `selection: shape BREP handle is stale and cannot enumerate ${validKind}`)
  }

  let candOrdinals: number[]
  if (candidateOrdinals !== undefined) {
    const set = new Set<number>()
    for (const o of candidateOrdinals) {
      if (!Number.isInteger(o) || o < 0 || o >= allHandles.length) {
        throw topoError('E_ENTITY_STALE', `candidate ordinal ${o} is out of range [0, ${allHandles.length})`)
      }
      set.add(o)
    }
    candOrdinals = [...set].sort((a, b) => a - b)
  } else {
    candOrdinals = allHandles.map((_, i) => i)
  }
  const candHandles = candOrdinals.map((o) => allHandles[o]!)

  if (sel.trim() === '') {
    return {
      ordinals: candOrdinals,
      step: { kind: validKind, selector: sel, candidateCount: candHandles.length, handles: candHandles, trace: null },
    }
  }

  let step: StepTrace
  try {
    step = evaluateHandlesTrace(ownerHandle, validKind, candHandles, sel, ast)
  } catch (err) {
    if (err instanceof SyntaxError || err instanceof RangeError || err instanceof EmptyNthError) {
      throw topoError(
        'E_SELECTOR_BAD_INPUT',
        `invalid selector ${JSON.stringify(sel)}: ${(err as Error).message}`,
        'check selector syntax and keep [k] an integer within the available clusters',
      )
    }
    throw err
  }

  const ordinals = handlesToOwnerOrdinals(shape, validKind, step.handles)
  return { ordinals, step }
}
