/**
 * api extrude — `cad.extrude`（平台 parity op，BREP-only）
 *
 * 归属（分层红线）：`cad.extrude` 是「面 → 棱柱」的**平台** op，FCStd Pad/Pocket
 * 链路与 TS 面共用它（原 `cad.fai_extrude` 路线废弃）。up-to（拉伸到面 / 到支持体端面）属
 * CadQuery `until=` 同族语义，因此落在**本 op**；`fai_extrude`（`fai_` 前缀的
 * faijs 扩展 op，与 fai_drill / fai_split 同族）不得承载它。
 *
 * 为什么是手写 op 而不是继续用生成投影：生成投影是一条 1:1 转发通道
 * （`defineOp({ brep: __own_* })` 直连 api/brep-operations/ 的源函数），有两个硬约束——
 * ① 参数表只有位置形参；D11 归一化只在「单 plain-object 形态」下按 params 表
 *    映射（api/internal/dual-form-args.ts），`(face, { upTo })` 属位置形态 →
 *    原样喂给 compat extrude → 报错，无法表达对象形态；
 * ② 生成投影没有 faijs 侧入参解析挂点，只把实参原样转发给源函数 → 依赖 faceRef 解析 /
 *    内核直调（extrudeUpToSolid）的 up-to 实现无法在生成投影里承载，落回本手写模块。
 * 先例：arg-spec 的 `fillet` 条目（faijs 侧由手写 dual-op 覆盖，生成模块符号为
 * 孤儿 by design）。
 *
 * 长度形态**委托给生成投影**（`projectedExtrude`）：compat 投影仍是唯一拉伸引擎，
 * 既有 `cad.extrude(face, [x,y,z])` 语义零漂移。
 */

import { extrude as projectedExtrude } from './generated/operations'
import { Vec3 as Vec3C } from '../math3d'
import { solidToShape } from '../brep/brep-ops'
import { getSolidBoundingBox } from '../brep/brep-utils'
import { getActiveExecutionContext, getCurrentStmt, getBackends, withExecutionContext } from '../runtime-state'
import { getBrepApi } from '../brep/handle-bridge'
import { fromBrep, brepOf, isWireLike, planeNormalOf } from '../shape'
import { getFaceHashes } from '../brep/face-evolution'
import { hasNativeHistory } from '../brep/engine/native-history'
import { decodeSubShapeEvolution } from '../brep/subshape-evolution'
import { occtExtrudeWithHistory } from './brep-operations/sweepFns'
import { getShapeKind } from '../shape-kind'
import { runtimeLineage } from '../topology/naming/lineage'
import { formatRoleName, semantic, wall } from '../topology/naming/role-name'
import type { Provenance } from '../topology/naming/lineage'
import { defineOp } from '../sdk'
import { OpError } from './internal/result-unwrap'
import { reportRuntimeNotice } from '../runtime-state'
import { normalizeUpToTarget, clipByUpToPlane, resolveUpToPlane, trimToPlane } from './up-to'
import type { Shape, Vec3 } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'
import type { FaceTopoRef } from '../topology/naming'
import { assertNonZeroSolidCount } from './internal/contour-closure'
import { FaijsError, faijsError } from './faijs-error'
import { buildExtrudeJournalFromHistory } from './internal/native-journal'
import type { BrepEvolutionData } from '../brep/engine/types'
import { resolveOpOrigin } from '../topology/journal/origin-context'
import { journalOfShape, setJournalOfShape, setUntrackedJournal } from '../topology/journal/shape-journal'

/**

 * extrude 的 construct 词汇表（计划 §4.4）：`cap:bottom` / `cap:top` / `wall:<i>`。
 *
 * 判定口径：
 * - 拉伸方向**优先由 op 给出**（`hintAxis`），但必须由现场几何裁定：只有当至少
 *   两张面的法向与该方向 |cos| ≈ 1 时才采信，否则回退到纯几何判定（A2，见下）；
 * - 面法向与拉伸轴 |cos| ≈ 1 → 端面：中心沿轴分量小者 `cap:bottom`、大者 `cap:top`；
 * - 面法向与拉伸轴 |cos| ≈ 0 → 侧面 `wall:<i>`，i = 该面在侧面枚举中的相对序
 *   （OCCT prism 的侧面顺序 = profile wire 的边序——makeWire 按构造顺序收边，
 *   prism 不重排；G3-L1 改参重放依赖该稳定性）；
 * - 侧面含**非平面**（profile 里的弧段扫出圆柱面）同样进表：圆柱面 uv 中点法向
 *   是径向，与拉伸轴垂直，判定与平面侧面同式。
 *
 * @param kernel - the OCCT kernel.
 * @param solid - the extruded solid.
 * @param hintAxis - 拉伸方向（op 已知；仅作候选，由现场几何确认）。
 * @returns role（线格式串）→ hash 子表。
 */
function extrudeConstructRoles(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  hintAxis?: readonly [number, number, number],
): Map<string, number[]> {
  const roles = new Map<string, number[]>()
  const faceHandles = kernel.getSubShapes(solid, 'face')
  try {
    const hashes = kernel.subShapeHashes(solid, 'face', 2147483647)
    // A2 (2026-09-26, Beds.FCStd): 侧面可能是**圆柱面**——profile 含弧段时，该弧
    // 沿拉伸方向扫出的就是一个圆柱侧面。旧实现只在 `surfaceType === 'plane'` 时
    // 取法向，于是圆柱侧面 normals[i] === undefined：既拿不到 `wall:<i>`，还让
    // `wallIdx` 跳过它们 —— wall 序号因此不再是 profile 边序（违反 role-name.ts
    // 的契约「wall:3 = 由 profile 第 3 条边扫出」）。实测 Beds part28（轮廓含 4
    // 段弧）10 面只覆盖 6 个（缺序号 2/4/6/8），下游 fillet 的 `cad.edgeRef`
    // 遂抛 `edgeRef: adjacent face ordinal 2 has no role lineage`。
    // 圆柱面 uv 中点的法向是径向、与拉伸轴垂直（|cos| ≈ 0），可直接用于侧面判定。
    const planar = faceHandles.map((f) => kernel.surfaceType(f) === 'plane')
    const normals: (readonly [number, number, number])[] = faceHandles.map((f) => {
      const uv = kernel.uvBounds(f)
      const n = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2)
      return [n.x, n.y, n.z] as const
    })
    const centers = faceHandles.map((f) => {
      const c = kernel.surfaceCenterOfMass(f)
      return [c.x, c.y, c.z] as const
    })

    // 拉伸轴：op 已知的拉伸方向优先（须由现场几何确认），否则找一对
    // |cos| ≈ 1 的反平行平面法向 → 带符号单位方向。
    //
    // A2 (2026-09-26, Beds.FCStd part28): 纯几何判定取「第一对反平行的平面法向」，
    // 但方形类轮廓的**一对对侧平面侧壁同样反平行**——Beds 的柱子于是把 X 向侧壁
    // 判成端盖、把真正的 Z 向端盖当成 wall，4 个圆柱侧面彻底无名（10 面只覆盖 6，
    // 缺序号 2/4/6/8），下游 fillet 的 `cad.edgeRef` 抛
    // `edgeRef: adjacent face ordinal 2 has no role lineage`。方向由 op 给出、
    // 由几何裁定（至少两张面法向与该方向 |cos| ≈ 1 才采信），两者缺一不可。
    let axis: readonly [number, number, number] | undefined
    const hintLen = hintAxis ? Math.hypot(hintAxis[0], hintAxis[1], hintAxis[2]) : 0
    if (hintAxis && hintLen > 1e-9) {
      const d: readonly [number, number, number] = [
        hintAxis[0] / hintLen, hintAxis[1] / hintLen, hintAxis[2] / hintLen,
      ]
      const aligned = normals.filter((n) => {
        const len = Math.hypot(n[0], n[1], n[2])
        if (len < 1e-9) return false
        return Math.abs((n[0] * d[0] + n[1] * d[1] + n[2] * d[2]) / len) > 0.999
      })
      if (aligned.length >= 2) axis = d
    }
    for (let i = 0; i < normals.length && !axis; i++) {
      // 端面必须是一对反平行的**平面**法向（棱柱的端盖恒为平面）。
      if (!planar[i]) continue
      const a = normals[i]
      if (!a) continue
      for (let j = i + 1; j < normals.length; j++) {
        if (!planar[j]) continue
        const b = normals[j]
        if (!b) continue
        const lenA = Math.hypot(a[0], a[1], a[2])
        const lenB = Math.hypot(b[0], b[1], b[2])
        if (lenA < 1e-9 || lenB < 1e-9) continue
        const cos = (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / (lenA * lenB)
        if (Math.abs(cos) > 0.999) {
          // b 反向即「从 i 面指向 j 面」的方向
          axis = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const
          break
        }
      }
    }
    const axisLen = axis ? Math.hypot(axis[0], axis[1], axis[2]) : 0
    if (axis && axisLen > 1e-9) {
      const ax: readonly [number, number, number] = [axis[0] / axisLen, axis[1] / axisLen, axis[2] / axisLen]
      // 端面：沿轴投影最小者 = cap:bottom，最大者 = cap:top
      const capCandidates: { idx: number; t: number }[] = []
      for (let i = 0; i < normals.length; i++) {
        if (!planar[i]) continue
        const n = normals[i]
        if (!n) continue
        const len = Math.hypot(n[0], n[1], n[2]) || 1
        const cos = Math.abs(n[0] * ax[0] + n[1] * ax[1] + n[2] * ax[2]) / len
        if (cos > 0.999) {
          capCandidates.push({ idx: i, t: centers[i]![0] * ax[0] + centers[i]![1] * ax[1] + centers[i]![2] * ax[2] })
        }
      }
      if (capCandidates.length >= 2) {
        capCandidates.sort((p, q) => p.t - q.t)
        const bottom = capCandidates[0]!
        const top = capCandidates[capCandidates.length - 1]!
        // 端面词汇用 semantic（'bottom'/'top'——与 box 同形）。计划 §4.4 写的
        // `cap:<name>` 前缀形态与 RoleName 契约冲突（semantic 名不允许 ':'，
        // role-name.ts SEMANTIC_NAME_RE），落地以契约为准：semantic 直名。
        if (hashes[bottom.idx] !== undefined) roles.set(formatRoleName(semantic('bottom')), [hashes[bottom.idx]!])
        if (hashes[top.idx] !== undefined) roles.set(formatRoleName(semantic('top')), [hashes[top.idx]!])
      }
      // 侧面：|cos| ≈ 0，按枚举序编号（= profile 边序）。平面/圆柱侧面一律进表
      // （A2）——跳过圆柱侧面会让 wall 序号脱离 profile 边序。
      let wallIdx = 0
      for (let i = 0; i < normals.length; i++) {
        const n = normals[i]
        if (!n || hashes[i] === undefined) continue
        const len = Math.hypot(n[0], n[1], n[2]) || 1
        const cos = Math.abs(n[0] * ax[0] + n[1] * ax[1] + n[2] * ax[2]) / len
        if (cos < 0.001) {
          roles.set(formatRoleName(wall(wallIdx)), [hashes[i]!])
          wallIdx++
        }
      }
    }
    return roles
  } finally {
    for (const h of faceHandles) {
      try { kernel.release(h) } catch { /* 已释放 */ }
    }
  }
}

