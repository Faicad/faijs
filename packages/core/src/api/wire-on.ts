/**
 * api wire-on — `edgeOn` / `wireOn` / `faceOn`（曲面 UV 映射原语，平台 op）
 *
 * @platform occt — 本文件 import occt-kernel：直接调用原生曲线周期/闭合属性、
 * 样条插值、`makeFaceOnSurface` 与 `outerWire`，统一声明 `kernel: 'occt'`。
 *
 * P1 3D 组合近似（精度 spike 路线）：把输入边的曲线点 `(x, y)` 直接读作目标
 * 曲面的 UV 坐标（忽略 z、不做空间投影），经 `pointOnSurface` 求 3D 点后用
 * `interpolatePoints` 拟合到宿主面。周期/闭合判定使用原生曲线属性；U 周期曲面
 * 跨 seam 时按相邻 du 跳变做 ±2π unwrap。
 */

import type { Shape } from '../shape/types'
import type { BrepHandle, BrepVec3 } from '../brep/engine/types'
import { solidToShape } from '../brep/brep-ops'
import { getBrepApi } from '../brep/handle-bridge'
import { brepOf, fromBrep, fromBrepCurve, fromBrepFace } from '../shape'
import { defineOp } from '../sdk'
import { getOcctKernel } from '../occt-kernel/occtKernel'
import { sampleEdgeAsHostUV } from '../geometry2d/bridge/on-surface'
import { fixWireOnFaceBrep } from './brep-operations/healingFns'
import { FaijsError, faijsError } from './faijs-error'
import { reportRuntimeNotice } from '../runtime-state'

/** Options for edgeOn / wireOn / faceOn UV sampling. */
export interface EdgeOnOptions {
  /**
   * Maximum allowed **3D model-space deviation** (length, mm / current length
   * unit) between the sampled/interpolated edge and the exact mapped curve on
   * the host surface. Default `1e-6`. When exceeded, a
   * `W_WIREON_TOLERANCE_EXCEEDED` diagnostic is emitted (or
   * `E_WIREON_TOLERANCE_EXCEEDED` is thrown with `strictTolerance: true`).
   */
  tol?: number
  /** Number of parameter intervals sampled per edge. Default `20`. */
  samples?: number
  /** When `true`, exceeding `tol` throws `E_WIREON_TOLERANCE_EXCEEDED` instead of warning. Default `false`. */
  strictTolerance?: boolean
}

/** Structured precision report for one mapped edge (see `EdgeOnOptions.tol`). */
export interface EdgeOnPrecision {
  /** Edge index within the call (per wire for wireOn/faceOn). */
  edgeIndex: number
  /** Max deviation in host UV space (u, v units of the host surface). */
  maxUvDeviation: number
  /** Max deviation in 3D model space (length units). */
  max3dDeviation: number
  /** Number of sample intervals actually used (`samples`). */
  effectiveSamples: number
  /** The tolerance target the caller asked for. */
  targetTol: number
  /** True when `max3dDeviation > targetTol`. */
  toleranceExceeded: boolean
}

function handleOf(shape: Shape, op: string, which: string): BrepHandle {
  const h = brepOf(shape) as BrepHandle | undefined
  if (h === undefined) {
    throw new FaijsError(`E_${op.toUpperCase()}_NO_BREP`, `E_${op.toUpperCase()}_NO_BREP: ${op} requires a BREP handle for ${which} (mesh-only shape has none)`, { hint: '该 op 需要 BREP 句柄（which）：传 cad 建模生成的 BREP 形状。' })
  }
  return h
}

function requireSingleHostFace(host: Shape, op: string): BrepHandle {
  const h = handleOf(host, op, 'host face')
  const api = getBrepApi()
  if (String(api.shapeType(h)).toLowerCase() === 'face') return h
  const faces = api.getSubShapes(h, 'face')
  if (faces.length !== 1) {
    throw new FaijsError(`E_${op.toUpperCase()}_HOST_NOT_SINGLE_FACE`,
      `E_${op.toUpperCase()}_HOST_NOT_SINGLE_FACE: ${op} requires exactly one host face, got ${faces.length}`,
    { hint: '宿主必须是恰好一个面的形状（当前不是单面）：先选取单张面再调用。' })
  }
  return faces[0]!
}

