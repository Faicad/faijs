/**
 * api wire-on — `edgeOn` / `wireOn` / `faceOn`（曲面 UV 映射原语，平台 op）
 *
 * @platform occt — 本文件 import occt-kernel：直接调用原生曲线周期/闭合属性、
 * UV pcurve 插值（`interpolateUVCurveOnSurface`）、`projectPointOnEdge`、
 * `makeFaceOnSurface` 与 `outerWire`，统一声明 `kernel: 'occt'`。
 *
 * P2 原路径：输入曲线点 `(x, y)` 直接读作宿主面 `(u, v)`（忽略 z、不做空间投影），
 * 在宿主 UV 参数域原生插值成 2D pcurve 并经内核绑定宿主面建边（不再走 3D 采样
 * `interpolatePoints` 近似）。`edgeOn` 另支持直接传入 UV 点列 `[[u,v],...]`。
 * 周期/闭合判定使用原生曲线属性 `raw.curveIsClosed`；U 周期曲面跨 seam 时按相邻
 * du 跳变做 ±periodU/2 unwrap。所有内部临时句柄经 `owned: Set<BrepHandle>` 记账释放。
 */

import type { Shape } from '../shape/types'
import type { BrepHandle, BrepVec3 } from '../brep/engine/types'
import { solidToShape } from '../brep/brep-ops'
import { getBrepApi } from '../brep/handle-bridge'
import { brepOf, fromBrep, fromBrepCurve, fromBrepFace } from '../shape'
import { defineOp } from '../sdk'
import { fromOcctShapeHandle, fromOcctShapeHandles, getOcctKernel } from '../occt-kernel/occtKernel'
import { faijsError, FaijsError } from './faijs-error'
import { reportRuntimeNotice } from '../runtime-state'
import { fixWireOnFaceBrep } from './brep-operations/healingFns'

/** `edgeOn` UV 点输入：`[u, v]` 宿主参数域坐标。 */
export type UvPoint = readonly [number, number]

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
  /**
   * Only for `edgeOn` UV point list input (`[[u,v],...]`): interpolate a closed
   * periodic UV curve (needs >= 3 points without repeating the first point).
   * Default `false`. Ignored for Shape input.
   */
  periodic?: boolean
  /**
   * Enable adaptive UV pcurve subdivision (Shape input only, default `false`).
   * Splits parameter leaves by posterior `projectPointOnEdge` deviation.
   */
  adaptive?: boolean
  /**
   * Upper bound of adaptive leaf intervals (default `Math.max(4096, samples * 256)`).
   * Only effective when `adaptive: true`; must be an integer `>= 3`.
   */
  maxSamples?: number
}

/** Structured precision report for one mapped edge (see `EdgeOnOptions.tol`). */
export interface EdgeOnPrecision {
  /** Edge index within the call (per wire for wireOn/faceOn). */
  edgeIndex: number
  /** Max deviation in host UV space (u, v units of the host surface). */
  maxUvDeviation: number
  /** Max deviation in 3D model space (length units). */
  max3dDeviation: number
  /** Number of sample intervals actually used. */
  effectiveSamples: number
  /** The tolerance target the caller asked for. */
  targetTol: number
  /** True when `max3dDeviation > targetTol` or `unmeasuredCount > 0`. */
  toleranceExceeded: boolean
  /** Sample points where `projectPointOnEdge` threw (unmeasured); `> 0` implies exceeded. */
  unmeasuredCount: number
}

/** UV de-duplication / interpolation tolerance (pure UV distance, not length tol). */
const PCURVE_UV_TOL = 1e-7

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

function releaseOwned(owned: Set<BrepHandle>, h: BrepHandle): void {
  if (owned.delete(h)) {
    try { getBrepApi().release(h) } catch { /* ignore */ }
  }
}

