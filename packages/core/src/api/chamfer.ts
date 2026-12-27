/**
 * api chamfer — chamfer 倒角库函数（BREP-only，directEdit 族）
 *
 * 平台分层（2026-09-26 B 批降级）：**中立 op**（不声明 `kernel: 'occt'`）。
 * equal 分支按引擎事实**静态定轨**（与 intersect 同构，读 `hasNativeHistory`——
 * 引擎身份是唯一判据，没有能力集可读）：
 *   - occt（原生有 `chamferWithHistory`）→ `chamferWithRoleTable`（→ face-evolution.ts 的
 *     occt 原生 `chamferWithHistory`，D3 面演化 + roleTable 传播）——历史路径，不回退；
 *   - brepkit（无 `chamferWithHistory`，但裸 `kernel.chamfer` 是真实现）→ L1 裸
 *     `kernel.chamfer(solid, edges, width)`：几何正确，**无面演化、无 roleTable 传播**
 *     （如实降级，不伪造恒等映射）。
 * distanceAngle / twoDistances 分支本就走 L1 `kernel.chamferDistAngle`（brepkit 真实现，
 * 度→弧度方言在 brepkitKernel 内消化）；occt 上仍挂 identityEvolution + 原 roleTable
 * （既有行为，零回退），brepkit 上同样不伪造演化。
 *
 * 实现槽只有 brep（defineOp({ brep })）；输入非 BREP 时被拒绝（cad 只有 BREP 链）。
 *
 * 类型：
 * - equal（对称）：occt→chamferWithHistory；brepkit→kernel.chamfer(solid, edges, width)
 * - distanceAngle：kernel.chamferDistAngle(solid, edges, width, angle)
 * - twoDistances（双距）：逐边按 §3.5 换算（width1,width2 + β → dF, θ），
 *     per-edge 调 kernel.chamferDistAngle；凹棱（β ≥ 180°）→ E_CHAMFER_REFLEX_EDGE。
 */

import type { Shape } from '../shape/types'
import { solidToShape } from '../brep/brep-ops'
import { chamferWithRoleTable, identityEvolution, reconcileRoleTableByGeom } from '../brep/face-evolution'
import { getOcctBrepApi } from '../brep/handle-bridge'
import { getActiveBrepEngineId } from '../brep/engine/registry'
import { getCurrentStmt, nameOf, setName } from '../runtime-state'
import { hasNativeHistory } from '../brep/engine/native-history'
import { fromBrep, brepOf, inputRoleTable, resolveCompoundMember, replaceCompoundMember, isShape } from '../shape'
import { defineOp } from '../sdk'
import type { OcctBrepEngineApi } from '../brep/engine/primitives'
import type { BrepHandle, BrepEvolutionData } from '../brep/engine/types'
import type { EdgeTopoRef, ResolutionContext } from '../topology/naming'
import { resolveTopoRef, TopoRefError } from '../topology/naming'
import type { Provenance } from '../topology/naming/lineage'
import { buildEdgeResolutionContext, buildEdgeContextFromSolid } from './topo-resolve'
import { expandEdgeSelectorRefs } from './selectors-to-refs'
import { isSelection, selectionHandles, SelectionEmptyError } from './selection'
import { resolveEdgeSelection } from './cadquery-selectors/edge'
import { } from './internal/result-unwrap'
import { angleBetweenNormals, materialDihedralFromNormalAngle, chamferAngleFromDistances } from './chamfer-math'
import { measureOpEffect, recordOpEffect } from './internal/op-effect'
import { FaijsError, faijsError } from './faijs-error'
import { resolveEdgeInputsToHandles, topoKeyEdgeEntries, isTopoKeyEdgeEntry } from './internal/resolve-edge-inputs'
import { attachJournal, attachNoTracking, computeFilletRimRoles, generatedFaceOrdinals, propagateTrackedJournal } from './internal/topo-tracking'
import { decodeDirectEditHistory, filletFaceRolesFromHistory } from './internal/native-journal'
import { journalOfShape } from '../topology/journal/shape-journal'
import { resolveOpOrigin } from '../topology/journal/origin-context'

// ── 参数自校验（api 层被直接 import 时的防御层）──

/**
 * Validate chamfer parameters: `edges` must be a non-empty array of TopoKey
 * entries (runtime `TopoKey` or exported `{ kind: 'edge', origin, role }` string form)
 * — or of selector strings
 * (`"|Z"` etc., precision chain) — or of 1-based ordinals when
 * `opts.allowOrdinals` (the mesh chain, which has no role layer to match
 * edges against). A top-level selector string is also accepted.
 * @param params the raw chamfer operation parameters.
 * @param opts the selector-form options (mesh chain allows ordinals).
 */
