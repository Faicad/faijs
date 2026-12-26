/**
 * api draft — 拔模：对选定面施加拔模斜度（手写**平台** op，Phase 5）
 *
 * `kernel: 'occt'` —— 但**不是平台依赖**（实现只经 L1 契约面 `getOcctBrepApi()`，
 * 见下选面口径），而是**实证收窄**：brepkit 的 L1 `draft` 实测产出错误几何，
 * 必须让静态门在执行前拒绝（红线：BREP 链可用性执行前静态判定，不允许
 * 「门说能、内核说不能」；也不允许静默产出错几何）。
 *
 * 实证（同脚本、box(20,20,10)、angleRad=3，两引擎同一次运行）：
 * - occt：4 个侧面（faceRef ordinal 1–4）**都给一致 delta = −52.4078**
 *   —— 对称输入 ⇒ 对称输出，几何自洽；⊥ pull 的端面由内核报 KERNEL_ERROR。
 * - brepkit：ordinal 1–5 给 +60.29 / 0 / 0 / +17.47 / 0 —— **对称性被破坏**
 *   （对称 box 上对单个侧面拔模，四个侧面不可能给出不同结果），其中三个是
 *   **静默无操作**（体积与 bbox 均不变），而 ⊥ pull 的端面反而把 x/y 凸包各撑大
 *   0.524（= 10·tan 3°）。序号错配不能解释：破坏对称性与序号无关。
 *
 * 选面口径（设计原则 4）：`faces: FaceTopoRef[]`（`cad.faceRef` 产物）。
 * `neutral` 用 `{point, normal}` 平面参数——不给 face 引用（方案 §7 建议 2）。
 *
 * 回归守卫：`api/feature-family.test.ts` 的「brepkit 下 draft 静态拒绝」用例。
 */

import type { Shape } from '../shape/types'
import type { BrepHandle, BrepNeutralPlane, BrepVec3 } from '../brep/engine/types'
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
import { normalizeVec3, pickAliasedOption, toBrepVec3 } from './internal/option-normalize'

type Vec3 = [number, number, number]

/** `cad.draft` 参数。 */
export interface DraftParams {
  /** 拔模面：面选择器字符串（如 "|Z"）或持久面引用 TopoKey[]（cad.topo 或 faceRef 产物）。 */
  faces: Array<FaceTopoRef | import('../topology/journal/types').TopoKey> | string
  /** 拔模角（弧度，≠0）；单值或与 faces 等长的数组。 */
  angleRad: number | number[]
  /** 拔模方向（默认 +Z）。 */
  pull?: Vec3
  /**
   * 中性平面：过 `point`、法向为 `normal` 的平面（`normal` 缺省取归一化后的 `pull`）。
   * 省略 `neutral` 等价于过原点的 XY 平面。所有面在一次内核调用中一起拔模。
   */
  neutral?: { point: Vec3; normal?: Vec3 }
}

const DRAFT_HINT = 'cad.draft(part0, { faces: "|Z", angleRad: DEGREE(3), neutral: { point: [0, 0, 0], normal: [0, 0, 1] } })'