/** 显式平面目标（up-to 截断面）：点 + 法向（点在平面上即可，无需共面于面边界）。 */
export interface UpToPlaneSpec {
  /** 平面上一点（世界坐标）。type:[x,y,z] */
  point: Vec3
  /** 平面法向（世界坐标，方向仅定半空间语义，截断取两侧之一）。type:[x,y,z] */
  normal: Vec3
}

/** up-to 目标：显式面引用 / 显式平面 / 支持体沿拉伸方向的远端（last）/近端（first）端面 /
 * CadQuery 面选择器字符串（在 baseFeature 上解析，如 `">Z"`，多面命中抛错）。 */
export type ExtrudeUpTo = FaceTopoRef | import('../topology/journal/types').TopoKey | 'last' | 'first' | 'next' | { plane: UpToPlaneSpec } | string

/** `cad.extrude` 的对象形态参数（位置形态由 {@link normalizeExtrudeOptions} 归一到这里）。 */
export interface ExtrudeOptions {
  /** 拉伸量（mm，>0）。up-to 模式下无需给。 */
  length?: number
  /** 拉伸方向（世界坐标）；缺省 = 输入面法向（见 {@link resolveFaceNormal}）。 */
  normal?: Vec3
  /** 沿 normal 的前进方向；缺省 'forward'（'backward' 等价于方向取反）。 */
  mode?: 'forward' | 'backward'
  /** 负向长度（mm，≥0，缺省 0 = 单向，现状不变）。>0 时与 length 组成双向拉伸：
   * 沿 normal 正向 length、反向 backwardLength，输入面成为棱柱的**内部平面**（非端面）。
   * 与 `mode:'backward'`（仅反向）及 `upTo` 互斥（assertExtrudeOptions 显式抛错）。 */
  backwardLength?: number
  /** 拉伸到面 / 到支持体端面；提供时忽略 length。字符串 `'last'`/`'first'` 取支持体端面，
   * `'next'` 取沿方向遇到的下一个面（面中心投影近似）；其它字符串为 CadQuery 面选择器
   * （在 baseFeature 上解析，多面命中抛错）。与 `both:true` 组合时只接受 `'next'`/`'last'`。 */
  upTo?: ExtrudeUpTo
  /** upTo 目标的支持体（累积支持体，由转换器显式传入）。 */
  baseFeature?: Shape
  /** 截断面沿其法向的偏移（mm）；缺省 0。仅在提供 upTo/backwardUpTo 时生效；未给 upTo 时发出 W_EXTRUDE_ORPHAN_OFFSET 警告（它不移动草图起始面）。 */
  offset?: number
  /**
   * `offset` 的语义化别名（mm）：只在 upTo 截断面模式下生效，与 `offset` 同效。
   * 未给 upTo/backwardUpTo 时与 `offset` 一样发出 W_EXTRUDE_ORPHAN_OFFSET 警告。
   */
  upToOffset?: number
  /** 组合方式：'union'（缺省，产出拉伸实体）/ 'cut'（拉伸体作为刀具从 baseFeature 减去，需给 baseFeature）。 */
  combine?: 'union' | 'cut'
  /** 负向 up-to 目标：与正向 upTo 组成双向到面拉伸；与 backwardLength 互斥。 */
  backwardUpTo?: ExtrudeUpTo
  /** 关于草图面对称拉伸：数值 length 时为总长（法向两侧各 length/2）；与 `upTo:'next'|'last'`
   * 组合时沿 ±normal 分别求同一 extent 目标、截断后融合（需要 baseFeature）。与
   * through/backwardUpTo/backwardLength 互斥；与显式面 / 选择器 / 平面 upTo 互斥。 */
  both?: boolean
  /** 贯穿切削：true 等价 `{ direction:'both', margin:1 }`；也可写 'forward'|'backward'|'both' 或 `{ direction?, margin? }`。 */
  through?: boolean | 'forward' | 'backward' | 'both' | { direction?: 'forward' | 'backward' | 'both'; margin?: number }
  /** true 时输出 I_EXTRUDE_FRAME（输入坐标系、解析方向、最终拉伸范围）。 */
  diagnose?: boolean
  /** 显式出生拓扑 originKey（直接 API 调用用；脚本面缺省取变量绑定名）。 */
  originKey?: string
}

interface NormalizedThrough {
  direction: 'forward' | 'backward' | 'both'
  margin: number
}

