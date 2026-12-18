/**
 * api draft — 拔模：对选定面施加拔模斜度（手写**平台** op，Phase 5）
 *
 * `engines: ['occt']` —— 但**不是平台依赖**（实现只经 L1 契约面 `getOcctBrepApi()`，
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
import type { BrepHandle, BrepVec3 } from '../brep/engine/types'
import { solidToShape } from '../brep/brep-ops'
import { getOcctBrepApi } from '../brep/handle-bridge'
import { brepOf, fromBrep } from '../shape'
import { defineOp } from '../sdk'
import type { FaceTopoRef } from '../topology/naming'
import { resolveTopoRef, TopoRefError } from '../topology/naming'
import type { Provenance } from '../topology/naming/lineage'
import { buildEdgeResolutionContext } from './topo-resolve'
import { expandFaceSelectorRefs } from './selectors-to-refs'

type Vec3 = [number, number, number]

/** `cad.draft` 参数。 */
export interface DraftParams {
  /** 拔模面：面选择器字符串（如 "|Z"，AI 生成）或 FaceTopoRef[]（UI 拾取产物字面量）。 */
  faces: FaceTopoRef[] | string
  /** 拔模角（弧度，≠0）。 */
  angleRad: number
  /** 拔模方向（默认 +Z）。 */
  pull?: Vec3
  /**
   * 中性平面：**只有点的语义**（内核把该点所在高度视为 0° 基准；省略取原点）。
   * `normal` 无任何内核消费者（occt-wasm 原生 `draft` 无 neutral 形参，brepkit
   * 只收点），传了会显式报 `E_DRAFT_NEUTRAL_NORMAL_UNUSED`。
   */
  neutral?: { point: Vec3; normal?: Vec3 }
}

/** BREP 路径：解析面引用 → L1 draft → 收养。 */
function draftBrep(input: Shape, params: DraftParams): Shape {
  const { faces, angleRad } = params ?? ({} as DraftParams)
  if ((typeof faces !== 'string' && (!Array.isArray(faces) || faces.length === 0))) {
    throw new Error('E_DRAFT_NO_FACES: draft requires at least one FaceTopoRef or a face selector string in faces')
  }
  if (typeof angleRad !== 'number' || !Number.isFinite(angleRad) || angleRad === 0) {
    throw new Error('E_DRAFT_BAD_ANGLE: draft.angleRad must be a non-zero number (radians)')
  }
  const kernel = getOcctBrepApi()
  const solid = brepOf(input) as BrepHandle | undefined
  if (solid === undefined) throw new Error('E_DRAFT_NO_BREP: draft input is not BREP')

  const ctx = buildEdgeResolutionContext(kernel, input as object)
  if (!ctx) throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', 'draft: input has no BREP naming context')
  // 展开选择器字符串 → FaceTopoRef[]，再逐 ref 解析句柄
  const faceHandles = expandFaceSelectorRefs(input, faces as FaceTopoRef[] | string).map((ref) => {
    if (!ref || (ref as { kind?: unknown }).kind !== 'face') {
      throw new Error('E_DRAFT_BAD_FACE_REF: every faces entry must be a FaceTopoRef (cad.faceRef) or a selector string')
    }
    const r = resolveTopoRef(ref, ctx)
    if (r.handle === undefined) {
      throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', `draft: face resolved without handle (${ref.origin}/${ref.role})`)
    }
    return r.handle as BrepHandle
  })

  // GOTCHA-1（Phase 5 实测）：L1 的向量形参是 `BrepVec3 = {x,y,z}` **对象**，不是元组。
  // 传 `[0,0,1]` 会被内核读成零向量 ⇒ occt 抛空文案 KERNEL_ERROR、brepkit 抛
  // "cannot normalize zero vector"，两边都不可用。必须显式转对象（同 pattern.ts:41）。
  const [px, py, pz] = params.pull ?? [0, 0, 1]
  const pullVec: BrepVec3 = { x: px, y: py, z: pz }

  // 中性面缺省：中性点取原点（内核语义为「该点处角度为 0」）。
  const nPoint = params.neutral?.point
  const neutralVec: BrepVec3 = nPoint
    ? { x: nPoint[0], y: nPoint[1], z: nPoint[2] }
    : { x: 0, y: 0, z: 0 }

  // GOTCHA-2（Phase 5 实测）：L1 draft 的 neutral 只有**点**语义（occt-wasm 原生
  // `draft(shape, face, angleRad, direction)` 根本没有 neutral 形参，brepkit 也只收
  // 点：brepkitKernel.ts:669-676）。故 `neutral.normal` 无任何消费者——按项目约定
  // （occt-primitives.ts interpolatePoints「拒绝而非静默产出错几何」）显式报错，
  // 不静默丢弃。
  if (params.neutral?.normal) {
    throw new Error(
      'E_DRAFT_NEUTRAL_NORMAL_UNUSED: L1 draft takes a neutral POINT only (no plane normal) — ' +
        'drop neutral.normal, or model the plane via pull + a point on it',
    )
  }

  const result = kernel.draft(solid, faceHandles, pullVec, neutralVec, angleRad)
  return fromBrep(solidToShape(kernel, result), { solid: result })
}

/**
 * 拔模：对选定面施加拔模斜度（铸造/注塑出模角）。
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name draft
 * @note **occt-only**（`engines: ['occt']`；实证收窄，非平台依赖——见文件头实证：
 *       brepkit 破坏对称性且部分 ordinal 静默无操作）。`neutral`（中性点）**只支持
 *       原点**：occt-wasm 原生 `draft(shape, face, angleRad, direction)` 没有 neutral
 *       形参，传非原点中性点会显式报错（不静默产出错几何）；brepkit 已被静态拒绝，
 *       故非原点 `neutral` 当前**没有任何可用引擎**——需要该语义时请改用
 *       `pull` + 面上一点建模。仅 BREP 可用（mesh 输入执行前报错）。
 * @returns Shape 拔模后的几何。
 * @param input - 目标几何。type:Shape required:true
 * @param params.faces - 拔模面：面选择器字符串（如 "|Z"，AI 生成）或 FaceTopoRef[]（UI 拾取产物字面量；禁止 cad.faceRef 序号）。type:FaceTopoRef[]|string required:true
 * @param params.angleRad - 拔模角（弧度，≠0）。type:number required:true
 * @param params.pull - 拔模方向（默认 +Z）。type:Vec3 required:false
 * @param params.neutral - 中性面**点**（{point}；normal 无消费者）。type:{point:Vec3,normal?:Vec3} required:false
 * @example
 * // faces 取 UI 拾取产物的 FaceTopoRef 字面量；❌ 禁止 cad.faceRef 序号（跨内核不可移植）
 * const d = cad.draft(part0, { faces: pickedFaces, angleRad: DEGREE(3) })
 * // AI 生成可写 CadQuery 面选择器字符串（"|Z" 法向平行 Z 的面）
 * const d2 = cad.draft(part0, { faces: "|Z", angleRad: DEGREE(3) })
 */
export const draft = defineOp({
  // 实证收窄（2026-09-24）：brepkit 的 L1 draft 产出错误几何（破坏对称性 / 静默无操作），
  // 声明 occt 白名单让静态门在执行前拒绝（引擎身份是 op 侧唯一的收窄轴）。
  engines: ['occt'],
  brep(input: Shape, params: DraftParams) {
    return draftBrep(input, params)
  },
  naming: { kind: 'kernel', newFaces: { via: 'byAdjacency' } } as Provenance,

  paramDims: { angleRad: 'angle' },
})
