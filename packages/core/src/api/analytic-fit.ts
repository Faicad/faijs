/**
 * api/analytic-fit — B 样条/自由曲线的按容差解析近似（纯只读、纯数据返回）。
 *
 * 目标：STEP 逆向时很多过渡边/面被转成 B 样条，但实际几何就是圆弧 / 平面 / 圆柱。
 * 提供 `approximateEdge` / `approximateFace`：按 `maxDeviation` 采样拟合解析图元，
 * 返回实测最大偏差、样本数与是否超差。结果显式标 `approximate: true`；超差时
 * `fitted: 'none'` 且 `keepBspline: true`，提示调用方保留原 B 样条，不冒充精确原件。
 *
 * 命名刻意避开已废弃的 `cad.approximateCurve` / `cad.approximatePoints`（点列拟合
 * B 样条），本模块是反方向：B 样条 → 解析图元。
 */

import type { Shape, Vec3 } from '../shape/types'
import type { BrepEngineApi } from '../brep/engine/primitives'
import type { BrepHandle } from '../brep/engine/types'
import { brepOf } from '../shape'
import { getBrepApi } from '../brep/handle-bridge'
import { faijsError } from './faijs-error'

/** 解析近似选项。 */
export interface AnalyticFitOptions {
  /** 允许最大偏差（mm）。缺省 1e-3；必须 > 0。 */
  maxDeviation?: number
  /** 采样点数：边为沿曲线点数（缺省 65，≥5），面为每方向点数（缺省 17，≥3）。 */
  sampleCount?: number
}

/** 边解析近似结果（显式 approximate 标记，不冒充精确原件）。 */
export interface EdgeAnalyticFit {
  approximate: true
  target: 'edge'
  index: number
  /** 原边内核曲线类型（line / circle / bspline / …）。 */
  curveKind: string
  /** 拟合命中的解析类型；超差为 'none'。 */
  fitted: 'line' | 'circle' | 'none'
  /** 直线拟合参数（fitted === 'line' 时给出）。 */
  line?: { point: Vec3; direction: Vec3; length: number }
  /** 圆弧拟合参数（fitted === 'circle' 时给出；角度为弧度）。 */
  circle?: {
    center: Vec3
    axis: Vec3
    radius: number
    startAngle: number
    endAngle: number
    closed: boolean
  }
  /** 实测最大偏差（mm；fitted === 'none' 时取候选最小值）。 */
  maxDeviation: number
  /** 请求的容差上限（mm）。 */
  tolerance: number
  sampleCount: number
  /** 是否满足 maxDeviation <= tolerance。 */
  withinTolerance: boolean
  /** 超差时必须保留原 B 样条（fitted === 'none'）。 */
  keepBspline: boolean
  /** 各候选的实测偏差。 */
  attempts?: Array<{ kind: 'line' | 'circle'; maxDeviation: number }>
}

/** 面解析近似结果（显式 approximate 标记，不冒充精确原件）。 */
export interface FaceAnalyticFit {
  approximate: true
  target: 'face'
  index: number
  /** 原面内核曲面类型（plane / cylinder / bspline / …）。 */
  surfaceType: string
  /** 拟合命中的解析类型；超差为 'none'。 */
  fitted: 'plane' | 'cylinder' | 'none'
  /** 平面拟合参数（fitted === 'plane' 时给出）。 */
  plane?: { point: Vec3; normal: Vec3 }
  /** 圆柱拟合参数（fitted === 'cylinder' 时给出）。 */
  cylinder?: { point: Vec3; axis: Vec3; radius: number }
  /** 实测最大偏差（mm；fitted === 'none' 时取候选最小值）。 */
  maxDeviation: number
  /** 请求的容差上限（mm）。 */
  tolerance: number
  sampleCount: number
  /** 是否满足 maxDeviation <= tolerance。 */
  withinTolerance: boolean
  /** 超差时必须保留原 B 样条（fitted === 'none'）。 */
  keepBspline: boolean
  /** 各候选的实测偏差。 */
  attempts?: Array<{ kind: 'plane' | 'cylinder'; maxDeviation: number }>
}

const DEFAULT_TOL = 1e-3