/** Normalize the `through` option; throws E_EXTRUDE_BAD_PARAMS on malformed input. */
function normalizeThroughOption(t: ExtrudeOptions['through']): NormalizedThrough {
  if (t === undefined || t === false) return { direction: 'both', margin: 1 }
  if (t === true) return { direction: 'both', margin: 1 }
  if (typeof t === 'string') {
    if (t !== 'forward' && t !== 'backward' && t !== 'both') {
      throw new OpError('extrude', 'E_EXTRUDE_BAD_PARAMS', `[api/extrude] E_EXTRUDE_BAD_PARAMS: through direction must be 'forward' | 'backward' | 'both', got "${t}"`, { hint: 'extrude 的 through 选项只能是 false/true、方向字符串（forward/backward/both）或 { direction, margin } 对象。' })
    }
    return { direction: t, margin: 1 }
  }
  if (isPlainObject(t)) {
    const direction = (t.direction ?? 'both') as string
    if (direction !== 'forward' && direction !== 'backward' && direction !== 'both') {
      throw new OpError('extrude', 'E_EXTRUDE_BAD_PARAMS', `[api/extrude] E_EXTRUDE_BAD_PARAMS: through.direction must be 'forward' | 'backward' | 'both', got "${direction}"`, { hint: 'extrude 的 through 选项只能是 false/true、方向字符串（forward/backward/both）或 { direction, margin } 对象。' })
    }
    const margin = t.margin ?? 1
    if (typeof margin !== 'number' || !Number.isFinite(margin) || margin < 0) {
      throw new OpError('extrude', 'E_EXTRUDE_THROUGH_MARGIN', `[api/extrude] E_EXTRUDE_THROUGH_MARGIN: through.margin must be a finite number >= 0, got ${String(t.margin)}`, { hint: 'extrude 的 through.margin 必须是 >=0 的有限数。' })
    }
    return { direction, margin }
  }
  throw new OpError('extrude', 'E_EXTRUDE_BAD_PARAMS', '[api/extrude] E_EXTRUDE_BAD_PARAMS: through must be boolean, a direction string, or { direction?, margin? }', { hint: 'extrude 的 through 选项只能是 false/true、方向字符串（forward/backward/both）或 { direction, margin } 对象。' })
}

/** 判定是否为朴素对象（对象形态判别器，避免误吞 Shape / 数组）。 */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype
}

/**
 * 归一化 `cad.extrude` 的两种调用形态。
 *
 * - 位置形态（与生成投影同款，历史产物在用）：`cad.extrude(face, 10)` /
 *   `cad.extrude(face, [x,y,z])`——向量即「方向 × 长度」，恒为沿该方向前进。
 * - 对象形态（faijs 面）：`cad.extrude(face, { length, normal, mode, upTo, ... })`。
 *
 * @param params - 调用点第二实参（数字 / 向量 / 对象）。
 * @returns 归一化后的对象形态参数。
 * @throws Error 参数既非数字 / 向量 / 朴素对象时（不猜）。
 */
function normalizeExtrudeOptions(params: unknown): ExtrudeOptions {
  if (isPlainObject(params)) {
    const o = params as ExtrudeOptions
    if (o.upToOffset !== undefined && o.offset === undefined) {
      return { ...o, offset: o.upToOffset }
    }
    return o
  }
  if (Array.isArray(params)) {
    const v = params as Vec3
    const len = Math.hypot(v[0] ?? 0, v[1] ?? 0, v[2] ?? 0)
    if (!Number.isFinite(len) || len < 1e-12) {
      throw faijsError('E_EXTRUDE_ZERO_VECTOR', 'extrude direction vector has zero length', { hint: 'extrude 的方向向量长度为零：传非零方向向量或改用长度/法向形式。' })
    }
    return { length: len, normal: [v[0] / len, v[1] / len, v[2] / len], mode: 'forward' }
  }
  if (typeof params === 'number') return { length: params, mode: 'forward' }
  throw faijsError('E_EXTRUDE_BAD_PARAMS', 'extrude expects (face, number | [x,y,z] | { length | upTo, ... })', { hint: 'extrude 的 through 选项只能是 false/true、方向字符串（forward/backward/both）或 { direction, margin } 对象。' })
}

/**
 * 【缺省方向改造 2026-12-13】缺省方向 = 面法向。取输入面 UV 域中点的 `surfaceNormal`
 * （与 extrudeConstructRoles / meshFacePlane 同一口径）。取不到（非 BREP / 内核失败）
 * → undefined，调用方回退 +Z。
 *
 * @param kernel - BREP 引擎句柄桥。
 * @param handle - 面的 OCCT 句柄。
 * @returns 单位法向，或 undefined（无法解析时）。
 */
function resolveHandleNormal(kernel: BrepEngineApi, handle: BrepHandle): Vec3 | undefined {
  try {
    const uv = kernel.uvBounds(handle)
    const n = kernel.surfaceNormal(handle, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2)
    const len = Math.hypot(n.x, n.y, n.z)
    if (!Number.isFinite(len) || len < 1e-12) return undefined
    return [n.x / len, n.y / len, n.z / len]
  }
  catch {
    return undefined
  }
}

/**
 * 缺省方向解析：① 产出平面法向提示（profile / sketchOnPlane 随形状登记，
 * 与轮廓绕向无关的确定口径）→ ② 面自身朝向（kernel surfaceNormal @ UV 中点，
 * 随轮廓绕向翻转）→ ③ 调用方回退 +Z。
 *
 * @param kernel - BREP 引擎句柄桥。
 * @param shape - 拉伸输入面。
 * @returns 单位法向，或 undefined（无 BREP / 解析失败）。
 */
function resolveFaceNormal(kernel: BrepEngineApi, shape: Shape): Vec3 | undefined {
  const hint = planeNormalOf(shape)
  if (hint !== undefined && hint.length === 3) return [hint[0], hint[1], hint[2]]
  let handle: BrepHandle | undefined
  try {
    handle = brepOf(shape) as BrepHandle | undefined
  }
  catch {
    return undefined
  }
  if (handle === undefined) return undefined
  return resolveHandleNormal(kernel, handle)
}

/**
 * 参数自校验：up-to 模式下无需 length；否则 length 必须为正数。
 * `backwardLength`（双向负向长度）：≥0；>0 时与 `mode:'backward'`、`upTo` 互斥
 * （双向语义与「仅反向」/「拉伸到面」不可叠加，显式抛错、不静默降级）。
 *
 * @param o - 归一化后的参数。
 */
/** All accepted keys of {@link ExtrudeOptions} (unknown keys are rejected). */
const EXTRA_KNOWN_OPTION_KEYS: ReadonlySet<string> = new Set([
  'length', 'normal', 'mode', 'backwardLength', 'upTo', 'baseFeature', 'offset', 'upToOffset',
  'combine', 'backwardUpTo', 'both', 'through', 'diagnose', 'originKey',
])

/** Optimal string alignment distance (for "did you mean" hints). */
function optionEditDistance(a: string, b: string): number {
  const m = a.length
  const n = b.length
  const d: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
  for (let i = 0; i <= m; i++) d[i]![0] = i
  for (let j = 0; j <= n; j++) d[0]![j] = j
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost)
    }
  }
  return d[m]![n]!
}

/** Closest known extrude option key within edit distance 3, or undefined. */
function closestExtrudeOptionKey(key: string): string | undefined {
  let best: string | undefined
  let bestDist = 4
  for (const known of EXTRA_KNOWN_OPTION_KEYS) {
    const dist = optionEditDistance(key.toLowerCase(), known.toLowerCase())
    if (dist < bestDist) {
      bestDist = dist
      best = known
    }
  }
  if (best === undefined) {
    const synonyms: Record<string, string> = { amount: 'length', extrusion: 'length', depth: 'length', height: 'length' }
    return synonyms[key.toLowerCase()]
  }
  return best
}

/** Keys on `o` that are not part of {@link ExtrudeOptions}. */
function unknownExtrudeOptionKeys(o: ExtrudeOptions): string[] {
  return Object.keys(o as Record<string, unknown>).filter((k) => !EXTRA_KNOWN_OPTION_KEYS.has(k) && (o as Record<string, unknown>)[k] !== undefined)
}

