/**
 * Self-hosted compat-op implementation — `childShapes`（compound 顶层子件列表）。
 *
 * @platform occt
 *
 * 签名与 FreeCAD `Part.Shape.childShapes(cumOri = true, cumLoc = true) -> List`
 * 一致（FreeCAD `TopoShape.pyi`）：返回**全部直接子件的列表**，无 index 参数；
 * 按序号取件是调用方的 `childShapes(shape)[index]`，不是本 op 的职责。
 *
 * 为什么需要：FCStd 转换链要静态复现 `Shape.childShapes()` 的取件顺序，
 * 而 occt-wasm 只有按类型枚举（`getSubShapes`），没有顶层 children 迭代。
 *
 * 口径（与 FreeCAD 对齐，实测 `fixtures/qq/01.FCStd`：`Slice.Shape.childShapes()`
 * 顺序 = 本 op 的 `getSubShapes(shape,'face')` 顺序）：
 *   - 同质复合体（全部子件同一类型，Slice/Fragments 的产物即如此）按该类型
 *     枚举，顺序与 FreeCAD 一致；
 *   - 非复合体按"下一层"类型枚举（solid → shell、shell → face …）；
 *   - 无子件（如 vertex）返回空列表（与 FreeCAD 一致，不报错）。
 *
 * 已知限制（如实登记，不做启发式掩盖）：
 *   - `cumOri = false` / `cumLoc = false`：当前 occt-wasm 桥接层没有
 *     Oriented / Located 能力，显式报 `CHILD_UNSUPPORTED_FLAG`，不静默忽略；
 *   - 混杂子件（面 + 线框混装的 compound）按类型优先级拼接，顺序不保证与
 *     FreeCAD 一致 —— 转换器侧只用它处理同质场景（`CompoundFilter.items`），
 *     其它场景判 gap；
 *   - FreeCAD 的 `BOPAlgo_Splitter` 偶尔会多给一个**退化子件**（0 面积 /
 *     6 边的 compound），本 op 无法凭空造出内核没返回的子件 —— 这类文档由
 *     转换器判为显式 gap。
 */
import type { BrepHandle } from '../../brep/engine/types'
import { getBrepApi } from '../../brep/handle-bridge'
import { ok, err, type Result } from '../../result/result'
import { kernelError } from '../../result/errors'
import type { FormClass } from '../internal/dual-form-args'
import { resolveArgs } from '../internal/dual-form-args'
import { brepHandleOf } from './brepHelpers'

const CHILD_PARAMS = { name: 'childShapes', params: ['shape', 'cumOri', 'cumLoc'], formClass: 'A' as FormClass }

/** 子件类型优先级：同质复合体只会在第一档命中。 */
const CHILD_KINDS = ['solid', 'shell', 'face', 'wire', 'edge', 'vertex'] as const

/**
 * 子件类型映射（TopoDS_Iterator 语义的静态近似）：
 * `solid → shell → face → wire → edge → vertex`。
 *
 * 注意 `compound` 是唯一有歧义的一档（occt-wasm 没有顶层 children 迭代）：
 * 同质复合体（Split/Fragments 产物）按类型优先级取第一非空档即可；
 * 混杂子件（面 + 线框混装）无法静态判定，本文档按"各档拼接"取，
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
 * 取 shape 的全部顶层子件（FreeCAD `Shape.childShapes()` 口径，返回列表）。
 *
 * @param args - Resolved arguments (shape, cumOri?, cumLoc?).
 * @returns 直接子件句柄数组（空 shape 返回空列表）。
 */
export function childShapesBrep(...args: unknown[]): Result<BrepHandle[]> {
  const [shape, cumOriRaw, cumLocRaw] = resolveArgs(args, CHILD_PARAMS)
  const cumOri = cumOriRaw === undefined ? true : Boolean(cumOriRaw)
  const cumLoc = cumLocRaw === undefined ? true : Boolean(cumLocRaw)
  if (!cumOri || !cumLoc) {
    return err(
      kernelError(
        'CHILD_UNSUPPORTED_FLAG',
        'childShapes: cumOri=false / cumLoc=false is not supported by the occt-wasm bridge',
        undefined,
        { operation: 'childShapes', cumOri, cumLoc },
        'Omit the flags (they default to true, matching FreeCAD); the bridge always composes orientation and location.',
      ),
    )
  }
  const h = brepHandleOf(shape)
  const kernel = getBrepApi()
  let type: string
  try {
    type = String(kernel.shapeType(h))
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    return err(kernelError('CHILD_FAILED', `childShapes: cannot read shape type: ${raw}`, e, { operation: 'childShapes' }, '读取子形状类型失败：确认输入形状带有效 BREP 句柄且内核已初始化。'))
  }
  // 按形状类型取"直接子件"档（solid→shell、shell→face …）。
  const children: BrepHandle[] = []
  for (const kind of directChildKinds(type)) {
    const parts = kernel.getSubShapes(h, kind)
    if (parts.length !== 0) children.push(...parts)
  }
  return ok(children)
}
