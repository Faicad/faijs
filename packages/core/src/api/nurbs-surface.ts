/**
 * api nurbs-surface — 极点 / 权重 / 节点 / 重数 / 次数精确构造 NURBS 曲面。
 *
 * 平台 op：`kernel: 'occt'`（直接走 occt-wasm 原生 `nurbsSurface`，L1 无对应
 * 曲面构造成员；smlib 无等价能力）。
 *
 * @platform occt — 本文件 import occt-kernel（getOcctKernel 直调原生 nurbsSurface），
 * 守卫①要求平台 import 自证身份。
 *
 * 与 `cad.interpolateSurface` 的边界：本 op 是精确数学定义数据 → 面，不拟合、
 * 不重采样、不改 degree/knots；点阵生成曲面请用 `cad.interpolateSurface`。
 */

import type { Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import { solidToShape } from '../brep/brep-ops'
import { getBrepApi } from '../brep/handle-bridge'
import { fromBrepFace } from '../shape'
import { defineOp } from '../sdk'
import { getOcctKernel } from '../occt-kernel/occtKernel'
import { FaijsError, faijsError } from './faijs-error'
import { unperiodizeSurfaceOptions } from './nurbs/unperiodize'

/** `cad.nurbsSurface` 参数（与 `cad.faceDetails().params.bspline` 同构）。 */
export interface NurbsSurfaceOptions {
  /** U 方向次数（整数 >= 1）。 */
  degreeU: number
  /** V 方向次数（整数 >= 1）。 */
  degreeV: number
  /** 极点网格 `poles[i][j]`：i 沿 u，j 沿 v；每项为 `[x, y, z]`。 */
  poles: readonly (readonly (readonly [number, number, number])[])[]
  /** U 方向节点值（严格递增）。 */
  knotsU: readonly number[]
  /** V 方向节点值（严格递增）。 */
  knotsV: readonly number[]
  /** U 方向节点重数（与 knotsU 一一对应）。 */
  multiplicitiesU: readonly number[]
  /** V 方向节点重数（与 knotsV 一一对应）。 */
  multiplicitiesV: readonly number[]
  /** 与 poles 同布局的正权重；省略表示非有理。 */
  weights?: readonly (readonly number[])[]
  /** U 方向是否周期，默认 false。 */
  periodicU?: boolean
  /** V 方向是否周期，默认 false。 */
  periodicV?: boolean
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function isFiniteTriple(p: unknown): p is readonly [number, number, number] {
  return Array.isArray(p) && p.length === 3 && p.every(isFiniteNumber)
}

function checkKnots(op: string, name: string, knots: readonly number[], mults: readonly number[]): void {
  if (!Array.isArray(knots) || !Array.isArray(mults)) {
    throw faijsError('E_NURBS_SURFACE_BAD_KNOTS', `${op}.${name} must be arrays`, { hint: 'nurbsSurface 的 U/V 方向 knots 与 multiplicities 必须是等长非空数组。' })
  }
  if (knots.length !== mults.length || knots.length === 0) {
    throw faijsError('E_NURBS_SURFACE_BAD_KNOTS', `${op}.${name} knots and multiplicities must have equal non-zero length`, { hint: 'nurbsSurface 的 U/V 方向 knots 与 multiplicities 必须是等长非空数组。' })
  }
  for (let i = 0; i < knots.length; i++) {
    if (!isFiniteNumber(knots[i])) {
      throw faijsError('E_NURBS_SURFACE_BAD_KNOTS', `${op}.${name} knots must be finite numbers`, { hint: 'nurbsSurface 的 U/V 方向 knots 与 multiplicities 必须是等长非空数组。' })
    }
    if (i > 0 && !(knots[i] > knots[i - 1])) {
      throw faijsError('E_NURBS_SURFACE_BAD_KNOTS', `${op}.${name} knots must be strictly increasing`, { hint: 'nurbsSurface 的 U/V 方向 knots 与 multiplicities 必须是等长非空数组。' })
    }
    if (!Number.isInteger(mults[i]) || mults[i] <= 0) {
      throw faijsError('E_NURBS_SURFACE_BAD_KNOTS', `${op}.${name} multiplicities must be positive integers`, { hint: 'nurbsSurface 的 U/V 方向 knots 与 multiplicities 必须是等长非空数组。' })
    }
  }
}

/** BREP 路径：校验 → 转 occt-wasm Vec3 网格 → nurbsSurface → 面产物收养。 */
function nurbsSurfaceBrep(opts: NurbsSurfaceOptions): Shape {
  const o = opts ?? ({} as NurbsSurfaceOptions)
  const op = 'nurbsSurface'
  if (!Number.isInteger(o.degreeU) || o.degreeU < 1 || !Number.isInteger(o.degreeV) || o.degreeV < 1) {
    throw faijsError('E_NURBS_SURFACE_BAD_DEGREE', `${op}.degreeU / ${op}.degreeV must be integers >= 1`, { hint: 'nurbsSurface 的 degreeU/degreeV 必须是 >=1 的整数。' })
  }
  if (!Array.isArray(o.poles) || o.poles.length === 0) {
    throw faijsError('E_NURBS_SURFACE_BAD_POLES', `${op}.poles must be a non-empty 2D grid`, { hint: 'nurbsSurface 的 poles 必须是二维非空控制点网格（每行非空且每点是有限 [x,y,z]）。' })
  }
  const poleRows = o.poles
  const cols = poleRows[0]?.length ?? 0
  if (cols === 0) {
    throw faijsError('E_NURBS_SURFACE_BAD_POLES', `${op}.poles rows must be non-empty`, { hint: 'nurbsSurface 的 poles 必须是二维非空控制点网格（每行非空且每点是有限 [x,y,z]）。' })
  }
  for (const row of poleRows) {
    if (!Array.isArray(row) || row.length !== cols) {
      throw faijsError('E_NURBS_SURFACE_BAD_POLES', `${op}.poles must be a rectangular grid`, { hint: 'nurbsSurface 的 poles 必须是二维非空控制点网格（每行非空且每点是有限 [x,y,z]）。' })
    }
    for (const p of row) {
      if (!isFiniteTriple(p)) {
        throw faijsError('E_NURBS_SURFACE_BAD_POLES', 'each pole must be a finite [x, y, z] triple', { hint: 'nurbsSurface 的 poles 必须是二维非空控制点网格（每行非空且每点是有限 [x,y,z]）。' })
      }
    }
  }
  checkKnots(op, 'knotsU', o.knotsU, o.multiplicitiesU)
  checkKnots(op, 'knotsV', o.knotsV, o.multiplicitiesV)
  if (o.periodicU !== undefined && typeof o.periodicU !== 'boolean') {
    throw faijsError('E_NURBS_SURFACE_BAD_PERIODIC', `${op}.periodicU must be a boolean`, { hint: 'nurbsSurface 的 periodicU/periodicV 必须是布尔值。' })
  }
  if (o.periodicV !== undefined && typeof o.periodicV !== 'boolean') {
    throw faijsError('E_NURBS_SURFACE_BAD_PERIODIC', `${op}.periodicV must be a boolean`, { hint: 'nurbsSurface 的 periodicU/periodicV 必须是布尔值。' })
  }
  let weights: number[][] | undefined
  if (o.weights !== undefined) {
    if (!Array.isArray(o.weights) || o.weights.length !== poleRows.length) {
      throw faijsError('E_NURBS_SURFACE_BAD_WEIGHTS', `${op}.weights must match poles shape`, { hint: 'nurbsSurface 的 weights 若提供必须是与 poles 同形状的二维数值数组。' })
    }
    weights = []
    for (const row of o.weights) {
      if (!Array.isArray(row) || row.length !== cols) {
        throw faijsError('E_NURBS_SURFACE_BAD_WEIGHTS', `${op}.weights must match poles shape`, { hint: 'nurbsSurface 的 weights 若提供必须是与 poles 同形状的二维数值数组。' })
      }
      for (const w of row) {
        if (!isFiniteNumber(w) || !(w > 0)) {
          throw faijsError('E_NURBS_SURFACE_BAD_WEIGHTS', 'weights must be finite positive numbers', { hint: 'nurbsSurface 的 weights 若提供必须是与 poles 同形状的二维数值数组。' })
        }
      }
      weights.push([...row])
    }
  }

  const poles = poleRows.map((row: readonly (readonly [number, number, number])[]) =>
    row.map((p: readonly [number, number, number]) => ({ x: p[0], y: p[1], z: p[2] })),
  )
  let handle: BrepHandle
  try {
    handle = getOcctKernel().nurbsSurface({
      degreeU: o.degreeU,
      degreeV: o.degreeV,
      poles,
      knotsU: [...o.knotsU],
      knotsV: [...o.knotsV],
      multiplicitiesU: [...o.multiplicitiesU],
      multiplicitiesV: [...o.multiplicitiesV],
      ...(weights !== undefined ? { weights } : {}),
      periodicU: o.periodicU ?? false,
      periodicV: o.periodicV ?? false,
    }) as unknown as BrepHandle
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw new FaijsError("E_NURBS_SURFACE_CREATE", `E_NURBS_SURFACE_CREATE: ${op} failed: ${message}`, { hint: 'NURBS 曲面构造失败：检查控制点网格行列数、阶数、权值与节点向量是否满足约束。', cause: err })
  }
  const kernel = getBrepApi()
  return fromBrepFace(solidToShape(kernel, handle), { solid: handle }) as Shape
}

/**
 * 由极点、权重、节点、重数、次数精确构造 NURBS/BSpline 曲面。
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name nurbsSurface
 * @note 平台 op：`kernel: 'occt'`（原生 nurbsSurface）；非 occt 引擎执行前报 E_BREP_UNSUPPORTED。
 *       输入与 `cad.faceDetails().params.bspline` 同构，可直接读取参考面数据后重建。
 *       只构造完整参数域曲面；非矩形边界/开孔请用 `cad.faceOnSurface` 裁剪。
 * @returns Shape 曲面（面产物，完整参数域）。
 * @param options - NURBS 曲面定义数据。type:NurbsSurfaceOptions required:true
 * @example
 * const s = cad.nurbsSurface({
 *   degreeU: 1, degreeV: 1,
 *   poles: [[[-5,-5,0],[5,-5,0]],[[-5,5,0],[5,5,0]]],
 *   knotsU: [0,1], knotsV: [0,1],
 *   multiplicitiesU: [2,2], multiplicitiesV: [2,2],
 * })
 */
export const nurbsSurface = defineOp({
  name: 'nurbsSurface',
  brep(opts: NurbsSurfaceOptions) {
    return nurbsSurfaceBrep(opts)
  },
  kernel: 'occt',
  paramDims: {
    poles: 'length',
    weights: 'plain',
    knotsU: 'plain',
    knotsV: 'plain',
    multiplicitiesU: 'plain',
    multiplicitiesV: 'plain',
    degreeU: 'plain',
    degreeV: 'plain',
    periodicU: 'plain',
    periodicV: 'plain',
  },
})

// ─────────────────────────────────────────────────────────────────────────────
// segmentBSplineSurface — 精确参数矩形域 NURBS 子面（FAI-5）
// ─────────────────────────────────────────────────────────────────────────────

type HPoint = [number, number, number, number]

function expandKnots(knots: readonly number[], mults: readonly number[]): number[] {
  const out: number[] = []
  for (let i = 0; i < knots.length; i++) {
    const m = Math.max(1, Math.round(mults[i] ?? 1))
    for (let j = 0; j < m; j++) out.push(knots[i]!)
  }
  return out
}

function countKnotOccurrences(U: readonly number[], u: number): { count: number; first: number } {
  const tol = 1e-12 * Math.max(1, Math.abs(u))
  let first = -1
  let count = 0
  for (let i = 0; i < U.length; i++) {
    if (Math.abs(U[i]! - u) <= tol) {
      if (first < 0) first = i
      count++
    }
  }
  return { count, first }
}

/**
 * Insert knot u once into a 1D B-spline (expanded knots U, control vectors P), returning new U/P.
 * Booth/Boehm homogeneous knot insertion (The NURBS Book A5.1); each P entry is a vector (e.g. 4D homogeneous).
 */
function insertKnotOnce(U: readonly number[], P: readonly number[][], p: number, u: number): { U: number[]; P: number[][] } {
  const N = P.length
  const n = N - 1
  // k = largest index with U[k] <= u (within active support; u < U[N] for non-end knots)
  let lo = 0
  let hi = U.length - 1
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (U[mid]! <= u) lo = mid
    else hi = mid - 1
  }
  let k = lo
  if (k > n) k = n
  if (k < p) k = p
  const Q: number[][] = new Array(N + 1)
  for (let i = 0; i <= k; i++) {
    if (i <= k - p) {
      Q[i] = [...P[i]!]
    } else {
      const denom = U[i + p]! - U[i]!
      const alpha = Math.abs(denom) < 1e-15 ? 0 : (u - U[i]!) / denom
      const prev = P[i - 1]!
      Q[i] = P[i]!.map((v, d) => alpha * v + (1 - alpha) * prev[d]!)
    }
  }
  for (let i = k + 1; i <= N; i++) {
    Q[i] = [...P[i - 1]!]
  }
  const newU = [...U.slice(0, k + 1), u, ...U.slice(k + 1)]
  return { U: newU, P: Q }
}

function refineKnotToMultiplicity(
  U: readonly number[],
  P: readonly number[][],
  p: number,
  u: number,
  targetMult: number,
): { U: number[]; P: number[][] } {
  let cur = { U: [...U], P: P.map((v) => [...v]) }
  let guard = 0
  while (guard++ < targetMult + 2) {
    const occ = countKnotOccurrences(cur.U, u)
    if (occ.count >= targetMult) break
    cur = insertKnotOnce(cur.U, cur.P, p, u)
  }
  return cur
}

function normalizeSurfaceData(opts: NurbsSurfaceOptions): {
  pU: number
  pV: number
  U: number[]
  V: number[]
  H: HPoint[][]
  rational: boolean
} {
  const op = 'segmentBSplineSurface'
  const o = opts ?? ({} as NurbsSurfaceOptions)
  if (!Number.isInteger(o.degreeU) || o.degreeU < 1 || !Number.isInteger(o.degreeV) || o.degreeV < 1) {
    throw faijsError('E_SURFACE_SEGMENT_BAD_DEGREE', `${op}.degreeU / degreeV must be integers >= 1`, {
      hint: 'segmentBSplineSurface 需要完整 NURBS 面数据（degreeU/degreeV/poles/knots/multiplicities）。',
    })
  }
  if (o.periodicU === true || o.periodicV === true) {
    throw faijsError('E_SURFACE_SEGMENT_UNSUPPORTED_PERIODIC', `${op} does not support periodic surfaces yet`, {
      hint: '当前仅支持非周期 NURBS 面的参数矩形裁剪；周期面请先拆分为非周期段。',
    })
  }
  if (!Array.isArray(o.poles) || o.poles.length === 0) {
    throw faijsError('E_SURFACE_SEGMENT_BAD_POLES', `${op}.poles must be a non-empty 2D grid`, {
      hint: 'segmentBSplineSurface 的 poles 必须是二维控制点网格 [[[x,y,z],...],...]。',
    })
  }
  checkKnots(op, 'knotsU', o.knotsU, o.multiplicitiesU)
  checkKnots(op, 'knotsV', o.knotsV, o.multiplicitiesV)
  const U = expandKnots(o.knotsU, o.multiplicitiesU)
  const V = expandKnots(o.knotsV, o.multiplicitiesV)
  if (U.length !== o.poles.length + o.degreeU + 1) {
    throw faijsError('E_SURFACE_SEGMENT_BAD_KNOTS', `${op}.knotsU total multiplicity mismatch`, {
      hint: 'U 方向展开节点数应等于 poles 行数 + degreeU + 1。',
    })
  }
  const rows = o.poles.length
  const cols = o.poles[0]?.length ?? 0
  if (cols === 0) {
    throw faijsError('E_SURFACE_SEGMENT_BAD_POLES', `${op}.poles rows must be non-empty`, {
      hint: 'segmentBSplineSurface 的 poles 每行必须非空。',
    })
  }
  if (V.length !== cols + o.degreeV + 1) {
    throw faijsError('E_SURFACE_SEGMENT_BAD_KNOTS', `${op}.knotsV total multiplicity mismatch`, {
      hint: 'V 方向展开节点数应等于 poles 列数 + degreeV + 1。',
    })
  }
  const rational = o.weights !== undefined
  const H: HPoint[][] = []
  for (let i = 0; i < rows; i++) {
    const row = o.poles[i]!
    if (!Array.isArray(row) || row.length !== cols) {
      throw faijsError('E_SURFACE_SEGMENT_BAD_POLES', `${op}.poles must be a rectangular grid`, {
        hint: 'segmentBSplineSurface 的 poles 必须是矩形网格。',
      })
    }
    const wrow = rational ? o.weights![i] : undefined
    if (rational && (!Array.isArray(wrow) || wrow.length !== cols)) {
      throw faijsError('E_SURFACE_SEGMENT_BAD_WEIGHTS', `${op}.weights must match poles shape`, {
        hint: 'segmentBSplineSurface 的 weights 若提供必须与 poles 同形状。',
      })
    }
    const hrow: HPoint[] = []
    for (let j = 0; j < cols; j++) {
      const p = row[j]!
      if (!isFiniteTriple(p)) {
        throw faijsError('E_SURFACE_SEGMENT_BAD_POLES', `${op}.poles contains non-finite point`, {
          hint: 'segmentBSplineSurface 的每个控制点必须是有限 [x,y,z]。',
        })
      }
      const w = rational ? wrow![j]! : 1
      if (rational && (!isFiniteNumber(w) || !(w > 0))) {
        throw faijsError('E_SURFACE_SEGMENT_BAD_WEIGHTS', `${op}.weights must be positive finite numbers`, {
          hint: 'segmentBSplineSurface 的 weights 必须为正有限数。',
        })
      }
      hrow.push([p[0] * w, p[1] * w, p[2] * w, w])
    }
    H.push(hrow)
  }
  return { pU: o.degreeU, pV: o.degreeV, U, V, H, rational }
}

function segmentSurfaceData(
  data: { pU: number; pV: number; U: number[]; V: number[]; H: HPoint[][]; rational: boolean },
  u0: number,
  u1: number,
  v0: number,
  v1: number,
): { pU: number; pV: number; U: number[]; V: number[]; H: HPoint[][]; rational: boolean } {
  const checkRange = (first: number, last: number, min: number, max: number, axis: string) => {
    const eps = 1e-12 * Math.max(1, Math.abs(min), Math.abs(max))
    if (
      typeof first !== 'number' ||
      typeof last !== 'number' ||
      !Number.isFinite(first) ||
      !Number.isFinite(last) ||
      !(last > first) ||
      first < min - eps ||
      last > max + eps
    ) {
      throw faijsError(
        'E_SURFACE_SEGMENT_RANGE',
        `segmentBSplineSurface ${axis} range [${String(first)}, ${String(last)}] is invalid or outside domain [${min}, ${max}]`,
        {
          hint: '参数矩形必须满足 last > first 且完全落在曲面参数域内（U/V 域由 knots/degree 决定）。',
          details: { axis, first, last, domainMin: min, domainMax: max },
        },
      )
    }
    return [Math.max(min, first), Math.min(max, last)] as const
  }
  const nu = data.H.length
  const nv = data.H[0]!.length
  const domUmin = data.U[data.pU]!
  const domUmax = data.U[nu]!
  const domVmin = data.V[data.pV]!
  const domVmax = data.V[nv]!
  const [a0, a1] = checkRange(u0, u1, domUmin, domUmax, 'U')
  const [b0, b1] = checkRange(v0, v1, domVmin, domVmax, 'V')

  // Refine U direction: work per column j (vectors are H[i][j] along i).
  let Uexp = [...data.U]
  let H = data.H.map((row) => row.map((p) => [...p] as HPoint))
  for (const knot of [a0, a1]) {
    const multNeeded = data.pU + 1
    const occ = countKnotOccurrences(Uexp, knot)
    if (occ.count >= multNeeded) continue
    // all columns share U; insert simultaneously using same U/k on each column then take first column's U.
    const colsVectors: number[][][] = []
    for (let j = 0; j < nv; j++) colsVectors.push(H.map((row) => [...row[j]!]))
    let newU: number[] | undefined
    for (let j = 0; j < nv; j++) {
      const res = refineKnotToMultiplicity(Uexp, colsVectors[j]!, data.pU, knot, multNeeded)
      if (newU === undefined) newU = res.U
      colsVectors[j] = res.P
    }
    Uexp = newU ?? Uexp
    const newNu = colsVectors[0]!.length
    H = []
    for (let i = 0; i < newNu; i++) {
      const row: HPoint[] = []
      for (let j = 0; j < nv; j++) row.push(colsVectors[j]![i]! as HPoint)
      H.push(row)
    }
  }
  // Slice U.
  const uStart = countKnotOccurrences(Uexp, a0).first
  const uEnd = countKnotOccurrences(Uexp, a1).first
  if (uStart < 0 || uEnd < 0 || uEnd <= uStart) {
    throw faijsError('E_SURFACE_SEGMENT_FAILED', 'segmentBSplineSurface failed to locate refined U knots', {
      hint: 'NURBS 面数据无效。',
    })
  }
  const Usub = Uexp.slice(uStart, uEnd + data.pU + 1)
  H = H.slice(uStart, uEnd)

  // Refine V direction on the already U-sliced grid.
  let Vexp = [...data.V]
  const rowsNu = H.length
  for (const knot of [b0, b1]) {
    const multNeeded = data.pV + 1
    const occ = countKnotOccurrences(Vexp, knot)
    if (occ.count >= multNeeded) continue
    let newV: number[] | undefined
    const newRows: HPoint[][] = []
    for (let i = 0; i < rowsNu; i++) {
      const vecs = H[i]!.map((p) => [...p])
      const res = refineKnotToMultiplicity(Vexp, vecs, data.pV, knot, multNeeded)
      if (newV === undefined) newV = res.U
      newRows.push(res.P as HPoint[])
    }
    Vexp = newV ?? Vexp
    H = newRows
  }
  const vStart = countKnotOccurrences(Vexp, b0).first
  const vEnd = countKnotOccurrences(Vexp, b1).first
  if (vStart < 0 || vEnd < 0 || vEnd <= vStart) {
    throw faijsError('E_SURFACE_SEGMENT_FAILED', 'segmentBSplineSurface failed to locate refined V knots', {
      hint: 'NURBS 面数据无效。',
    })
  }
  const Vsub = Vexp.slice(vStart, vEnd + data.pV + 1)
  H = H.map((row) => row.slice(vStart, vEnd))
  return { pU: data.pU, pV: data.pV, U: Usub, V: Vsub, H, rational: data.rational }
}

function surfaceDataToOptions(seg: { pU: number; pV: number; U: number[]; V: number[]; H: HPoint[][]; rational: boolean }): NurbsSurfaceOptions {
  const { knots: ku, mults: mu } = toDistinct(seg.U)
  const { knots: kv, mults: mv } = toDistinct(seg.V)
  const poles: Array<Array<readonly [number, number, number]>> = []
  const weights: number[][] | undefined = seg.rational ? [] : undefined
  for (const row of seg.H) {
    const prow: Array<readonly [number, number, number]> = []
    const wrow: number[] = []
    for (const h of row) {
      const w = h[3]
      prow.push([h[0] / w, h[1] / w, h[2] / w])
      wrow.push(w)
    }
    poles.push(prow)
    if (weights !== undefined) weights.push(wrow)
  }
  return {
    degreeU: seg.pU,
    degreeV: seg.pV,
    poles,
    knotsU: ku,
    knotsV: kv,
    multiplicitiesU: mu,
    multiplicitiesV: mv,
    ...(weights !== undefined ? { weights } : {}),
  }
}

function toDistinct(expanded: readonly number[]): { knots: number[]; mults: number[] } {
  const knots: number[] = []
  const mults: number[] = []
  for (const k of expanded) {
    if (knots.length > 0 && k === knots[knots.length - 1]) {
      mults[mults.length - 1]!++
    } else {
      knots.push(k)
      mults.push(1)
    }
  }
  return { knots, mults }
}

function segmentBSplineSurfaceBrep(bspline: NurbsSurfaceOptions, u0: number, u1: number, v0: number, v1: number): Shape {
  // 周期输入先纯 TS 展开为非周期（不要求 clamped）B-spline，再走既有非周期分段路径；
  // 展开后自然参数域恒等于原周期域 [knots[0], knots[last]]。
  const input = bspline?.periodicU === true || bspline?.periodicV === true ? unperiodizeSurfaceOptions(bspline) : bspline
  const data = normalizeSurfaceData(input)
  const seg = segmentSurfaceData(data, u0, u1, v0, v1)
  const opts = surfaceDataToOptions(seg)
  return nurbsSurfaceBrep(opts)
}

/**
 * 将一张精确 NURBS 面按其原始参数矩形 `[u0,u1] × [v0,v1]` 裁剪成同次数的精确子 NURBS 面。
 *
 * 纯数学 Böhm 节点插入（U/V 分别把边界参数插至重数 `degree+1` 后截取控制点/节点/权值），
 * 保持 `degreeU/degreeV` 与有理权重不变；结果参数域保持母曲面的原始 UV 数值（不重新归一化），
 * 即子面在 `(u,v)` 处的求值与原面一致。输入与 `cad.faceDetails().params.bspline` /
 * `cad.nurbsSurface` 同构（`poles[i][j]`，i 沿 U，j 沿 V）；越界或 `last <= first` 抛
 * `E_SURFACE_SEGMENT_RANGE`（details 带 `axis,first,last,domainMin,domainMax`）。
 * 周期面（`periodicU/V=true`）支持：先纯 TS 移植 OCCT `Unperiodize` 展开为非周期（非 clamped）
 * B-spline 再分段，合法域即原周期面的 UV 参数域 `[knotsU[0],knotsU[last]]×[knotsV[0],knotsV[last]]`；
 * 结构非法抛 `E_SURFACE_SEGMENT_BAD_DEGREE`/`E_SURFACE_SEGMENT_BAD_POLES`/`E_SURFACE_SEGMENT_BAD_KNOTS`/
 * `E_SURFACE_SEGMENT_BAD_WEIGHTS`。
 *
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name segmentBSplineSurface
 * @note 平台 op：`kernel: 'occt'`（结果经 `nurbsSurface` 收养为面 Shape）。
 * @returns Shape 精确子 NURBS 面（完整参数矩形）。
 * @param bspline - NURBS 面定义数据（同 nurbsSurface 参数）。type:NurbsSurfaceOptions required:true
 * @param u0 - U 子区间起点（母曲面参数）。type:number required:true
 * @param u1 - U 子区间终点（母曲面参数）。type:number required:true
 * @param v0 - V 子区间起点（母曲面参数）。type:number required:true
 * @param v1 - V 子区间终点（母曲面参数）。type:number required:true
 * @example
 * const big = { degreeU: 1, degreeV: 1, poles: [[[0,0,0],[0,10,0]],[[10,0,0],[10,10,0]]], knotsU: [0,1], knotsV: [0,1], multiplicitiesU: [2,2], multiplicitiesV: [2,2] }
 * const patch = cad.segmentBSplineSurface(big, 0.25, 0.75, 0, 1)
 */
export const segmentBSplineSurface = defineOp({
  name: 'segmentBSplineSurface',
  paramDims: { u0: 'plain', u1: 'plain', v0: 'plain', v1: 'plain' },
  brep(bspline: NurbsSurfaceOptions, u0: number, u1: number, v0: number, v1: number) {
    return segmentBSplineSurfaceBrep(bspline, u0, u1, v0, v1)
  },
  kernel: 'occt',
})