function assertExtrudeOptions(o: ExtrudeOptions): void {
  for (const key of unknownExtrudeOptionKeys(o)) {
    const near = closestExtrudeOptionKey(key)
    throw faijsError(
      'E_EXTRUDE_UNKNOWN_OPTION',
      `[api/extrude] unknown option key "${key}"; known options: ${[...EXTRA_KNOWN_OPTION_KEYS].join(', ')}`,
      {
        hint: near !== undefined ? `did you mean "${near}"?` : `remove "${key}" or use one of: ${[...EXTRA_KNOWN_OPTION_KEYS].join(', ')}`,
        op: 'extrude',
        details: { key, ...(near !== undefined ? { suggestion: near } : {}) },
      },
    )
  }
  if (o.offset !== undefined && o.upToOffset !== undefined && o.offset !== o.upToOffset) {
    throw faijsError('E_EXTRUDE_OPTION_CONFLICT', `[api/extrude] offset (${o.offset}) and upToOffset (${o.upToOffset}) were both given with different values`, { hint: 'extrude 的 offset 与 upToOffset 不能同时指定，保留一个。' })
  }
  if ((o.offset !== undefined || o.upToOffset !== undefined) && o.upTo === undefined && o.backwardUpTo === undefined) {
    reportRuntimeNotice(
      '[faijs] extrude offset only shifts an upTo truncation plane; it does not move the sketch start plane. ' +
      'Use profile { planeOffset }, extrude { both: true } for symmetric extrusion, or alignTo to position the result',
      { code: 'W_EXTRUDE_ORPHAN_OFFSET', severity: 'warn', op: 'extrude' },
    )
  }
  const back = o.backwardLength ?? 0
  if (back < 0) {
    throw new OpError(
      'extrude',
      'E_EXTRUDE_BACKWARD_NEGATIVE',
      `[api/extrude] backwardLength must be >= 0, got ${back}`,
    { hint: 'extrude 的 backwardLength 必须 >= 0，不能为负。' })
  }
  if (o.normal !== undefined) {
    const n = o.normal as number[]
    const len = Array.isArray(n) ? Math.hypot(n[0] ?? 0, n[1] ?? 0, n[2] ?? 0) : 0
    if (!Number.isFinite(len) || len < 1e-12) {
      throw new OpError('extrude', 'E_EXTRUDE_ZERO_NORMAL', '[api/extrude] E_EXTRUDE_ZERO_NORMAL: normal must be a non-zero finite vector', { hint: 'extrude 的 normal 必须是非零有限向量，例如 [0, 0, 1]。' })
    }
  }
  if (back > 0 && o.mode === 'backward') {
    throw new OpError(
      'extrude',
      'E_EXTRUDE_BACKWARD_CONFLICT',
      '[api/extrude] backwardLength cannot be combined with mode:"backward" — bidirectional and reverse-only are mutually exclusive',
    { hint: 'extrude 的 backwardLength 不能与 mode:"backward" 同时使用；双向拉伸请改用 mode:"symmetric" 或 "both"。' })
  }
  if (o.backwardUpTo !== undefined) {
    if (back > 0) {
      throw new OpError(
        'extrude',
        'E_EXTRUDE_BACKWARD_UPTO',
        '[api/extrude] E_EXTRUDE_BACKWARD_UPTO: backwardLength is mutually exclusive with backwardUpTo',
      { hint: 'extrude 的 backwardLength 不能与 backwardUpTo 同时使用，二选一。' })
    }
    if (o.mode === 'backward') {
      throw new OpError(
        'extrude',
        'E_EXTRUDE_BACKWARD_CONFLICT',
        '[api/extrude] E_EXTRUDE_BACKWARD_CONFLICT: backwardUpTo cannot be combined with mode:"backward"',
      { hint: 'extrude 的 backwardLength 不能与 mode:"backward" 同时使用；双向拉伸请改用 mode:"symmetric" 或 "both"。' })
    }
  }
  const hasThrough = o.through !== undefined && o.through !== false
  if (hasThrough) {
    if (o.length !== undefined || o.both === true || o.upTo !== undefined || o.backwardUpTo !== undefined || back > 0) {
      throw new OpError(
        'extrude',
        'E_EXTRUDE_THROUGH_CONFLICT',
        '[api/extrude] E_EXTRUDE_THROUGH_CONFLICT: through cannot be combined with length/both/upTo/backwardUpTo/backwardLength',
      { hint: 'extrude 的 through 不能与 length/both/upTo 同时使用，二选一。' })
    }
    if (o.combine !== 'cut' || o.baseFeature === undefined) {
      throw new OpError(
        'extrude',
        'E_EXTRUDE_THROUGH_REQUIRES_CUT',
        '[api/extrude] E_EXTRUDE_THROUGH_REQUIRES_CUT: through requires combine:"cut" and a baseFeature shape',
      { hint: 'extrude 的 through 只支持 combine:"cut"，且必须提供 baseFeature。' })
    }
    normalizeThroughOption(o.through)
    return
  }
  if (o.combine === 'cut' && o.baseFeature === undefined) {
    throw new OpError(
      'extrude',
      'E_EXTRUDE_CUT_NO_BASE',
      '[api/extrude] E_EXTRUDE_CUT_NO_BASE: combine:"cut" requires a baseFeature shape',
    { hint: 'extrude 设置 combine:"cut" 时必须同时传 baseFeature 实体作为被切基体。' })
  }
  if (o.both === true) {
    if (o.backwardUpTo !== undefined || back > 0) {
      throw new OpError(
        'extrude',
        'E_EXTRUDE_BOTH_CONFLICT',
        '[api/extrude] E_EXTRUDE_BOTH_CONFLICT: both cannot be combined with backwardUpTo/backwardLength/through',
        { hint: 'extrude 的 both 不能与 backwardUpTo/backwardLength/through 同时使用；upTo 仅支持 "next" / "last"。' },
      )
    }
    if (o.upTo !== undefined) {
      if (o.upTo === 'next' || o.upTo === 'last') return // 双向同目标（'next'|'last'）由执行分支求两侧平面
      throw new OpError(
        'extrude',
        'E_EXTRUDE_BAD_OPTIONS',
        '[api/extrude] E_EXTRUDE_BAD_OPTIONS: both supports a numeric length or upTo "next" / "last" only (explicit face, selector, or plane targets are not supported with both)',
        { hint: 'extrude 的 both 只接受数值长度或 upTo:"next"/"last"；不要与显式面/选择器/平面目标组合。' },
      )
    }
    if (typeof o.length !== 'number' || !Number.isFinite(o.length) || o.length === 0) {
      throw new OpError('extrude', 'E_EXTRUDE_ZERO_LENGTH', `[api/extrude] E_EXTRUDE_ZERO_LENGTH: extrude.length must be a non-zero finite number, got ${String(o.length)}`, { hint: 'extrude 的长度必须是非零有限数；正负决定拉伸方向，不能传 0 或 NaN。' })
    }
    return
  }
  if (o.upTo !== undefined) {
    if (back > 0) {
      throw new OpError(
        'extrude',
        'E_EXTRUDE_BACKWARD_UPTO',
        '[api/extrude] backwardLength is mutually exclusive with upTo',
      { hint: 'extrude 的 backwardLength 不能与 backwardUpTo 同时使用，二选一。' })
    }
    return // up-to 模式：长度由目标面决定
  }
  if (o.backwardUpTo !== undefined) {
    if (typeof o.length !== 'number' || !Number.isFinite(o.length) || o.length === 0) {
      throw new OpError('extrude', 'E_EXTRUDE_ZERO_LENGTH', `[api/extrude] E_EXTRUDE_ZERO_LENGTH: extrude.length must be a non-zero finite number, got ${String(o.length)}`, { hint: 'extrude 的长度必须是非零有限数；正负决定拉伸方向，不能传 0 或 NaN。' })
    }
    return
  }
  if (typeof o.length !== 'number' || !Number.isFinite(o.length) || o.length === 0) {
    throw new OpError('extrude', 'E_EXTRUDE_ZERO_LENGTH', `[api/extrude] E_EXTRUDE_ZERO_LENGTH: extrude.length must be a non-zero finite number, got ${String(o.length)}`, { hint: 'extrude 的长度必须是非零有限数；正负决定拉伸方向，不能传 0 或 NaN。' })
  }
  if (o.mode !== 'backward' && o.length < 0 && back > 0) {
    // signed negative length + backwardLength is ambiguous; fold into backward range via extrudeRange instead of failing.
  }
}