export function assertChamferParams(
  params: Record<string, unknown>,
  opts?: { readonly allowOrdinals?: boolean },
): void {
  const edges = params.edges
  if (isSelection(edges)) {
    if (edges.kind !== 'edge') throw faijsError('E_CHAMFER_BAD_EDGE_REF', `chamfer requires an edge Selection (got ${edges.kind})`, { hint: 'chamfer 的边选择器必须来自 cad.edges(shape) 的 EdgeRef、选择器字符串或 "all"；检查边 ordinal 从 1 开始。' })
    if (edges.count === 0) throw new SelectionEmptyError('chamfer')
  }
  const list = typeof edges === 'string' || isSelection(edges) || isShape(edges) ? [edges] : (edges as unknown[])
  if (typeof edges !== 'string' && !isSelection(edges) && !isShape(edges) && (!Array.isArray(edges) || list.length === 0)) {
    throw faijsError('E_CHAMFER_NO_EDGES', 'chamfer requires at least one edge', { hint: 'chamfer 至少选择一条边：传 edges:"all"、选择器数组、Edge Shape 或 cad.edges(shape)。' })
  }
  for (const e of list) {
    if (isSelection(e)) continue
    if (isShape(e)) {
      // Edge Shapes are type/ownership-checked against the target solid in chamferBrep.
      continue
    }
    if (opts?.allowOrdinals && typeof e === 'number') {
      if (!Number.isInteger(e) || e < 1) {
        throw faijsError('E_CHAMFER_BAD_EDGE_REF', 'an edge ordinal must be a positive integer (1-based)', { hint: 'chamfer 的边选择器必须来自 cad.edges(shape) 的 EdgeRef、选择器字符串或 "all"；检查边 ordinal 从 1 开始。' })
      }
      continue
    }
    if (typeof e === 'string') {
      if (e.trim() === '') {
        throw faijsError('E_CHAMFER_BAD_EDGE_REF', 'an edge selector string must not be empty', { hint: 'chamfer 的边选择器必须来自 cad.edges(shape) 的 EdgeRef、选择器字符串或 "all"；检查边 ordinal 从 1 开始。' })
      }
      continue
    }
    if (!e || typeof e !== 'object' || (e as { kind?: unknown }).kind !== 'edge') {
      throw faijsError('E_CHAMFER_BAD_EDGE_REF', 'every edge entry must be an EdgeTopoRef with kind:"edge"', { hint: 'chamfer 的边选择器必须来自 cad.edges(shape) 的 EdgeRef、选择器字符串或 "all"；检查边 ordinal 从 1 开始。' })
    }
    const rec = e as { origin?: unknown; role?: unknown }
    if (typeof rec.origin === 'string' && rec.role !== undefined) continue
    throw faijsError('E_CHAMFER_BAD_EDGE_REF', 'every edge entry must be a TopoKey { kind:"edge", origin, role }', { hint: '请用 cad.topo(...) 或 edgeRef 返回的 TopoKey；旧的仅含 {faces} 的对象已不受支持。' })
  }
  const type = params.type
  if (type !== 'equal' && type !== 'twoDistances' && type !== 'distanceAngle') {
    throw faijsError('E_CHAMFER_BAD_TYPE', 'type must be equal | twoDistances | distanceAngle', { hint: 'chamfer.type 只能是 equal、twoDistances 或 distanceAngle。' })
  }
  if (type === 'equal' || type === 'distanceAngle') {
    const width = params.width
    if (typeof width !== 'number' || !Number.isFinite(width) || width <= 0) {
      throw faijsError('E_CHAMFER_BAD_WIDTH', 'chamfer.width must be a positive number', { hint: 'chamfer 的 width/width1/width2 必须是正有限数，且小于相邻面可行尺寸。' })
    }
    if (type === 'distanceAngle') {
      const angle = params.angle
      if (typeof angle !== 'number' || !Number.isFinite(angle) || angle <= 0 || angle >= Math.PI / 2) {
        throw faijsError('E_CHAMFER_BAD_ANGLE', 'chamfer.angle must be in (0, π/2) radians', { hint: 'chamfer.angle 必须在 (0, π/2) 弧度内；写度数请用 DEGREE(x)。' })
      }
    }
  } else {
    const w1 = params.width1
    const w2 = params.width2
    if (typeof w1 !== 'number' || !Number.isFinite(w1) || w1 <= 0) {
      throw faijsError('E_CHAMFER_BAD_WIDTH', 'chamfer.width1 must be a positive number', { hint: 'chamfer 的 width/width1/width2 必须是正有限数，且小于相邻面可行尺寸。' })
    }
    if (typeof w2 !== 'number' || !Number.isFinite(w2) || w2 <= 0) {
      throw faijsError('E_CHAMFER_BAD_WIDTH', 'chamfer.width2 must be a positive number', { hint: 'chamfer 的 width/width1/width2 必须是正有限数，且小于相邻面可行尺寸。' })
    }
  }
}

// ── §3.5 几何换算 ──

/** 面中心外法向（与 captureFaceHint 同口径）。 */
function faceMidNormal(kernel: OcctBrepEngineApi, face: BrepHandle): [number, number, number] {
  const uv = kernel.uvBounds(face)
  const n = kernel.surfaceNormal(face, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2)
  return [n.x, n.y, n.z]
}

function dot3(a: readonly number[], b: readonly number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}


/** 复刻 occt-wasm 的双层枚举（config.rs:517-527）：返回内核选用的参考面在
 *  `faceHandles`（getSubShapes(solid,'face')）数组中的下标（0 起）；找不到 → null。 */
function refFaceIndex(kernel: OcctBrepEngineApi, faceHandles: BrepHandle[], edge: BrepHandle): number | null {
  for (let fi = 0; fi < faceHandles.length; fi++) {
    for (const fe of kernel.getSubShapes(faceHandles[fi], 'edge')) {
      if (kernel.isSame(fe, edge)) return fi
    }
  }
  return null
}

/** 两邻面 outer-normal 夹角 → β（材料侧二面角，弧度）。 */
function materialDihedralRad(kernel: OcctBrepEngineApi, ctx: ResolutionContext, a: number, b: number): number {
  const ha = ctx.faces[a - 1]?.handle
  const hb = ctx.faces[b - 1]?.handle
  if (ha === undefined || hb === undefined) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', 'edge', `chamfer: adjacent face ${a}/${b} has no live handle`)
  }
  const gamma = angleBetweenNormals(dot3(faceMidNormal(kernel, ha), faceMidNormal(kernel, hb)))
  return materialDihedralFromNormalAngle(gamma)
}

/**
 * twoDistances 单边换算：width1/width2 + β（§3.5）→ (dF, θ) 供一次 chamferDistAngle。
 * 参考面由内核自选（refOrdinal 的面）；width1 对应 faces[0] 侧、width2 对应 faces[1] 侧。
 *
 * @param kernel        the OCCT kernel.
 * @param ctx           the edge resolution context (faces with live handles).
 * @param refAOrdinal   resolved ordinal of `EdgeTopoRef.faces[0]` (1-based).
 * @param refBOrdinal   resolved ordinal of `EdgeTopoRef.faces[1]` (1-based).
 * @param refOrdinal    the kernel reference face ordinal (1-based; the F in §3.5).
 * @param width1        the `width1` argument.
 * @param width2        the `width2` argument.
 * @returns { dF, angleRad } for a single `kernel.chamferDistAngle` call.
 */