function resolveSamplesAndTol(opts?: EdgeOnOptions): {
  samples: number
  tol: number
  strictTolerance: boolean
  periodic: boolean
  adaptive: boolean
  maxSamples: number
} {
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
  if (opts?.periodic !== undefined && typeof opts.periodic !== 'boolean') {
    throw faijsError('E_WIREON_BAD_PERIODIC', `periodic must be a boolean, got ${JSON.stringify(opts.periodic)}`, { hint: 'periodic 为可选布尔值。' })
  }
  if (opts?.adaptive !== undefined && typeof opts.adaptive !== 'boolean') {
    throw faijsError('E_WIREON_BAD_ADAPTIVE', `adaptive must be a boolean, got ${JSON.stringify(opts.adaptive)}`, { hint: 'adaptive 为可选布尔值。' })
  }
  const adaptive = opts?.adaptive === true
  const maxSamples = opts?.maxSamples ?? Math.max(4096, samples * 256)
  if (!Number.isInteger(maxSamples) || maxSamples < 1) {
    throw faijsError('E_WIREON_BAD_SAMPLES', `maxSamples must be a positive integer, got ${JSON.stringify(maxSamples)}`, { hint: 'maxSamples 必须是正整数。' })
  }
  if (adaptive && maxSamples < 3) {
    throw faijsError('E_WIREON_BAD_SAMPLES', `maxSamples must be >= 3 when adaptive is true, got ${maxSamples}`, {
      hint: 'adaptive:true 时 maxSamples 至少为 3，以满足闭合 UV 周期插值最少 3 点约束。',
    })
  }
  return {
    samples,
    tol,
    strictTolerance,
    periodic: opts?.periodic === true,
    adaptive,
    maxSamples,
  }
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

// ─────────────────────────────────────────────────────────────────────────────
// UV 采样组装（纯 TS，不建句柄）
// ─────────────────────────────────────────────────────────────────────────────

interface UvSampleSequence {
  uvPoints: Array<{ u: number; v: number }>
  params: number[]
  periodic: boolean
  intervalCount: number
}

function assembleEdgeUVSamples(
  raw: ReturnType<typeof getOcctKernel>,
  edge: BrepHandle,
  tParams: number[],
  closed: boolean,
  uvTol: number,
): UvSampleSequence {
  const pr = raw.curveParameters(edge as never)
  if (!(pr.last - pr.first > 1e-12)) {
    throw faijsError('E_EDGE_ON_DEGENERATE', `edge parameter domain is degenerate: [${pr.first}, ${pr.last}]`, {
      hint: '边的参数域退化（last-first <= 1e-12），无法映射。',
    })
  }
  const readUv = (t: number): { t: number; u: number; v: number } => {
    let p: { x: number; y: number; z: number }
    try {
      p = raw.curvePointAtParam(edge as never, t)
    } catch (err) {
      throw faijsError('E_EDGE_ON_DEGENERATE', `cannot evaluate mapped edge at parameter ${t}: ${err instanceof Error ? err.message : String(err)}`, {
        hint: '输入边在该参数处求值失败（或映射退化）。',
        details: { t },
      })
    }
    if (!Number.isFinite(t) || !Number.isFinite(p.x) || !Number.isFinite(p.y)) {
      throw faijsError('E_EDGE_ON_DEGENERATE', `mapped edge produced non-finite UV at parameter ${t}`, {
        hint: '映射后的 UV 坐标非有限数（映射退化）。',
        details: { t, u: p.x, v: p.y },
      })
    }
    return { t, u: p.x, v: p.y }
  }
  const duv = (a: { u: number; v: number }, b: { u: number; v: number }) => Math.hypot(a.u - b.u, a.v - b.v)

  let uvPoints: Array<{ u: number; v: number }>
  let params: number[]
  let periodic: boolean
  if (closed) {
    const rawPairs = tParams.map(readUv)
    if (rawPairs.length > 1 && duv(rawPairs[rawPairs.length - 1]!, rawPairs[0]!) < uvTol) rawPairs.pop()
    const kept: Array<{ t: number; u: number; v: number }> = []
    for (const p of rawPairs) {
      if (kept.length === 0 || duv(p, kept[kept.length - 1]!) >= uvTol) kept.push(p)
    }
    while (kept.length >= 2 && duv(kept[kept.length - 1]!, kept[0]!) < uvTol) kept.pop()
    const n = kept.length
    if (n < 3) {
      throw faijsError('E_EDGE_ON_DEGENERATE', `closed edge mapped to ${n} distinct UV point(s) (< 3)`, {
        hint: '闭合边映射到宿主面后的 UV 去重不足 3 点（退化）。',
        details: { distinctCount: n },
      })
    }
    for (let i = 1; i < n; i++) {
      if (!(kept[i]!.t > kept[i - 1]!.t)) {
        throw faijsError('E_EDGE_ON_DEGENERATE', `closed edge kept parameters not strictly increasing at index ${i}`, {
          hint: '闭合边映射采样参数非严格递增（退化）。',
          details: { index: i },
        })
      }
    }
    if (!(pr.last - kept[n - 1]!.t > 1e-12)) {
      throw faijsError('E_EDGE_ON_DEGENERATE', 'closed edge last kept parameter does not precede curve end', {
        hint: '闭合边最后去重采样点与参数域末端重合（退化）。',
        details: { lastKeptT: kept[n - 1]!.t, prLast: pr.last },
      })
    }
    uvPoints = kept.map((p) => ({ u: p.u, v: p.v }))
    params = [...kept.map((p) => p.t), pr.last]
    periodic = true
  } else {
    if (tParams.length < 2) {
      throw faijsError('E_EDGE_ON_DEGENERATE', 'open mapped edge requires at least 2 sample parameters', {
        hint: '开放边映射采样参数不足 2 个。',
      })
    }
    const ts = [...tParams]
    ts[0] = pr.first
    ts[ts.length - 1] = pr.last
    const pairs = ts.map(readUv)
    const kept: Array<{ t: number; u: number; v: number }> = [pairs[0]!]
    for (let i = 1; i < pairs.length - 1; i++) {
      if (duv(pairs[i]!, kept[kept.length - 1]!) >= uvTol) kept.push(pairs[i]!)
    }
    const lastPair = pairs[pairs.length - 1]!
    while (kept.length > 1 && duv(lastPair, kept[kept.length - 1]!) < uvTol) kept.pop()
    kept.push(lastPair)
    const n = kept.length
    if (n < 2 || (n === 2 && duv(kept[0]!, kept[1]!) < uvTol)) {
      throw faijsError('E_EDGE_ON_DEGENERATE', 'open edge mapped UV collapsed to a single point', {
        hint: '开放边映射到宿主面后 UV 首尾重合且无中间点（退化）。',
        details: { distinctCount: n },
      })
    }
    for (let i = 1; i < n; i++) {
      if (!(kept[i]!.t > kept[i - 1]!.t)) {
        throw faijsError('E_EDGE_ON_DEGENERATE', `open edge kept parameters not strictly increasing at index ${i}`, {
          hint: '开放边映射采样参数非严格递增（退化）。',
          details: { index: i },
        })
      }
    }
    uvPoints = kept.map((p) => ({ u: p.u, v: p.v }))
    params = kept.map((p) => p.t)
    periodic = false
  }

  // 统一断言（绝不把非法点列送内核产生裸 Standard_ConstructionError）
  const n = uvPoints.length
  if (params.length !== (periodic ? n + 1 : n)) {
    throw faijsError('E_EDGE_ON_DEGENERATE', `mapped UV parameter count mismatch (periodic=${String(periodic)}, n=${n}, params=${params.length})`, {
      hint: '映射 UV 采样参数数量不一致（内部退化）。',
    })
  }
  if (periodic ? n < 3 : n < 2) {
    throw faijsError('E_EDGE_ON_DEGENERATE', `mapped UV sample count too small (periodic=${String(periodic)}, n=${n})`, {
      hint: '映射 UV 采样点数量不足（退化）。',
    })
  }
  for (let i = 0; i < params.length; i++) {
    if (!Number.isFinite(params[i])) {
      throw faijsError('E_EDGE_ON_DEGENERATE', `mapped UV parameter non-finite at index ${i}`, { hint: '映射 UV 采样参数非有限数（退化）。' })
    }
    if (i > 0 && !(params[i]! - params[i - 1]! >= 1e-12)) {
      throw faijsError('E_EDGE_ON_DEGENERATE', `mapped UV parameters not strictly increasing at index ${i}`, {
        hint: '映射 UV 采样参数相邻差小于 1e-12（退化）。',
        details: { index: i },
      })
    }
  }
  for (let i = 0; i < n; i++) {
    const p = uvPoints[i]!
    if (!Number.isFinite(p.u) || !Number.isFinite(p.v)) {
      throw faijsError('E_EDGE_ON_DEGENERATE', `mapped UV point non-finite at index ${i}`, { hint: '映射 UV 点含非有限分量（退化）。' })
    }
    if (i > 0 && !(duv(p, uvPoints[i - 1]!) >= uvTol)) {
      throw faijsError('E_EDGE_ON_DEGENERATE', `mapped UV adjacent points closer than uvTol at index ${i}`, {
        hint: '映射 UV 相邻点间距小于 UV 去重容差（退化）。',
        details: { index: i },
      })
    }
  }
  if (periodic && !(duv(uvPoints[n - 1]!, uvPoints[0]!) >= uvTol)) {
    throw faijsError('E_EDGE_ON_DEGENERATE', 'periodic mapped UV last and first points are too close', {
      hint: '周期映射 UV 末点与首点间距小于 UV 去重容差（退化）。',
    })
  }
  return { uvPoints, params, periodic, intervalCount: periodic ? n : n - 1 }
}

// ─────────────────────────────────────────────────────────────────────────────
// 建边（原生 UV pcurve）
// ─────────────────────────────────────────────────────────────────────────────

function assertMappedEdgeNotDegenerate(
  api: ReturnType<typeof getBrepApi>,
  raw: ReturnType<typeof getOcctKernel>,
  hostFace: BrepHandle,
  edge: BrepHandle,
  edgeIndex: number,
): void {
  let deg: boolean
  try { deg = Boolean(raw.isDegenerate(edge as never)) } catch { deg = false }
  if (deg) {
    throw faijsError('E_EDGE_ON_DEGENERATE', `edge[${edgeIndex}] is a degenerate edge`, {
      hint: '输入边在内核中是退化边（isDegenerate=true），无法映射为宿主面上的 pcurve。',
      details: { edgeIndex },
    })
  }
  let pr: { first: number; last: number }
  try {
    pr = raw.curveParameters(edge as never)
  } catch (err) {
    throw faijsError('E_EDGE_ON_DEGENERATE', `edge[${edgeIndex}] curveParameters failed: ${err instanceof Error ? err.message : String(err)}`, {
      hint: '输入边没有可读参数域（退化边），无法映射。',
      details: { edgeIndex },
    })
  }
  const pts: BrepVec3[] = []
  for (const r of [0, 0.25, 0.5, 0.75, 1]) {
    const t = pr.first + (pr.last - pr.first) * r
    let p: { x: number; y: number; z: number }
    try {
      p = raw.curvePointAtParam(edge as never, t)
    } catch (err) {
      throw faijsError('E_EDGE_ON_DEGENERATE', `edge[${edgeIndex}] curvePointAtParam failed at t=${t}: ${err instanceof Error ? err.message : String(err)}`, {
        hint: '输入边在采样点求值失败（映射退化）。',
        details: { edgeIndex, t },
      })
    }
    const q = api.pointOnSurface(hostFace, p.x, p.y)
    pts.push({ x: q.x, y: q.y, z: q.z })
  }
  let maxSpan = 0
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) maxSpan = Math.max(maxSpan, dist3(pts[i]!, pts[j]!))
  }
  if (maxSpan < 1e-9) {
    throw faijsError('E_EDGE_ON_DEGENERATE', `edge[${edgeIndex}] maps to a single host point (max span ${maxSpan})`, {
      hint: '输入边 (x,y) 读作宿主 UV 后在宿主面上塌缩成一点（例如球面极点 v=π/2），无法建立 pcurve。',
      details: { edgeIndex, maxSpan },
    })
  }
}

