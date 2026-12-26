/**
 * api wire-on — `edgeOn` / `wireOn` / `faceOn`（曲面 UV 映射原语，平台 op）
 *
 * @platform occt — 本文件 import occt-kernel：直接调用原生曲线周期/闭合属性、
 * 样条插值、`makeFaceOnSurface` 与 `outerWire`，统一声明 `engines: ['occt']`。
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
import type { Provenance } from '../topology/naming/lineage'
import { getOcctKernel } from '../occt-kernel/occtKernel'
import { sampleEdgeAsHostUV } from '../geometry2d/bridge/on-surface'
import { fixWireOnFaceBrep } from './brep-operations/healingFns'
import { FaijsError, faijsError } from './faijs-error'

/** Options for edgeOn / wireOn / faceOn UV sampling. */
export interface EdgeOnOptions {
  /**
   * UV interpolation tolerance (dimensionless/plain; on a cylinder U is an
   * angular parameter, not a length). Default `1e-6`.
   */
  tol?: number
  /** Number of parameter intervals sampled per edge. Default `20`. */
  samples?: number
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

function resolveSamplesAndTol(opts?: EdgeOnOptions): { samples: number; tol: number } {
  const samples = opts?.samples ?? 20
  const tol = opts?.tol ?? 1e-6
  if (!Number.isInteger(samples) || samples < 1) {
    throw faijsError('E_WIREON_BAD_SAMPLES', `samples must be a positive integer, got ${JSON.stringify(samples)}`, { hint: 'wireOn 的 samples 必须是正整数。' })
  }
  if (!Number.isFinite(tol) || !(tol > 0)) {
    throw faijsError('E_WIREON_BAD_TOL', `tol must be a positive finite number, got ${JSON.stringify(tol)}`, { hint: 'wireOn 的 tol 必须是正有限数。' })
  }
  return { samples, tol }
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

function buildEdgeOnFace(
  hostFace: BrepHandle,
  edge: BrepHandle,
  opts?: EdgeOnOptions,
): BrepHandle {
  const api = getBrepApi()
  const raw = getOcctKernel()
  const { samples, tol } = resolveSamplesAndTol(opts)
  void tol
  const closedProp = raw.curveIsClosed(edge as never)
  const periodicProp = raw.curveIsPeriodic(edge as never)
  const periodU = hostUPeriod(api, hostFace)
  const sampled = sampleEdgeAsHostUV(api, hostFace, edge, samples, periodU)
  let pts = dedupeAdjacent(sampled.points3d)
  const closed = closedProp || sampled.closedGeom
  if (closed && pts.length > 1 && dist3(pts[0]!, pts[pts.length - 1]!) < 1e-9) {
    pts = pts.slice(0, -1)
  }
  if (closed) {
    if (pts.length < 2) {
      throw faijsError('E_EDGE_ON_DEGENERATE', 'closed edge sampled to fewer than 2 distinct 3D points', { hint: '沿边采样的点不足或退化：检查边几何是否有效、采样数是否足够。' })
    }
    if (periodicProp) {
      return raw.interpolatePoints(pts as never, true) as unknown as BrepHandle
    }
    return raw.interpolatePoints([...pts, pts[0]!] as never, false) as unknown as BrepHandle
  }
  if (pts.length < 2) {
    throw faijsError('E_EDGE_ON_DEGENERATE', `edge sampled to ${pts.length} distinct 3D point(s); cannot build a non-degenerate edge`, { hint: '沿边采样的点不足或退化：检查边几何是否有效、采样数是否足够。' })
  }
  if (pts.length === 2) {
    return api.makeLineEdge(pts[0]!, pts[1]!) as unknown as BrepHandle
  }
  return raw.interpolatePoints(pts as never, false) as unknown as BrepHandle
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
  const built = edges.map((e) => buildEdgeOnFace(hostFace, e, opts))
  const wire = api.makeWire(built)
  return fixWireOnFaceBrep(wire, hostFace)
}

function orientOnHostCenter(api: ReturnType<typeof getBrepApi>, host: BrepHandle, face: BrepHandle): BrepHandle {
  try {
    const fb = api.uvBounds(face)
    const uc = (fb.uMin + fb.uMax) / 2
    const vc = (fb.vMin + fb.vMax) / 2
    // Compare normals at the same UV centre on the host and the new face.
    // Evaluating the host at its own bounds midpoint fails away from that point
    // on curved periodic surfaces (e.g. a patch on a cylinder's far side).
    const hn = api.surfaceNormal(host, uc, vc)
    const fn = api.surfaceNormal(face, uc, vc)
    const dot = hn.x * fn.x + hn.y * fn.y + hn.z * fn.z
    if (dot < 0) return api.reverseShape(face)
  } catch {
    // orientation fallback: leave face as built
  }
  return face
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
    return buildEdgeOnFace(host, h, opts)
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
    const outerHash = api.hashCode(outerRaw, 2147483647)
    const innerWires = api
      .getSubShapes(fh, 'wire')
      .filter((w) => {
        try { return api.hashCode(w, 2147483647) !== outerHash } catch { return true }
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
 * @param options - UV 采样选项。type:EdgeOnOptions required:false
 * @param options.tol - UV 插值容差（无量纲，圆柱 u 为弧度量纲）。type:number 默认 1e-6
 * @param options.samples - 每条边的采样区间数。type:number 默认 20
 * @example
 * const e = await cad.edgeOn(hostFace, cad.edge([0,0,0],[0,10,0]))
 */
export const edgeOn = defineOp({
  name: 'edgeOn',
  partial: true,
  brep(hostFace: Shape, edges: Shape | Shape[], opts?: EdgeOnOptions) {
    return edgeOnBrep(hostFace, edges, opts)
  },
  engines: ['occt'],
  argNames: ['hostFace', 'edges', 'opts'],
  argKeys: ['tol', 'samples'],
  schema: { tol: 'number?', samples: 'number?' },
  naming: {
    kind: 'unmodeled',
    reason: 'edge mapped onto a host surface has no source-derived face role vocabulary',
  } as Provenance,
  paramDims: { tol: 'plain', samples: 'plain' },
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
 * @param options - UV 采样选项。type:EdgeOnOptions required:false
 * @param options.tol - UV 插值容差（无量纲）。type:number 默认 1e-6
 * @param options.samples - 每条边的采样区间数。type:number 默认 20
 * @example
 * const w = await cad.wireOn(hostFace, boundaryWire)
 */
export const wireOn = defineOp({
  name: 'wireOn',
  partial: true,
  brep(hostFace: Shape, wires: Shape | Shape[], opts?: EdgeOnOptions) {
    return wireOnBrep(hostFace, wires, opts)
  },
  engines: ['occt'],
  argNames: ['hostFace', 'wires', 'opts'],
  argKeys: ['tol', 'samples'],
  schema: { tol: 'number?', samples: 'number?' },
  naming: {
    kind: 'unmodeled',
    reason: 'wire mapped onto a host surface has no source-derived face role vocabulary',
  } as Provenance,
  paramDims: { tol: 'plain', samples: 'plain' },
})

/**
 * Build faces on a host surface from planar face inputs by reinterpreting their
 * boundary XY coordinates as host UV coordinates.
 * @group 创建
 * @inputs 2
 * @async true
 * @qual ok
 * @name faceOn
 * @note 平台 op：仅 occt 引擎。宿主必须是唯一面；输入必须是 Face。
 * @returns Shape 生成的面（单面直接返回，多面返回 Compound）。
 * @param host - 宿主面（承载曲面）。type:Shape required:true
 * @param faces - 输入面或面数组（其边界 XY 作为宿主 UV）。type:Shape|Shape[] required:true
 * @param options - UV 采样选项。type:EdgeOnOptions required:false
 * @param options.tol - UV 插值容差（无量纲）。type:number 默认 1e-6
 * @param options.samples - 每条边的采样区间数。type:number 默认 20
 * @example
 * const f = await cad.faceOn(curvedHost, planarFace)
 */
export const faceOn = defineOp({
  name: 'faceOn',
  partial: true,
  brep(host: Shape, faces: Shape | Shape[], opts?: EdgeOnOptions) {
    return faceOnBrep(host, faces, opts)
  },
  engines: ['occt'],
  argNames: ['host', 'faces', 'opts'],
  argKeys: ['tol', 'samples'],
  schema: { tol: 'number?', samples: 'number?' },
  naming: {
    kind: 'unmodeled',
    reason: 'face built from planar boundary UVs has no source-derived face role vocabulary',
  } as Provenance,
  paramDims: { tol: 'plain', samples: 'plain' },
})