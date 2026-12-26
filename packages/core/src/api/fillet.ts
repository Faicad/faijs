/**
 * api fillet — fillet 圆角库函数（BREP-only）
 *
 * 平台分层（narrowing plan Phase 5，D11）：**中立 op**——`filletWithHistory` 是
 * L1 核心面（brepkit 亦实现），实现全程走 L1（getBrepApi，D12），不声明 engines。
 * 实现体内不分支：两引擎都走 `filletWithRoleTable` 历史轨（见 `filletBrep`）。
 *
 * 与 chamfer 的差异：fillet 用 filletWithHistory 走面演化 + roleTable 传播
 * （chamfer 在 P5 同步改造）。M1 只支持等半径；M2 计划支持变半径与几何限定符。
 *
 * M1：
 * - 等半径（number）：kernel.filletWithHistory(solid, edges, radius, hashes, bound)
 * - 走 filletWithRoleTable 传播 roleTable
 * - BREP-only：非 BREP 输入被拒绝（cad 只有 BREP 链）
 *
 * M2（未实施）：
 * - 变半径 [r1, r2]：filletVariable + 单边 + 不产 roleTable（降级）
 * - 几何限定符字符串选边（§4）
 */

import type { Shape } from '../shape/types'
import { solidToShape } from '../brep/brep-ops'
import { filletWithRoleTable } from '../brep/face-evolution'
import { getBrepApi } from '../brep/handle-bridge'
import { getCurrentStmt, nameOf, setName } from '../runtime-state'
import { fromBrep, brepOf, inputRoleTable, isShape, resolveCompoundMember, replaceCompoundMember } from '../shape'
import { defineOp } from '../sdk'
import type { BrepHandle } from '../brep/engine/types'
import type { EdgeTopoRef, ResolutionContext } from '../topology/naming'
import { resolveTopoRef, TopoRefError } from '../topology/naming'
import type { Provenance } from '../topology/naming/lineage'
import { buildEdgeResolutionContext } from './topo-resolve'
import { resolveEdgeSelection } from './cadquery-selectors/edge'
import { isSelection, selectionHandles, SelectionEmptyError } from './selection'
import { measureOpEffect, recordOpEffect } from './internal/op-effect'
import { faijsError } from './faijs-error'

// ── 参数自校验（api 层被直接 import 时的防御层）──

/** 边选择器校验选项。 */
export interface EdgeSelectorCheckOptions {
  /**
   * 允许 1 起序号作为边选择器（**仅网格链**；见 `resolveMeshEdges`）。
   *
   * 精度链不开这个口子：BREP 的边身份是 role 线路（两个相邻面的 `(origin, role)`），
   * 序号只是内核枚举序，跨特征会漂移——让精度链接受序号等于把"可重放的引用"降级成
   * "这次跑出来的下标"。近似链相反：没有 role 层，序号是唯一无歧义的指认方式。
   */
  readonly allowOrdinals?: boolean
}

/**
 * Validate fillet parameters: `edges` must be a non-empty array of EdgeTopoRef
 * (each with kind key "edge" and a two-entry faces pair) or of selector strings
 * (`"|Z"` etc., precision chain) — or of 1-based ordinals when
 * `opts.allowOrdinals` (the mesh chain); a top-level selector string is also
 * accepted. `radius` must be a positive number (M1: uniform radius only).
 * @param params the raw fillet operation parameters.
 * @param opts the selector-form options (mesh chain allows ordinals).
 */