function toVec3(p: { x: number; y: number; z: number }): Vec3 {
  return [p.x, p.y, p.z]
}
function vSub(a: Vec3, b: Vec3): Vec3 { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]] }
function vAdd(a: Vec3, b: Vec3): Vec3 { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]] }
function vScale(a: Vec3, s: number): Vec3 { return [a[0] * s, a[1] * s, a[2] * s] }
function vDot(a: Vec3, b: Vec3): number { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }
function vCross(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
function vLen(a: Vec3): number { return Math.hypot(a[0], a[1], a[2]) }
function vNorm(a: Vec3): Vec3 | null {
  const l = vLen(a)
  return l > 1e-14 ? [a[0] / l, a[1] / l, a[2] / l] : null
}
function vDist(a: Vec3, b: Vec3): number { return vLen(vSub(a, b)) }

function centroid(points: Vec3[]): Vec3 {
  let x = 0, y = 0, z = 0
  for (const p of points) { x += p[0]; y += p[1]; z += p[2] }
  const n = Math.max(points.length, 1)
  return [x / n, y / n, z / n]
}

function covariance(points: Vec3[], mean: Vec3): number[][] {
  const m = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ]
  for (const p of points) {
    const d = vSub(p, mean)
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) m[i]![j]! += d[i]! * d[j]!
    }
  }
  return m
}

/** 3×3 对称矩阵 Jacobi 特征分解，返回最小特征值对应单位特征向量。 */
function smallestEigenvectorSym3(matrix: number[][]): Vec3 | null {
  const a = matrix.map((row) => row.slice())
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ]
  for (let sweep = 0; sweep < 24; sweep++) {
    let p = 0, q = 1, maxOff = 0
    for (let i = 0; i < 3; i++) {
      for (let j = i + 1; j < 3; j++) {
        const val = Math.abs(a[i]![j]!)
        if (val > maxOff) { maxOff = val; p = i; q = j }
      }
    }
    if (maxOff < 1e-15) break
    const app = a[p]![p]!, aqq = a[q]![q]!, apq = a[p]![q]!
    const theta = 0.5 * Math.atan2(2 * apq, aqq - app)
    const c = Math.cos(theta), s = Math.sin(theta)
    // A' = R^T A R, R 在 (p,q) 平面旋转；同时 V' = V R。
    for (let k = 0; k < 3; k++) {
      const akp = a[k]![p]!, akq = a[k]![q]!
      a[k]![p] = c * akp - s * akq
      a[k]![q] = s * akp + c * akq
    }
    for (let k = 0; k < 3; k++) {
      const apk = a[p]![k]!, aqk = a[q]![k]!
      a[p]![k] = c * apk - s * aqk
      a[q]![k] = s * apk + c * aqk
    }
    for (let k = 0; k < 3; k++) {
      const vkp = v[k]![p]!, vkq = v[k]![q]!
      v[k]![p] = c * vkp - s * vkq
      v[k]![q] = s * vkp + c * vkq
    }
  }
  let minIdx = 0
  for (let i = 1; i < 3; i++) if (a[i]![i]! < a[minIdx]![minIdx]!) minIdx = i
  return vNorm([v[0]![minIdx]!, v[1]![minIdx]!, v[2]![minIdx]!])
}

/** 3×3 线性方程组高斯消元（列主元）；奇异返回 null。 */
function solve3x3(m: number[][], b: number[]): number[] | null {
  const a = m.map((row, i) => [...row, b[i]!])
  for (let col = 0; col < 3; col++) {
    let pivot = col
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r
    }
    if (Math.abs(a[pivot]![col]!) < 1e-14) return null
    if (pivot !== col) {
      const tmp = a[col]!
      a[col] = a[pivot]!
      a[pivot] = tmp
    }
    const div = a[col]![col]!
    for (let c = col; c < 4; c++) a[col]![c]! /= div
    for (let r = 0; r < 3; r++) {
      if (r === col) continue
      const factor = a[r]![col]!
      if (factor === 0) continue
      for (let c = col; c < 4; c++) a[r]![c]! -= factor * a[col]![c]!
    }
  }
  return [a[0]![3]!, a[1]![3]!, a[2]![3]!]
}

interface CircleFit2D { cx: number; cy: number; radius: number }