export function twoDistParams(
  kernel: OcctBrepEngineApi,
  ctx: ResolutionContext,
  refAOrdinal: number,
  refBOrdinal: number,
  refOrdinal: number,
  width1: number,
  width2: number,
): { distance: number; angleRad: number } {
  const betaRad = materialDihedralRad(kernel, ctx, refAOrdinal, refBOrdinal)
  // dF/dO：§3.5 —— 内核参考面 == faces[0] → width1，== faces[1] → width2。
  let dF: number
  let dO: number
  if (refOrdinal === refAOrdinal) {
    dF = width1
    dO = width2
  } else if (refOrdinal === refBOrdinal) {
    dF = width2
    dO = width1
  } else {
    throw faijsError('E_CHAMFER_EDGE_MISMATCH', `kernel ref face ordinal ${refOrdinal} not in [${refAOrdinal}, ${refBOrdinal}]`, { hint: '倒角定位到的内核面序号不在预期范围内（内部定位失败）：重试或改用整组边/简单边选择。' })
  }
  const angleRad = chamferAngleFromDistances(dF, dO, betaRad)
  return { distance: dF, angleRad }
}

/** 解析一条 EdgeTopoRef → (ordinal, handle)；失败抛命名层 TopoRefError。 */
function resolveEdge(ctx: ResolutionContext, ref: EdgeTopoRef): { ordinal: number; handle: BrepHandle } {
  const r = resolveTopoRef(ref, ctx)
  if (r.handle === undefined) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', 'edge', 'chamfer: edge resolved without handle')
  }
  return { ordinal: r.ordinal, handle: r.handle as BrepHandle }
}

/**
 * smlib 的 chamfer **不逐边**：适配器忽略 `edges`，对整件所有边倒角。
 *
 * 2026-12-04 用户裁定：不去动 smlib 源码补逐边，就**明确报错**——静默给出「全边倒角」
 * 比报错贵得多（几何是错的，下游还要对着错的几何找身份）。唯一放行的情形是
 * **请求的边集恰好等于该实体的全部边**：这时全边语义与调用方意图一致。
 *
 * 判据取引擎事实（`getActiveBrepEngineId()`），不探测实现面：brepkit 的裸 chamfer 是
 * 逐边的（见本文件顶部平台分层注释），只有 smlib 有这条限制。
 *
 * @param kernel - the active BREP engine.
 * @param solid - the input solid.
 * @param edgeHandles - the resolved edge handles the caller asked to chamfer.
 * @throws E_CHAMFER_NO_PER_EDGE when the engine ignores per-edge selection and the
 *   request is not the full edge set.
 */
function assertPerEdgeChamferSupported(
  kernel: OcctBrepEngineApi,
  solid: BrepHandle,
  edgeHandles: readonly BrepHandle[],
): void {
  if (getActiveBrepEngineId() !== 'smlib') return
  const all = kernel.getSubShapes(solid, 'edge')
  let isFullSet = all.length > 0 && edgeHandles.length === all.length
  if (isFullSet) {
    for (const h of edgeHandles) {
      if (!all.some((a) => kernel.isSame(a, h))) {
        isFullSet = false
        break
      }
    }
  }
  if (isFullSet) return
  throw new FaijsError("E_CHAMFER_NO_PER_EDGE",
    '[api/chamfer] E_CHAMFER_NO_PER_EDGE: smlib 的 chamfer 不逐边（会忽略 edges、对整件全部边倒角）；' +
      `本次请求 ${edgeHandles.length} 条边，实体共 ${all.length} 条。` +
      '请改用 occt 引擎、或改用 cad.fillet（smlib 上 fillet 是逐边的）、或传入该实体的全部边。',
  { hint: '当前 smlib 引擎不支持逐边 chamfer：改用整组边或在 OCCT 引擎执行。' })
}

/**
 * smlib 没有 `chamferDistAngle` 内核入口（见 primitives.ts：`chamferDistAngle` 属于
 * `OcctBrepEngineApi`），因此 `distanceAngle` / `twoDistances` 在 smlib 上一律**显式拒绝**
 * （沿用 `E_CHAMFER_NO_PER_EDGE` 的既有口径：smlib 只支持整件全部边的等距倒角），
 * 不再把 `kernel.chamferDistAngle is not a function` 抛成 `E_OP_FAILED`，
 * 也绝不允许 selector / Selection 路径像 2026-12-25 之前那样静默返回原几何。
 *
 * @param type - the requested chamfer type.
 * @throws E_CHAMFER_NO_PER_EDGE on smlib.
 */
function assertDistAngleChamferSupported(type: 'distanceAngle' | 'twoDistances'): void {
  if (getActiveBrepEngineId() !== 'smlib') return
  throw new FaijsError("E_CHAMFER_NO_PER_EDGE",
    `[api/chamfer] E_CHAMFER_NO_PER_EDGE: smlib 的 chamfer 不支持 type="${type}"` +
      '（无 chamferDistAngle 内核入口，仅支持整件全部边的等距倒角）。' +
      '请改用 occt 引擎，或使用 type:"equal" 并对该实体全部边倒角。',
  { hint: '当前 smlib 引擎不支持 distanceAngle/twoDistances 倒角：改用 OCCT 引擎，或 type:"equal" 对全部边倒角。' })
}

function refFaceIndexOfHandle(kernel: OcctBrepEngineApi, faceHandles: readonly BrepHandle[], target: BrepHandle): number {
  for (let i = 0; i < faceHandles.length; i++) {
    if (kernel.isSame(faceHandles[i]!, target)) return i
  }
  return -1
}

/** twoDistances 单边计划：原始实体上的边句柄 + 换算后的 (distance, angleRad)。 */
interface TwoDistPlan {
  distance: number
  angleRad: number
  /** 在**当前演化中的实体**上定位这条边（第一批直接用原句柄）。 */
  locate: (current: BrepHandle) => BrepHandle
}

/**
 * twoDistances 统一实现（§3.6）：三种边形态（EdgeTopoRef / selector 选择结果 /
 * 显式 Edge Shape）都走这里。
 *
 * 1. 在**原始实体**上逐边解析句柄并换算 ω（§3.5：参考面由内核 `refFaceIndex` 枚举序定，
 *    width1 对应内核参考面侧、width2 对应另一邻面）；
 * 2. 按 (distance, angleRad) 分组——同一 θ 的边一批调 `chamferDistAngle`
 *    （盒体的 12 条棱同属一组，整批一次构建）；
 * 3. 多组时后续组先在前一次结果上重新定位边（显式句柄按几何匹配、EdgeTopoRef 按命名上下文重解析）。
 */