function asList(input: Shape | Shape[], op: string, which: string): Shape[] {
  if (input === undefined || input === null) {
    throw new FaijsError(`E_${op.toUpperCase()}_MISSING_${which.toUpperCase()}`, `E_${op.toUpperCase()}_MISSING_${which.toUpperCase()}: ${op} requires ${which}`, { hint: '缺少必需参数 which：补上后再调用。' })
  }
  return Array.isArray(input) ? input : [input]
}

function resolveSamplesAndTol(opts?: EdgeOnOptions): { samples: number; tol: number; strictTolerance: boolean } {
  const samples = opts?.samples ?? 20
  const tol = opts?.tol ?? 1e-6
  const strictTolerance = opts?.strictTolerance === true
  if (!Number.isInteger(samples) || samples < 1) {
    throw faijsError('E_WIREON_BAD_SAMPLES', `samples must be a positive integer, got ${JSON.stringify(samples)}`, { hint: 'wireOn 的 samples 必须是正整数。' })
  }
  if (!Number.isFinite(tol) || !(tol > 0)) {
    throw faijsError('E_WIREON_BAD_TOL', `tol must be a positive finite number, got ${JSON.stringify(tol)}`, { hint: 'wireOn 的 tol 必须是正有限数。' })
  }
  if (opts?.strictTolerance !== undefined && typeof opts.strictTolerance !== 'boolean') {
    throw faijsError('E_WIREON_BAD_STRICT_TOLERANCE', `strictTolerance must be a boolean, got ${JSON.stringify(opts.strictTolerance)}`, { hint: 'strictTolerance 为可选布尔值。' })
  }
  return { samples, tol, strictTolerance }
}

/** U period of a known full-period analytic surface (2π); undefined otherwise. */
function hostUPeriod(api: ReturnType<typeof getBrepApi>, hostFace: BrepHandle): number | undefined {
  try {
    const t = String(api.surfaceType(hostFace)).toLowerCase()
    if (t === 'cylinder' || t === 'sphere' || t === 'cone' || t === 'torus') return 2 * Math.PI
  } catch {
    // fall through: unknown surface -> no unwrap
  }
  return undefined
}