/** Kåsa 代数圆拟合：x²+y² = A x + B y + C。 */
function fitCircle2D(points: Array<[number, number]>): CircleFit2D | null {
  const m = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ]
  const b = [0, 0, 0]
  for (const [x, y] of points) {
    const r2 = x * x + y * y
    const row = [2 * x, 2 * y, 1]
    for (let i = 0; i < 3; i++) {
      b[i]! += row[i]! * r2
      for (let j = 0; j < 3; j++) m[i]![j]! += row[i]! * row[j]!
    }
  }
  const sol = solve3x3(m, b)
  if (!sol) return null
  const cx = sol[0]!
  const cy = sol[1]!
  const r2 = sol[2]! + cx * cx + cy * cy
  if (!(r2 > 1e-18)) return null
  return { cx, cy, radius: Math.sqrt(r2) }
}

function maxLineDeviation(points: Vec3[]): { point: Vec3; direction: Vec3; length: number; maxDeviation: number } | null {
  const p0 = points[0]!
  let p1 = points[points.length - 1]!
  if (vDist(p0, p1) < 1e-12) {
    // 闭合/退化：找距离首点最远的采样点作为弦
    let best = -1
    for (let i = 1; i < points.length; i++) {
      const d = vDist(p0, points[i]!)
      if (d > best) { best = d; p1 = points[i]! }
    }
    if (best < 1e-12) return null
  }
  const dir = vNorm(vSub(p1, p0))
  if (!dir) return null
  let maxDev = 0
  for (const p of points) {
    const d = vSub(p, p0)
    const along = vDot(d, dir)
    const perp = vSub(d, vScale(dir, along))
    const dist = vLen(perp)
    if (dist > maxDev) maxDev = dist
  }
  return { point: p0, direction: dir, length: vDist(p0, p1), maxDeviation: maxDev }
}

interface CircleFit3D {
  center: Vec3
  axis: Vec3
  radius: number
  startAngle: number
  endAngle: number
  closed: boolean
  maxDeviation: number
}

function fitCircle3D(points: Vec3[]): CircleFit3D | null {
  if (points.length < 3) return null
  const mean = centroid(points)
  // 平面法向：协方差最小特征向量（对圆弧/整圆都稳健）
  let normal = smallestEigenvectorSym3(covariance(points, mean))
  if (!normal) {
    // 退化兜底：取任意非共线三点叉积
    const a = vSub(points[1]!, points[0]!)
    const b = vSub(points[2]!, points[0]!)
    normal = vNorm(vCross(a, b))
  }
  if (!normal) return null
  // 平面内正交基 u, v
  const ref = Math.abs(normal[0]) < 0.9 ? [1, 0, 0] as Vec3 : [0, 1, 0] as Vec3
  const u = vNorm(vCross(normal, ref))
  if (!u) return null
  const v = vNorm(vCross(normal, u))
  if (!v) return null
  const uv = points.map((p) => {
    const d = vSub(p, mean)
    return [vDot(d, u), vDot(d, v)] as [number, number]
  })
  const fit = fitCircle2D(uv)
  if (!fit) return null
  const center = vAdd(mean, vAdd(vScale(u, fit.cx), vScale(v, fit.cy)))
  let maxDev = 0
  let prevAngle = 0
  let sweep = 0
  const angles: number[] = []
  for (let i = 0; i < points.length; i++) {
    const d = vSub(points[i]!, center)
    const radial = vLen(d)
    const dev = Math.abs(radial - fit.radius)
    if (dev > maxDev) maxDev = dev
    const ang = Math.atan2(vDot(d, v), vDot(d, u))
    angles.push(ang)
    if (i > 0) {
      let delta = ang - prevAngle
      while (delta > Math.PI) delta -= 2 * Math.PI
      while (delta < -Math.PI) delta += 2 * Math.PI
      sweep += delta
    }
    prevAngle = ang
  }
  const startAngle = angles[0]!
  const endAngle = startAngle + sweep
  const closed = Math.abs(Math.abs(sweep) - 2 * Math.PI) <= 0.05
  return { center, axis: normal, radius: fit.radius, startAngle, endAngle, closed, maxDeviation: maxDev }
}