function buildMappedCandidate(
  raw: ReturnType<typeof getOcctKernel>,
  hostFace: BrepHandle,
  edge: BrepHandle,
  tParams: number[],
  closed: boolean,
): { handle: BrepHandle; s: UvSampleSequence } {
  const s = assembleEdgeUVSamples(raw, edge, tParams, closed, PCURVE_UV_TOL)
  let handle: BrepHandle
  try {
    handle = fromOcctShapeHandle(raw.interpolateUVCurveOnSurface(hostFace as never, s.uvPoints, {
      params: s.params,
      periodic: s.periodic,
      tolerance: PCURVE_UV_TOL,
    }))
  } catch (err) {
    if (err instanceof FaijsError) throw err
    throw faijsError('E_WIREON_PCURVE_BUILD_FAILED', `E_WIREON_PCURVE_BUILD_FAILED: interpolateUVCurveOnSurface failed: ${err instanceof Error ? err.message : String(err)}`, {
      hint: '宿主 UV 参数域插值建 pcurve 边失败：检查输入边映射后的 UV 点/参数是否合法或宿主面参数域是否退化。',
      details: { kernelMessage: err instanceof Error ? err.message : String(err) },
    })
  }
  return { handle, s }
}

/** Measure max deviation between the ideal mapped edge and the built pcurve edge. */
function measureBuiltEdgeOnPrecision(
  api: ReturnType<typeof getBrepApi>,
  raw: ReturnType<typeof getOcctKernel>,
  hostFace: BrepHandle,
  edge: BrepHandle,
  built: BrepHandle,
  denseIntervals: number,
  periodU: number | undefined,
): { maxUvDeviation: number; max3dDeviation: number; unmeasuredCount: number } {
  const pr = api.curveParameters(edge)
  const dense = Math.min(1024, Math.max(64, denseIntervals * 4))
  let max3d = 0
  let maxUv = 0
  let unmeasuredCount = 0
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
      closest = raw.projectPointOnEdge(built as never, ideal as never)
    } catch {
      unmeasuredCount++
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
  return { maxUvDeviation: maxUv, max3dDeviation: max3d, unmeasuredCount }
}

