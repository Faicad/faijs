/**
 * 周期 B-spline 曲面的非周期展开（纯数学，无内核调用）。
 *
 * 逐行移植 OCCT `BSplCLib::PrepareUnperiodize` / `BSplCLib::Unperiodize`
 * （`BSplCLib.cxx`）与 `BSplSLib::Unperiodize`：把周期方向 u/v 的节点重数与控制点
 * 展开为**非周期但不要求 clamped** 的 B-spline，使展开后曲线/曲面在原周期参数区间
 * `[knots[0], knots[last]]` 上与母曲线/母面逐参数相等。
 *
 * 仅由 `nurbs-surface.ts` 的 `segmentBSplineSurface` 周期分支内部引用，不挂 `cad` 命名空间。
 */

import { faijsError } from '../faijs-error'
import type { NurbsSurfaceOptions } from '../nurbs-surface'

/** `unperiodize1D` 返回值：distinct knots/mults 与按循环下标置换后的控制值。 */
export interface Unperiodize1DResult<T> {
  knots: number[]
  mults: number[]
  values: T[]
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function isFiniteTriple(p: unknown): p is readonly [number, number, number] {
  return Array.isArray(p) && p.length === 3 && p.every(isFiniteNumber)
}

/**
 * 1D 周期 B-spline 非周期展开（逐句对应 OCCT `BSplCLib::PrepareUnperiodize` + `Unperiodize`，0-based 改写）。
 *
 * @param degree - 次数（>=1）。
 * @param knots - distinct 节点值（严格递增）。
 * @param mults - 与 knots 平行的重数。
 * @param values - 控制值数组（任意类型，纯下标置换 `values[i % nV]`，不做数值运算）。
 * @returns 展开后的新 knots/mults（与 `values.length` 满足 `sum(mults) = values.length + degree + 1`）与置换后的控制值。
 */
export function unperiodize1D<T>(
  degree: number,
  knots: readonly number[],
  mults: readonly number[],
  values: readonly T[],
): Unperiodize1DResult<T> {
  const nK = knots.length
  const nV = values.length
  // PrepareUnperiodize / Unperiodize 的 index 与 excessStart（首端补齐到 degree + 1 的累计重数）。
  let sigma = mults[0]!
  let k = nK - 2
  let index = 0
  while (sigma < degree + 1) {
    sigma += mults[k]!
    k--
    index++
  }
  const excessStart = sigma - (degree + 1)
  // PrepareUnperiodize 的 endCount（末端补齐）。
  sigma = mults[nK - 1]!
  k = 1
  let endCount = 0
  while (sigma < degree + 1) {
    sigma += mults[k]!
    k++
    endCount++
  }
  const newKCount = nK + index + endCount
  const newKnots: number[] = new Array(newKCount)
  const newMults: number[] = new Array(newKCount)
  for (let i = 0; i < nK; i++) {
    newKnots[i + index] = knots[i]!
    newMults[i + index] = mults[i]!
  }
  const period = knots[nK - 1]! - knots[0]!
  for (let j = 0; j < index; j++) {
    newKnots[j] = newKnots[j + nK - 1]! - period
    newMults[j] = newMults[j + nK - 1]!
  }
  newMults[0] = newMults[0]! - excessStart
  // 末端镜像：sigmaEnd 从 newMults[index + nK - 1] 起累加镜像末端重数。
  let sigmaEnd = newMults[index + nK - 1]!
  for (let pos = index + nK; pos < newKCount; pos++) {
    newKnots[pos] = newKnots[pos - nK + 1]! + period
    newMults[pos] = newMults[pos - nK + 1]!
    sigmaEnd += newMults[pos - nK + 1]!
  }
  newMults[newKCount - 1] = newMults[newKCount - 1]! - (sigmaEnd - (degree + 1))

  let totalMult = 0
  for (let i = 0; i < newKCount; i++) totalMult += newMults[i]!
  const newVCount = totalMult - degree - 1
  const newValues: T[] = new Array(newVCount)
  for (let i = 0; i < newVCount; i++) newValues[i] = values[i % nV]!
  return { knots: newKnots, mults: newMults, values: newValues }
}

interface DirectionSpec {
  axis: 'U' | 'V'
  degree: number
  knots: readonly number[]
  mults: readonly number[]
  poleCount: number
  periodic: boolean
}

function validateDirection(spec: DirectionSpec, op: string): void {
  const { axis, degree, knots, mults, poleCount, periodic } = spec
  if (!Number.isInteger(degree) || degree < 1 || degree > 25) {
    throw faijsError('E_SURFACE_SEGMENT_BAD_DEGREE', `${op}.degree${axis} must be an integer in [1, 25]`, {
      hint: 'segmentBSplineSurface 的 degreeU/degreeV 必须是 1..25 的整数（OCCT MaxDegree 上限 25）。',
      details: { axis, degree },
    })
  }
  if (!Array.isArray(knots) || !Array.isArray(mults) || knots.length < 2 || knots.length !== mults.length) {
    throw faijsError('E_SURFACE_SEGMENT_BAD_KNOTS', `${op}.knots${axis}/${axis === 'U' ? 'multiplicitiesU' : 'multiplicitiesV'} must be equal-length arrays with at least 2 knots`, {
      hint: 'segmentBSplineSurface 的 knots 与 multiplicities 必须等长且至少 2 个节点。',
      details: { axis },
    })
  }
  for (let i = 0; i < knots.length; i++) {
    if (!isFiniteNumber(knots[i])) {
      throw faijsError('E_SURFACE_SEGMENT_BAD_KNOTS', `${op}.knots${axis} must be finite numbers`, {
        hint: 'segmentBSplineSurface 的 knots 必须是有限数。',
        details: { axis },
      })
    }
    if (i > 0 && !(knots[i]! - knots[i - 1]! > Number.EPSILON * Math.abs(knots[i - 1]!))) {
      throw faijsError('E_SURFACE_SEGMENT_BAD_KNOTS', `${op}.knots${axis} must be strictly increasing`, {
        hint: 'segmentBSplineSurface 的 knots 必须严格递增且相邻间隔大于浮点分辨率。',
        details: { axis },
      })
    }
    if (!Number.isInteger(mults[i]) || mults[i]! <= 0) {
      throw faijsError('E_SURFACE_SEGMENT_BAD_KNOTS', `${op}.multiplicities${axis} must be positive integers`, {
        hint: 'segmentBSplineSurface 的 multiplicities 必须是正整数。',
        details: { axis },
      })
    }
  }
  let totalMult = 0
  for (let i = 0; i < mults.length; i++) totalMult += mults[i]!
  const first = mults[0]!
  const last = mults[mults.length - 1]!
  if (periodic) {
    if (first !== last || first < 1 || first > degree) {
      throw faijsError('E_SURFACE_SEGMENT_BAD_KNOTS', `${op} periodic ${axis}: first/last multiplicities must be equal and in [1, degree]`, {
        hint: '周期方向首尾重数必须相等且位于 1..degree。',
        details: { axis, firstMult: first, lastMult: last, degree },
      })
    }
    for (let i = 1; i < mults.length - 1; i++) {
      if (mults[i]! < 1 || mults[i]! > degree) {
        throw faijsError('E_SURFACE_SEGMENT_BAD_KNOTS', `${op} periodic ${axis}: interior multiplicity must be in [1, degree]`, {
          hint: '周期方向内部节点重数必须位于 1..degree。',
          details: { axis, index: i, mult: mults[i], degree },
        })
      }
    }
    const expectedPoles = totalMult - first
    if (poleCount !== expectedPoles) {
      throw faijsError('E_SURFACE_SEGMENT_BAD_KNOTS', `${op} periodic ${axis}: expected ${expectedPoles} poles, got ${poleCount}`, {
        hint: '周期方向极点数量必须等于 sum(multiplicities) - 首重数。',
        details: { axis, expectedPoles, actualPoles: poleCount },
      })
    }
  } else {
    if (first < 1 || first > degree + 1 || last < 1 || last > degree + 1) {
      throw faijsError('E_SURFACE_SEGMENT_BAD_KNOTS', `${op} ${axis}: first/last multiplicities must be in [1, degree+1]`, {
        hint: '非周期方向首尾重数必须位于 1..degree+1。',
        details: { axis, firstMult: first, lastMult: last, degree },
      })
    }
    for (let i = 1; i < mults.length - 1; i++) {
      if (mults[i]! < 1 || mults[i]! > degree) {
        throw faijsError('E_SURFACE_SEGMENT_BAD_KNOTS', `${op} ${axis}: interior multiplicity must be in [1, degree]`, {
          hint: '非周期方向内部节点重数必须位于 1..degree。',
          details: { axis, index: i, mult: mults[i], degree },
        })
      }
    }
    const expectedPoles = totalMult - degree - 1
    if (poleCount !== expectedPoles) {
      throw faijsError('E_SURFACE_SEGMENT_BAD_KNOTS', `${op} ${axis}: expected ${expectedPoles} poles, got ${poleCount}`, {
        hint: '非周期方向极点数量必须等于 sum(multiplicities) - degree - 1。',
        details: { axis, expectedPoles, actualPoles: poleCount },
      })
    }
  }
}

/**
 * 把周期 NURBS 曲面选项展开为非周期选项（`periodicU:false, periodicV:false`，非 clamped）。
 *
 * - 输入校验（周期/非周期方向结构、degree、极点网格、权重）全部在本函数完成，错误码 `E_SURFACE_SEGMENT_*`。
 * - 只有 `periodicU === true` / `periodicV === true` 的方向才做展开（先 U 后 V）；非周期方向原样保留。
 * - 展开后非周期曲面的自然参数域恒等于原周期域 `[knots[0], knots[last]]`（非 clamped 端点重数可 `< degree+1`）。
 *
 * @param input - 既有 `NurbsSurfaceOptions`（`periodicU/V` 至少一个为 true）。
 * @returns 展开后的非周期 `NurbsSurfaceOptions`。
 */
export function unperiodizeSurfaceOptions(input: NurbsSurfaceOptions): NurbsSurfaceOptions {
  const op = 'segmentBSplineSurface'
  const o = input ?? ({} as NurbsSurfaceOptions)
  if (o.periodicU !== undefined && typeof o.periodicU !== 'boolean') {
    throw faijsError('E_SURFACE_SEGMENT_BAD_KNOTS', `${op}.periodicU must be a boolean`, {
      hint: 'segmentBSplineSurface 的 periodicU/periodicV 必须是布尔值。',
    })
  }
  if (o.periodicV !== undefined && typeof o.periodicV !== 'boolean') {
    throw faijsError('E_SURFACE_SEGMENT_BAD_KNOTS', `${op}.periodicV must be a boolean`, {
      hint: 'segmentBSplineSurface 的 periodicU/periodicV 必须是布尔值。',
    })
  }
  if (!Number.isInteger(o.degreeU) || o.degreeU < 1 || o.degreeU > 25 || !Number.isInteger(o.degreeV) || o.degreeV < 1 || o.degreeV > 25) {
    throw faijsError('E_SURFACE_SEGMENT_BAD_DEGREE', `${op}.degreeU / degreeV must be integers in [1, 25]`, {
      hint: 'segmentBSplineSurface 的 degreeU/degreeV 必须是 1..25 的整数（OCCT MaxDegree 上限 25）。',
    })
  }
  if (!Array.isArray(o.poles) || o.poles.length < 2) {
    throw faijsError('E_SURFACE_SEGMENT_BAD_POLES', `${op}.poles must be a non-empty 2D grid with at least 2 rows`, {
      hint: 'segmentBSplineSurface 的 poles 必须是二维控制点网格 [[[x,y,z],...],...]，行列数均至少 2。',
    })
  }
  const rows = o.poles.length
  const cols = o.poles[0]?.length ?? 0
  if (cols < 2) {
    throw faijsError('E_SURFACE_SEGMENT_BAD_POLES', `${op}.poles rows must have at least 2 poles`, {
      hint: 'segmentBSplineSurface 的 poles 必须是二维控制点网格 [[[x,y,z],...],...]，行列数均至少 2。',
    })
  }
  for (let i = 0; i < rows; i++) {
    const row = o.poles[i]
    if (!Array.isArray(row) || row.length !== cols) {
      throw faijsError('E_SURFACE_SEGMENT_BAD_POLES', `${op}.poles must be a rectangular grid`, {
        hint: 'segmentBSplineSurface 的 poles 必须是矩形网格。',
      })
    }
    for (const p of row) {
      if (!isFiniteTriple(p)) {
        throw faijsError('E_SURFACE_SEGMENT_BAD_POLES', `${op}.poles contains non-finite or malformed point`, {
          hint: 'segmentBSplineSurface 的每个控制点必须是有限 [x,y,z]。',
        })
      }
    }
  }
  const periodicU = o.periodicU === true
  const periodicV = o.periodicV === true
  validateDirection({ axis: 'U', degree: o.degreeU, knots: o.knotsU, mults: o.multiplicitiesU, poleCount: rows, periodic: periodicU }, op)
  validateDirection({ axis: 'V', degree: o.degreeV, knots: o.knotsV, mults: o.multiplicitiesV, poleCount: cols, periodic: periodicV }, op)

  if (o.weights !== undefined) {
    if (!Array.isArray(o.weights) || o.weights.length !== rows) {
      throw faijsError('E_SURFACE_SEGMENT_BAD_WEIGHTS', `${op}.weights must match poles shape`, {
        hint: 'segmentBSplineSurface 的 weights 若提供必须与 poles 同形状。',
      })
    }
    for (const wrow of o.weights) {
      if (!Array.isArray(wrow) || wrow.length !== cols) {
        throw faijsError('E_SURFACE_SEGMENT_BAD_WEIGHTS', `${op}.weights must match poles shape`, {
          hint: 'segmentBSplineSurface 的 weights 若提供必须与 poles 同形状。',
        })
      }
      for (const w of wrow) {
        if (!isFiniteNumber(w) || !(w > 0)) {
          throw faijsError('E_SURFACE_SEGMENT_BAD_WEIGHTS', `${op}.weights must be positive finite numbers`, {
            hint: 'segmentBSplineSurface 的 weights 必须为正有限数。',
          })
        }
      }
    }
  }

  let poles: Array<Array<readonly [number, number, number]>> = o.poles.map((row) => row.map((p: readonly [number, number, number]) => [p[0], p[1], p[2]] as const))
  let weights: number[][] | undefined = o.weights !== undefined ? o.weights.map((row) => [...row]) : undefined
  let knotsU: number[] = [...o.knotsU]
  let multsU: number[] = [...o.multiplicitiesU]
  let knotsV: number[] = [...o.knotsV]
  let multsV: number[] = [...o.multiplicitiesV]

  if (periodicU) {
    const nu = poles.length
    const nv = cols
    const newCols: Array<Array<readonly [number, number, number]>> = new Array(nv)
    const newWCols: number[][] | undefined = weights !== undefined ? new Array(nv) : undefined
    let nextKnotsU: number[] | undefined
    let nextMultsU: number[] | undefined
    for (let j = 0; j < nv; j++) {
      const col: Array<readonly [number, number, number]> = new Array(nu)
      for (let i = 0; i < nu; i++) col[i] = poles[i]![j]!
      const res = unperiodize1D(o.degreeU, knotsU, multsU, col)
      newCols[j] = res.values
      if (newWCols !== undefined && weights !== undefined) {
        const wcol: number[] = new Array(nu)
        for (let i = 0; i < nu; i++) wcol[i] = weights[i]![j]!
        newWCols[j] = unperiodize1D(o.degreeU, knotsU, multsU, wcol).values
      }
      if (j === 0) {
        nextKnotsU = res.knots
        nextMultsU = res.mults
      }
    }
    knotsU = nextKnotsU!
    multsU = nextMultsU!
    const newNu = newCols[0]!.length
    const rebuilt: Array<Array<readonly [number, number, number]>> = new Array(newNu)
    for (let i = 0; i < newNu; i++) {
      const row: Array<readonly [number, number, number]> = new Array(nv)
      for (let j = 0; j < nv; j++) row[j] = newCols[j]![i]!
      rebuilt[i] = row
    }
    poles = rebuilt
    if (newWCols !== undefined) {
      const rebuiltW: number[][] = new Array(newNu)
      for (let i = 0; i < newNu; i++) {
        const row: number[] = new Array(nv)
        for (let j = 0; j < nv; j++) row[j] = newWCols[j]![i]!
        rebuiltW[i] = row
      }
      weights = rebuiltW
    }
  }

  if (periodicV) {
    const rebuilt: Array<Array<readonly [number, number, number]>> = new Array(poles.length)
    const rebuiltW: number[][] | undefined = weights !== undefined ? new Array(weights.length) : undefined
    let nextKnotsV: number[] | undefined
    let nextMultsV: number[] | undefined
    for (let i = 0; i < poles.length; i++) {
      const res = unperiodize1D(o.degreeV, knotsV, multsV, poles[i]!)
      rebuilt[i] = res.values
      if (rebuiltW !== undefined && weights !== undefined) {
        rebuiltW[i] = unperiodize1D(o.degreeV, knotsV, multsV, weights[i]!).values
      }
      if (i === 0) {
        nextKnotsV = res.knots
        nextMultsV = res.mults
      }
    }
    knotsV = nextKnotsV!
    multsV = nextMultsV!
    poles = rebuilt
    if (rebuiltW !== undefined) weights = rebuiltW
  }

  return {
    degreeU: o.degreeU,
    degreeV: o.degreeV,
    poles,
    knotsU,
    knotsV,
    multiplicitiesU: multsU,
    multiplicitiesV: multsV,
    ...(weights !== undefined ? { weights } : {}),
    periodicU: false,
    periodicV: false,
  }
}