export function assertFilletParams(
  params: Record<string, unknown>,
  opts?: EdgeSelectorCheckOptions,
): void {
  const edges = params.edges
  if (edges === 'all') {
    // explicit sentinel: fillet every non-seam edge
  } else {
    const singleForm = typeof edges === 'string' || isSelection(edges) || isShape(edges)
    const list = singleForm ? [edges] : (edges as unknown[])
    if (!singleForm && (!Array.isArray(edges) || list.length === 0)) {
      throw faijsError('E_FILLET_NO_EDGES', 'fillet requires at least one edge — pass edges: \'all\' for every edge, or a selector array / Edge Shape / ">Z or <Z" combination', { hint: 'fillet 至少选择一条边：传 edges:"all"、选择器数组、Edge Shape 或 cad.edges(shape)。' })
    }
    for (const e of list) {
    if (isSelection(e)) {
      if (e.kind !== 'edge') {
        throw faijsError('E_FILLET_BAD_EDGE_REF', `fillet requires an edge Selection (got ${e.kind})`, { hint: 'fillet 的边选择器必须来自 cad.edges(shape) 得到的 EdgeRef、选择器字符串或 "all"；检查边 ordinal 是否从 1 开始。' })
      }
      continue
    }
    if (isShape(e)) {
      // Shape entries are type/ownership-checked against the target solid once the
      // BREP kernel is available (resolveFilletEdges).
      continue
    }
    if (opts?.allowOrdinals && typeof e === 'number') {
      if (!Number.isInteger(e) || e < 1) {
        throw faijsError('E_FILLET_BAD_EDGE_REF', 'an edge ordinal must be a positive integer (1-based)', { hint: 'fillet 的边选择器必须来自 cad.edges(shape) 得到的 EdgeRef、选择器字符串或 "all"；检查边 ordinal 是否从 1 开始。' })
      }
      continue
    }
    if (typeof e === 'string') {
      if (e.trim() === '') {
        throw faijsError('E_FILLET_BAD_EDGE_REF', 'an edge selector string must not be empty', { hint: 'fillet 的边选择器必须来自 cad.edges(shape) 得到的 EdgeRef、选择器字符串或 "all"；检查边 ordinal 是否从 1 开始。' })
      }
      continue
    }
    if (!e || typeof e !== 'object' || (e as { kind?: unknown }).kind !== 'edge') {
      throw faijsError('E_FILLET_BAD_EDGE_REF', 'every edge entry must be an EdgeTopoRef with kind:"edge" or an Edge Shape', { hint: 'fillet 的边选择器必须来自 cad.edges(shape) 得到的 EdgeRef、选择器字符串、Edge Shape 或 "all"；检查边 ordinal 是否从 1 开始。' })
    }
    const faces = (e as { faces?: unknown }).faces
    if (!Array.isArray(faces) || faces.length !== 2) {
      throw faijsError('E_FILLET_BAD_EDGE_REF', 'EdgeTopoRef.faces must be a two-entry RoleQualifier pair', { hint: 'fillet 的边选择器必须来自 cad.edges(shape) 得到的 EdgeRef、选择器字符串或 "all"；检查边 ordinal 是否从 1 开始。' })
    }
  }
  }
  const radius = params.radius
  if (typeof radius !== 'number' || !Number.isFinite(radius) || radius <= 0) {
    throw faijsError('E_FILLET_BAD_RADIUS', 'fillet.radius must be a positive number', { hint: 'fillet.radius 必须是正有限数，且不能超过相邻面可行尺寸。' })
  }
}

/** 解析一条 EdgeTopoRef → handle；失败抛命名层 TopoRefError。 */
function resolveEdge(ctx: ResolutionContext, ref: EdgeTopoRef): BrepHandle {
  const r = resolveTopoRef(ref, ctx)
  if (r.handle === undefined) {
    throw new TopoRefError('E_TOPO_NOT_FOUND', 'edge', `fillet: edge resolved without handle (${ref.faces[0].role}/${ref.faces[1].role})`)
  }
  return r.handle as BrepHandle
}

/**
 * Resolve fillet edge inputs to live handles.
 *
 * Selector strings and Selections consume geometry handles directly (no roleTable
 * needed, so loft/revolve outputs work); explicit EdgeTopoRefs keep the strict
 * persistent-lineage path. Seam/degenerate edges with <2 adjacent faces are
 * skipped for selector inputs, matching the legacy selector->TopoRef bridge.
 */