function readEdgeByIndex(api: BrepEngineApi, shape: Shape, index: number): { edge: BrepHandle; curveKind: string } {
  const h0 = brepOf(shape) as BrepHandle | undefined
  if (h0 === undefined) {
    throw faijsError('E_SHAPE_TYPE_NO_BREP', 'approximateEdge requires a BREP handle (mesh-only shape has none)', { hint: '该 op 需要精确 BREP 实体，不能传仅有三角网格的 shape；先回到 cad 几何或改用 cad_mesh 网格能力。' })
  }
  const edges = api.getSubShapes(h0, 'edge' as never)
  try {
    if (!Number.isInteger(index) || index < 0 || index >= edges.length) {
      throw faijsError('E_APPROXIMATE_EDGE_INDEX', `edge index ${index} out of range [0, ${edges.length - 1}]`, { hint: '边的下标越界：请按近似结果的边列表长度（0 到边数减一）传入有效下标。' })
    }
    const edge = edges[index]!
    // 把目标边以外的句柄都还掉；目标边由调用方在 finally 里释放。
    for (let i = 0; i < edges.length; i++) {
      if (i !== index) { try { api.release(edges[i]!) } catch { /* ignore */ } }
    }
    return { edge, curveKind: api.curveType(edge) }
  } catch (e) {
    for (let i = 0; i < edges.length; i++) { try { api.release(edges[i]!) } catch { /* ignore */ } }
    throw e
  }
}

function readFaceByIndex(api: BrepEngineApi, shape: Shape, index: number): { face: BrepHandle; surfaceType: string } {
  const h0 = brepOf(shape) as BrepHandle | undefined
  if (h0 === undefined) {
    throw faijsError('E_SHAPE_TYPE_NO_BREP', 'approximateFace requires a BREP handle (mesh-only shape has none)', { hint: '该 op 需要精确 BREP 实体，不能传仅有三角网格的 shape；先回到 cad 几何或改用 cad_mesh 网格能力。' })
  }
  const faces = api.getSubShapes(h0, 'face' as never)
  try {
    if (!Number.isInteger(index) || index < 0 || index >= faces.length) {
      throw faijsError('E_APPROXIMATE_FACE_INDEX', `face index ${index} out of range [0, ${faces.length - 1}]`, { hint: '面的下标越界：请按近似结果的面列表长度（0 到面数减一）传入有效下标。' })
    }
    const face = faces[index]!
    for (let i = 0; i < faces.length; i++) {
      if (i !== index) { try { api.release(faces[i]!) } catch { /* ignore */ } }
    }
    return { face, surfaceType: api.surfaceType(face) }
  } catch (e) {
    for (let i = 0; i < faces.length; i++) { try { api.release(faces[i]!) } catch { /* ignore */ } }
    throw e
  }
}

function resolveTolerance(options?: AnalyticFitOptions): number {
  const tol = options?.maxDeviation ?? DEFAULT_TOL
  if (!Number.isFinite(tol) || tol <= 0) {
    throw faijsError('E_ANALYTIC_FIT_BAD_INPUT', `maxDeviation must be a positive finite number (mm), got ${JSON.stringify(tol)}`, { hint: '近似拟合参数不合法：maxDeviation 传正有限毫米数，sampleCount 传 >=5 的整数。' })
  }
  return tol
}

/**
 * 按容差把选定边近似为解析直线/圆弧；超差返回 `fitted:'none'` 并提示保留 B 样条。
 *
 * 只读、纯数据返回。采样沿曲线参数域 [a, b] 均匀取点（`sampleCount` 缺省 65），
 * 先试直线再试圆（Kåsa 代数圆拟合 + 最小二乘平面）。结果恒带 `approximate: true`
 * 与实测偏差，不冒充精确原件。角度字段为弧度。
 *
 * @group 测量
 * @inputs 1
 * @async false
 * @qual ok
 * @name approximateEdge
 * @note 命名避开已废弃的 `cad.approximateCurve`（点列拟合 B 样条）；本函数方向相反。
 * @returns object `{ approximate: true, target: 'edge', index, curveKind, fitted, line?, circle?, maxDeviation, tolerance, sampleCount, withinTolerance, keepBspline, attempts? }`。
 * @param shape - 含目标边的形状。type:Shape required:true
 * @param index - 目标边下标（`cad.edgeDetails` 的 index）。type:number required:true
 * @param options - `{ maxDeviation?: number; sampleCount?: number }`。type:object required:false
 * @example
 * const fit = cad.approximateEdge(part0, 3, { maxDeviation: 0.01 })
 * if (fit.fitted === 'circle' && fit.withinTolerance) console.log(fit.circle?.radius)
 */