function dist3(a: BrepVec3, b: BrepVec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

function dedupeAdjacent(points: readonly BrepVec3[]): BrepVec3[] {
  const out: BrepVec3[] = []
  for (const p of points) {
    if (out.length === 0 || dist3(out[out.length - 1]!, p) >= 1e-9) out.push(p)
  }
  return out
}

function buildEdgeOnFaceMeasured(
  hostFace: BrepHandle,
  edge: BrepHandle,
  opts: EdgeOnOptions | undefined,
  edgeIndex: number,
): { handle: BrepHandle; precision: EdgeOnPrecision } {
  const api = getBrepApi()
  const raw = getOcctKernel()
  const { samples, tol, strictTolerance } = resolveSamplesAndTol(opts)
  const closedProp = raw.curveIsClosed(edge as never)
  const periodicProp = raw.curveIsPeriodic(edge as never)
  const periodU = hostUPeriod(api, hostFace)
  const sampled = sampleEdgeAsHostUV(api, hostFace, edge, samples, periodU)
  let pts = dedupeAdjacent(sampled.points3d)
  const closed = closedProp || sampled.closedGeom
  if (closed && pts.length > 1 && dist3(pts[0]!, pts[pts.length - 1]!) < 1e-9) {
    pts = pts.slice(0, -1)
  }
  let handle: BrepHandle
  if (closed) {
    if (pts.length < 2) {
      throw faijsError('E_EDGE_ON_DEGENERATE', 'closed edge sampled to fewer than 2 distinct 3D points', { hint: '沿边采样的点不足或退化：检查边几何是否有效、采样数是否足够。' })
    }
    handle = periodicProp
      ? raw.interpolatePoints(pts as never, true) as unknown as BrepHandle
      : raw.interpolatePoints([...pts, pts[0]!] as never, false) as unknown as BrepHandle
  } else {
    if (pts.length < 2) {
      throw faijsError('E_EDGE_ON_DEGENERATE', `edge sampled to ${pts.length} distinct 3D point(s); cannot build a non-degenerate edge`, { hint: '沿边采样的点不足或退化：检查边几何是否有效、采样数是否足够。' })
    }
    handle = pts.length === 2
      ? api.makeLineEdge(pts[0]!, pts[1]!) as unknown as BrepHandle
      : raw.interpolatePoints(pts as never, false) as unknown as BrepHandle
  }

  // FAI-2：tol 不再被丢弃 —— 在输入边密采样点上比较「理想贴面曲线」与
  // 「实际构造的插值边」之间的偏差（3D 模型空间 + 宿主 UV 空间），超差发诊断或抛错。
  const { maxUvDeviation, max3dDeviation } = measureBuiltEdgeOnPrecision(api, raw, hostFace, edge, handle, samples, periodU)
  const toleranceExceeded = max3dDeviation > tol
  const precision: EdgeOnPrecision = {
    edgeIndex,
    maxUvDeviation,
    max3dDeviation,
    effectiveSamples: samples,
    targetTol: tol,
    toleranceExceeded,
  }
  if (toleranceExceeded) {
    const details = {
      edgeIndex,
      measuredDeviation: max3dDeviation,
      max3dDeviation,
      maxUvDeviation,
      targetTol: tol,
      tol,
      samples,
      effectiveSamples: samples,
    }
    const msg =
      `edge[${edgeIndex}] mapped onto host surface exceeds tol: 3D deviation ${max3dDeviation.toExponential(3)}` +
      ` (UV deviation ${Number.isFinite(maxUvDeviation) ? maxUvDeviation.toExponential(3) : 'n/a'})` +
      ` > tol ${tol.toExponential(3)} with samples=${samples}`
    if (strictTolerance) {
      throw faijsError('E_WIREON_TOLERANCE_EXCEEDED', `E_WIREON_TOLERANCE_EXCEEDED: ${msg}`, {
        hint: '增大 samples、放宽 tol，或改用原生 pcurve 贴合（中期方案）；或去掉 strictTolerance 以仅告警。',
        details,
      })
    }
    reportRuntimeNotice(`[faijs] W_WIREON_TOLERANCE_EXCEEDED: ${msg}`, {
      code: 'W_WIREON_TOLERANCE_EXCEEDED',
      severity: 'warn',
      details: { wireOn: details },
    })
  }
  return { handle, precision }
}

/** Measure max deviation between the ideal mapped edge (input XY read as host UV)
 * and the actually built interpolated edge, in 3D and host-UV space. */
function measureBuiltEdgeOnPrecision(
  api: ReturnType<typeof getBrepApi>,
  raw: ReturnType<typeof getOcctKernel>,
  hostFace: BrepHandle,
  edge: BrepHandle,
  built: BrepHandle,
  samples: number,
  periodU: number | undefined,
): { maxUvDeviation: number; max3dDeviation: number } {
  const pr = api.curveParameters(edge)
  const dense = Math.min(1024, Math.max(64, samples * 4))
  let max3d = 0
  let maxUv = 0
  let prevU: number | undefined
  for (let i = 0; i <= dense; i++) {
    const t = pr.first + ((pr.last - pr.first) * i) / dense
    const p = raw.curvePointAtParam(edge as never, t)
    let u = p.x
    const v = p.y
    if (periodU !== undefined && prevU !== undefined) {
      let du = u - prevU
      while (du > periodU / 2) { u -= periodU; du = u - prevU }
      while (du < -periodU / 2) { u += periodU; du = u - prevU }
    }
    prevU = u
    const ideal = api.pointOnSurface(hostFace, u, v)
    let closest: { point: BrepVec3 }
    try {
      closest = raw.projectPointOnEdge(built as never, ideal as never) as unknown as { point: BrepVec3 }
    } catch {
      continue
    }
    const d3 = dist3(closest.point, ideal)
    if (d3 > max3d) max3d = d3
    try {
      const uv = raw.uvFromPoint(hostFace as never, closest.point as never)
      let du = uv.u - u
      if (periodU !== undefined) du -= Math.round(du / periodU) * periodU
      const dv = uv.v - v
      const duv = Math.hypot(du, dv)
      if (Number.isFinite(duv) && duv > maxUv) maxUv = duv
    } catch {
      // uvFromPoint unavailable for this surface type: UV deviation left as best-effort
    }
  }
  return { maxUvDeviation: maxUv, max3dDeviation: max3d }
}


function buildWireOnFace(
  hostFace: BrepHandle,
  wireHandle: BrepHandle,
  opts?: EdgeOnOptions,
): BrepHandle {
  const api = getBrepApi()
  const st = String(api.shapeType(wireHandle)).toLowerCase()
  const edges = st === 'edge' ? [wireHandle] : api.getSubShapes(wireHandle, 'edge')
  if (edges.length === 0) {
    throw faijsError('E_WIREON_EMPTY_WIRE', 'wireOn input wire has no edges', { hint: 'wireOn 的输入 wire 没有边，无法贴附：检查 wire 构造。' })
  }
  const built = edges.map((e, i) => buildEdgeOnFaceMeasured(hostFace, e, opts, i).handle)
  const wire = api.makeWire(built)
  return fixWireOnFaceBrep(wire, hostFace)
}

function orientOnHostCenter(api: ReturnType<typeof getBrepApi>, host: BrepHandle, face: BrepHandle): BrepHandle {
  try {
    // FAI-3：用面自身采样内点（面积质心投影到参数域）而不是 UV bbox 中点 ——
    // 带大内孔 / U 型域 / 月牙域时 bbox 中点可能落在孔内或域外。
    const raw = getOcctKernel()
    const center = api.surfaceCenterOfMass(face)
    const uv = raw.uvFromPoint(face as never, center as never)
    const hn = api.surfaceNormal(host, uv.u, uv.v)
    const fn = api.surfaceNormal(face, uv.u, uv.v)
    const dot = hn.x * fn.x + hn.y * fn.y + hn.z * fn.z
    if (!Number.isFinite(dot) || Math.abs(dot) < 1e-12) {
      reportRuntimeNotice(
        `[faijs] W_FACEON_ORIENT_UNVERIFIED: faceOn could not verify face orientation against host (dot=${String(dot)}); keeping as built.`,
        { code: 'W_FACEON_ORIENT_UNVERIFIED', severity: 'warn', op: 'faceOn', details: { op: 'faceOn', dot } },
      )
      return face
    }
    if (dot < 0) return api.reverseShape(face)
    return face
  } catch (err) {
    // FAI-3：方向修正失败不再静默吞掉。
    reportRuntimeNotice(
      `[faijs] W_FACEON_ORIENT_UNVERIFIED: faceOn orientation check failed (${err instanceof Error ? err.message : String(err)}); keeping as built.`,
      { code: 'W_FACEON_ORIENT_UNVERIFIED', severity: 'warn', op: 'faceOn', details: { op: 'faceOn', reason: err instanceof Error ? err.message : String(err) } },
    )
    return face
  }
}

function edgeOnBrep(hostFace: Shape, edges: Shape | Shape[], opts?: EdgeOnOptions): Shape {
  const api = getBrepApi()
  const host = requireSingleHostFace(hostFace, 'edgeOn')
  const list = asList(edges, 'edgeOn', 'edges')
  const built = list.map((e, i) => {
    const h = handleOf(e, 'edgeOn', `edge[${i}]`)
    if (String(api.shapeType(h)).toLowerCase() !== 'edge') {
      throw faijsError('E_EDGEON_INPUT_NOT_EDGE', `edgeOn input[${i}] must be an edge, got ${api.shapeType(h)}`, { hint: 'edgeOn 的所有输入都必须是 edge 形状（由 cad.edges 或线构造得到）。' })
    }
    return buildEdgeOnFaceMeasured(host, h, opts, i).handle
  })
  if (built.length === 1) {
    return fromBrepCurve(solidToShape(api, built[0]!), { solid: built[0]! })
  }
  const comp = api.makeCompound(built)
  return fromBrepCurve(solidToShape(api, comp), { solid: comp })
}

function wireOnBrep(hostFace: Shape, wires: Shape | Shape[], opts?: EdgeOnOptions): Shape {
  const api = getBrepApi()
  const host = requireSingleHostFace(hostFace, 'wireOn')
  const list = asList(wires, 'wireOn', 'wires')
  const built = list.map((w, i) => {
    const h = handleOf(w, 'wireOn', `wire[${i}]`)
    const st = String(api.shapeType(h)).toLowerCase()
    if (st !== 'wire' && st !== 'edge') {
      throw faijsError('E_WIREON_INPUT_NOT_WIRE', `wireOn input[${i}] must be a wire, got ${api.shapeType(h)}`, { hint: 'wireOn 的所有输入都必须是 wire 形状。' })
    }
    return buildWireOnFace(host, h, opts)
  })
  if (built.length === 1) {
    return fromBrepCurve(solidToShape(api, built[0]!), { solid: built[0]! })
  }
  const comp = api.makeCompound(built)
  return fromBrepCurve(solidToShape(api, comp), { solid: comp })
}

function faceOnBrep(host: Shape, faces: Shape | Shape[], opts?: EdgeOnOptions): Shape {
  const api = getBrepApi()
  const raw = getOcctKernel()
  const hostFace = requireSingleHostFace(host, 'faceOn')
  const list = asList(faces, 'faceOn', 'faces')
  const built: BrepHandle[] = []
  for (let i = 0; i < list.length; i++) {
    const fh = handleOf(list[i]!, 'faceOn', `faces[${i}]`)
    if (String(api.shapeType(fh)).toLowerCase() !== 'face') {
      throw faijsError('E_FACEON_INPUT_NOT_FACE', `faceOn input[${i}] must be a face, got ${api.shapeType(fh)}`, { hint: 'faceOn 的所有输入都必须是 face 形状。' })
    }
    const outerRaw = raw.outerWire(fh as never) as unknown as BrepHandle
    const outerFixed = fixWireOnFaceBrep(buildWireOnFace(hostFace, outerRaw, opts), hostFace)
    // FAI-3：按拓扑同一性（isSame）排除外环，不再依赖数值 hashCode 碰撞风险。
    const innerWires = api
      .getSubShapes(fh, 'wire')
      .filter((w) => {
        try { return !api.isSame(w, outerRaw) } catch { return true }
      })
    const holes = innerWires.map((w) => fixWireOnFaceBrep(buildWireOnFace(hostFace, w, opts), hostFace))
    let f = raw.makeFaceOnSurface(hostFace as never, outerFixed as never) as unknown as BrepHandle
    if (holes.length > 0) f = api.addHolesInFace(f, holes)
    f = orientOnHostCenter(api, hostFace, f)
    built.push(f)
  }
  if (built.length === 1) {
    return fromBrepFace(solidToShape(api, built[0]!), { solid: built[0]! })
  }
  const comp = api.makeCompound(built)
  return fromBrep(solidToShape(api, comp), { solid: comp })
}

/**
 * Map one or more edges onto a host face surface by interpreting each curve
 * point's (x, y) as surface (u, v).
 * @group 创建
 * @inputs 2
 * @async true
 * @qual ok
 * @name edgeOn
 * @note 平台 op：仅 occt 引擎。宿主必须是唯一面；输入边坐标按 UV 解释，不做空间投影。
 * @returns Shape 生成的边（单边直接返回，多条边返回 Compound）。
 * @param hostFace - 宿主面（承载曲面）。type:Shape required:true
 * @param edges - 输入边或边数组（其 XY 坐标作为宿主 UV）。type:Shape|Shape[] required:true
 * @param options - 采样与精度选项（tol 为 3D 模型空间最大允许偏差）。type:EdgeOnOptions required:false
 * @param options.tol - 3D 模型空间最大允许偏差（长度量纲 mm，非 UV；实测 3D 偏差超限时发 W_WIREON_TOLERANCE_EXCEEDED，strictTolerance=true 时抛 E_WIREON_TOLERANCE_EXCEEDED）。type:number 默认 1e-6
 * @param options.samples - 每条边的采样区间数（effectiveSamples）。type:number 默认 20
 * @param options.strictTolerance - true 时超差直接抛 E_WIREON_TOLERANCE_EXCEEDED。type:boolean 默认 false
 * @example
 * const e = await cad.edgeOn(hostFace, cad.edge([0,0,0],[0,10,0]))
 */
export const edgeOn = defineOp({
  name: 'edgeOn',
  partial: true,
  brep(hostFace: Shape, edges: Shape | Shape[], opts?: EdgeOnOptions) {
    return edgeOnBrep(hostFace, edges, opts)
  },
  kernel: 'occt',
  argNames: ['hostFace', 'edges', 'opts'],
  argKeys: ['tol', 'samples', 'strictTolerance'],
  schema: { tol: 'number?', samples: 'number?', strictTolerance: 'boolean?' },
  paramDims: { tol: 'length', samples: 'plain' },
})

/**
 * Map one or more wires onto a host face surface (each wire edge mapped by UV).
 * @group 创建
 * @inputs 2
 * @async true
 * @qual ok
 * @name wireOn
 * @note 平台 op：仅 occt 引擎。宿主必须是唯一面；输入 wire 的边坐标按 UV 解释。
 * @returns Shape 生成的 wire（单 wire 直接返回，多 wire 返回 Compound）。
 * @param hostFace - 宿主面（承载曲面）。type:Shape required:true
 * @param wires - 输入 wire 或 wire 数组。type:Shape|Shape[] required:true
 * @param options - 采样与精度选项（tol 为 3D 模型空间最大允许偏差）。type:EdgeOnOptions required:false
 * @param options.tol - 3D 模型空间最大允许偏差（长度量纲 mm）；超限发 W_WIREON_TOLERANCE_EXCEEDED 或抛 E_WIREON_TOLERANCE_EXCEEDED。type:number 默认 1e-6
 * @param options.samples - 每条边的采样区间数。type:number 默认 20
 * @param options.strictTolerance - true 时超差直接抛错。type:boolean 默认 false
 * @example
 * const w = await cad.wireOn(hostFace, boundaryWire)
 */
export const wireOn = defineOp({
  name: 'wireOn',
  partial: true,
  brep(hostFace: Shape, wires: Shape | Shape[], opts?: EdgeOnOptions) {
    return wireOnBrep(hostFace, wires, opts)
  },
  kernel: 'occt',
  argNames: ['hostFace', 'wires', 'opts'],
  argKeys: ['tol', 'samples', 'strictTolerance'],
  schema: { tol: 'number?', samples: 'number?', strictTolerance: 'boolean?' },
  paramDims: { tol: 'length', samples: 'plain' },
})

/**
 * Build faces on a host surface from planar face inputs by reinterpreting their
 * boundary XY coordinates as host UV coordinates.
 *
 * 与 `cad.faceOnSurface` / `cad.nonPlanarFace` 的区别：本 op 的输入是**平面 Face**（其边界
 * XY 被当作宿主 UV 映射到曲面），天然支持内孔（平面 face 的多个 wire）；若手上是真实落在
 * 曲面上的 3D 空间环，用 `cad.faceOnSurface(hostFace, wire, { holes })`；`cad.nonPlanarFace`
 * 只由空间 wire 求自由填充面、不指定宿主曲面。
 * 反例：把空间圆环直接传给 `cad.faceOn(host, circle3d)` 期待贴到球面 —— `faceOn` 只收 Face
 * 且把 X/Y 当 UV；空间环请用 `cad.faceOnSurface(hostFace, wire)`。
 * 方向：内部按面带符号的面积质心处法向对齐宿主（失败发 `W_FACEON_ORIENT_UNVERIFIED` 诊断，不静默）。
 * @group 创建
 * @inputs 2
 * @async true
 * @qual ok
 * @name faceOn
 * @note 平台 op：仅 occt 引擎。宿主必须是唯一面；输入必须是 Face。
 * @returns Shape 生成的面（单面直接返回，多面返回 Compound）。
 * @param host - 宿主面（承载曲面）。type:Shape required:true
 * @param faces - 输入面或面数组（其边界 XY 作为宿主 UV）。type:Shape|Shape[] required:true
 * @param options - 采样与精度选项（tol 为 3D 模型空间最大允许偏差）。type:EdgeOnOptions required:false
 * @param options.tol - 3D 模型空间最大允许偏差（长度量纲 mm）；超限发 W_WIREON_TOLERANCE_EXCEEDED 或抛 E_WIREON_TOLERANCE_EXCEEDED。type:number 默认 1e-6
 * @param options.samples - 每条边的采样区间数。type:number 默认 20
 * @param options.strictTolerance - true 时超差直接抛错。type:boolean 默认 false
 * @example
 * const f = await cad.faceOn(curvedHost, planarFace)
 */
export const faceOn = defineOp({
  name: 'faceOn',
  partial: true,
  brep(host: Shape, faces: Shape | Shape[], opts?: EdgeOnOptions) {
    return faceOnBrep(host, faces, opts)
  },
  kernel: 'occt',
  argNames: ['host', 'faces', 'opts'],
  argKeys: ['tol', 'samples', 'strictTolerance'],
  schema: { tol: 'number?', samples: 'number?', strictTolerance: 'boolean?' },
  paramDims: { tol: 'length', samples: 'plain' },
})