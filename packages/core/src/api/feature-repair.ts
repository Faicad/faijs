/**
 * api feature-repair — L1 薄包装族（手写 op，Phase 5）
 *
 * 六条 L1 已有动作的手写薄包装，全部走 `getOcctBrepApi()`（D12）：
 * - `defeature(shape, faces)` — 移除特征面（孔/凸台等）
 * - `removeHolesFromFace(face)` — 移除面上的孔
 * - `reverseShape(shape)` — 反转壳体朝向 —— **occt-only**（见下）
 * - `unifySameDomain(shape)` — 合并同域面/边
 * - `sew(shapes, tolerance?)` — 缝合壳
 * - `sewAndSolidify(shapes, tolerance?)` — 缝合并固化为实体
 *
 * 每条都极薄：解析入参 → 直调 L1 → 收养。选面口径与 `shell`/`draft` 一致
 * （FaceTopoRef[]，设计原则 4）。
 *
 * 引擎声明（**逐条判定，不整族一刀切**）：
 * - `reverseShape` 声明 `engines: ['occt']` —— 实证收窄：brepkit 实测在 **op 级**
 *   失败（`invalid solid handle: index N is out of bounds`，callee = reverseShape，
 *   非输入构造侧），静态门须在执行前拒绝。
 * - 其余五条保持中立（无 engines）。
 *   注意 `unifySameDomain` 在 brepkit 上**可用但语义有差**（会把体重新居中），
 *   未收窄 —— 缺证据表明它不可用，不擅自扩大范围。
 *
 * 未覆盖（诚实留档，本轮未验）：`defeature` / `sew` / `sewAndSolidify` /
 * `removeHolesFromFace` 在 brepkit 上的 op 级行为未取得干净证据（探针的面输入
 * 先撞到 faceRef/输入构造侧限制），故不做引擎声明。
 */