/** BREP 路径：解析面引用 → L1 draft → 收养。 */
function draftBrep(input: Shape, params: DraftParams): Shape {
  const rawParams = (params ?? {}) as unknown as Record<string, unknown>
  const { faces, angleRad } = params ?? ({} as DraftParams)
  if ((typeof faces !== 'string' && (!Array.isArray(faces) || faces.length === 0))) {
    throw faijsError('E_DRAFT_NO_FACES', 'draft requires at least one FaceTopoRef or a face selector string in faces', { hint: 'draft 需要至少一个面引用：在 faces 中传入 FaceTopoRef 或面选择器字符串（如 ">Z"）。' })
  }
  if (
    (typeof angleRad !== 'number' || !Number.isFinite(angleRad) || angleRad === 0) &&
    (!Array.isArray(angleRad) || angleRad.length === 0 || angleRad.some((a) => typeof a !== 'number' || !Number.isFinite(a) || a === 0))
  ) {
    throw faijsError('E_DRAFT_BAD_ANGLE', 'draft.angleRad must be a non-zero number (radians)', { hint: 'draft.angleRad 必须是非零有限弧度值，且数组长度与 faces 数量一致。' })
  }
  const kernel = getOcctBrepApi()
  const solid = brepOf(input) as BrepHandle | undefined
  if (solid === undefined) throw faijsError('E_DRAFT_NO_BREP', 'draft input is not BREP', { hint: 'draft 只接受带 BREP 实体的形状：请传入实体或 BREP 面/壳，不要传纯网格或空值。' })
  const ctx = buildEdgeResolutionContext(kernel, input as object)
  if (!ctx) throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', 'draft: input has no BREP naming context')
  // 展开选择器字符串 → FaceTopoRef[]，再逐 ref 解析句柄
  const faceHandles = expandFaceSelectorRefs(input, faces as FaceTopoRef[] | string).map((ref) => {
    if (!ref || (ref as { kind?: unknown }).kind !== 'face') {
      throw faijsError('E_DRAFT_BAD_FACE_REF', 'every faces entry must be a FaceTopoRef (cad.faceRef) or a selector string', { hint: 'draft.faces 的每一项都必须是面引用或选择器字符串：请用 cad.faceRef(...) 或 ">Z" 这类选择器。' })
    }
    const r = resolveTopoRef(ref, ctx)
    if (r.handle === undefined) {
      throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', `draft: face resolved without handle (${ref.origin}/${ref.role})`)
    }
    return r.handle as BrepHandle
  })

  const pullRaw = rawParams.pull === undefined ? [0, 0, 1] : rawParams.pull
  const pullTuple = normalizeVec3(pullRaw, 'draft.pull', DRAFT_HINT)
  const pullVec: BrepVec3 = toBrepVec3(pullTuple)
  if (Math.hypot(pullTuple[0], pullTuple[1], pullTuple[2]) === 0) {
    throw faijsError('E_DRAFT_BAD_PULL', 'draft.pull must be a non-zero vector', { hint: `标准写法：${DRAFT_HINT}` })
  }

  // Runtime aliases: top-level `neutralPlane` for `neutral`; inside the neutral
  // object `origin` for `point` and `direction` for `normal`. Standard spelling
  // stays `neutral: { point, normal }` and aliases never enter JSDoc.
  const neutralRaw = pickAliasedOption(rawParams, 'neutral', ['neutralPlane'], 'draft.neutral', DRAFT_HINT)
  let neutralPlane: BrepNeutralPlane | null = null
  if (neutralRaw !== undefined) {
    if (!neutralRaw || typeof neutralRaw !== 'object' || Array.isArray(neutralRaw)) {
      throw faijsError('E_OPTION_BAD_VALUE', 'draft.neutral must be a plane object { point, normal? }', {
        hint: `标准写法：${DRAFT_HINT}`,
      })
    }
    const n = neutralRaw as Record<string, unknown>
    const pointRaw = pickAliasedOption(n, 'point', ['origin'], 'draft.neutral.point', DRAFT_HINT)
    const normalRaw = pickAliasedOption(n, 'normal', ['direction'], 'draft.neutral.normal', DRAFT_HINT)
    const pointTuple = normalizeVec3(pointRaw, 'draft.neutral.point', DRAFT_HINT)
    const normalTuple = normalRaw === undefined ? pullTuple : normalizeVec3(normalRaw, 'draft.neutral.normal', DRAFT_HINT)
    const len = Math.hypot(normalTuple[0], normalTuple[1], normalTuple[2])
    if (!(len > 0)) {
      throw faijsError('E_DRAFT_BAD_NEUTRAL', 'draft.neutral.normal must be a non-zero vector', {
        hint: `标准写法：${DRAFT_HINT}`,
      })
    }
    neutralPlane = {
      origin: { x: pointTuple[0], y: pointTuple[1], z: pointTuple[2] },
      normal: { x: normalTuple[0] / len, y: normalTuple[1] / len, z: normalTuple[2] / len },
    }
  }

  // Per-face angles (isomorphic runtime form): a single number applies to all
  // faces; an array must match the resolved face count.
  let angles: number | number[] = angleRad
  if (Array.isArray(angleRad)) {
    if (faceHandles.length === 0 || angleRad.length !== faceHandles.length) {
      throw faijsError('E_DRAFT_BAD_ANGLE', `angleRad array length (${angleRad.length}) must equal faces length (${faceHandles.length})`, { hint: 'draft.angleRad 必须是非零有限弧度值，且数组长度与 faces 数量一致。' })
    }
    angles = [...angleRad]
  }

  const result = kernel.draft(solid, faceHandles, pullVec, neutralPlane, angles)
  return fromBrep(solidToShape(kernel, result), { solid: result })
}

/**
 * 拔模：对选定面施加拔模斜度（铸造/注塑出模角）。
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name draft
 * @note **occt-only**（`kernel: 'occt'`；实证收窄，非平台依赖——见文件头实证：
 *       brepkit 破坏对称性且部分 ordinal 静默无操作）。`neutral` 是任意位置与法向的中性平面
 *       `{ point, normal? }`：`normal` 缺省取归一化后的 `pull`，省略 `neutral` 等价于过原点的
 *       XY 平面。多面拔模在一次内核调用中完成（早先结果的面会被内核拒绝）。仅 BREP 可用
 *       （mesh 输入执行前报错）。
 * @returns Shape 拔模后的几何。
 * @param input - 目标几何。type:Shape required:true
 * @param params.faces - 拔模面：面选择器字符串（如 "|Z"，AI 生成）或 FaceTopoRef[]（UI 拾取产物字面量；禁止 cad.faceRef 序号）。type:FaceTopoRef[]|string required:true
 * @param params.angleRad - 拔模角（弧度，≠0）。type:number required:true
 * @param params.pull - 拔模方向（默认 +Z）。type:Vec3 required:false
 * @param params.neutral - 中性平面 `{ point, normal? }`；normal 缺省取归一化后的 pull（省略 neutral 等价于过原点的 XY 平面）。type:{point:Vec3,normal?:Vec3} required:false
 * @example
 * // faces 取 UI 拾取产物的 FaceTopoRef 字面量；❌ 禁止 cad.faceRef 序号（跨内核不可移植）
 * const d = cad.draft(part0, { faces: pickedFaces, angleRad: DEGREE(3) })
 * // AI 生成可写 CadQuery 面选择器字符串（"|Z" 法向平行 Z 的面）
 * const d2 = cad.draft(part0, { faces: "|Z", angleRad: DEGREE(3) })
 */
export const draft = defineOp({
  // 实证收窄（2026-09-24）：brepkit 的 L1 draft 产出错误几何（破坏对称性 / 静默无操作），
  // 声明 occt 白名单让静态门在执行前拒绝（引擎身份是 op 侧唯一的收窄轴）。
  kernel: 'occt',
  brep(input: Shape, params: DraftParams) {
    return draftBrep(input, params)
  },
  naming: { kind: 'kernel', newFaces: { via: 'byAdjacency' } } as Provenance,

  paramDims: { angleRad: 'angle' },
})