function buildEdgeOnFaceMeasured(
  hostFace: BrepHandle,
  edge: BrepHandle,
  opts: EdgeOnOptions | undefined,
  edgeIndex: number,
): { handle: BrepHandle; precision: EdgeOnPrecision } {
  const api = getBrepApi()
  const raw = getOcctKernel()
  const { samples, tol, strictTolerance, adaptive, maxSamples } = resolveSamplesAndTol(opts)
  const closed = raw.curveIsClosed(edge as never)
  if (closed && samples < 2) {
    throw faijsError('E_EDGE_ON_DEGENERATE', `closed edge requires samples >= 2, got ${samples}`, {
      hint: '闭合边至少需要 2 个采样区间（周期插值需至少 3 个去重 UV 点）：增大 samples。',
      details: { edgeIndex, samples },
    })
  }
  assertMappedEdgeNotDegenerate(api, raw, hostFace, edge, edgeIndex)
  const pr = raw.curveParameters(edge as never)
  const periodU = hostUPeriod(api, hostFace)
  const owned = new Set<BrepHandle>()
  try {
    let handle: BrepHandle
    let intervalCount: number
    if (!adaptive) {
      const m = closed ? Math.max(3, samples) : samples
      const tParams = closed
        ? Array.from({ length: m }, (_, k) => pr.first + (pr.last - pr.first) * (k / m))
        : Array.from({ length: m + 1 }, (_, k) => pr.first + (pr.last - pr.first) * (k / m))
      const built = buildMappedCandidate(raw, hostFace, edge, tParams, closed)
      owned.add(built.handle)
      handle = built.handle
      intervalCount = built.s.intervalCount
    } else {
      const baseIntervals = closed
        ? Math.max(3, Math.min(samples, maxSamples))
        : Math.max(1, Math.min(samples, maxSamples))
      let leaves: Array<[number, number]> = []
      for (let k = 0; k < baseIntervals; k++) {
        const a = pr.first + (pr.last - pr.first) * (k / baseIntervals)
        const b = k === baseIntervals - 1 ? pr.last : pr.first + (pr.last - pr.first) * ((k + 1) / baseIntervals)
        leaves.push([a, b])
      }
      let candidate: BrepHandle | undefined
      let candidateIntervals = 0
      for (;;) {
        const tParams = closed
          ? leaves.map(([a]) => a)
          : [...leaves.map(([a]) => a), pr.last]
        const next = buildMappedCandidate(raw, hostFace, edge, tParams, closed)
        owned.add(next.handle)
        const leafErr: number[] = []
        for (const [ta, tb] of leaves) {
          let errMax = 0
          for (const r of [0.25, 0.5, 0.75]) {
            const t = ta + (tb - ta) * r
            const p = raw.curvePointAtParam(edge as never, t)
            const ideal = api.pointOnSurface(hostFace, p.x, p.y)
            let d = Infinity
            try {
              const prj = raw.projectPointOnEdge(next.handle as never, ideal as never) as { point: BrepVec3 }
              d = dist3(prj.point, ideal)
              if (!Number.isFinite(d)) d = Infinity
            } catch {
              d = Infinity
            }
            if (d > errMax) errMax = d
          }
          leafErr.push(errMax)
        }
        const converged = leafErr.every((e) => e <= 0.5 * tol)
        const marked: number[] = []
        for (let i = 0; i < leafErr.length; i++) if (leafErr[i]! > 0.5 * tol) marked.push(i)
        const atLimit = leaves.length >= maxSamples || leaves.length + marked.length > maxSamples || marked.length === 0
        const oldCandidate = candidate
        candidate = next.handle
        candidateIntervals = next.s.intervalCount
        if (oldCandidate !== undefined) releaseOwned(owned, oldCandidate)
        if (converged || atLimit) break
        const markedSet = new Set(marked)
        const nextLeaves: Array<[number, number]> = []
        for (let i = 0; i < leaves.length; i++) {
          const [a, b] = leaves[i]!
          if (markedSet.has(i)) {
            const mid = a + (b - a) / 2
            nextLeaves.push([a, mid], [mid, b])
          } else {
            nextLeaves.push([a, b])
          }
        }
        leaves = nextLeaves
      }
      // candidate is the last added handle still in owned; drop stale handles that are not it
      for (const h of [...owned]) {
        if (h !== candidate) releaseOwned(owned, h)
      }
      handle = candidate!
      intervalCount = candidateIntervals
    }

    const { maxUvDeviation, max3dDeviation, unmeasuredCount } = measureBuiltEdgeOnPrecision(
      api,
      raw,
      hostFace,
      edge,
      handle,
      Math.max(samples, intervalCount),
      periodU,
    )
    const toleranceExceeded = max3dDeviation > tol || unmeasuredCount > 0
    const precision: EdgeOnPrecision = {
      edgeIndex,
      maxUvDeviation,
      max3dDeviation,
      effectiveSamples: intervalCount,
      targetTol: tol,
      toleranceExceeded,
      unmeasuredCount,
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
        effectiveSamples: intervalCount,
        unmeasuredCount,
      }
      const msg =
        `edge[${edgeIndex}] mapped onto host surface exceeds tol: 3D deviation ${max3dDeviation.toExponential(3)}` +
        ` (UV deviation ${Number.isFinite(maxUvDeviation) ? maxUvDeviation.toExponential(3) : 'n/a'})` +
        ` > tol ${tol.toExponential(3)} with samples=${samples}` +
        (unmeasuredCount > 0 ? `, ${unmeasuredCount} sample point(s) failed projection` : '')
      if (strictTolerance) {
        throw faijsError('E_WIREON_TOLERANCE_EXCEEDED', `E_WIREON_TOLERANCE_EXCEEDED: ${msg}`, {
          hint: '增大 samples、开启 adaptive:true 或放宽 tol，或检查输入边映射后的 UV 是否落在宿主面有效参数域；或去掉 strictTolerance 以仅告警。',
          details,
        })
      }
      reportRuntimeNotice(`[faijs] W_WIREON_TOLERANCE_EXCEEDED: ${msg}`, {
        code: 'W_WIREON_TOLERANCE_EXCEEDED',
        severity: 'warn',
        details: { wireOn: details },
      })
    }
    owned.delete(handle)
    return { handle, precision }
  } finally {
    for (const h of [...owned]) releaseOwned(owned, h)
  }
}