function chamferTwoDistances(
  kernel: OcctBrepEngineApi,
  items: readonly ChamferEdgeItem[],
  startCtx: ResolutionContext | undefined,
  solid: BrepHandle,
  width1: number,
  width2: number,
): BrepHandle {
  const plans: TwoDistPlan[] = []
  for (const item of items) {
    if (item.kind === 'handle') {
      const handle = item.handle
      const p = twoDistParamsForHandle(kernel, solid, handle, width1, width2)
      plans.push({
        distance: p.distance,
        angleRad: p.angleRad,
        locate: (current) => {
          if (current === solid) return handle
          const matched = matchEdgeHandle(kernel, current, handle)
          if (matched === null) {
            throw faijsError('E_CHAMFER_EDGE_NOT_ON_SOLID', 'chamfer edge Shape does not belong to the evolving solid', { hint: '边不属于演化中的实体：确认所有选中边属于同一初始实体。' })
          }
          return matched
        },
      })
      continue
    }
    if (startCtx === undefined) {
      throw new TopoRefError('E_TOPO_NO_ROLE_TABLE', 'edge', 'chamfer twoDistances with EdgeTopoRef needs a role table')
    }
    const ref = item.ref
    const entity = resolveEdge(startCtx, ref)
    const faceHandles = startCtx.faces.map((f) => f.handle).filter((h): h is BrepHandle => h !== undefined)
    const idx = refFaceIndex(kernel, faceHandles, entity.handle)
    if (idx === null) {
      throw faijsError('E_CHAMFER_EDGE_MISMATCH', 'kernel cannot locate ref face (bug)', { hint: '内核未能定位参考面（内部缺陷）：换用该实体的其他边，或简化几何后重试。' })
    }
    // R4.3: twoDistances edge refs are durable keys; adjacent faces come from the live solid.
    const adjFaces = kernel.getSubShapes(solid, 'face').filter((f) => kernel.getSubShapes(f, 'edge').some((e) => kernel.isSame(e, entity.handle)))
    const a = adjFaces[0] !== undefined ? { ordinal: refFaceIndexOfHandle(kernel, startCtx.faces.map((f) => f.handle).filter((h): h is BrepHandle => h !== undefined), adjFaces[0]) + 1 } : undefined
    const b = adjFaces[1] !== undefined ? { ordinal: refFaceIndexOfHandle(kernel, startCtx.faces.map((f) => f.handle).filter((h): h is BrepHandle => h !== undefined), adjFaces[1]) + 1 } : undefined
    const p = twoDistParams(kernel, startCtx, a?.ordinal ?? -1, b?.ordinal ?? -1, idx + 1, width1, width2)
    const originalHandle = entity.handle
    plans.push({
      distance: p.distance,
      angleRad: p.angleRad,
      locate: (current) => {
        if (current === solid) return originalHandle
        const ctx = buildEdgeContextFromSolid(kernel, current, startCtx.roleTable)
        return resolveEdge(ctx, ref).handle
      },
    })
  }

  interface PlanGroup { distance: number; angleRad: number; plans: TwoDistPlan[] }
  const groups: PlanGroup[] = []
  for (const plan of plans) {
    const g = groups.find(
      (x) => Math.abs(x.distance - plan.distance) <= 1e-12 && Math.abs(x.angleRad - plan.angleRad) <= 1e-9,
    )
    if (g) g.plans.push(plan)
    else groups.push({ distance: plan.distance, angleRad: plan.angleRad, plans: [plan] })
  }

  let resultSolid = solid
  for (const g of groups) {
    const handles = g.plans.map((p) => p.locate(resultSolid))
    resultSolid = kernel.chamferDistAngle(resultSolid, handles, g.distance, g.angleRad)
  }
  return resultSolid
}

// ── 显式边 Shape 路径（与 selector / EdgeTopoRef 同语义）──

/** 校验显式边 Shape：必须是 BREP edge，且属于目标实体。 */
function validateExplicitEdgeShape(
  kernel: OcctBrepEngineApi,
  solid: BrepHandle,
  shape: Shape,
): BrepHandle {
  const eh = brepOf(shape) as BrepHandle | undefined
  if (eh === undefined) {
    throw faijsError('E_CHAMFER_BAD_EDGE_REF', 'chamfer edge Shape has no BREP handle', { hint: 'chamfer 的边必须是带 BREP 句柄的 Edge 形状，纯网格或普通对象不可用。' })
  }
  const t = String(kernel.shapeType(eh)).toLowerCase()
  if (t !== 'edge') {
    throw faijsError('E_CHAMFER_BAD_EDGE_REF', `chamfer edge entries must be Edge Shapes (got ${t || 'unknown'})`, { hint: 'chamfer 的边条目必须是 Edge 形状（不能是数组、编号或普通对象）。' })
  }
  const subEdges = kernel.getSubShapes(solid, 'edge') as BrepHandle[]
  if (!subEdges.some((e) => kernel.isSame(e, eh))) {
    throw faijsError('E_CHAMFER_EDGE_NOT_ON_SOLID', 'chamfer edge Shape does not belong to the target solid', { hint: '选中的边不属于目标实体：确认边来自同一个 solid（用该实体的边选择器或 faceRef 导出）。' })
  }
  return eh
}

/** 在演进后的实体上按拓扑同源（优先）或几何匹配定位原始边句柄。 */
function matchEdgeHandle(
  kernel: OcctBrepEngineApi,
  solid: BrepHandle,
  original: BrepHandle,
): BrepHandle | null {
  const subs = kernel.getSubShapes(solid, 'edge') as BrepHandle[]
  for (const e of subs) {
    if (kernel.isSame(e, original)) return e
  }
  const origPts = edgeEndpoints(kernel, original)
  if (origPts !== null) {
    for (const e of subs) {
      const pts = edgeEndpoints(kernel, e)
      if (pts === null) continue
      if (samePointSet(origPts, pts)) return e
    }
  }
  // 前一批倒角会裁短相邻未倒角边的端点（端点/句柄都对不上）：退化到
  // 「同曲线类型 + 原始边内点落在候选边上 + 切向平行」的几何匹配。
  return matchEdgeByGeometry(kernel, subs, original)
}