export function approximateEdge(shape: Shape, index: number, options?: AnalyticFitOptions): EdgeAnalyticFit {
  const tol = resolveTolerance(options)
  const n = options?.sampleCount ?? 65
  if (!Number.isInteger(n) || n < 5) {
    throw faijsError('E_ANALYTIC_FIT_BAD_INPUT', `sampleCount must be an integer >= 5, got ${JSON.stringify(n)}`, { hint: '近似拟合参数不合法：maxDeviation 传正有限毫米数，sampleCount 传 >=5 的整数。' })
  }
  const api = getBrepApi()
  const { edge, curveKind } = readEdgeByIndex(api, shape, index)
  try {
    const { first: a, last: b } = api.curveParameters(edge)
    const points: Vec3[] = []
    for (let i = 0; i < n; i++) {
      const t = n === 1 ? a : a + ((b - a) * i) / (n - 1)
      points.push(toVec3(api.curvePointAtParam(edge, t)))
    }
    const line = maxLineDeviation(points)
    const circle = fitCircle3D(points)
    const attempts: Array<{ kind: 'line' | 'circle'; maxDeviation: number }> = []
    if (line) attempts.push({ kind: 'line', maxDeviation: line.maxDeviation })
    if (circle) attempts.push({ kind: 'circle', maxDeviation: circle.maxDeviation })

    const base: EdgeAnalyticFit = {
      approximate: true,
      target: 'edge',
      index,
      curveKind,
      fitted: 'none',
      maxDeviation: attempts.length > 0 ? Math.min(...attempts.map((x) => x.maxDeviation)) : Infinity,
      tolerance: tol,
      sampleCount: n,
      withinTolerance: false,
      keepBspline: true,
    }
    if (line && line.maxDeviation <= tol) {
      return {
        ...base,
        fitted: 'line',
        line: { point: line.point, direction: line.direction, length: line.length },
        maxDeviation: line.maxDeviation,
        withinTolerance: true,
        keepBspline: false,
        attempts,
      }
    }
    if (circle && circle.maxDeviation <= tol) {
      return {
        ...base,
        fitted: 'circle',
        circle: {
          center: circle.center,
          axis: circle.axis,
          radius: circle.radius,
          startAngle: circle.startAngle,
          endAngle: circle.endAngle,
          closed: circle.closed,
        },
        maxDeviation: circle.maxDeviation,
        withinTolerance: true,
        keepBspline: false,
        attempts,
      }
    }
    return { ...base, attempts }
  } finally {
    try { api.release(edge) } catch { /* ignore */ }
  }
}

function fitPlane(points: Vec3[], normals: Vec3[]): { point: Vec3; normal: Vec3; maxDeviation: number } | null {
  if (points.length < 3) return null
  const mean = centroid(points)
  let normal = smallestEigenvectorSym3(covariance(points, mean))
  if (!normal) return null
  // 对齐平均外法向（仅定号，不改平面）
  let avgNormal: Vec3 = [0, 0, 0]
  for (const n of normals) avgNormal = vAdd(avgNormal, n)
  if (vDot(normal, avgNormal) < 0) normal = vScale(normal, -1)
  let maxDev = 0
  for (const p of points) {
    const dev = Math.abs(vDot(normal, vSub(p, mean)))
    if (dev > maxDev) maxDev = dev
  }
  return { point: mean, normal, maxDeviation: maxDev }
}

function fitCylinder(
  points: Vec3[],
  normals: Vec3[],
): { point: Vec3; axis: Vec3; radius: number; maxDeviation: number } | null {
  if (points.length < 3 || normals.length < 3) return null
  const normalMean = centroid(normals)
  // 圆柱面法向都垂直于轴线 ⇒ 法向协方差最小特征向量 = 轴线方向
  const axis = smallestEigenvectorSym3(covariance(normals, normalMean))
  if (!axis) return null
  const ref = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] as Vec3 : [0, 1, 0] as Vec3
  const u = vNorm(vCross(axis, ref))
  if (!u) return null
  const v = vNorm(vCross(axis, u))
  if (!v) return null
  const pointMean = centroid(points)
  const uv = points.map((p) => {
    const d = vSub(p, pointMean)
    return [vDot(d, u), vDot(d, v)] as [number, number]
  })
  const fit = fitCircle2D(uv)
  if (!fit) return null
  const center = vAdd(pointMean, vAdd(vScale(u, fit.cx), vScale(v, fit.cy)))
  let maxDev = 0
  for (const p of points) {
    const d = vSub(p, center)
    const along = vDot(d, axis)
    const radial = vLen(vSub(d, vScale(axis, along)))
    const dev = Math.abs(radial - fit.radius)
    if (dev > maxDev) maxDev = dev
  }
  return { point: center, axis, radius: fit.radius, maxDeviation: maxDev }
}