import type { Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import { solidToShape } from '../brep/brep-ops'
import { getOcctBrepApi } from '../brep/handle-bridge'
import { brepOf, fromBrep } from '../shape'
import { defineOp } from '../sdk'
import type { FaceTopoRef } from '../topology/naming'
import { resolveTopoRef, TopoRefError } from '../topology/naming'
import type { Provenance } from '../topology/naming/lineage'
import { buildEdgeResolutionContext } from './topo-resolve'
import { expandFaceSelectorRefs } from './selectors-to-refs'
import { faijsError } from './faijs-error'
import { FaijsError } from './faijs-error'

type ProvenanceLike = Provenance

/** BREP 输入守卫：取 BREP 句柄，无则报错。 */
function requireBrep(input: Shape, op: string): BrepHandle {
  const handle = brepOf(input) as BrepHandle | undefined
  if (handle === undefined) throw new FaijsError(`E_${op.toUpperCase()}_NO_BREP`, `E_${op.toUpperCase()}_NO_BREP: ${op} input is not BREP`, { hint: '该修复 op 需要 BREP 输入：传 cad 建模生成的实体/面，不要传纯网格形状。' })
  return handle
}

/** 解析面选择器（FaceTopoRef[] | 字符串）→ 句柄数组（shell/draft 同款口径）。 */
function resolveFaces(kernel: ReturnType<typeof getOcctBrepApi>, input: Shape, refs: FaceTopoRef[] | string, op: string): BrepHandle[] {
  const ctx = buildEdgeResolutionContext(kernel, input as object)
  if (!ctx) throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', `${op}: input has no BREP naming context`)
  // 展开选择器字符串 → FaceTopoRef[]，再逐 ref 解析句柄
  return expandFaceSelectorRefs(input, refs).map((ref) => {
    if (!ref || (ref as { kind?: unknown }).kind !== 'face') {
      throw new FaijsError(`E_${op.toUpperCase()}_BAD_FACE_REF`, `E_${op.toUpperCase()}_BAD_FACE_REF: every faces entry must be a FaceTopoRef (cad.faceRef) or a selector string`, { hint: 'faces 条目必须是 cad.faceRef 产生的结果或选择器字符串。' })
    }
    const r = resolveTopoRef(ref, ctx)
    if (r.handle === undefined) {
      throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', `${op}: face resolved without handle (${ref.origin}/${ref.role})`)
    }
    return r.handle as BrepHandle
  })
}

/** 产线缝合前置面数上限（万级面会令内核缝合无界挂起，超限显式报 E_MESH_STITCH_LIMIT）。 */
export const SEW_FACE_LIMIT = 10_000

/** 缝合前按面数做带码规模保护：超限立即失败，绝不进入可能挂死的原生缝合。 */
function assertSewFaceBudget(
  kernel: ReturnType<typeof getOcctBrepApi>,
  handles: BrepHandle[],
  op: string,
): void {
  let total = 0
  for (const h of handles) {
    total += kernel.subShapeCount(h, 'face')
    if (total > SEW_FACE_LIMIT) {
      throw faijsError(
        'E_MESH_STITCH_LIMIT',
        `${op}: input face count ${total} exceeds sewing safety limit ${SEW_FACE_LIMIT}`,
        {
          hint: `缝合输入面数超过 ${SEW_FACE_LIMIT} 上限，已前置拒绝以避免内核无界挂起；请先在网格/几何侧分块或简化后再缝合。`,
          details: { op, faceCount: total, limit: SEW_FACE_LIMIT },
        },
      )
    }
  }
}

/** 借入一组输入 Shape → 句柄数组（sew 族）。 */
function borrowHandles(shapes: Shape[], op: string): BrepHandle[] {
  if (!Array.isArray(shapes) || shapes.length === 0) {
    throw new FaijsError(`E_${op.toUpperCase()}_NO_SHAPES`, `E_${op.toUpperCase()}_NO_SHAPES: ${op} requires a non-empty array of shapes`, { hint: '该 op 需要非空的形状数组。' })
  }
  return shapes.map((s) => {
    const h = brepOf(s) as BrepHandle | undefined
    if (h === undefined) throw new FaijsError(`E_${op.toUpperCase()}_NO_BREP`, `E_${op.toUpperCase()}_NO_BREP: ${op} input shape is not BREP`, { hint: '输入形状不是 BREP：换用 BREP 形状，或先通过 cad.fromMesh 转换。' })
    return h
  })
}

function adopt(kernel: ReturnType<typeof getOcctBrepApi>, handle: BrepHandle): Shape {
  return fromBrep(solidToShape(kernel, handle), { solid: handle })
}

const kernelNaming = { kind: 'kernel', newFaces: { via: 'byAdjacency' } } as ProvenanceLike

/**
 * 移除特征面（孔/凸台等），恢复基础形状。
 * @group 修复
 * @inputs 1
 * @async true
 * @qual ok
 * @name defeature
 * @note 中立 op：L1 defeature 两引擎同实现。仅 BREP 可用。
 * @returns Shape 移除特征后的几何。
 * @param input - 目标几何。type:Shape required:true
 * @param faces - 要移除的面：面选择器字符串（如 "|Z"，AI 生成）或 FaceTopoRef[]（UI 拾取产物字面量；禁止 cad.faceRef 序号）。type:FaceTopoRef[]|string required:true
 * @example
 * // faces 取 UI 拾取产物的 FaceTopoRef 字面量；❌ 禁止 cad.faceRef 序号（跨内核不可移植）
 * const base = cad.defeature(part0, pickedFaces)
 * // AI 生成可写 CadQuery 面选择器字符串
 * const base2 = cad.defeature(part0, "|Z")
 */
export const defeature = defineOp({
  brep(input: Shape, faces: FaceTopoRef[] | string) {
    if (typeof faces !== 'string' && (!Array.isArray(faces) || faces.length === 0)) {
      throw faijsError('E_DEFEATURE_NO_FACES', 'defeature requires at least one FaceTopoRef or a face selector string', { hint: 'defeature 至少需要一个 FaceRef 或面选择器字符串。' })
    }
    const kernel = getOcctBrepApi()
    const solid = requireBrep(input, 'defeature')
    const handles = resolveFaces(kernel, input, faces, 'defeature')
    return adopt(kernel, kernel.defeature(solid, handles))
  },
  naming: kernelNaming,

  paramDims: {},
})

/**
 * 反转壳体朝向（内表面 ↔ 外表面）。
 * @group 修复
 * @inputs 1
 * @async true
 * @qual ok
 * @name reverseShape
 * @note **occt-only**（`engines: ['occt']`，实证收窄）：brepkit 实测在 op 级抛
 *       `invalid solid handle: index N is out of bounds`（非输入侧失败），
 *       故由静态门在执行前拒绝而非等到运行时。产物 `getVolume` 返回**有向**体积
 *       （朝向反转 ⇒ 符号翻转）。仅 BREP 可用。
 * @returns Shape 朝向反转后的几何。
 * @param input - 目标几何。type:Shape required:true
 * @example
 * const flipped = cad.reverseShape(sh)
 */
export const reverseShape = defineOp({
  // 实证收窄（2026-09-24）：brepkit op 级失败 → 静态门提前拒绝。
  engines: ['occt'],
  brep(input: Shape) {
    const kernel = getOcctBrepApi()
    const solid = requireBrep(input, 'reverseShape')
    return adopt(kernel, kernel.reverseShape(solid))
  },
  naming: kernelNaming,

  paramDims: {},
})

/**
 * 合并同域面/边（去除被分割成多片的冗余细分）。
 * @group 修复
 * @inputs 1
 * @async true
 * @qual ok
 * @name unifySameDomain
 * @note 中立 op：L1 unifySameDomain 两引擎同实现。仅 BREP 可用。
 * @returns Shape 合并后的几何。
 * @param input - 目标几何。type:Shape required:true
 * @example
 * const merged = cad.unifySameDomain(part0)
 */
export interface UnifySameDomainOptions {
  /**
   * 允许被合并的面类型（默认 ['plane']，避免圆柱/环面被过度合并成单片）。
   * 传 `'all'` 跳过类型面数变化守卫（一次性合并全部曲面类型）。
   */
  kinds?: Array<
    | 'plane'
    | 'cylinder'
    | 'cone'
    | 'sphere'
    | 'torus'
    | 'bspline'
    | 'bezier'
    | 'offset'
    | 'revolution'
    | 'extrusion'
    | 'other'
  > | 'all'
  /** 合并后校验 isValid（默认 true）。 */
  validate?: boolean
  /** 无效或越界合并时的策略：throw 报错，fallback 返回原形状。 */
  onInvalid?: 'throw' | 'fallback'
}

function faceTypeCounts(kernel: ReturnType<typeof getOcctBrepApi>, solid: BrepHandle): Map<string, number> {
  const m = new Map<string, number>()
  for (const f of kernel.getSubShapes(solid, 'face')) {
    try {
      const t = String(kernel.surfaceType(f)).toLowerCase()
      m.set(t, (m.get(t) ?? 0) + 1)
    } finally {
      try { kernel.release(f) } catch { /* ignore */ }
    }
  }
  return m
}

/**
 * 合并同域面/边（去除被分割成多片的冗余细分）。
 * @group 修复
 * @inputs 2
 * @async true
 * @qual ok
 * @name unifySameDomain
 * @note 中立 op：仅 BREP 可用。默认只允许合并共面（kinds:['plane']）并校验结果 isValid；
 *       圆柱/环面等其他面类型默认不动；`kinds:'all'` 跳过类型面数变化守卫（合并全部曲面类型）。
 *       onInvalid:'fallback' 时返回原形状，否则抛 E_UNIFY_INVALID。
 * @returns Shape 合并后的几何。
 * @param input - 目标几何。type:Shape required:true
 * @param params.kinds - 允许合并的面类型数组，默认 ['plane']；可用类型：'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'bspline' | 'bezier' | 'offset' | 'revolution' | 'extrusion' | 'other'；传 'all' 跳过类型限制合并全部同域面。type:string[]|string required:false
 * @param params.validate - 是否校验 isValid，默认 true。type:boolean required:false
 * @param params.onInvalid - 无效时 'throw' | 'fallback'，默认 'throw'。type:string required:false
 * @example
 * // 仅合并同域平面（默认）
 * const merged = cad.unifySameDomain(part0)
 * // 一次性合并全部曲面类型（平面、圆柱面等同域碎片都合并）
 * const mergedAll = cad.unifySameDomain(part0, { kinds: 'all' })
 */
export const unifySameDomain = defineOp({
  brep(input: Shape, params?: UnifySameDomainOptions) {
    const kernel = getOcctBrepApi()
    const solid = requireBrep(input, 'unifySameDomain')
    const kinds = params?.kinds ?? ['plane']
    const validate = params?.validate ?? true
    const onInvalid = params?.onInvalid ?? 'throw'
    const allowed = new Set([
      'plane', 'cylinder', 'cone', 'sphere', 'torus', 'bspline', 'bezier', 'offset', 'revolution', 'extrusion', 'other',
    ])
    const isAll = kinds === 'all'
    let allowedSet: Set<string>
    if (isAll) {
      allowedSet = new Set()
    } else if (Array.isArray(kinds)) {
      for (const k of kinds) {
        if (typeof k !== 'string' || !allowed.has(k)) {
          throw faijsError('E_UNIFY_BAD_KIND', `unsupported surface kind "${String(k)}"`, { hint: 'unifySameDomain 的 kind 参数不受支持：使用文档列出的曲面类型。' })
        }
      }
      allowedSet = new Set(kinds)
    } else {
      throw faijsError('E_UNIFY_BAD_KIND', `kinds must be 'all' or an array of surface kinds (got "${String(kinds)}")`, { hint: 'unifySameDomain 的 kinds 只能是 "all" 或曲面类型数组。' })
    }
    if (onInvalid !== 'throw' && onInvalid !== 'fallback') {
      throw faijsError('E_UNIFY_BAD_OPTION', `onInvalid must be 'throw' or 'fallback' (got ${String(onInvalid)})`, { hint: 'unifySameDomain 的 onInvalid 只能是 "throw" 或 "fallback"。' })
    }
    const before = faceTypeCounts(kernel, solid)
    const unified = kernel.unifySameDomain(solid)
    const after = faceTypeCounts(kernel, unified)
    let violation: string | undefined
    if (!isAll) {
      for (const [type, n] of before) {
        if (allowedSet.has(type)) continue
        const m = after.get(type) ?? 0
        if (m !== n) {
          violation = `surface type "${type}" face count changed ${n} → ${m} although not in kinds`
          break
        }
      }
    }
    const invalid = validate && !kernel.isValid(unified)
    if (violation !== undefined || invalid) {
      try { kernel.release(unified) } catch { /* ignore */ }
      const why = violation ?? 'unified shape is not valid'
      if (onInvalid === 'fallback') return input
      throw faijsError('E_UNIFY_INVALID', `${why}`, { hint: 'unifySameDomain 结果无效：检查输入几何或改用更保守的选项。' })
    }
    return adopt(kernel, unified)
  },
  naming: kernelNaming,

  paramDims: {},
})

/** `cad.sew` / `cad.sewAndSolidify` 公共参数。 */
export interface SewParams {
  /** 缝合容差（mm，可选）。 */
  tolerance?: number
}

/**
 * 缝合：把一组面/壳沿公共边缝成一张壳。**壳构造的正门**（面/壳集 → 壳的唯一脚本面入口）。
 * @group 修复
 * @inputs 1
 * @async true
 * @qual ok
 * @name sew
 * @note 中立 op：L1 sew 两引擎同实现。产物是壳（不保证闭合）；要实体用 sewAndSolidify。
 *       组装链定位：`cad.wireFromEdges`（边→线）→ `cad.faceFromWire`（线→面）→
 *       `cad.sew`（面/壳集→壳，本 op）→ `cad.sewAndSolidify` 或 `cad.solidFromFaces`
 *       （→实体）。要"由面集一步成实体"直接走 `cad.solidFromFaces`；sew+solidify
 *       则允许先得到中间壳。
 * @returns Shape 缝合后的壳。
 * @param shapes - 面/壳集合。type:Shape[] required:true
 * @param params.tolerance - 缝合容差（mm）。type:number required:false
 * @example
 * const shellShape = cad.sew([f1, f2, f3], { tolerance: 1e-5 })
 */
export const sew = defineOp({
  brep(shapes: Shape[], params?: SewParams) {
    const kernel = getOcctBrepApi()
    const handles = borrowHandles(shapes, 'sew')
    assertSewFaceBudget(kernel, handles, 'sew')
    return adopt(kernel, kernel.sew(handles, params?.tolerance))
  },
  naming: kernelNaming,

  paramDims: { tolerance: 'length' },
})

/**
 * F10：缝合产物的条件成体/定向修复。
 *
 * - 正常路径（已为 solid、isValid、体积非负）直接返回，不调用 ShapeFix（避免重排拓扑/面拆分）。
 * - 反向壳（OCCT Sewing 常见行为）：实体有效但体积为负 → `healSolid`（ShapeFix_Solid）修正定向；
 *   返回新句柄时释放旧临时结果，合法旧输入句柄不释放。
 * - 产物不是 solid 但内含唯一 shell：尝试 `makeSolid`（保持“闭合壳→实体”语义）。
 * - 修复后仍非 solid / 无效 / 体积为负（如开口壳无法闭合）：释放临时句柄并抛明确错误，
 *   不返回伪 solid。
 */
function solidifySewn(
  kernel: ReturnType<typeof getOcctBrepApi>,
  handle: BrepHandle,
  tolerance: number | undefined,
): BrepHandle {
  let current = handle
  let originalReleased = false
  const releaseQuietly = (h: BrepHandle): void => {
    try { kernel.release(h) } catch { /* ignore */ }
  }
  const replaceCurrent = (next: BrepHandle): void => {
    if (next === current) return
    releaseQuietly(current)
    if (current === handle) originalReleased = true
    current = next
  }
  try {
    if (kernel.shapeType(current) !== 'solid') {
      const shells = kernel.getSubShapes(current, 'shell')
      try {
        if (shells.length === 1) {
          replaceCurrent(kernel.makeSolid(shells[0]!))
        }
      } catch {
        // 非闭合壳无法升为实体：保留内核原产物（不强行造伪 solid）。
      } finally {
        for (const s of shells) releaseQuietly(s)
      }
    }
    if (kernel.shapeType(current) !== 'solid') {
      // 非 solid 产物（例如 brepkit 对未闭合面集返回壳/复合体）保持既有薄包装行为；
      // OCCT 现场开口壳会返回 invalid solid，进入下面的修复/报错路径。
      return current
    }
    let volume = kernel.getVolume(current)
    let valid = kernel.isValid(current)
    if (!valid || volume < 0) {
      replaceCurrent(kernel.healSolid(current, tolerance))
      volume = kernel.getVolume(current)
      valid = kernel.isValid(current)
      if (!valid || kernel.shapeType(current) !== 'solid' || volume < 0) {
        throw faijsError(
          'E_SEW_AND_SOLIDIFY_INVALID',
          `sewAndSolidify: sewn shape could not be fixed into a valid solid (type=${kernel.shapeType(current)}, valid=${valid}, volume=${volume})`,
        { hint: '缝合后的形状无法修复为有效实体：检查各面片是否闭合、共享边是否精确匹配，并先修复输入面。' })
      }
    }
    return current
  } catch (e) {
    releaseQuietly(current)
    if (!originalReleased && handle !== current) releaseQuietly(handle)
    throw e
  }
}

/**
 * 缝合并固化为实体：缝合后若闭合则生成 solid。
 * @group 修复
 * @inputs 1
 * @async true
 * @qual ok
 * @name sewAndSolidify
 * @note 中立 op：L1 sewAndSolidify 两引擎同实现。仅 BREP 可用。封闭壳缝合成体时若结果朝向
 *       反向（体积为负）或无效，内部用 ShapeFix_Solid 条件修复并保持外法向朝外；正常结果零额外修复。
 *       无法修复为有效实体时抛 E_SEW_AND_SOLIDIFY_INVALID，不返回伪实体。
 *       `tolerance` 是缝合容差，非自动几何再造。
 * @returns Shape 缝合固化后的实体。
 * @param shapes - 面/壳集合。type:Shape[] required:true
 * @param params.tolerance - 缝合容差（mm）。type:number required:false
 * @example
 * const solid = cad.sewAndSolidify([f1, f2, f3, f4, f5, f6])
 */
export const sewAndSolidify = defineOp({
  brep(shapes: Shape[], params?: SewParams) {
    const kernel = getOcctBrepApi()
    const handles = borrowHandles(shapes, 'sewAndSolidify')
    assertSewFaceBudget(kernel, handles, 'sewAndSolidify')
    const sewn = kernel.sewAndSolidify(handles, params?.tolerance)
    return adopt(kernel, solidifySewn(kernel, sewn, params?.tolerance))
  },
  naming: kernelNaming,

  paramDims: { tolerance: 'length' },
})

/**
 * 移除面（或实体某面）上的孔。
 * @group 修复
 * @inputs 1
 * @async true
 * @qual ok
 * @name removeHolesFromFace
 * @note 中立 op：L1 removeHolesFromFace 两引擎同实现。入参为含孔的面 Shape
 *       （L1 形参是面句柄；借入输入 Shape 的 BREP 槽位句柄）。
 * @returns Shape 去孔后的面。
 * @param face - 含孔的面几何。type:Shape required:true
 * @example
 * const plain = cad.removeHolesFromFace(faceWithHoles)
 */
export const removeHolesFromFace = defineOp({
  brep(face: Shape) {
    if (!face) throw faijsError('E_REMOVEHOLES_NO_FACE', 'removeHolesFromFace requires a face shape', { hint: 'removeHolesFromFace 需要传入一个 face 形状。' })
    const kernel = getOcctBrepApi()
    const handle = brepOf(face) as BrepHandle | undefined
    if (handle === undefined) throw faijsError('E_REMOVEHOLES_NO_BREP', 'removeHolesFromFace input is not BREP', { hint: 'removeHolesFromFace 输入必须是 BREP face，不能是纯网格 shape。' })
    return adopt(kernel, kernel.removeHolesFromFace(handle))
  },
  naming: kernelNaming,

  paramDims: {},
})