function resolveFilletEdges(
  input: Shape,
  edges: unknown,
  ctx: ResolutionContext | undefined,
  kernel: ReturnType<typeof getBrepApi>,
): BrepHandle[] {
  if (edges === undefined) {
    throw faijsError('E_FILLET_NO_EDGES', 'fillet requires at least one edge — pass edges: \'all\' for every edge, or a selector array / ">Z or <Z" combination', { hint: 'fillet 至少选择一条边：传 edges:"all"、选择器数组或 cad.edges(shape)。' })
  }
  if (edges === 'all') {
    const hs = resolveEdgeSelection(input, undefined) as BrepHandle[]
    const ctxInfo = edgeSelectionContext(input, kernel, ctx)
    const kept = hs.filter((h) => !isSeamEdge(h, ctx, kernel))
    if (kept.length === 0) {
      throw new SelectionEmptyError(`fillet edges:'all' matched 0 of ${ctxInfo.edgeCount} edges (${ctxInfo.skippedSeams} seam/degenerate edge(s) skipped; examples: >Z, <Z, |Z)`)
    }
    return dedupeHandles(kept, kernel)
  }
  const singleForm = typeof edges === 'string' || isSelection(edges) || isShape(edges)
  const list = singleForm ? [edges] : (edges as unknown[])
  const targetHandle = brepOf(input) as BrepHandle | undefined
  let skippedSeams = 0
  const isSeam = (h: BrepHandle): boolean => {
    const seam = isSeamEdge(h, ctx, kernel)
    if (seam) skippedSeams++
    return seam
  }
  const push = (h: BrepHandle) => {
    if (!out.some((o) => kernel.isSame(o, h))) out.push(h)
  }
  const out: BrepHandle[] = []
  for (const item of list) {
    if (isShape(item)) {
      const eh = brepOf(item) as BrepHandle | undefined
      if (eh === undefined) {
        throw faijsError('E_FILLET_BAD_EDGE_REF', 'fillet edge Shape has no BREP handle', { hint: 'fillet 的边必须是带 BREP 句柄的 Edge 形状。' })
      }
      const t = String(kernel.shapeType(eh)).toLowerCase()
      if (t !== 'edge') {
        throw faijsError('E_FILLET_BAD_EDGE_REF', `fillet edge entries must be Edge Shapes (got ${t || 'unknown'})`, { hint: 'fillet 的边条目必须是 Edge 形状（不能是数组、编号或普通对象）。' })
      }
      if (targetHandle === undefined) {
        throw faijsError('E_FILLET_NO_BREP', 'fillet input is not BREP', { hint: 'fillet 输入必须是 BREP 实体（cad 建模产物）。' })
      }
      const subEdges = kernel.getSubShapes(targetHandle, 'edge') as BrepHandle[]
      const owned = subEdges.some((se) => kernel.isSame(se, eh))
      if (!owned) {
        throw faijsError('E_FILLET_EDGE_NOT_ON_SOLID', 'fillet edge Shape does not belong to the target solid', { hint: '选中的圆角边不属于目标实体：使用同一实体导出的边/选择器。' })
      }
      push(eh)
    } else if (typeof item === 'string') {
      const hs = resolveEdgeSelection(input, item) as BrepHandle[]
      if (hs.length === 0) {
        const ctxInfo = edgeSelectionContext(input, kernel, ctx)
        throw new SelectionEmptyError(
          `fillet selector "${item}" matched 0 of ${ctxInfo.edgeCount} edges; ` +
          `available selector examples: >Z, <Z, |Z; ${skippedSeams + ctxInfo.skippedSeams} seam/degenerate edge(s) filtered`,
        )
      }
      for (const h of hs) if (!isSeam(h)) push(h)
    } else if (isSelection(item)) {
      if (item.kind !== 'edge') {
        throw faijsError('E_FILLET_BAD_EDGE_REF', `fillet requires an edge Selection (got ${item.kind})`, { hint: 'fillet 的边选择器必须来自 cad.edges(shape) 得到的 EdgeRef、选择器字符串或 "all"；检查边 ordinal 是否从 1 开始。' })
      }
      if (item.count === 0) throw new SelectionEmptyError('fillet')
      for (const h of selectionHandles(item)) if (!isSeam(h)) push(h)
    } else {
      if (!ctx) throw new TopoRefError('E_TOPO_NO_ROLE_TABLE', 'edge', 'fillet: input has no role table for persistent EdgeTopoRef; use a selector or Selection')
      push(resolveEdge(ctx, item as EdgeTopoRef))
    }
  }
  if (out.length === 0) {
    const ctxInfo = edgeSelectionContext(input, kernel, ctx)
    throw new SelectionEmptyError(
      `fillet matched 0 of ${ctxInfo.edgeCount} edges (${skippedSeams + ctxInfo.skippedSeams} seam/degenerate edge(s) filtered; examples: >Z, <Z, |Z)`,
    )
  }
  return out
}

function dedupeHandles(handles: BrepHandle[], kernel: ReturnType<typeof getBrepApi>): BrepHandle[] {
  const out: BrepHandle[] = []
  for (const h of handles) if (!out.some((o) => kernel.isSame(o, h))) out.push(h)
  return out
}