/**
 * 按容差把选定面近似为解析平面/圆柱；超差返回 `fitted:'none'` 并提示保留 B 样条。
 *
 * 只读、纯数据返回。在面 UV 参数域均匀采样 `sampleCount × sampleCount` 个点并取
 * 表面法向（`sampleCount` 缺省 17）：先拟合平面（点云 PCA），超差再拟合圆柱（法向
 * PCA 定轴 + 轴向投影 Kåsa 圆拟合）。结果恒带 `approximate: true` 与实测偏差，不冒充
 * 精确原件。
 *
 * @group 测量
 * @inputs 1
 * @async false
 * @qual ok
 * @name approximateFace
 * @returns object `{ approximate: true, target: 'face', index, surfaceType, fitted, plane?, cylinder?, maxDeviation, tolerance, sampleCount, withinTolerance, keepBspline, attempts? }`。
 * @param shape - 含目标面的形状。type:Shape required:true
 * @param index - 目标面下标（`cad.faceDetails` 的 index）。type:number required:true
 * @param options - `{ maxDeviation?: number; sampleCount?: number }`。type:object required:false
 * @example
 * const fit = cad.approximateFace(part0, 2, { maxDeviation: 0.01 })
 * if (fit.fitted === 'cylinder' && fit.withinTolerance) console.log(fit.cylinder?.radius)
 */
export function approximateFace(shape: Shape, index: number, options?: AnalyticFitOptions): FaceAnalyticFit {
  const tol = resolveTolerance(options)
  const n = options?.sampleCount ?? 17
  if (!Number.isInteger(n) || n < 3) {
    throw faijsError('E_ANALYTIC_FIT_BAD_INPUT', `sampleCount must be an integer >= 3, got ${JSON.stringify(n)}`, { hint: '近似拟合参数不合法：maxDeviation 传正有限毫米数，sampleCount 传 >=5 的整数。' })
  }
  const api = getBrepApi()
  const { face, surfaceType } = readFaceByIndex(api, shape, index)
  try {
    const ub = api.uvBounds(face)
    const points: Vec3[] = []
    const normals: Vec3[] = []
    for (let i = 0; i < n; i++) {
      const u = ub.uMin + ((ub.uMax - ub.uMin) * i) / (n - 1)
      for (let j = 0; j < n; j++) {
        const v = ub.vMin + ((ub.vMax - ub.vMin) * j) / (n - 1)
        points.push(toVec3(api.pointOnSurface(face, u, v)))
        let normal: Vec3 = [0, 0, 1]
        try {
          const nv = api.surfaceNormal(face, u, v)
          const normalized = vNorm([nv.x, nv.y, nv.z])
          if (normalized) normal = normalized
        } catch { /* keep default */ }
        normals.push(normal)
      }
    }
    const plane = fitPlane(points, normals)
    const cylinder = fitCylinder(points, normals)
    const attempts: Array<{ kind: 'plane' | 'cylinder'; maxDeviation: number }> = []
    if (plane) attempts.push({ kind: 'plane', maxDeviation: plane.maxDeviation })
    if (cylinder) attempts.push({ kind: 'cylinder', maxDeviation: cylinder.maxDeviation })

    const base: FaceAnalyticFit = {
      approximate: true,
      target: 'face',
      index,
      surfaceType,
      fitted: 'none',
      maxDeviation: attempts.length > 0 ? Math.min(...attempts.map((x) => x.maxDeviation)) : Infinity,
      tolerance: tol,
      sampleCount: n * n,
      withinTolerance: false,
      keepBspline: true,
    }
    if (plane && plane.maxDeviation <= tol) {
      return {
        ...base,
        fitted: 'plane',
        plane: { point: plane.point, normal: plane.normal },
        maxDeviation: plane.maxDeviation,
        withinTolerance: true,
        keepBspline: false,
        attempts,
      }
    }
    if (cylinder && cylinder.maxDeviation <= tol) {
      return {
        ...base,
        fitted: 'cylinder',
        cylinder: { point: cylinder.point, axis: cylinder.axis, radius: cylinder.radius },
        maxDeviation: cylinder.maxDeviation,
        withinTolerance: true,
        keepBspline: false,
        attempts,
      }
    }
    return { ...base, attempts }
  } finally {
    try { api.release(face) } catch { /* ignore */ }
  }
}