/**
 * up-to extrusion: delegate to the shared api/up-to module. The geometry and
 * error-code contract are unchanged; this thin adapter maps the hand-written
 * op options onto the shared termination-plane machinery so drill / pocket /
 * punch-hole can reuse exactly the same target semantics.
 *
 * @param kernel - BREP kernel.
 * @param inputSolid - profile solid handle.
 * @param o - normalized options (upTo set).
 * @returns the trimmed solid handle.
 * @throws Error E_UP_TO_* on missing base / parallel direction / no intersection.
 */
function extrudeUpToSolid(kernel: BrepEngineApi, inputSolid: BrepHandle, o: ExtrudeOptions): BrepHandle {
  // 【缺省方向改造】缺省 = 面法向（与长度形态同一条口径；显式 normal 不变）。
  const normal = new Vec3C(...(o.normal ?? resolveHandleNormal(kernel, inputSolid) ?? [0, 0, 1])).normalize()
  const bb = getSolidBoundingBox(kernel, inputSolid)
  const origin: Vec3 = [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2]
  return clipByUpToPlane(kernel, inputSolid, normalizeUpToTarget(o.upTo), {
    kernel,
    base: o.baseFeature,
    origin,
    direction: [normal.x, normal.y, normal.z],
    offset: o.offset,
  })
}

/**
 * combine:'cut' — subtract a freshly built cutter solid from the base feature.
 * Returns the base Shape with the cut result; throws when base has no BREP solid.
 */
function cutFromBase(kernel: BrepEngineApi, cutter: BrepHandle, base: Shape): Shape {
  const baseSolid = brepOf(base) as BrepHandle | undefined
  if (baseSolid === undefined) throw faijsError('E_EXTRUDE_CUT_NO_BASE', 'combine:"cut" baseFeature is not BREP', { hint: 'extrude 设置 combine:"cut" 时必须同时传 baseFeature 实体作为被切基体。' })
  const cut = kernel.cut(baseSolid, cutter)
  kernel.release(cutter)
  return fromBrep(solidToShape(kernel, cut), { solid: cut })
}

/**
 * 1D 输入（wire / edge）的拒绝文案。
 *
 * 为什么带修法：`cad.outerWire(f)`、`cad.sketch(..., { as: 'wire' })` 这类产物是 1D，
 * 用户很容易顺着"草图 → 拉伸"的直觉直接喂给 `extrude`。只说"需要面"没说该怎么办，
 * 遇到这类报错的人下次还会再撞一次。
 *
 * kind 走 `getShapeKind`（2026-12-14 单一入口），不再硬写 `"curve"`——`curve` 这个聚合档
 * 已退役，真实拓扑是 `wire` / `edge`，文案要说实话。
 *
 * @param input - 被拒的输入
 * @returns 带修法的错误文案
 */
function extrudeNeedsFaceMessage(input: Shape): string {
  return (
    `E_EXTRUDE_NEEDS_FACE: extrude requires a 2D face input, got 1D geometry (kind="${getShapeKind(input)}"). ` +
    'A wire/edge is not a face: wrap it first (e.g. cad.faceFromWire(w)), or use cad.profile(...) / cad.sketchOnPlane(...) which produce faces directly.'
  )
}

/**
 * `both:true` + `upTo:'next'|'last'`：分别沿 ±normal 解析两侧目标平面，从轮廓面
 * 平移出跨两侧的长棱柱，再依次用两个平面裁切（各保留含轮廓原点的一侧），得到单个
 * 连通 solid。两侧在轮廓面处仅共面接触时 fuse 会产出两个 solid 的 compound，故用
 * 一根长棱柱裁两次。任一方向没有目标面时抛错，不返回半侧结果。
 */
function extrudeSymmetricUpTo(
  kernel: BrepEngineApi,
  inputSolid: BrepHandle,
  o: ExtrudeOptions,
  normal: Vec3C,
): BrepHandle {
  const bb = getSolidBoundingBox(kernel, inputSolid)
  const origin: Vec3 = [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2]
  const dir: Vec3 = [normal.x, normal.y, normal.z]
  const target = normalizeUpToTarget(o.upTo)
  const baseCtx = { kernel, base: o.baseFeature, origin, offset: o.offset, profile: inputSolid }
  const fwdPlane = resolveUpToPlane(target, { ...baseCtx, direction: dir })
  const backPlane = resolveUpToPlane(target, { ...baseCtx, direction: [-normal.x, -normal.y, -normal.z] })
  const planeShift = (plane: { point: Vec3; normal: Vec3 }, label: string): number => {
    const tn = new Vec3C(...plane.normal).normalize()
    const denom = normal.dot(tn)
    if (Math.abs(denom) < 1e-9) {
      throw faijsError('E_UP_TO_PARALLEL', `extrusion direction is parallel to the ${label} target face plane`, { hint: '拉伸方向与目标面平行：改用不平行于目标面的方向，或检查 upTo 面是否选错。' })
    }
    const s = new Vec3C(plane.point[0] - origin[0], plane.point[1] - origin[1], plane.point[2] - origin[2]).dot(tn) / denom
    if (!Number.isFinite(s)) {
      throw faijsError('E_UP_TO_NO_INTERSECTION', `cannot intersect the ${label} target face plane`, { hint: '拉伸方向无法与目标面求交：确认目标面位于拉伸范围内且不平行于拉伸方向。' })
    }
    return s
  }
  const sF = planeShift(fwdPlane, 'forward')
  const sB = planeShift(backPlane, 'backward')
  const diag = Math.hypot(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2])
  const pad = diag + Math.abs(o.offset ?? 0) + 1
  const startShift = Math.min(0, sB) - pad
  const endShift = Math.max(0, sF) + pad
  const translated = kernel.translate(
    inputSolid,
    normal.x * startShift,
    normal.y * startShift,
    normal.z * startShift,
  )
  let longSolid: BrepHandle
  try {
    const L = endShift - startShift
    longSolid = kernel.extrude(translated, normal.x * L, normal.y * L, normal.z * L)
  } finally {
    try { kernel.release(translated) } catch { /* ignore */ }
  }
  // 两次裁切各自需要半空间盒覆盖另一侧平面之外的范围，reachPad 取两平面总跨度 + 余量。
  const reachPad = Math.abs(endShift - startShift) + pad
  const afterFwd = trimToPlane(kernel, longSolid, fwdPlane, origin, dir, reachPad)
  return trimToPlane(kernel, afterFwd, backPlane, origin, dir, reachPad)
}

/**
 * Bidirectional up-to extrusion (正向 upTo/length + 负向 backwardUpTo):
 * each side is clipped to its own target plane, then fused. The profile face
 * becomes an internal plane of the result.
 */
function extrudeBidirectionalUpTo(
  kernel: BrepEngineApi,
  inputSolid: BrepHandle,
  o: ExtrudeOptions,
  normal: Vec3C,
): BrepHandle {
  const backO: ExtrudeOptions = {
    ...o,
    upTo: o.backwardUpTo,
    baseFeature: o.baseFeature,
    normal: [-normal.x, -normal.y, -normal.z],
  }
  const forward = o.upTo !== undefined
    ? extrudeUpToSolid(kernel, inputSolid, o)
    : (() => {
        const L = o.length!
        return kernel.extrude(inputSolid, normal.x * L, normal.y * L, normal.z * L)
      })()
  const backward = extrudeUpToSolid(kernel, inputSolid, backO)
  const fused = kernel.fuse(forward, backward)
  kernel.release(forward)
  kernel.release(backward)
  return fused
}