/** 边参数域上的等分采样点（不含端点）。 */
function sampleEdgePoints(
  kernel: OcctBrepEngineApi,
  edge: BrepHandle,
  segments: number,
): Array<[number, number, number]> {
  const { first, last } = kernel.curveParameters(edge)
  const out: Array<[number, number, number]> = []
  for (let k = 0; k <= segments; k++) {
    const t = first + ((last - first) * k) / segments
    const p = kernel.curvePointAtParam(edge, t)
    out.push([p.x, p.y, p.z])
  }
  return out
}

function distancePointToSegment(
  p: readonly [number, number, number],
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2]
  const apx = p[0] - a[0], apy = p[1] - a[1], apz = p[2] - a[2]
  const len2 = abx * abx + aby * aby + abz * abz
  const t = len2 > 0 ? Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / len2)) : 0
  const dx = apx - t * abx, dy = apy - t * aby, dz = apz - t * abz
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

function matchEdgeByGeometry(
  kernel: OcctBrepEngineApi,
  candidates: readonly BrepHandle[],
  original: BrepHandle,
): BrepHandle | null {
  const origType = kernel.curveType(original)
  const origParams = kernel.curveParameters(original)
  const samples: Array<{ point: [number, number, number]; tangent: [number, number, number] }> = []
  for (let k = 1; k < 8; k++) {
    const t = origParams.first + ((origParams.last - origParams.first) * k) / 8
    const p = kernel.curvePointAtParam(original, t)
    const tg = kernel.curveTangent(original, t)
    samples.push({ point: [p.x, p.y, p.z], tangent: [tg.x, tg.y, tg.z] })
  }
  if (samples.length === 0) return null
  const sceneScale = Math.max(1, ...samples.flatMap((s) => s.point.map(Math.abs)))
  const tol = 1e-6 * sceneScale
  for (const e of candidates) {
    if (kernel.curveType(e) !== origType) continue
    const poly = sampleEdgePoints(kernel, e, 48)
    let seg = -1
    let sampleIdx = -1
    for (let si = 0; si < samples.length && seg < 0; si++) {
      const s = samples[si]!
      for (let i = 0; i < poly.length - 1; i++) {
        if (distancePointToSegment(s.point, poly[i]!, poly[i + 1]!) <= tol) {
          seg = i
          sampleIdx = si
          break
        }
      }
    }
    if (seg < 0) continue
    const eParams = kernel.curveParameters(e)
    const tMid = eParams.first + ((eParams.last - eParams.first) * (seg + 0.5)) / 48
    const candTg = kernel.curveTangent(e, tMid)
    const s = samples[sampleIdx]!
    const n1 = Math.hypot(s.tangent[0], s.tangent[1], s.tangent[2])
    const n2 = Math.hypot(candTg.x, candTg.y, candTg.z)
    const dot = Math.abs(s.tangent[0] * candTg.x + s.tangent[1] * candTg.y + s.tangent[2] * candTg.z)
    if (n1 > 0 && n2 > 0 && dot / (n1 * n2) > 0.99) return e
  }
  return null
}

function edgeEndpoints(
  kernel: OcctBrepEngineApi,
  edge: BrepHandle,
): [readonly number[], readonly number[]] | null {
  const vs = kernel.getSubShapes(edge, 'vertex') as BrepHandle[]
  if (vs.length < 2) return null
  const p0 = kernel.vertexPosition(vs[0])
  const p1 = kernel.vertexPosition(vs[1])
  return [[p0.x, p0.y, p0.z], [p1.x, p1.y, p1.z]]
}

function samePointSet(
  a: readonly [readonly number[], readonly number[]],
  b: readonly [readonly number[], readonly number[]],
): boolean {
  const close = (p: readonly number[], q: readonly number[]): boolean =>
    Math.abs(p[0] - q[0]) <= 1e-6 && Math.abs(p[1] - q[1]) <= 1e-6 && Math.abs(p[2] - q[2]) <= 1e-6
  return (close(a[0], b[0]) && close(a[1], b[1])) || (close(a[0], b[1]) && close(a[1], b[0]))
}

/** 边相邻面在 `getSubShapes(solid,'face')` 数组中的下标列表。 */
function adjacentFaceIndices(
  kernel: OcctBrepEngineApi,
  faceHandles: readonly BrepHandle[],
  edge: BrepHandle,
): number[] {
  const out: number[] = []
  for (let fi = 0; fi < faceHandles.length; fi++) {
    for (const fe of kernel.getSubShapes(faceHandles[fi], 'edge')) {
      if (kernel.isSame(fe, edge)) { out.push(fi); break }
    }
  }
  return out
}

/**
 * 显式边 twoDistances 单边换算（无 roleTable / ResolutionContext）。
 *
 * 规则与 EdgeTopoRef 路径一致：参考面 = occt-wasm 内核自选的参考面（由
 * `refFaceIndex` 按 `getSubShapes(solid,'face')` 双层枚举复刻，0 起下标）；
 * `width1` 对应参考面、`width2` 对应另一相邻面。二面角 β 由两面中心外法向
 * 夹角换算。
 */
function twoDistParamsForHandle(
  kernel: OcctBrepEngineApi,
  solid: BrepHandle,
  edge: BrepHandle,
  width1: number,
  width2: number,
): { distance: number; angleRad: number } {
  const faceHandles = kernel.getSubShapes(solid, 'face') as BrepHandle[]
  const idx = refFaceIndex(kernel, faceHandles, edge)
  if (idx === null) {
    throw faijsError('E_CHAMFER_EDGE_MISMATCH', 'kernel cannot locate ref face (bug)', { hint: '内核未能定位参考面（内部缺陷）：换用该实体的其他边，或简化几何后重试。' })
  }
  const adj = adjacentFaceIndices(kernel, faceHandles, edge)
  const other = adj.find((i) => i !== idx)
  if (other === undefined) {
    throw faijsError('E_CHAMFER_EDGE_MISMATCH', 'chamfer edge has no second adjacent face', { hint: '倒角边没有第二个相邻面（悬空/非流形边）：只对夹在两个面之间的实体边倒角。' })
  }
  const gamma = angleBetweenNormals(dot3(faceMidNormal(kernel, faceHandles[idx]), faceMidNormal(kernel, faceHandles[other])))
  const betaRad = materialDihedralFromNormalAngle(gamma)
  const angleRad = chamferAngleFromDistances(width1, width2, betaRad)
  return { distance: width1, angleRad }
}

