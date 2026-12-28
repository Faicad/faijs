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
import type { Provenance } from '../topology/naming/part-lineage'
import { getOcctKernel } from '../occt-kernel/occtKernel'
import { FaijsError, faijsError } from './faijs-error'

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
  naming: { kind: 'unmodeled', reason: 'nurbs-surface face vocabulary not defined' } as Provenance,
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