function edgeSelectionContext(
  input: Shape,
  kernel: ReturnType<typeof getBrepApi>,
  ctx: ResolutionContext | undefined,
): { edgeCount: number; skippedSeams: number } {
  let edgeCount = 0
  try {
    const h = brepOf(input) as BrepHandle | undefined
    if (h !== undefined) {
      const es = kernel.getSubShapes(h, 'edge') as BrepHandle[]
      edgeCount = es.length
      for (const e of es) { try { kernel.release(e) } catch { /* ignore */ } }
    }
  } catch { /* ignore */ }
  let skippedSeams = 0
  if (ctx?.edges) {
    for (const e of ctx.edges) {
      if ((ctx.edgeFaceAdjacency?.[e.ordinal - 1]?.length ?? 0) < 2) skippedSeams++
    }
  }
  return { edgeCount, skippedSeams }
}

function isSeamEdge(
  h: BrepHandle,
  ctx: ResolutionContext | undefined,
  kernel: ReturnType<typeof getBrepApi>,
): boolean {
  const ord = ctx?.edges?.find((e) => e.handle !== undefined && kernel.isSame(e.handle, h))?.ordinal
  if (ord === undefined) return false
  return (ctx?.edgeFaceAdjacency?.[ord - 1]?.length ?? 0) < 2
}

/**
 * 把内核 OcctError 回译成 E_FILLET_RADIUS_TOO_LARGE。
 *
 * OCCT 在半径超过邻面尺寸、三面交汇处、凹边处都可能失败。
 * 绝不可静默返回未圆角的原形状（§9 风险）。
 */
function translateOcctError(err: unknown): Error {
  const msg = err instanceof Error ? err.message : String(err)
  if (msg.includes('E_FILLET') || msg.includes('E_TOPO')) return err as Error
  return new Error(`E_FILLET_RADIUS_TOO_LARGE: OCCT fillet failed — ${msg}`)
}

/** BREP-only 主入口（M1 等半径 flow）。 */
function filletBrep(input: Shape, params: Record<string, unknown>): Shape {
  // L1 面（D12）：filletWithHistory 是 L1，全链路中立。
  const kernel = getBrepApi()
  const solid = brepOf(input) as BrepHandle | undefined
  if (solid === undefined) throw faijsError('E_FILLET_NO_BREP', 'fillet input is not BREP', { hint: 'fillet 输入必须是 BREP 实体，不能是纯网格 shape。' })

  const edges = params.edges as unknown
  const radius = params.radius as number
  const ctx = buildEdgeResolutionContext(kernel, input as object)

  // 选择器/Selection 直接消费几何句柄；仅显式 EdgeTopoRef 走持久命名解析。
  const edgeHandles = resolveFilletEdges(input, edges, ctx, kernel)

  // 输入 roleTable + outStmt（与 boolean.ts 同构）。Phase 1.6：origin=本次语句 StmtId。
  const inputTable = inputRoleTable(input) as ReadonlyMap<unknown, unknown> | undefined
  const outStmt = String(getCurrentStmt()?.id ?? '')

  let resultSolid: BrepHandle
  let faceEvolution: Map<number, number[]> | undefined
  let roleTable: ReadonlyMap<unknown, unknown> | undefined

  try {
    const r = filletWithRoleTable(
      kernel,
      solid,
      edgeHandles,
      radius,
      inputTable ?? new Map(),
      outStmt,
    )
    resultSolid = r.result
    faceEvolution = r.faceEvolution
    roleTable = r.roleTable
  } catch (err) {
    const e = translateOcctError(err)
    let faces = 0
    try { faces = kernel.getSubShapes(solid, 'face').length } catch { /* ignore */ }
    ;(e as Error & { details?: unknown }).details = {
      stage: 'kernel-fillet',
      selectedEdges: edgeHandles.length,
      inputFaces: faces,
      hasRoleTable: (inputTable?.size ?? 0) > 0,
      radius,
      hint: '检查轮廓是否闭合（cad.checkProfile）、半径是否过大，或改用具名 TopoRef 选择',
    }
    throw e
  }

  // 如实报告内核缺陷（2026-10-16 主线 bug「圆角预览模型消失」）：brepkit
  // FilletBuilder 对部分边输出**退化几何**（显示 deflection 下 bbox 压扁成线/单点、
  // 顶点骤减）——execute 若放行，结果 mesh 不可见 =「物体消失」且 UI 无报错。
  // 这里用与显示三角化同口径的 meshShape 度量（线性 deflection 0.1），退化即抛错，
  // 绝不静默放行；失败时场景保持操作前状态（物体不消失）。
  assertNonDegenerateFilletMesh(kernel, resultSolid, radius, edgeHandles.length)

  // P4（2026-12-05）：记录生效量（请求边数 / 体积差 / 面数差），引擎收尾判零效果。
  const effect = measureOpEffect(kernel, solid, resultSolid)
  if (effect && edgeHandles.length > 0) {
    recordOpEffect({
      stmtId: outStmt,
      callee: 'fillet',
      requestedEdges: edgeHandles.length,
      volumeDelta: effect.volumeDelta,
      faceDelta: effect.faceDelta,
    })
  }

  return fromBrep(
    solidToShape(kernel, resultSolid),
    { solid: resultSolid, faceEvolution, roleTable },
  )
}