interface ChamferHandleItem { kind: 'handle'; handle: BrepHandle }
interface ChamferRefItem { kind: 'ref'; ref: EdgeTopoRef }
type ChamferEdgeItem = ChamferHandleItem | ChamferRefItem

/** BREP-only 主入口（§3.6 flow）。 */
function chamferBrep(input: Shape, params: Record<string, unknown>): Shape {
  // L1 面：chamferDistAngle/枚举/命名（D12）。equal 分支经 face-evolution 走 occt 平台面。
  const kernel = getOcctBrepApi()
  const solid = brepOf(input) as BrepHandle | undefined
  if (solid === undefined) throw new FaijsError("E_CHAMFER_NO_BREP", '[api/chamfer] E_CHAMFER_NO_BREP: input is not BREP', { hint: 'chamfer 输入必须是 BREP 实体，不能是纯网格 shape。' })

  const edges = (params.edges as unknown) ?? []
  const type = params.type as string
  const ctx = buildEdgeResolutionContext(kernel, input as object)
  const newTopoInput = topoKeyEdgeEntries(edges).length > 0 || isTopoKeyEdgeEntry(edges)
  const newHandles = newTopoInput ? resolveEdgeInputsToHandles(input, edges, kernel, { opName: 'chamfer' }) : undefined
  const directMode = !newTopoInput && (typeof edges === 'string' || isSelection(edges))
  const hasShape = !newTopoInput && (isShape(edges) || (Array.isArray(edges) && edges.some(isShape)))
  let shapeItems: ChamferEdgeItem[] | undefined
  let explicitHandles: BrepHandle[] | undefined
  if (!hasShape) {
    if (!directMode && !newHandles && !ctx) {
      throw new TopoRefError('E_TOPO_NO_ROLE_TABLE', 'edge', 'chamfer input has no edge naming context')
    }
  } else {
    // 显式边 Shape 路径：不需要 roleTable 即可按几何直接操作；只有混入
    // EdgeTopoRef 时才要求命名上下文。
    const rawList = isShape(edges) ? [edges] : (edges as unknown[])
    const items: ChamferEdgeItem[] = []
    for (const item of rawList) {
      if (isShape(item)) {
        items.push({ kind: 'handle', handle: validateExplicitEdgeShape(kernel, solid, item) })
      } else if (typeof item === 'string') {
        if (item.trim() === '') throw faijsError('E_CHAMFER_BAD_EDGE_REF', 'an edge selector string must not be empty', { hint: '边选择器字符串不能为空。' })
        const hs = resolveEdgeSelection(input, item) as BrepHandle[]
        if (!hs || hs.length === 0) throw new SelectionEmptyError('chamfer')
        for (const h of hs) items.push({ kind: 'handle', handle: h })
      } else if (isSelection(item)) {
        if (item.kind !== 'edge') throw faijsError('E_CHAMFER_BAD_EDGE_REF', `chamfer requires an edge Selection (got ${item.kind})`, { hint: 'chamfer 需要边选择结果（通过 cad.edges(shape) 或选择器产生）。' })
        const hs = selectionHandles(item) as BrepHandle[]
        if (!hs || hs.length === 0) throw new SelectionEmptyError('chamfer')
        for (const h of hs) items.push({ kind: 'handle', handle: h })
      } else {
        items.push({ kind: 'ref', ref: item as EdgeTopoRef })
      }
    }
    const dedup: ChamferEdgeItem[] = []
    const seen: BrepHandle[] = []
    for (const it of items) {
      if (it.kind === 'handle') {
        if (seen.some((h) => kernel.isSame(h, it.handle))) continue
        seen.push(it.handle)
      }
      dedup.push(it)
    }
    if (dedup.length === 0) throw new SelectionEmptyError('chamfer')
    if (dedup.some((it) => it.kind === 'ref') && !ctx) {
      throw new TopoRefError('E_TOPO_NO_ROLE_TABLE', 'edge', 'chamfer input has no edge naming context')
    }
    shapeItems = dedup
    if (type !== 'twoDistances') {
      explicitHandles = []
      for (const it of dedup) {
        const h = it.kind === 'handle' ? it.handle : resolveEdge(ctx!, it.ref).handle
        if (!explicitHandles.some((x) => kernel.isSame(x, h))) explicitHandles.push(h)
      }
    }
  }

  // 选择器/Selection 直接消费几何句柄（无需 roleTable）；显式 EdgeTopoRef 走命名解析。
  let directHandles: BrepHandle[] | undefined
  if (!hasShape && directMode) {
    directHandles = []
    const list = [edges]
    for (const item of list) {
      const hs: BrepHandle[] = typeof item === 'string'
        ? (resolveEdgeSelection(input, item) as BrepHandle[])
        : (selectionHandles(item) as BrepHandle[])
      if (!hs || hs.length === 0) throw new SelectionEmptyError('chamfer')
      for (const h of hs) {
        if (!directHandles.some((x) => kernel.isSame(x, h))) directHandles!.push(h)
      }
    }
    if (directHandles.length === 0) throw new SelectionEmptyError('chamfer')
  }

  const edgeRefs = hasShape || directMode || newHandles ? [] : expandEdgeSelectorRefs(input, (edges ?? []) as EdgeTopoRef[] | string)

  // 输入 roleTable + outStmt（与 boolean.ts / fillet.ts 同构）。Phase 1.6：origin=StmtId。
  const inputTable = inputRoleTable(input) as ReadonlyMap<unknown, unknown> | undefined
  const outStmt = String(getCurrentStmt()?.id ?? '')

  // 静态定轨：当前引擎是否原生实现 chamferWithHistory 面演化核函数（引擎事实，非运行时
  // 探测）。occt 有 → equal 走 chamferWithRoleTable 历史路径；brepkit 没有
  // （裸 kernel.chamfer 是真实现，但无 *WithHistory）→ L1 裸调用，
  // 不伪造面演化/roleTable（与 intersect 降级同构）。
  const useHistory = hasNativeHistory('chamferWithHistory')

  let resultSolid: BrepHandle
  let faceEvolution: Map<number, number[]> | undefined
  let roleTable: ReadonlyMap<unknown, unknown> | undefined
  let nativeEvo: BrepEvolutionData | undefined

  switch (type) {
    case 'equal': {
      const edgeHandles = newHandles ?? explicitHandles ?? directHandles ?? edgeRefs.map((e) => resolveEdge(ctx!, e).handle)
      if (useHistory) {
        // occt 历史路径（P5：chamferWithHistory + roleTable 传播，§3.2 末段）
        const r = chamferWithRoleTable(
          kernel,
          solid,
          edgeHandles,
          params.width as number,
          inputTable ?? new Map(),
          outStmt,
        )
        resultSolid = r.result
        faceEvolution = r.faceEvolution
        roleTable = r.roleTable
        nativeEvo = r.evolution
      } else {
        // 无原生历史的引擎走裸 kernel.chamfer。两个引擎的语义**并不相同**：
        // · brepkit：逐边倒角，几何正确，只是缺面演化/roleTable；
        // · smlib：**不逐边** —— 适配器忽略 edges、只做整件全部边（见
        //   smlib-kernel/smlibKernel.ts 的 chamfer 注释与
        //   docs/plans/2026-11-24-smlib-per-edge-chamfer-tree.md）。
        // 2026-12-04 用户裁定：不动 smlib 源码去补逐边，**明确报错**——静默给出
        // 「全边倒角」比报错更贵（几何错、下游选择器对着错的几何找身份）。
        // 唯一例外：请求的边集恰好就是该实体的全部边，此时全边语义与意图一致。
        assertPerEdgeChamferSupported(kernel, solid, edgeHandles)
        resultSolid = kernel.chamfer(solid, edgeHandles, params.width as number)
        // S4b：无原生演化 → 用几何差集对表（幸存者继承 role、新面挂 gen:chamfer:N）。
        // 此前这里 roleTable=undefined，下游只能靠血缘回走猜，smlib 上等于丢身份。
        faceEvolution = undefined
        roleTable = reconcileRoleTableByGeom(kernel, solid, resultSolid, inputTable ?? new Map(), outStmt, 'gen:chamfer')
      }
      break
    }
    case 'distanceAngle': {
      assertDistAngleChamferSupported('distanceAngle')
      const edgeHandles = newHandles ?? explicitHandles ?? directHandles ?? edgeRefs.map((e) => resolveEdge(ctx!, e).handle)
      resultSolid = kernel.chamferDistAngle(solid, edgeHandles, params.width as number, params.angle as number)
      if (useHistory) {
        // occt：chamferDistAngle 无 WithHistory 版本——用恒等面演化 + 原表（既有行为）。
        faceEvolution = identityEvolution(kernel, resultSolid)
        roleTable = inputTable
      } else {
        // brepkit：无原生历史 → 几何差集对表（S4b），不伪造面演化。
        faceEvolution = undefined
        roleTable = reconcileRoleTableByGeom(kernel, solid, resultSolid, inputTable ?? new Map(), outStmt, 'gen:chamfer')
      }
      break
    }
    case 'twoDistances': {
      assertDistAngleChamferSupported('twoDistances')
      const items: ChamferEdgeItem[] = newHandles
        ? newHandles.map((h) => ({ kind: 'handle' as const, handle: h }))
        : shapeItems
        ? shapeItems
        : directHandles
          ? directHandles.map((h) => ({ kind: 'handle' as const, handle: h }))
          : edgeRefs.map((r) => ({ kind: 'ref' as const, ref: r }))
      resultSolid = chamferTwoDistances(kernel, items, ctx, solid, params.width1 as number, params.width2 as number)
      if (useHistory) {
        faceEvolution = identityEvolution(kernel, resultSolid)
        roleTable = inputTable
      } else {
        faceEvolution = undefined
        roleTable = reconcileRoleTableByGeom(kernel, solid, resultSolid, inputTable ?? new Map(), outStmt, 'gen:chamfer')
      }
      break
    }
    default:
      throw new FaijsError("E_CHAMFER_BAD_TYPE", 'E_CHAMFER_BAD_TYPE', { hint: 'chamfer.type 只能是 equal、twoDistances 或 distanceAngle。' })
  }

  // P4（2026-12-05）：记录「请求了几条边 → 体积/面数实际变了多少」，引擎收尾判零效果。
  // 只在 BREP 路径记：smlib 的非逐边 chamfer 已在 assertPerEdgeChamferSupported 抛错，
  // 走不到这里（不会留下「做了但没变」的假条目）。
  const requestedEdgeCount = explicitHandles?.length ?? (shapeItems ? shapeItems.length : (directHandles?.length ?? edgeRefs.length))
  const effect = measureOpEffect(kernel, solid, resultSolid)
  if (effect && requestedEdgeCount > 0) {
    recordOpEffect({
      stmtId: outStmt,
      callee: 'chamfer',
      requestedEdges: requestedEdgeCount,
      volumeDelta: effect.volumeDelta,
      faceDelta: effect.faceDelta,
    })
  }

  const out = fromBrep(
    solidToShape(kernel, resultSolid),
    faceEvolution ? { solid: resultSolid, faceEvolution, roleTable } : { solid: resultSolid, roleTable },
  )
  const sourceJournal = journalOfShape(input)
  if (sourceJournal !== undefined && sourceJournal.noTracking !== true && nativeEvo !== undefined) {
    const origin = resolveOpOrigin(undefined, params.originKey)
    const generatedSet = new Set(generatedFaceOrdinals(kernel, solid, resultSolid, faceEvolution ?? new Map()))
    const generatedRoles = filletFaceRolesFromHistory({
      kernel,
      inputSolid: solid,
      inputJournal: sourceJournal,
      evo: nativeEvo,
      outOrigin: origin,
      generatedFaceOrdinals: generatedSet,
    })
    const history = decodeDirectEditHistory({
      kernel,
      inputSolids: [solid],
      outputSolid: resultSolid,
      evo: nativeEvo,
    })
    if (history === undefined) {
      attachNoTracking(out)
      return out
    }
    const provisional = propagateTrackedJournal({
      kernel,
      inputs: [input],
      outputShape: out,
      history,
      ...(origin ? { origin } : {}),
      ...(generatedRoles.length > 0 ? { generatedRoles } : {}),
      explicitOriginKey: params.originKey,
      lastOp: { op: 'chamfer' },
    })
    let journal = provisional
    if (provisional !== undefined && generatedRoles.length > 0) {
      const rimRoles = computeFilletRimRoles(kernel, solid, resultSolid, provisional, generatedRoles, origin)
      if (rimRoles.length > 0) {
        journal = propagateTrackedJournal({
          kernel,
          inputs: [input],
          outputShape: out,
          history,
          ...(origin ? { origin } : {}),
          generatedRoles: [...generatedRoles, ...rimRoles],
          explicitOriginKey: params.originKey,
          lastOp: { op: 'chamfer' },
        }) ?? provisional
      }
    }
    if (journal) attachJournal(out, journal)
    else attachNoTracking(out)
  } else {
    attachNoTracking(out)
  }
  return out
}