/**
 * 沿 normal 拉伸几何（面 → 棱柱）。
 *
 * up-to 模式（`upTo`）与长度模式（`length`）二选一；长度模式委托生成投影
 * （brepjs extrude 为唯一引擎），up-to 模式走半空间组合。
 *
 * **网格链**（`meshEngines: ['brepkit']`，方案 2026-10-01 §4 Phase 3）：输入是
 * `cad.sketchOnFace` 在网格实体识别面上铺出的网格链面时，本 op 沿同一份方向语义
 * 拉伸出**一个新的网格零件**。网格链上不支持 `upTo`
 * （需精度链求交裁切）——会以 `E_MESH_SOLID_UNSUPPORTED` 明确拒绝，不静默当定长拉伸。
 *
 * **产物与消费**：产物是 `solid`。输入的 2D 草图 / 面**永不被消费**（R6）——`cad.extrude(f, 10)`
 * 之后再 `cad.extrude(f, 6)` 合法；它们会以 `hiddenSource: 'implicit'` 被隐式隐藏（R7），
 * `--include-2d` 可一并导出。1D 输入（`wire` / `edge`）在预检阶段被拒
 * （`E_EXTRUDE_NEEDS_FACE`，文案带 `cad.faceFromWire(w)` 修法）。
 *
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name extrude
 * @returns Shape 拉伸后的几何。
 * @param input - 目标几何（平面面）。type:Shape required:true
 * @param params.length - 总拉伸量（mm，>0）。up-to 模式下无需给。type:number
 * @param params.normal - 拉伸方向（世界坐标）。type:[x,y,z] 默认输入面法向（无提示时取 UV 中点 surfaceNormal，再退 +Z）
 * @param params.mode - 沿 normal 的前进方向：forward 正向 / backward 反向。type:'forward' | 'backward' 默认 'forward'
 * @param params.backwardLength - 负向长度（mm，≥0，缺省 0 = 单向）。>0 时与 length 组成双向拉伸（输入面成为棱柱内部平面）；与 mode:'backward' / upTo 互斥。type:number 默认 0
 * @param params.upTo - 拉伸到面：持久面引用 TopoKey（cad.topo 或 faceRef 产物）/ 'last' 支持体远端面 / 'first' 近端面 / 'next' 沿方向遇到的下一个面（面中心投影近似）/ 面选择器字符串（如 ">Z"，在 baseFeature 上解析，多面命中抛错）。提供时忽略 length。type:'last' | 'first' | 'next' | string | object
 * @param params.baseFeature - upTo 目标 / combine:'cut' 的支持体几何（累积支持体）。type:Shape
 * @param params.offset - 截断面沿其法向的偏移（mm），仅在 upTo/backwardUpTo 模式生效；未给 upTo 时发 W_EXTRUDE_ORPHAN_OFFSET 警告。type:number 默认 0
 * @param params.upToOffset - offset 的语义化别名（mm），与 offset 同效。type:number
 * @param params.combine - 'union'（缺省，产出拉伸实体）/ 'cut'（拉伸体作刀具从 baseFeature 减去；需 baseFeature 与 upTo/backwardUpTo）。type:'union' | 'cut' 默认 'union'
 * @param params.backwardUpTo - 负向 up-to 目标：与 upTo/length 组成双向到面拉伸；与 backwardLength、mode:'backward' 互斥。type:FaceTopoRef | 'last' | 'first' | 'next' | string
 * @param params.both - 关于草图面对称拉伸：数值 length 时为总长（两侧各 length/2）；与 `upTo:'next'|'last'` 组合时沿 ±normal 分别拉伸截断后融合（需 baseFeature，显式面/选择器/平面目标不支持）。与 through/backwardUpTo/backwardLength 互斥。type:boolean 默认 false
 * @example
 * const p = cad.extrude(part0, [0, 0, 10])
 * const p = cad.extrude(part0, { length: 10 })
 * // 双向到最近/最远目标面（如基体夹在两个平行面之间时向两侧各自截断）
 * const p = cad.extrude(sk, { upTo: 'next', both: true, baseFeature: base })
 * // upTo 接受持久面引用 TopoKey（cad.topo 或 faceRef 产物）或面选择器字符串
 * const p = cad.extrude(sk, { upTo: pickedUpToFace })
 * const p = cad.extrude(sk, { upTo: 'last', baseFeature: part0 })
 * // AI 生成可写 CadQuery 面选择器字符串（在 baseFeature 上解析）
 * const p = cad.extrude(sk, { upTo: '>Z', baseFeature: part0 })
 */
/**
 * Extrude a face over an explicit signed range along `normal`: `forward` mm
 * along +normal and `backward` mm along -normal. Uses the kernel's native
 * translate + extrude path (works on occt and brepkit alike).
 */
function extrudeRangeKernel(
  kernel: BrepEngineApi,
  face: BrepHandle,
  normal: Vec3C,
  forward: number,
  backward: number,
): BrepHandle {
  if (backward > 0) {
    const moved = kernel.translate(face, -normal.x * backward, -normal.y * backward, -normal.z * backward)
    const solid = kernel.extrude(moved, normal.x * (backward + forward), normal.y * (backward + forward), normal.z * (backward + forward))
    try { kernel.release(moved) } catch { /* ignore */ }
    return solid
  }
  return kernel.extrude(face, normal.x * forward, normal.y * forward, normal.z * forward)
}

function attachExtrudeJournal(
  kernel: BrepEngineApi,
  shape: Shape,
  solid: BrepHandle,
  normal: Vec3C,
  originKey: unknown,
  exact?: { profile: BrepHandle; evo: BrepEvolutionData },
): void {
  const origin = resolveOpOrigin(undefined, originKey)
  if (origin === undefined) {
    setUntrackedJournal(shape)
    return
  }
  if (exact === undefined) {
    // R3.2 fallback: paths without an authoritative profile-segment history
    // (up-to / through / bidirectional bare kernel calls) emit explicit noTracking.
    setUntrackedJournal(shape)
    return
  }
  const journal = buildExtrudeJournalFromHistory({
    kernel,
    solid,
    profile: exact.profile,
    evo: exact.evo,
    origin,
    normal: normal.toArray() as [number, number, number],
    op: 'extrude',
  })
  if (journal.noTracking !== true) setJournalOfShape(shape, journal)
  else setUntrackedJournal(shape)
}

/** Wrap a BREP solid handle with the construct role table for downstream naming. */
function wrapExtrudedSolid(kernel: BrepEngineApi, solid: BrepHandle, normal: Vec3C, originKey?: unknown): Shape {
  assertNonZeroSolidCount(kernel, 'extrude', solid, { stage: 'extrude-result' })
  const origin = String(getCurrentStmt()?.id ?? '')
  const out = fromBrep(solidToShape(kernel, solid), {
    solid,
    roleTable: new Map([[origin, extrudeConstructRoles(kernel, solid, normal.toArray() as Vec3)]]),
  })
  attachExtrudeJournal(kernel, out, solid, normal, originKey)
  return out
}

/** Emit the opt-in I_EXTRUDE_FRAME diagnostic. */
function reportExtrudeFrame(
  o: ExtrudeOptions,
  normal: Vec3C,
  range: { from: number; to: number; forward: number; backward: number },
  inputOrigin?: [number, number, number],
): void {
  if (o.diagnose !== true) return
  const dir = [normal.x, normal.y, normal.z]
  const text =
    `[faijs] extrude frame: input normal=(${(o.normal ?? dir).join(', ')})` +
    (inputOrigin ? ` input origin=(${inputOrigin.join(', ')})` : '') +
    `; resolved direction=(${dir.join(', ')})` +
    `; range along normal=[${range.from.toFixed(4)}, ${range.to.toFixed(4)}] mm` +
    ` (forward=${range.forward}, backward=${range.backward})`
  reportRuntimeNotice(text, {
    code: 'I_EXTRUDE_FRAME',
    severity: 'info',
    op: 'extrude',
    details: {
      inputNormal: o.normal ?? dir,
      ...(inputOrigin ? { inputOrigin } : {}),
      resolvedDirection: dir,
      range,
      both: o.both === true,
      through: o.through ?? false,
    },
  })
}

/** Project all 8 bbox corners onto an axis; returns [min, max]. */
function projectedRange(min: readonly number[], max: readonly number[], dir: Vec3C): [number, number] {
  let lo = Infinity
  let hi = -Infinity
  for (let i = 0; i < 8; i++) {
    const p = [
      (i & 1) ? max[0]! : min[0]!,
      (i & 2) ? max[1]! : min[1]!,
      (i & 4) ? max[2]! : min[2]!,
    ]
    const t = p[0]! * dir.x + p[1]! * dir.y + p[2]! * dir.z
    if (t < lo) lo = t
    if (t > hi) hi = t
  }
  return [lo, hi]
}