/**
 * 检查 fillet 结果是否退化（mesh 层面，与显示三角化同口径）。
 *
 * 内核失败（E_FILLET_RADIUS_TOO_LARGE 等）走 translateOcctError 已如实报错；
 * 但「execute 成功 + 退化几何」此前是静默的——mesh bbox 压扁成线/单点时渲染
 * 不可见，UI 无任何提示。本检查把它变成显式错误：报错好于掩盖（项目红线）。
 *
 * 阈值：顶点数 < 4（连一个完整三角形都构不成），或 bbox 任一维跨度 ≤ 1e-6
 * （压扁成线/单点）。OCCT 内核同场景 12 边全健康（fillet-per-edge-occt.test.ts），
 * 本检查不会误伤健康结果。
 */
function assertNonDegenerateFilletMesh(
  kernel: ReturnType<typeof getBrepApi>,
  solid: BrepHandle,
  radius: number,
  edgeCount: number,
): void {
  const mesh = kernel.meshShape(solid)
  const pos = mesh.positions
  if (pos.length < 12) {
    throw faijsError('E_FILLET_DEGENERATE_MESH', `brepkit FilletBuilder produced degenerate geometry for fillet(r=${radius}, edges=${edgeCount}): vertices=${pos.length / 3} (< 4). Refusing to render a vanished solid.`, { hint: '圆角半径相对几何过大导致退化：减小 fillet 半径后重试。' })
  }
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i]!, y = pos[i + 1]!, z = pos[i + 2]!
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  const sx = maxX - minX
  const sy = maxY - minY
  const sz = maxZ - minZ
  if (!(sx > 1e-6 && sy > 1e-6 && sz > 1e-6)) {
    throw faijsError('E_FILLET_DEGENERATE_MESH', `brepkit FilletBuilder produced degenerate geometry for fillet(r=${radius}, edges=${edgeCount}): bbox=${sx.toFixed(4)}×${sy.toFixed(4)}×${sz.toFixed(4)} (flattened). Refusing to render a vanished solid.`, { hint: '圆角半径相对几何过大导致退化：减小 fillet 半径后重试。' })
  }
}

/**
 * 网格实体路径：对近似拓扑里识别出的边倒圆角（方案 2026-10-01 §3.5 三明治）。
 *
 * 与 BREP 路径的三处实质差异，都是"网格零件没有精度链、没有 role 层"的直接后果：
 * - 边**按几何或序号**解析：`EdgeTopoRef` 走长度/中点匹配；**1 起序号**直接取自近似
 *   拓扑的 `edges` 数组下标 + 1（等长边靠几何分不开，序号是唯一无歧义的指认方式）；
 * - 内核调用走 L1 裸 `kernel.fillet`（`filletWithHistory` 是精度链的面演化能力，
 *   近似拓扑没有 hash 演化可言，故**不产生** faceEvolution / roleTable，如实缺席
 *   而不是造一张恒等映射）；
 * - 产物句柄写回后由 `meshSolidProduct` 重新三角化并重建近似拓扑。
 *
 * GOTCHA（2026-10-01 实测，见 `brepkit-kernel/mesh-solid-topology.test.ts`）：
 * 一次请求里的**全部**边交给内核，会在共面边链（如圆柱端盖的 64 条边）上被整体
 * 拒绝——不是单条边不可倒，而是"一次性磨圆会自交"。故本实现**如实失败**，不自动
 * 拆成逐边重试（运行时换策略会掩盖几何事实）。要给共面边链倒角，请分多次调用，
 * 每次一组几何上互不相邻的边。
 *
 * @param input - the mesh-solid input.
 * @param params - the validated fillet parameters.
 * @returns the filleted mesh solid as a new mesh part.
 */