/**
 * 网格实体路径：对近似拓扑里识别出的边倒角（方案 2026-10-01 §3.5 三明治）。
 *
 * 支持的形态与 BREP 路径的差异：
 * - `equal` → L1 裸 `kernel.chamfer`；`distanceAngle` → `kernel.chamferDistAngle`；
 * - `twoDistances` **不支持**：它要把 `faces[0]/faces[1]` 两个 role 限定符解析到面，
 *   再由内核选中的参考面决定 width1/width2 各归哪一侧。近似拓扑没有 role 层，
 *   这两个限定符无从解析——如实拒绝，不猜一个参考面（猜错 = 倒角落在错误的一侧）。
 *
 * 与 fillet 同一条 GOTCHA：一次请求里的全部边交给内核会在共面边链上被整体拒绝，
 * 本实现如实失败，不自动拆成逐边重试。
 *
 * @param input - the mesh-solid input.
 * @param params - the validated chamfer parameters.
 * @returns the chamfered mesh solid as a new mesh part.
 */
/**
 * 多零件 load 的 compound 成员是匿名 Shape：其面 role（`imported:<memberIdx>:<i>`）
 * 记录在父 compound 变量名（part 键）的合并表里，成员自身没有 part 名。解包后
 * 若直接把匿名 target 喂给 chamferBrep，`buildEdgeResolutionContext` 经
 * `nameOf(target)` 查 part 键表会得到 undefined → E_TOPO_NOT_FOUND。
 *
 * 这里让 target 继承父 part 名（仅当 target 尚未命名时），使其 part 键表命中父
 * compound 的合并表——合并表包含该成员全部面的 role→hash，几何上正确。单零件
 * 路径 input===target 且 target 已被执行器命名，`!nameOf(target)` 守卫使其空转。
 */