/** `cad.extrude` op definition (behavior and parameter contract documented above). */
export const extrude = defineOp({
  name: 'extrude',
  brep: async (input: Shape, params: unknown): Promise<Shape> => {
    // P1-4：长度形态的委托投影是 async op；await 后的续体必须回到进入本 op 时的
    // 执行上下文，否则 getBrepApi / fromBrep / getCurrentStmt / runtimeLineage
    // 会落到「最近进入的 runtime」而不是发起本次拉伸的 runtime。
    const entryCtx = getActiveExecutionContext()
    const inEntryCtx = <T>(fn: () => T): T => (entryCtx ? withExecutionContext(entryCtx, fn) : fn())
    if (!input) throw new FaijsError('E_EXTRUDE_NO_INPUT', '[api/extrude] no input geometry', { hint: 'extrude 缺少输入几何：传入草图、面或 wire 轮廓。' })
    // Phase 3 执行前预检：1D 曲线（wire / helix / sketch as:'wire'）不是面，不得落进
    // 内核深层才报「操作失败」——维度不符在调用内核前明确拒绝（1D 判别位 kind='curve'）。
    if (isWireLike(input)) {
      throw new FaijsError('E_EXTRUDE_INPUT_NOT_FACE', extrudeNeedsFaceMessage(input), { hint: 'extrude 输入必须是面或闭合轮廓（草图/face/wire），不能是实体或点线。' })
    }
    const o = normalizeExtrudeOptions(params)
    assertExtrudeOptions(o)
    const explicitOriginKey = params && typeof params === 'object' && !Array.isArray(params)
      ? (params as Record<string, unknown>).originKey
      : undefined
    // A2: 拉伸方向同时是链根建表的候选轴（extrudeConstructRoles 的 hintAxis），
    // 两条路径（定长 / up-to）都要用，故提到分支之前。
    // 【缺省方向改造】缺省（未给 normal）改为面法向；显式 normal / 向量形态不变。
    const normal = new Vec3C(...(o.normal ?? resolveFaceNormal(getBrepApi(), input) ?? [0, 0, 1])).normalize()

    // ── through: 贯穿 baseFeature 包围盒的切削（CadQuery cutThruAll 语义）──
    if (o.through !== undefined && o.through !== false) {
      const kernel = getBrepApi()
      const inputSolid = brepOf(input) as BrepHandle | undefined
      const baseSolid = brepOf(o.baseFeature!) as BrepHandle | undefined
      if (inputSolid === undefined) throw new FaijsError('E_EXTRUDE_NO_BREP', '[api/extrude] through path: input is not BREP', { hint: 'extrude 需要 BREP 面/轮廓；请传草图、wire/face 或由 BREP 内核生成的形状，不要传纯网格形状。' })
      if (baseSolid === undefined) throw faijsError('E_EXTRUDE_CUT_NO_BASE', 'combine:"cut" baseFeature is not BREP', { hint: 'extrude 设置 combine:"cut" 时必须同时传 baseFeature 实体作为被切基体。' })
      const t = normalizeThroughOption(o.through)
      const inBb = getSolidBoundingBox(kernel, inputSolid)
      const baseBb = getSolidBoundingBox(kernel, baseSolid)
      const t0 =
        ((inBb.min[0] + inBb.max[0]) / 2) * normal.x +
        ((inBb.min[1] + inBb.max[1]) / 2) * normal.y +
        ((inBb.min[2] + inBb.max[2]) / 2) * normal.z
      const [tMin, tMax] = projectedRange(baseBb.min, baseBb.max, normal)
      const forward = t.direction === 'backward' ? 0 : Math.max(0, tMax - t0) + t.margin
      const backward = t.direction === 'forward' ? 0 : Math.max(0, t0 - tMin) + t.margin
      const solid = extrudeRangeKernel(kernel, inputSolid, normal, forward, backward)
      reportExtrudeFrame(o, normal, {
        from: t0 - backward,
        to: t0 + forward,
        forward,
        backward,
      }, [(inBb.min[0] + inBb.max[0]) / 2, (inBb.min[1] + inBb.max[1]) / 2, (inBb.min[2] + inBb.max[2]) / 2])
      return cutFromBase(kernel, solid, o.baseFeature!)
    }

    if (o.upTo !== undefined) {
      const kernel = getBrepApi()
      const inputSolid = brepOf(input) as BrepHandle | undefined
      if (inputSolid === undefined) throw new FaijsError('E_EXTRUDE_NO_BREP', '[api/extrude] input is not BREP', { hint: 'extrude 需要 BREP 面/轮廓；请传草图、wire/face 或由 BREP 内核生成的形状，不要传纯网格形状。' })
      const solid = o.both === true
        ? extrudeSymmetricUpTo(kernel, inputSolid, o, normal)
        : o.backwardUpTo !== undefined
        ? extrudeBidirectionalUpTo(kernel, inputSolid, o, normal)
        : extrudeUpToSolid(kernel, inputSolid, o)
      if (o.combine === 'cut') return cutFromBase(kernel, solid, o.baseFeature!)
      // E3-b（2026-09-23，同 revolve 修法）：不能对投影产物再走一次 fromBrep——
      // 同语句 registeredStmtId 去重会吞掉第二次登记（part 键保持空表，下游
      // fillet/chamfer 的 edgeRef 报 nameless shape）。upTo 路径不经过投影/
      // adoptOut，fromBrep 只在此走一次，roleTable 直挂 + solid 句柄登记。
      const origin = String(getCurrentStmt()?.id ?? '')
      const upToShape = fromBrep(solidToShape(kernel, solid), {
        solid,
        roleTable: new Map([[origin, extrudeConstructRoles(kernel, solid, normal.toArray() as Vec3)]]),
      })
      attachExtrudeJournal(kernel, upToShape, solid, normal, explicitOriginKey)
      return upToShape
    }

    // 长度形态的双向到面（backwardUpTo without upTo）：正向定长 + 负向到面。
    if (o.backwardUpTo !== undefined) {
      const kernel = getBrepApi()
      const inputSolid = brepOf(input) as BrepHandle | undefined
      if (inputSolid === undefined) throw new FaijsError('E_EXTRUDE_NO_BREP', '[api/extrude] input is not BREP', { hint: 'extrude 需要 BREP 面/轮廓；请传草图、wire/face 或由 BREP 内核生成的形状，不要传纯网格形状。' })
      const solid = extrudeBidirectionalUpTo(kernel, inputSolid, o, normal)
      if (o.combine === 'cut') return cutFromBase(kernel, solid, o.baseFeature!)
      const backUpToShape = fromBrep(solidToShape(kernel, solid), {
        solid,
        roleTable: new Map([[String(getCurrentStmt()?.id ?? ''), extrudeConstructRoles(kernel, solid, normal.toArray() as Vec3)]]),
      })
      attachExtrudeJournal(kernel, backUpToShape, solid, normal, explicitOriginKey)
      return backUpToShape
    }

    // ── both: 关于草图面对称拉伸（length 为总长，两侧各 length/2）──
    if (o.both === true) {
      const kernel = getBrepApi()
      const inputSolid = brepOf(input) as BrepHandle | undefined
      if (inputSolid === undefined) throw new FaijsError('E_EXTRUDE_NO_BREP', '[api/extrude] both path: input is not BREP', { hint: 'extrude 需要 BREP 面/轮廓；请传草图、wire/face 或由 BREP 内核生成的形状，不要传纯网格形状。' })
      const half = Math.abs(o.length!) / 2
      const solid = extrudeRangeKernel(kernel, inputSolid, normal, half, half)
      const inBb = getSolidBoundingBox(kernel, inputSolid)
      const t0 =
        ((inBb.min[0] + inBb.max[0]) / 2) * normal.x +
        ((inBb.min[1] + inBb.max[1]) / 2) * normal.y +
        ((inBb.min[2] + inBb.max[2]) / 2) * normal.z
      reportExtrudeFrame(o, normal, { from: t0 - half, to: t0 + half, forward: half, backward: half }, [
        (inBb.min[0] + inBb.max[0]) / 2, (inBb.min[1] + inBb.max[1]) / 2, (inBb.min[2] + inBb.max[2]) / 2,
      ])
      if (o.combine === 'cut') return cutFromBase(kernel, solid, o.baseFeature!)
      return wrapExtrudedSolid(kernel, solid, normal, explicitOriginKey)
    }

    // 长度形态：委托生成投影（生成投影自带 Result 翻转 / adopt 收养）
    const sign = o.mode === 'backward' ? -1 : 1
    const signedLen = o.length! * sign
    const back = o.backwardLength ?? 0
    const forwardLen = signedLen > 0 ? signedLen : 0
    const backwardLen = back + (signedLen < 0 ? -signedLen : 0)
    // 长度形态收尾（diagnose + 链根建表）：所有分支共用；async 分支在入口上下文中调用。
    const finishLengthResult = (result: Shape): Shape => {
      // diagnose: report the resolved frame/range for the length path.
      try {
        const k = getBrepApi()
        const faceH = brepOf(input) as BrepHandle | undefined
        if (faceH !== undefined) {
          const bb = getSolidBoundingBox(k, faceH)
          const c: [number, number, number] = [(bb.min[0] + bb.max[0]) / 2, (bb.min[1] + bb.max[1]) / 2, (bb.min[2] + bb.max[2]) / 2]
          const t0 = c[0] * normal.x + c[1] * normal.y + c[2] * normal.z
          reportExtrudeFrame(o, normal, {
            from: t0 - backwardLen,
            to: t0 + forwardLen,
            forward: forwardLen,
            backward: backwardLen,
          }, c)
        }
      } catch { /* diagnostics best-effort */ }
      // E3 后续：委托路径同样要建链根表（投影只给几何，命名是 faijs 语义）。
      // E3-b（2026-09-23，同 revolve 修法）：不能对投影产物再走一次 fromBrep——
      // 同语句 registeredStmtId 去重会吞掉第二次登记（part 键保持空表，下游
      // fillet/chamfer 的 edgeRef 报 `input shape has no role table`）。改经
      // runtimeLineage.recordOutput 落语句键表 + part 键权威位。
      // D12（2026-09-24）：取内核走 getBrepApi；引擎未初始化 → 跳过建表（纯 mesh 结果）。
      let kernel: BrepEngineApi | null = null
      try { kernel = getBrepApi() } catch { /* no engine -> skip role table */ }
      const solid = kernel ? (brepOf(result) as BrepHandle | undefined) : undefined
      // D13（2026-10-15）：solid 是 brepkit 0 基句柄，0 是合法实体句柄（首个实体恰为 0）。
      // 必须用 `!== undefined` 判定存在性，禁止真值判断（真值判断在「草图拉伸为首个
      // 实体语句」时跳过登记，下游 fillet/chamfer 的 edgeRef 报 nameless shape）。
      if (kernel && solid !== undefined) {
        const origin = String(getCurrentStmt()?.id ?? '')
        const roles = extrudeConstructRoles(kernel, solid, normal.toArray() as Vec3)
        const table = new Map([[origin, roles]])
        const part = getCurrentStmt()?.outputs?.[0]
        runtimeLineage.recordOutput(origin as never, table, solid as never, part as never)
        // Branches that already attached a journal (native history / bidirectional
        // wrap) must not claim the same originKey a second time.
        if (journalOfShape(result) === undefined) attachExtrudeJournal(kernel, result, solid, normal, explicitOriginKey)
      }
      return result
    }
    let result: Shape
    // 双向（backwardLength > 0 或负 length）：面先沿 −normal·backwardLen 平移，
    // 再沿 normal·(forwardLen+backwardLen) 拉伸。统一走内核 translate + extrude。
    if (backwardLen > 0) {
      const kernel = getBrepApi()
      const faceHandle = brepOf(input) as BrepHandle | undefined
      if (faceHandle === undefined) throw new FaijsError('E_EXTRUDE_NO_BREP', '[api/extrude] bidirectional path: input is not BREP', { hint: 'extrude 需要 BREP 面/轮廓；请传草图、wire/face 或由 BREP 内核生成的形状，不要传纯网格形状。' })
      const solid = extrudeRangeKernel(kernel, faceHandle, normal, forwardLen, backwardLen)
      if (o.combine === 'cut') return cutFromBase(kernel, solid, o.baseFeature!)
      result = wrapExtrudedSolid(kernel, solid, normal, explicitOriginKey)
    } else {
      const v: Vec3 = [normal.x * forwardLen, normal.y * forwardLen, normal.z * forwardLen]
      const kernel = getBrepApi()
      const profileHandle = brepOf(input) as BrepHandle | undefined
      const engineId = getBackends().config.brepEngineId
      // GOTCHA：projectedExtrude 是 occt-gated 的生成投影 op，
      // 在 brepkit 引擎下执行前即抛 E_BREP_UNSUPPORTED。brepkit 有原生 L1 extrude
      // （face→solid），直接走 kernel.extrude——与 revolve.ts 同路径（不经生成投影）。
      // occt 纯单向定长路径改走原生 extrudeWithHistory 以保留面/边演化；
      // 未接线分支（upTo/both/through/backward/combine:'cut'）保持原路径与几何不变。
      if (
        engineId === 'occt' &&
        hasNativeHistory('extrudeWithHistory') &&
        profileHandle !== undefined &&
        (o.combine === undefined || o.combine === 'union')
      ) {
        const evo = occtExtrudeWithHistory(
          profileHandle,
          v[0]!,
          v[1]!,
          v[2]!,
          getFaceHashes(kernel, profileHandle),
        )
        const decoded = decodeSubShapeEvolution(kernel, evo, [{ shape: profileHandle, inputIndex: 0 }])
        const solid = evo.result
        assertNonZeroSolidCount(kernel, 'extrude', solid, { stage: 'extrude-result' })
        const origin = String(getCurrentStmt()?.id ?? '')
        result = fromBrep(solidToShape(kernel, solid), {
          solid,
          roleTable: new Map([[origin, extrudeConstructRoles(kernel, solid, normal.toArray() as Vec3)]]),
          evolutionSource: { hash: decoded.hash, edges: decoded.edges, caps: decoded.caps },
        })
        attachExtrudeJournal(kernel, result, solid, normal, explicitOriginKey, {
          profile: profileHandle,
          evo,
        })
      } else if (engineId === 'brepkit') {
        if (profileHandle === undefined) throw new FaijsError('E_EXTRUDE_NO_BREP', '[api/extrude] brepkit path: input is not BREP', { hint: 'extrude 需要 BREP 面/轮廓；请传草图、wire/face 或由 BREP 内核生成的形状，不要传纯网格形状。' })
        const solid = kernel.extrude(profileHandle, v[0]!, v[1]!, v[2]!)
        if (o.combine === 'cut') return cutFromBase(kernel, solid, o.baseFeature!)
        result = fromBrep(solidToShape(kernel, solid), { solid })
      } else {
        const projected = (await (projectedExtrude(input, v))) as Shape
        return inEntryCtx(() => {
          if (o.combine === 'cut') {
            const k = getBrepApi()
            const cutter = brepOf(projected) as BrepHandle | undefined
            if (cutter === undefined) throw faijsError('E_EXTRUDE_CUT_NO_BASE', 'extruded cutter has no BREP handle', { hint: 'extrude 设置 combine:"cut" 时必须同时传 baseFeature 实体作为被切基体。' })
            return cutFromBase(k, cutter, o.baseFeature!)
          }
          {
            const k = getBrepApi()
            const outHandle = brepOf(projected) as BrepHandle | undefined
            if (outHandle !== undefined) assertNonZeroSolidCount(k, 'extrude', outHandle, { stage: 'extrude-result' })
          }
          return finishLengthResult(projected)
        })
      }
    }
    return finishLengthResult(result)
  },
  naming: { kind: 'construct', newFaces: { via: 'explicit', vocab: [{ kind: 'semantic', name: 'top' }, { kind: 'semantic', name: 'bottom' }, { kind: 'wall', index: 0 }] } } as Provenance,

  paramDims: { length: 'length', offset: 'length', upToOffset: 'length', backwardLength: 'length', normal: 'plain', backwardUpTo: 'plain', both: 'plain', through: 'plain', diagnose: 'plain' },
  argKeys: ['length', 'normal', 'mode', 'backwardLength', 'upTo', 'baseFeature', 'offset', 'upToOffset', 'combine', 'backwardUpTo', 'both', 'through', 'diagnose'],
})
