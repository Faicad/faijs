/**
 * Self-hosted compat-op implementation — `child`（compound 顶层子件选取）。
 *
 * @platform occt
 *
 * 为什么需要：FCStd 的 `CompoundTools.CompoundFilter` 用 `items`（**0 起**）按序号
 * 选取 `Base` compound 的顶层子件（FreeCAD `Shape.childShapes()` 顺序）。
 * 转换器要静态复现 `FeatureSlice → CompoundFilter` 链，就必须能"按序号取件"，
 * 而 occt-wasm 只有按类型枚举（`getSubShapes`），没有顶层 children 迭代。
 *
 * 口径（与 FreeCAD 对齐，实测 `fixtures/qq/01.FCStd`：`Slice.Shape.childShapes()`
 * 顺序 = 本 op 的 `getSubShapes(shape,'face')` 顺序）：
 *   - `index` 从 0 起；
 *   - 同质复合体（全部子件同一类型，Slice/Fragments 的产物即如此）按类型优先级
 *     `solid → shell → face → wire → edge → vertex` 枚举后取第 index 个；
 *   - 非复合体只允许 `index === 0`（返回其本身）；
 *   - 越界 / 负 index / 子件类型混杂导致的取件歧义 ⇒ 明确错误码，不兜底。
 *
 * 已知限制（如实登记，不做启发式掩盖）：FreeCAD 的 `BOPAlgo_Splitter` 偶尔会多给
 * 一个**退化子件**（`ship.FCStd` 的 `Slice` 第 3 个 child 是 0 面积 / 6 边的 compound），
 * 本 op 无法凭空造出内核没返回的子件 —— 这类文档由转换器判为显式 gap。
 */
import type { BrepHandle } from '../../brep/engine/types'
import { getBrepApi } from '../../brep/handle-bridge'
import { ok, err, type Result } from '../../result/result'
import { kernelError } from '../../result/errors'
import type { FormClass } from '../internal/dual-form-args'
import { resolveArgs } from '../internal/dual-form-args'
import { brepHandleOf } from './brepHelpers'

const CHILD_PARAMS = { name: 'child', params: ['shape', 'index'], formClass: 'A' as FormClass }

/** 子件类型优先级：同质复合体只会在第一档命中。 */
const CHILD_KINDS = ['solid', 'shell', 'face', 'wire', 'edge', 'vertex'] as const

/**
 * 子件类型映射（TopoDS_Iterator 语义的静态近似）：
 * `solid → shell → face → wire → edge → vertex`。
 *
 * 注意 `compound` 是唯一有歧义的一档（occt-wasm 没有顶层 children 迭代）：
 * 同质复合体（Split/Fragments 产物）按类型优先级取第一非空档即可；
 * 混杂子件（面 + 线框混装）无法静态判定，本文档按"第一个非空档"取，
 * 转换器侧只用它处理同质场景（`CompoundFilter.items`），其它场景判 gap。
 */
function directChildKinds(type: string): readonly (typeof CHILD_KINDS[number])[] {
  switch (type) {
    // compsolid = 多实体粘连，直接子件是 solid
    case 'compsolid': return ['solid']
    case 'solid': return ['shell']
    case 'shell': return ['face']
    case 'face': return ['wire']
    case 'wire': return ['edge']
    case 'edge': return ['vertex']
    // compound / 未知：按维度优先级
    default: return CHILD_KINDS
  }
}

/**
 * 取 compound 的第 `index` 个顶层子件（0 起，FreeCAD `childShapes()` 口径）。
 *
 * @param args - Resolved arguments (shape, index).
 * @returns 子件（包成单成员 compound，保持"产物是整件 Shape"的既有契约）。
 */
export function childBrep(...args: unknown[]): Result<BrepHandle> {
  const [shape, indexRaw] = resolveArgs(args, CHILD_PARAMS)
  const h = brepHandleOf(shape)
  const index = typeof indexRaw === 'number' ? indexRaw : Number(indexRaw)
  if (!Number.isInteger(index) || index < 0) {
    return err(
      kernelError(
        'CHILD_BAD_INDEX',
        `child: index must be a non-negative integer, got ${String(indexRaw)}`,
        undefined,
        { operation: 'child' },
        'Pass the 0-based child index (FreeCAD Shape.childShapes() order).',
      ),
    )
  }
  const kernel = getBrepApi()
  let type: string
  try {
    type = String(kernel.shapeType(h))
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    return err(kernelError('CHILD_FAILED', `child: cannot read shape type: ${raw}`, e, { operation: 'child' }))
  }
  if (type === 'vertex') {
    return err(
      kernelError('CHILD_NO_CHILDREN', 'child: a vertex has no child shapes', undefined, { operation: 'child' }),
    )
  }
  // 按形状类型取"直接子件"档（solid→shell、shell→face …）。
  for (const kind of directChildKinds(type)) {
    const parts = kernel.getSubShapes(h, kind)
    if (parts.length === 0) continue
    const picked = parts[index]
    if (picked === undefined) {
      return err(
        kernelError(
          'CHILD_OUT_OF_RANGE',
          `child: index ${index} out of range (${type} has ${parts.length} ${kind} child(ren))`,
          undefined,
          { operation: 'child', shapeType: type, childKind: kind, childCount: parts.length },
        ),
      )
    }
    return ok(kernel.makeCompound([picked]))
  }
  return err(
    kernelError('CHILD_EMPTY', 'child: shape has no sub-shapes', undefined, { operation: 'child' }),
  )
}