function adoptParentPartName(input: Shape, target: Shape): void {
  if (target === input) return
  const parentName = nameOf(input)
  if (parentName && !nameOf(target)) setName(target, parentName)
}

/**
 * 在几何体上倒角（等距 / 双距 / 距角）。
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name chamfer
 * @note BREP 输入走完整三形态；**网格实体**输入只支持 `equal` / `distanceAngle`
 *       （`twoDistances` 需要 role 可解析的邻面，近似拓扑没有 role）。
 *       `width1` 沿 faces[0] 侧、`width2` 沿 faces[1] 侧（BREP 路径）。
 * @returns Shape 倒角后的几何。
 * @param input - 目标几何。type:Shape required:true
 * @param params.edges - 参与倒角的边：CadQuery 边选择器字符串（如 "|Z"，AI 生成）、边持久引用 TopoKey（运行时结构化对象，或外部导出的 `{ kind:'edge', origin, role:string }`，旧 `{faces}` 形态已拒绝），或边 Shape（单个或 Shape[]，如 `cad.iterShapes` 取出的边，边必须属于目标实体）；可混合使用。type:TopoKey[]|Shape|Shape[]|string|string[] required:true
 * @param params.type - 倒角类型（equal | twoDistances | distanceAngle）。type:string required:true
 * @param params.width - type=equal: 倒角宽度（mm）。type:number 默认 1
 * @param params.width1 - type=twoDistances: width1 对应内核参考面（由 `refFaceIndex` 按 0 起面枚举确定的相邻面）一侧的距离（mm）；TopoKey 路径对应其相邻面顺序的第 1 面侧，显式 Shape 路径对应内核默认参考面侧。type:number
 * @param params.width2 - type=twoDistances: width2 对应另一相邻面一侧的距离（mm）；TopoKey 路径对应其相邻面顺序的第 2 面侧。type:number
 * @param params.angle - type=distanceAngle: 与参考面夹角（弧度，(0,π/2)）。type:number
 * @example
 * const e = cad.topo('edge', part0, { type: 'named', name: 'rim' })
 * const p = part0.chamfer({ edges: [e], type:'equal', width:1 })
 * // AI 生成可写 CadQuery 边选择器字符串
 * const p2 = part0.chamfer({ edges: "|Z", type:'equal', width:1 })
 * // 直接传属于目标实体的边 Shape（例如 cad.iterShapes(part0) 中取出的边，或宿主拾取的边 Shape）
 * const allSubs = cad.iterShapes(part0)
 * const p3 = part0.chamfer({ edges: allSubs, type:'equal', width:1 })
 * const q = meshPart.chamfer({ edges: [3], type:'equal', width:1 })
 */
export const chamfer = defineOp({
  // 错误文案里的 op 名（`needsSolid` 取它，缺省会显示 `<anon>`）。
  name: 'chamfer',
  partial: true,
  // 中立 op（2026-09-26 B 批）：不声明 kernel——equal 路径按引擎事实静态分派
  // （occt→chamferWithHistory 历史路径；brepkit→裸 kernel.chamfer 无演化降级）。
  brep(input: Shape, params: Record<string, unknown>) {
    assertChamferParams(params)
    const target = resolveCompoundMember(input, params.partIndex, 'chamfer')
    // 多零件 load 的成员匿名：其面 role 记录在父 compound 的 part 键合并表里。
    // 解包后让 target 继承父 part 名，buildEdgeResolutionContext/inputRoleTable
    // 才能按 part 名查到表（单零件 input===target 且已命名，无副作用）。
    adoptParentPartName(input, target)
    const result = chamferBrep(target, params)
    return replaceCompoundMember(input, params.partIndex, result)
  },
  naming: { kind: 'kernel', newFaces: { via: 'byAdjacency' } } as Provenance,

  paramDims: { width: 'length', width1: 'length', width2: 'length', angle: 'angle' },
  // 倒角在"边"上，面/线框没有这个语义：非实体入参在实现前报 E_OP_NEEDS_SOLID。
  needsSolid: true,
})