/**
 * 多零件 compound 成员是匿名 Shape：其面 role 记录在父 compound 的 part 键合并表里。
 * 解包后让 target 继承父 part 名，buildEdgeResolutionContext/inputRoleTable 才能按
 * part 名查到表（与 chamfer 同构）。单零件路径 input===target 已命名，守卫使其空转。
 */
function adoptParentPartName(input: Shape, target: Shape): void {
  if (target === input) return
  const parentName = nameOf(input)
  if (parentName && !nameOf(target)) setName(target, parentName)
}

/**
 * 在几何体上做圆角（等半径）。
 *
 * 两条路径都以 `meshEngines: ['brepkit']` 之外的事实为界：BREP 输入走
 * `filletWithHistory`（带面演化与 roleTable 传播）；**网格实体**输入走网格后端
 * （近似拓扑无 role，边按几何或序号解析，无面演化）。非 BREP 的**裸网格**输入仍抛
 * `E_MESH_SOLID_UNSUPPORTED`——裸网格没有近似拓扑，没有边可选。
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name fillet
 * @note `radius` 为正数（mm）。BREP 路径圆角后 roleTable 经 filletWithHistory 传播，
 *       后续特征仍可按 role 选面/选边；网格实体路径没有 role 层，边只能按几何或
 *       序号（近似拓扑 `edges` 数组下标 + 1）指认。
 * @returns Shape 圆角后的几何。
 * @param input - 目标几何。type:Shape required:true
 * @param params.edges - 参与圆角的边：显式哨兵 `'all'`（全部非 seam 边）；或 CadQuery 边选择器字符串（如 `"|Z"`、`">Z or <Z"`）及其字符串数组（如 `['>Z', '<Z']`，按 kernel.isSame 去重）；或相邻两面的 role 线路（EdgeTopoRef[]，UI 拾取产物）；或边 `Shape`（单个或 `Shape[]`，如 `cad.iterShapes` 取出的边，边必须属于目标实体）；网格链上也可用 1 起序号。省略 `edges` 与空数组均报 `E_FILLET_NO_EDGES`（不默认全边）；零命中报 `E_SELECTOR_EMPTY` 并附边数与可用示例。type:EdgeTopoRef[]|Shape|Shape[]|string|string[] required:true
 * @param params.radius - 圆角半径（mm，>0）。type:number required:true
 * @example
 * const p = part0.fillet({ edges: [{ kind:'edge', faces:[{ origin:'box', role:'box:top' }, { origin:'box', role:'box:front' }], hint:{ kind:'edge' } }], radius:2 })
 * // AI 生成可写 CadQuery 边选择器字符串（"|Z" 切线平行 Z 的边），或用数组 / or 组合
 * const p2 = part0.fillet({ edges: "|Z", radius: 2 })
 * const p3 = part0.fillet({ edges: ['>Z', '<Z'], radius: 2 })
 * const p4 = part0.fillet({ edges: '>Z or <Z', radius: 2 })
 * const p5 = part0.fillet({ edges: 'all', radius: 2 })
 * // 直接传属于目标实体的边 Shape（例如 cad.iterShapes(part0) 中取出的边，或宿主拾取的边 Shape）
 * const allSubs = cad.iterShapes(part0)
 * const p6 = part0.fillet({ edges: allSubs, radius: 2 })
 * const q = meshPart.fillet({ edges: [3], radius: 1 })
 */
export const fillet = defineOp({
  // 错误文案里的 op 名（`needsSolid` / 通用 OpError 都取它，缺省会显示 `<anon>`）。
  name: 'fillet',
  brep(input: Shape, params: Record<string, unknown>) {
    assertFilletParams(params)
    const target = resolveCompoundMember(input, params.partIndex, 'fillet')
    adoptParentPartName(input, target)
    const result = filletBrep(target, params)
    return replaceCompoundMember(input, params.partIndex, result)
  },
  naming: { kind: 'kernel', newFaces: { via: 'byAdjacency' } } as Provenance,

  paramDims: { radius: 'length' },
  // 圆角在"边"上，面/线框没有这个语义：非实体入参在实现前报 E_OP_NEEDS_SOLID。
  needsSolid: true,
})