function buildWireOnFace(
  hostFace: BrepHandle,
  wireHandle: BrepHandle,
  opts?: EdgeOnOptions,
): BrepHandle {
  const api = getBrepApi()
  const st = String(api.shapeType(wireHandle)).toLowerCase()
  const owned = new Set<BrepHandle>()
  try {
    let edges: BrepHandle[]
    if (st === 'edge') {
      edges = [wireHandle]
    } else {
      edges = api.getSubShapes(wireHandle, 'edge')
      for (const e of edges) owned.add(e)
    }
    if (edges.length === 0) {
      throw faijsError('E_WIREON_EMPTY_WIRE', 'wireOn input wire has no edges', { hint: 'wireOn 的输入 wire 没有边，无法贴附：检查 wire 构造。' })
    }
    const built: BrepHandle[] = []
    for (let i = 0; i < edges.length; i++) {
      const r = buildEdgeOnFaceMeasured(hostFace, edges[i]!, opts, i)
      built.push(r.handle)
      owned.add(r.handle)
    }
    const w0 = api.makeWire(built)
    owned.add(w0)
    const wire = fixWireOnFaceBrep(w0, hostFace)
    owned.add(wire)
    owned.delete(wire)
    return wire
  } finally {
    for (const h of [...owned]) releaseOwned(owned, h)
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// edgeOn — UV point list input
// ─────────────────────────────────────────────────────────────────────────────

function isUvPointInput(edges: unknown): edges is ReadonlyArray<UvPoint> {
  return Array.isArray(edges) && edges.length > 0 && Array.isArray(edges[0])
}

function edgeOnUvPoints(hostFace: BrepHandle, uvInput: ReadonlyArray<UvPoint>, opts?: EdgeOnOptions): Shape {
  const api = getBrepApi()
  const raw = getOcctKernel()
  resolveSamplesAndTol(opts)
  if (opts?.adaptive === true) {
    throw faijsError('E_WIREON_BAD_ADAPTIVE', 'adaptive is not supported for edgeOn UV point list input', {
      hint: 'UV 点列输入不支持 adaptive（仅 Shape 输入支持）：去掉 adaptive 或改用 3D 边输入。',
    })
  }
  const periodic = opts?.periodic === true
  const n = uvInput.length
  if (n < (periodic ? 3 : 2)) {
    throw faijsError('E_EDGEON_BAD_UV_POINTS', `edgeOn UV point list needs >= ${periodic ? 3 : 2} points, got ${n}`, {
      hint: 'UV 点列至少需要 2 点（非周期）或 3 点且不重复首点（周期）。',
      details: { count: n, periodic },
    })
  }
  const uvPoints: Array<{ u: number; v: number }> = []
  for (let i = 0; i < n; i++) {
    const p = uvInput[i] as unknown
    if (!Array.isArray(p) || p.length !== 2) {
      throw faijsError('E_EDGEON_BAD_UV_POINTS', `edgeOn UV point[${i}] must be [u, v]`, {
        hint: 'UV 点列每个元素必须是长度 2 的 [u,v] 数组。',
        details: { index: i },
      })
    }
    const u = p[0]
    const v = p[1]
    if (typeof u !== 'number' || !Number.isFinite(u) || typeof v !== 'number' || !Number.isFinite(v)) {
      throw faijsError('E_EDGEON_BAD_UV_POINTS', `edgeOn UV point[${i}] components must be finite numbers`, {
        hint: 'UV 点列每个元素必须是长度 2 的有限数 [u,v]。',
        details: { index: i },
      })
    }
    if (i > 0) {
      const d = Math.hypot(u - uvPoints[i - 1]!.u, v - uvPoints[i - 1]!.v)
      if (!(d >= PCURVE_UV_TOL)) {
        throw faijsError('E_EDGEON_BAD_UV_POINTS', `edgeOn UV point[${i}] too close to point[${i - 1}] (distance ${d})`, {
          hint: 'UV 点列相邻点不可重合（间距需 >= 1e-7）。',
          details: { index: i, distance: d },
        })
      }
    }
    uvPoints.push({ u, v })
  }
  if (periodic) {
    const d = Math.hypot(uvPoints[n - 1]!.u - uvPoints[0]!.u, uvPoints[n - 1]!.v - uvPoints[0]!.v)
    if (!(d >= PCURVE_UV_TOL)) {
      throw faijsError('E_EDGEON_BAD_UV_POINTS', `periodic edgeOn UV point list repeats its first point at the end (distance ${d})`, {
        hint: 'periodic:true 时 UV 点列不得重复首点（至少 3 个不重复首点，相邻不重合）。',
        details: { distance: d },
      })
    }
  }
  const params = Array.from({ length: periodic ? n + 1 : n }, (_, k) => (periodic ? k / n : k / (n - 1)))
  const owned = new Set<BrepHandle>()
  try {
    let built: BrepHandle
    try {
      built = fromOcctShapeHandle(raw.interpolateUVCurveOnSurface(hostFace as never, uvPoints, {
        params,
        periodic,
        tolerance: PCURVE_UV_TOL,
      }))
    } catch (err) {
      if (err instanceof FaijsError) throw err
      throw faijsError('E_EDGEON_UV_BUILD_FAILED', `E_EDGEON_UV_BUILD_FAILED: ${err instanceof Error ? err.message : String(err)}`, {
        hint: 'UV 点列无法插值为宿主面上的 pcurve 边：检查 UV 点列/参数/周期标记。',
        details: { kernelMessage: err instanceof Error ? err.message : String(err) },
      })
    }
    owned.add(built)
    const result = fromBrepCurve(solidToShape(api, built), { solid: built })
    owned.delete(built)
    return result
  } finally {
    for (const h of [...owned]) releaseOwned(owned, h)
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// edgeOn / wireOn / faceOn 主流程
// ─────────────────────────────────────────────────────────────────────────────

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

function edgeOnBrep(hostFace: Shape, edges: Shape | Shape[] | ReadonlyArray<UvPoint>, opts?: EdgeOnOptions): Shape {
  const api = getBrepApi()
  const host = requireSingleHostFace(hostFace, 'edgeOn')
  if (isUvPointInput(edges)) {
    return edgeOnUvPoints(host, edges, opts)
  }
  const list = asList(edges as Shape | Shape[], 'edgeOn', 'edges')
  const owned = new Set<BrepHandle>()
  try {
    const built: BrepHandle[] = []
    for (let i = 0; i < list.length; i++) {
      const h = handleOf(list[i]!, 'edgeOn', `edge[${i}]`)
      if (String(api.shapeType(h)).toLowerCase() !== 'edge') {
        throw faijsError('E_EDGEON_INPUT_NOT_EDGE', `edgeOn input[${i}] must be an edge, got ${api.shapeType(h)}`, { hint: 'edgeOn 的所有输入都必须是 edge 形状（由 cad.edges 或线构造得到）。' })
      }
      const r = buildEdgeOnFaceMeasured(host, h, opts, i)
      built.push(r.handle)
      owned.add(r.handle)
    }
    if (built.length === 1) {
      const finalH = built[0]!
      owned.delete(finalH)
      return fromBrepCurve(solidToShape(api, finalH), { solid: finalH })
    }
    const comp = api.makeCompound(built)
    owned.add(comp)
    owned.delete(comp)
    return fromBrepCurve(solidToShape(api, comp), { solid: comp })
  } finally {
    for (const h of [...owned]) releaseOwned(owned, h)
  }
}

function wireOnBrep(hostFace: Shape, wires: Shape | Shape[], opts?: EdgeOnOptions): Shape {
  const api = getBrepApi()
  const host = requireSingleHostFace(hostFace, 'wireOn')
  const list = asList(wires, 'wireOn', 'wires')
  const owned = new Set<BrepHandle>()
  try {
    const built: BrepHandle[] = []
    for (let i = 0; i < list.length; i++) {
      const h = handleOf(list[i]!, 'wireOn', `wire[${i}]`)
      const st = String(api.shapeType(h)).toLowerCase()
      if (st !== 'wire' && st !== 'edge') {
        throw faijsError('E_WIREON_INPUT_NOT_WIRE', `wireOn input[${i}] must be a wire, got ${api.shapeType(h)}`, { hint: 'wireOn 的所有输入都必须是 wire 形状。' })
      }
      const wh = buildWireOnFace(host, h, opts)
      built.push(wh)
      owned.add(wh)
    }
    if (built.length === 1) {
      const finalH = built[0]!
      owned.delete(finalH)
      return fromBrepCurve(solidToShape(api, finalH), { solid: finalH })
    }
    const comp = api.makeCompound(built)
    owned.add(comp)
    owned.delete(comp)
    return fromBrepCurve(solidToShape(api, comp), { solid: comp })
  } finally {
    for (const h of [...owned]) releaseOwned(owned, h)
  }
}

/**
 * Recursively unfold `face` / `compound` inputs into faces (TopoDS_Iterator direct
 * children only — never `getSubShapes('face')`, which would bypass the rejection
 * of compounds containing solids/shells). Derived child handles go into `derived`.
 */
function collectInputFaces(
  api: ReturnType<typeof getBrepApi>,
  raw: ReturnType<typeof getOcctKernel>,
  inputH: BrepHandle,
  out: BrepHandle[],
  derived: Set<BrepHandle>,
): void {
  const st = String(api.shapeType(inputH)).toLowerCase()
  if (st === 'face') {
    out.push(inputH)
    return
  }
  if (st === 'compound') {
    const children = fromOcctShapeHandles(raw.iterShapes(inputH as never))
    if (children.length === 0) {
      throw faijsError('E_FACEON_INPUT_NOT_FACE', 'faceOn input compound has no faces', {
        hint: 'faceOn 的输入必须是 face（或由 face 组成的 compound，例如复合文字轮廓）；实体/壳请先取面。',
      })
    }
    for (const c of children) {
      derived.add(c)
      collectInputFaces(api, raw, c, out, derived)
    }
    return
  }
  throw faijsError('E_FACEON_INPUT_NOT_FACE', `faceOn input must be a face (or compound of faces), got ${st}`, {
    hint: 'faceOn 的输入必须是 face（或由 face 组成的 compound，例如复合文字轮廓）；实体/壳请先取面。',
  })
}

function faceOnBrep(host: Shape, faces: Shape | Shape[], opts?: EdgeOnOptions): Shape {
  const api = getBrepApi()
  const raw = getOcctKernel()
  const hostFace = requireSingleHostFace(host, 'faceOn')
  const list = asList(faces, 'faceOn', 'faces')
  const owned = new Set<BrepHandle>()
  try {
    const built: BrepHandle[] = []
    for (let i = 0; i < list.length; i++) {
      const fh = handleOf(list[i]!, 'faceOn', `faces[${i}]`)
      const itemOwned = new Set<BrepHandle>()
      try {
        const itemOut: BrepHandle[] = []
        // itemOwned doubles as the `derived` set so child handles are released even if recursion throws midway.
        collectInputFaces(api, raw, fh, itemOut, itemOwned)
        for (const itemFaceH of itemOut) {
          const outerRaw = fromOcctShapeHandle(raw.outerWire(itemFaceH as never))
          itemOwned.add(outerRaw)
          const outerBuilt = buildWireOnFace(hostFace, outerRaw, opts)
          itemOwned.add(outerBuilt)
          const outerFixed = fixWireOnFaceBrep(outerBuilt, hostFace)
          itemOwned.add(outerFixed)
          // FAI-3：按拓扑同一性（isSame）排除外环，不再依赖数值 hashCode 碰撞风险。
          const allWires = api.getSubShapes(itemFaceH, 'wire')
          for (const w of allWires) itemOwned.add(w)
          const innerWires = allWires.filter((w) => {
            try { return !api.isSame(w, outerRaw) } catch { return true }
          })
          const holes: BrepHandle[] = []
          for (const w of innerWires) {
            const wBuilt = buildWireOnFace(hostFace, w, opts)
            itemOwned.add(wBuilt)
            const wFixed = fixWireOnFaceBrep(wBuilt, hostFace)
            itemOwned.add(wFixed)
            holes.push(wFixed)
          }
          let f = fromOcctShapeHandle(raw.makeFaceOnSurface(hostFace as never, outerFixed as never))
          itemOwned.add(f)
          if (holes.length > 0) {
            const fh2 = api.addHolesInFace(f, holes)
            itemOwned.add(fh2)
            f = fh2
          }
          const fh3 = orientOnHostCenter(api, hostFace, f)
          if (fh3 !== f) itemOwned.add(fh3)
          f = fh3
          itemOwned.delete(f)
          owned.add(f)
          built.push(f)
        }
      } finally {
        for (const h of [...itemOwned]) releaseOwned(itemOwned, h)
      }
    }
    if (built.length === 1) {
      const finalH = built[0]!
      owned.delete(finalH)
      return fromBrepFace(solidToShape(api, finalH), { solid: finalH })
    }
    const comp = api.makeCompound(built)
    owned.add(comp)
    owned.delete(comp)
    return fromBrep(solidToShape(api, comp), { solid: comp })
  } finally {
    for (const h of [...owned]) releaseOwned(owned, h)
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// op definitions
// ─────────────────────────────────────────────────────────────────────────────

const WIRE_ON_ARG_KEYS = ['tol', 'samples', 'strictTolerance', 'periodic', 'adaptive', 'maxSamples']
const WIRE_ON_SCHEMA = {
  tol: 'number?',
  samples: 'number?',
  strictTolerance: 'boolean?',
  periodic: 'boolean?',
  adaptive: 'boolean?',
  maxSamples: 'number?',
} as const

/**
 * Map one or more edges onto a host face surface: curve `(x, y)` is read as host
 * `(u, v)` and interpolated natively in the host UV domain into a pcurve edge.
 *
 * Also accepts a UV point list `[[u, v], ...]` as direct input (interpolated on
 * the host surface without reading a 3D edge). `adaptive: true` subdivides the
 * parameter intervals using posterior `projectPointOnEdge` deviation.
 * @group 创建
 * @inputs 2
 * @async true
 * @qual ok
 * @name edgeOn
 * @note 平台 op：仅 occt 引擎（occt-wasm 原生 interpolateUVCurveOnSurface / projectPointOnEdge）。
 *       宿主必须是唯一面；Shape 输入按 (x,y) 读作宿主 UV；UV 点列入参直接作宿主 UV。
 *       地图塌缩/退化抛 E_EDGE_ON_DEGENERATE；超容差 strictTolerance=true 抛 E_WIREON_TOLERANCE_EXCEEDED，
 *       否则发 W_WIREON_TOLERANCE_EXCEEDED 诊断。
 * @returns Shape 生成的边（单边直接返回，多条边返回 Compound）。
 * @param hostFace - 宿主面（承载曲面）。type:Shape required:true
 * @param edges - 输入边或边数组（或 UV 点列 `[[u,v],...]`）。type:Shape|Shape[]|UvPoint[] required:true
 * @param options - 采样、容差、周期与自适应选项。type:EdgeOnOptions required:false
 * @param options.tol - 3D 模型空间最大允许偏差（长度量纲 mm，非 UV）；超限发 W_WIREON_TOLERANCE_EXCEEDED 或抛 E_WIREON_TOLERANCE_EXCEEDED。type:number 默认 1e-6
 * @param options.samples - 每条边的采样区间数（adaptive 时初始根区间数）。type:number 默认 20
 * @param options.strictTolerance - true 时超差直接抛 E_WIREON_TOLERANCE_EXCEEDED。type:boolean 默认 false
 * @param options.periodic - 仅 UV 点列输入生效：true 按周期闭合插值（至少 3 点且首尾不重复）。type:boolean 默认 false
 * @param options.adaptive - true 启用 UV pcurve 自适应二分细分（仅 Shape 输入）。type:boolean 默认 false
 * @param options.maxSamples - 自适应叶子区间上限（adaptive:true 时至少 3）。type:number 默认 Math.max(4096, samples*256)
 * @example
 * const e = await cad.edgeOn(hostFace, cad.edge([0,0,0],[0,10,0]))
 * @example
 * const p = await cad.edgeOn(hostFace, [[0.2,1],[0.8,1],[0.8,3]], { periodic: false })
 */
export const edgeOn = defineOp({
  name: 'edgeOn',
  partial: true,
  brep(hostFace: Shape, edges: Shape | Shape[] | ReadonlyArray<UvPoint>, opts?: EdgeOnOptions) {
    return edgeOnBrep(hostFace, edges, opts)
  },
  kernel: 'occt',
  argNames: ['hostFace', 'edges', 'opts'],
  argKeys: WIRE_ON_ARG_KEYS,
  schema: WIRE_ON_SCHEMA,
  paramDims: { tol: 'length', samples: 'plain', maxSamples: 'plain' },
})

/**
 * Map one or more wires (or edges) onto a host face surface: each edge is mapped
 * by reading its `(x, y)` as host `(u, v)` into a native pcurve edge, then
 * healed by ShapeFix into a valid wire on the host.
 * @group 创建
 * @inputs 2
 * @async true
 * @qual ok
 * @name wireOn
 * @note 平台 op：仅 occt 引擎。宿主必须是唯一面；输入 wire/边按 (x,y) 读作宿主 UV。
 *       与 edgeOn 共享采样、容差、adaptive 选项；超差按 strictTolerance 抛错或告警。
 * @returns Shape 生成的 wire（单 wire 直接返回，多 wire 返回 Compound）。
 * @param hostFace - 宿主面（承载曲面）。type:Shape required:true
 * @param wires - 输入 wire 或 wire 数组。type:Shape|Shape[] required:true
 * @param options - 采样、容差、周期与自适应选项。type:EdgeOnOptions required:false
 * @param options.tol - 3D 模型空间最大允许偏差（长度量纲 mm）；超限发 W_WIREON_TOLERANCE_EXCEEDED 或抛 E_WIREON_TOLERANCE_EXCEEDED。type:number 默认 1e-6
 * @param options.samples - 每条边的采样区间数（adaptive 时初始根区间数）。type:number 默认 20
 * @param options.strictTolerance - true 时超差直接抛错。type:boolean 默认 false
 * @param options.periodic - 仅 edgeOn UV 点列生效，本 op 忽略。type:boolean 默认 false
 * @param options.adaptive - true 启用 UV pcurve 自适应二分细分。type:boolean 默认 false
 * @param options.maxSamples - 自适应叶子区间上限（adaptive:true 时至少 3）。type:number 默认 Math.max(4096, samples*256)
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
  argKeys: WIRE_ON_ARG_KEYS,
  schema: WIRE_ON_SCHEMA,
  paramDims: { tol: 'length', samples: 'plain', maxSamples: 'plain' },
})

/**
 * Build faces on a host surface from planar face inputs by reinterpreting their
 * boundary XY coordinates as host UV coordinates.
 *
 * 与 `cad.faceOnSurface` / `cad.nonPlanarFace` 的区别：本 op 的输入是**平面 Face**（其边界
 * XY 被当作宿主 UV 映射到曲面），天然支持内孔（平面 face 的多个 wire）；若手上是真实落在
 * 曲面上的 3D 空间环，用 `cad.faceOnSurface(hostFace, wire, { holes })`；`cad.nonPlanarFace`
 * 只由空间 wire 求自由填充面、不指定宿主曲面。也接受由 Face 组成的 compound（逐面展开）。
 * 反例：把空间圆环直接传给 `cad.faceOn(host, circle3d)` 期待贴到球面 —— `faceOn` 只收 Face
 * 且把 X/Y 当 UV；空间环请用 `cad.faceOnSurface(hostFace, wire)`。
 * 方向：内部按面带符号的面积质心处法向对齐宿主（失败发 `W_FACEON_ORIENT_UNVERIFIED` 诊断，不静默）。
 * @group 创建
 * @inputs 2
 * @async true
 * @qual ok
 * @name faceOn
 * @note 平台 op：仅 occt 引擎。宿主必须是唯一面；输入必须是 Face 或仅含 Face 的 compound。
 * @returns Shape 生成的面（单面直接返回，多面返回 Compound）。
 * @param hostFace - 宿主面（承载曲面）。type:Shape required:true
 * @param faces - 输入面或面数组（其边界 XY 作为宿主 UV）。type:Shape|Shape[] required:true
 * @param options - 采样、容差、周期与自适应选项。type:EdgeOnOptions required:false
 * @param options.tol - 3D 模型空间最大允许偏差（长度量纲 mm）；超限发 W_WIREON_TOLERANCE_EXCEEDED 或抛 E_WIREON_TOLERANCE_EXCEEDED。type:number 默认 1e-6
 * @param options.samples - 每条边的采样区间数（adaptive 时初始根区间数）。type:number 默认 20
 * @param options.strictTolerance - true 时超差直接抛错。type:boolean 默认 false
 * @param options.periodic - 仅 edgeOn UV 点列生效，本 op 忽略。type:boolean 默认 false
 * @param options.adaptive - true 启用 UV pcurve 自适应二分细分。type:boolean 默认 false
 * @param options.maxSamples - 自适应叶子区间上限（adaptive:true 时至少 3）。type:number 默认 Math.max(4096, samples*256)
 * @example
 * const f = await cad.faceOn(curvedHost, planarFace)
 */
export const faceOn = defineOp({
  name: 'faceOn',
  partial: true,
  brep(hostFace: Shape, faces: Shape | Shape[], options?: EdgeOnOptions) {
    return faceOnBrep(hostFace, faces, options)
  },
  kernel: 'occt',
  argNames: ['host', 'faces', 'opts'],
  argKeys: WIRE_ON_ARG_KEYS,
  schema: WIRE_ON_SCHEMA,
  paramDims: { tol: 'length', samples: 'plain', maxSamples: 'plain' },
})
