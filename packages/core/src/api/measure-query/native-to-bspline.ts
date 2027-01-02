/**
 * WP1: pure-TS exact conversion of an `EdgePcurve` to a non-periodic rational
 * 2D B-spline, plus the shared `trimNurbsCurve` helper.
 */

import type { EdgePcurve } from './index'
import { faijsError } from '../faijs-error'

/** Input for `trimNurbsCurve` (2D `[u,v]` or 3D `[x,y,z]` pole vectors are both supported). */
export interface TrimNurbsInput {
  degree: number
  /** Distinct knots, parallel to `multiplicities`. */
  knots: number[]
  multiplicities: number[]
  /** Control points; each vector has a fixed dimension. */
  poles: number[][]
  /** Weights, length = poles.length, when rational. */
  weights?: number[]
  rational?: boolean
  /** Must be false/undefined; periodic input is rejected. */
  periodic?: boolean
}

/** Output of `trimNurbsCurve` on `[first, last]`. */
export interface TrimNurbsResult {
  degree: number
  knots: number[]
  multiplicities: number[]
  poles: number[][]
  weights: number[]
  rational: boolean
  periodic: false
}

/** One rational quadratic arc span and its Möbius parameter map. */
export interface RationalArcSpan {
  tA: number
  tB: number
  sA: number
  sB: number
}

/** Result of `nativeToBspline` — non-periodic rational 2D B-spline. */
export interface Bspline2DResult {
  kind: 'bspline'
  degree: number
  poles: Array<[number, number]>
  weights: number[]
  knots: number[]
  multiplicities: number[]
  rational: boolean
  periodic: false
  first: number
  last: number
  parameterMapping:
    | { kind: 'identity' }
    | { kind: 'rational-arc-mobius'; spans: RationalArcSpan[] }
}

function expandKnots(knots: number[], mults: number[]): number[] {
  const U: number[] = []
  for (let i = 0; i < knots.length; i++) {
    const k = knots[i]!
    const m = mults[i]!
    for (let j = 0; j < m; j++) U.push(k)
  }
  return U
}

function countNear(U: number[], t: number): number {
  let c = 0
  for (const u of U) if (Math.abs(u - t) <= 1e-12) c++
  return c
}

function insertKnotOnce(
  H: number[][],
  U: number[],
  degree: number,
  t: number,
): { H: number[][]; U: number[] } {
  const n = H.length
  let k = n - 1
  while (k >= degree && U[k]! > t) k--
  if (k < degree) k = degree
  const Q: number[][] = new Array(n + 1)
  for (let i = 0; i <= k - degree; i++) Q[i] = H[i]!.slice()
  for (let i = k - degree + 1; i <= k; i++) {
    const denom = U[i + degree]! - U[i]!
    const alpha = denom > 1e-15 ? (t - U[i]!) / denom : 0
    const a = H[i]!
    const b = H[i - 1]!
    Q[i] = a.map((c, j) => alpha * c + (1 - alpha) * b[j]!)
  }
  for (let i = k + 1; i <= n; i++) Q[i] = H[i - 1]!.slice()
  const newU = [...U.slice(0, k + 1), t, ...U.slice(k + 1)]
  return { H: Q, U: newU }
}

/**
 * Exact trimming of a non-periodic (rational) NURBS curve to `[first, last]`.
 *
 * Uses homogeneous-coordinate Böhm knot insertion (insert `first` and `last` up
 * to multiplicity `degree + 1`, then slice the affected control points) so
 * rational curves remain mathematically exact. Throws plain `Error` for invalid
 * input; callers wrap it into domain-specific error codes.
 *
 * @param input - NURBS curve data (non-periodic).
 * @param first - Trim interval start inside the natural domain.
 * @param last - Trim interval end inside the natural domain.
 * @returns Trimmed clamped NURBS with exact endpoints `first`/`last`.
 */
export function trimNurbsCurve(input: TrimNurbsInput, first: number, last: number): TrimNurbsResult {
  if (input.periodic === true) throw new Error('periodic NURBS input is not supported')
  const p = input.degree
  if (!Number.isInteger(p) || p < 1) throw new Error(`degree must be an integer >= 1, got ${p}`)
  if (!Array.isArray(input.knots) || !Array.isArray(input.multiplicities) || input.knots.length !== input.multiplicities.length) {
    throw new Error('knots and multiplicities must be arrays of the same length')
  }
  if (input.knots.length < 2) throw new Error('at least two distinct knots are required')
  for (let i = 0; i < input.knots.length; i++) {
    if (!Number.isFinite(input.knots[i]!)) throw new Error(`knots[${i}] is not finite`)
    if (!Number.isInteger(input.multiplicities[i]) || input.multiplicities[i]! <= 0) {
      throw new Error(`multiplicities[${i}] must be a positive integer`)
    }
    if (i > 0 && !(input.knots[i]! > input.knots[i - 1]!)) throw new Error('knots must be strictly increasing')
  }
  if (!Array.isArray(input.poles) || input.poles.length < p + 1) throw new Error('not enough control points')
  const dim = input.poles[0]?.length ?? 0
  if (dim < 2) throw new Error('pole dimension must be at least 2')
  for (const pole of input.poles) {
    if (!Array.isArray(pole) || pole.length !== dim || !pole.every(Number.isFinite)) {
      throw new Error('all poles must be finite vectors of the same dimension')
    }
  }
  const rational = input.rational === true
  const n = input.poles.length
  if (rational) {
    if (!Array.isArray(input.weights) || input.weights.length !== n) {
      throw new Error('rational input requires weights matching poles.length')
    }
    if (!input.weights.every((w) => Number.isFinite(w) && w > 0)) {
      throw new Error('weights must be finite and > 0')
    }
  }
  let U = expandKnots(input.knots, input.multiplicities)
  if (U.length !== n + p + 1) {
    throw new Error(`sum(multiplicities) must equal poles.length + degree + 1 (${n + p + 1}), got ${U.length}`)
  }
  if (!Number.isFinite(first) || !Number.isFinite(last) || !(last > first)) {
    throw new Error(`trim interval must satisfy last > first, got [${first}, ${last}]`)
  }
  const domA = U[p]!
  const domB = U[n]!
  const TOL = 1e-9
  if (first < domA - TOL || last > domB + TOL) {
    throw new Error(`trim interval [${first}, ${last}] outside natural domain [${domA}, ${domB}]`)
  }
  let a = first
  let b = last
  if (Math.abs(a - domA) <= TOL) a = domA
  if (Math.abs(b - domB) <= TOL) b = domB
  if (!(b > a)) throw new Error('trim interval collapses after domain snapping')

  const w0 = rational ? input.weights! : input.poles.map(() => 1)
  let H: number[][] = input.poles.map((pole, i) => [...pole.map((c) => c * w0[i]!), w0[i]!])

  for (const target of [a, b]) {
    let mult = countNear(U, target)
    while (mult < p + 1) {
      const r = insertKnotOnce(H, U, p, target)
      H = r.H
      U = r.U
      mult++
    }
  }

  let i0 = -1
  let i1 = -1
  for (let i = 0; i < U.length; i++) {
    if (i0 < 0 && Math.abs(U[i]! - a) <= TOL) i0 = i
    if (Math.abs(U[i]! - b) <= TOL) { i1 = i; break }
  }
  if (i0 < 0 || i1 < 0 || i1 < i0) throw new Error('trimmed endpoints not found in expanded knots')

  const newH = H.slice(i0, i1)
  if (newH.length < p + 1) throw new Error('trimmed control point count is too small')
  const newU = U.slice(i0, i1 + p + 1)
  if (newU.length !== newH.length + p + 1) throw new Error('trimmed knot vector length mismatch')

  const outPoles: number[][] = []
  const outWeights: number[] = []
  for (const h of newH) {
    const w = h[dim]!
    if (!(Math.abs(w) > 1e-15) || !Number.isFinite(w)) throw new Error('degenerate homogeneous weight in trim result')
    outPoles.push(h.slice(0, dim).map((c) => c / w))
    outWeights.push(w)
  }

  const outKnots: number[] = []
  const outMults: number[] = []
  for (const u of newU) {
    const lastIdx = outKnots.length - 1
    if (lastIdx >= 0 && Math.abs(u - outKnots[lastIdx]!) <= 1e-12) {
      outMults[lastIdx]!++
    } else {
      outKnots.push(u)
      outMults.push(1)
    }
  }
  if (outKnots.length < 2) throw new Error('trim result has fewer than two distinct knots')
  outKnots[0] = a
  outKnots[outKnots.length - 1] = b
  if (outMults[0] !== p + 1 || outMults[outMults.length - 1] !== p + 1) {
    throw new Error('trim result endpoints are not clamped to multiplicity degree + 1')
  }
  return {
    degree: p,
    knots: outKnots,
    multiplicities: outMults,
    poles: outPoles,
    weights: rational ? outWeights : outPoles.map(() => 1),
    rational,
    periodic: false,
  }
}

function badData(detail: string): never {
  throw faijsError('E_PCURVE_TO_BSPLINE_BAD_DATA', detail, {
    hint: 'Pass a valid EdgePcurve from cad.pcurves(..., { source: "native" }).',
  })
}

function unsupportedKind(kind: string): never {
  throw faijsError('E_PCURVE_TO_BSPLINE_UNSUPPORTED_KIND', `nativeToBspline does not support pcurve kind "${kind}"`, {
    hint: 'Supported kinds: line, circle, ellipse, bspline, bezier.',
  })
}

function finiteNumber(v: unknown, name: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) badData(`${name} must be a finite number`)
  return v
}

function finitePoint(v: unknown, name: string): [number, number] {
  if (!Array.isArray(v) || v.length < 2) badData(`${name} must be a 2D point`)
  return [finiteNumber(v[0], `${name}[0]`), finiteNumber(v[1], `${name}[1]`)]
}

function validatePoles(poles: unknown, degree: number): Array<[number, number]> {
  if (!Array.isArray(poles)) badData('poles must be an array')
  if (poles.length < degree + 1) badData(`poles count ${poles.length} is less than degree + 1 = ${degree + 1}`)
  return poles.map((pole, i) => finitePoint(pole, `poles[${i}]`))
}

function validateWeights(weights: unknown, n: number): number[] {
  if (!Array.isArray(weights) || weights.length !== n) badData(`weights must have ${n} entries`)
  return weights.map((w, i) => {
    const val = finiteNumber(w, `weights[${i}]`)
    if (!(val > 0)) badData(`weights[${i}] must be > 0`)
    return val
  })
}

function validateKnotsPart(knots: unknown, mults: unknown): { knots: number[]; multiplicities: number[] } {
  if (!Array.isArray(knots) || !Array.isArray(mults) || knots.length !== mults.length || knots.length < 2) {
    badData('knots and multiplicities must be same-length arrays with at least two distinct knots')
  }
  const outKnots = knots.map((k, i) => finiteNumber(k, `knots[${i}]`))
  const outMults = mults.map((m, i) => {
    const val = finiteNumber(m, `multiplicities[${i}]`)
    if (!Number.isInteger(val) || val <= 0) badData(`multiplicities[${i}] must be a positive integer`)
    return val
  })
  return { knots: outKnots, multiplicities: outMults }
}

/**
 * Convert a native `EdgePcurve` to an exact non-periodic rational 2D B-spline.
 *
 * Supported kinds: `line`, `circle`, `ellipse`, `bspline`, `bezier`.
 * Circles/ellipses produce quadratic rational NURBS on `[0, 1]` with a
 * `rational-arc-mobius` parameter map; B-spline/Bezier input is trimmed on its
 * natural domain via `trimNurbsCurve` when `domainAligned` is false.
 *
 * @group 测量
 * @inputs 1
 * @async false
 * @qual ok
 * @name nativeToBspline
 * @note Converts native pcurve data only; no OCCT handle is consumed or leaked.
 * @param p - Native `EdgePcurve` (from `cad.pcurves(shape, { source: 'native' })`). type:object required:true
 * @returns object Exact non-periodic rational 2D B-spline plus parameter map.
 * @example
 * const bs = cad.nativeToBspline(pcurves[0])
 */
export function nativeToBspline(p: EdgePcurve): Bspline2DResult {
  if (p === null || typeof p !== 'object') badData('pcurve must be an object')
  const kind = String(p.kind)
  const first = finiteNumber(p.first, 'first')
  const last = finiteNumber(p.last, 'last')
  if (!(last > first)) badData(`pcurve domain must satisfy last > first, got [${first}, ${last}]`)

  if (kind === 'line') {
    const point = finitePoint(p.point, 'line.point')
    const direction = finitePoint(p.direction, 'line.direction')
    if (Math.hypot(direction[0], direction[1]) < 1e-12) badData('line.direction must be non-zero')
    const evalAt = (t: number): [number, number] => [
      point[0] + (t - first) * direction[0],
      point[1] + (t - first) * direction[1],
    ]
    return {
      kind: 'bspline',
      degree: 1,
      poles: [evalAt(first), evalAt(last)],
      weights: [1, 1],
      knots: [first, last],
      multiplicities: [2, 2],
      rational: false,
      periodic: false,
      first,
      last,
      parameterMapping: { kind: 'identity' },
    }
  }

  if (kind === 'circle' || kind === 'ellipse') {
    const center = finitePoint(p.center, `${kind}.center`)
    const xDirRaw = finitePoint(p.xDir, `${kind}.xDir`)
    const yDirRaw = finitePoint(p.yDir, `${kind}.yDir`)
    const xl = Math.hypot(xDirRaw[0], xDirRaw[1])
    const yl = Math.hypot(yDirRaw[0], yDirRaw[1])
    if (xl < 1e-12 || yl < 1e-12) badData(`${kind}.xDir/yDir must be non-zero`)
    const xDir: [number, number] = [xDirRaw[0] / xl, xDirRaw[1] / xl]
    const yDir: [number, number] = [yDirRaw[0] / yl, yDirRaw[1] / yl]
    let a: number
    let b: number
    if (kind === 'circle') {
      a = finiteNumber(p.radius, 'circle.radius')
      b = a
    } else {
      a = finiteNumber(p.majorRadius, 'ellipse.majorRadius')
      b = finiteNumber(p.minorRadius, 'ellipse.minorRadius')
    }
    if (!(a > 0) || !(b > 0)) badData(`${kind} radii must be > 0`)
    const tA = first
    const tB = last
    const N = Math.max(1, Math.ceil((tB - tA) / (Math.PI / 2) - 1e-12))
    const delta = (tB - tA) / N
    const wc = Math.cos(delta / 2)
    if (!(wc > 0)) badData('rational arc segment must have delta <= pi')
    const poles: Array<[number, number]> = []
    const weights: number[] = []
    for (let k = 0; k <= N; k++) {
      const t = tA + k * delta
      poles.push([
        center[0] + a * Math.cos(t) * xDir[0] + b * Math.sin(t) * yDir[0],
        center[1] + a * Math.cos(t) * xDir[1] + b * Math.sin(t) * yDir[1],
      ])
      weights.push(1)
      if (k < N) {
        const tm = tA + (k + 0.5) * delta
        poles.push([
          center[0] + (a * Math.cos(tm) / wc) * xDir[0] + (b * Math.sin(tm) / wc) * yDir[0],
          center[1] + (a * Math.cos(tm) / wc) * xDir[1] + (b * Math.sin(tm) / wc) * yDir[1],
        ])
        weights.push(wc)
      }
    }
    const knots: number[] = []
    const multiplicities: number[] = []
    for (let k = 0; k <= N; k++) {
      knots.push(k / N)
      multiplicities.push(k === 0 || k === N ? 3 : 2)
    }
    const spans: RationalArcSpan[] = []
    for (let k = 0; k < N; k++) {
      spans.push({
        tA: tA + k * delta,
        tB: tA + (k + 1) * delta,
        sA: k / N,
        sB: (k + 1) / N,
      })
    }
    return {
      kind: 'bspline',
      degree: 2,
      poles,
      weights,
      knots,
      multiplicities,
      rational: true,
      periodic: false,
      first,
      last,
      parameterMapping: { kind: 'rational-arc-mobius', spans },
    }
  }

  if (kind === 'bspline' || kind === 'bezier') {
    if (p.periodic === true) {
      throw faijsError(
        'E_PCURVE_TO_BSPLINE_UNSUPPORTED_PERIODIC',
        'nativeToBspline cannot convert a periodic B-spline pcurve',
        { hint: 'Unperiodize the native periodic B-spline first, then convert.' },
      )
    }
    if (p.degree === undefined) badData(`${kind} pcurve is missing degree`)
    const degree = finiteNumber(p.degree, 'degree')
    if (!Number.isInteger(degree) || degree < 1) badData(`degree must be an integer >= 1, got ${degree}`)
    if (p.knots === undefined || p.multiplicities === undefined) badData(`${kind} pcurve is missing knots/multiplicities`)
    const { knots, multiplicities } = validateKnotsPart(p.knots, p.multiplicities)
    const poles = validatePoles(p.poles, degree)
    const rational = p.rational === true
    const sumMult = multiplicities.reduce((s, m) => s + m, 0)
    if (sumMult !== poles.length + degree + 1) {
      badData(`sum(multiplicities) must equal poles.length + degree + 1 (${poles.length + degree + 1}), got ${sumMult}`)
    }
    const weights = rational
      ? validateWeights(p.weights, poles.length)
      : Array.from({ length: poles.length }, () => 1)
    if (rational && p.weights === undefined) badData('rational B-spline is missing weights')
    const aligned =
      Math.abs(knots[0]! - first) <= 1e-9 &&
      Math.abs(knots[knots.length - 1]! - last) <= 1e-9
    if (p.domainAligned === true && aligned) {
      return {
        kind: 'bspline',
        degree,
        poles,
        weights,
        knots: [...knots],
        multiplicities: [...multiplicities],
        rational,
        periodic: false,
        first,
        last,
        parameterMapping: { kind: 'identity' },
      }
    }
    let trimmed: TrimNurbsResult
    try {
      trimmed = trimNurbsCurve(
        {
          degree,
          knots,
          multiplicities,
          poles,
          weights: rational ? weights : undefined,
          rational,
          periodic: false,
        },
        first,
        last,
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      throw faijsError('E_PCURVE_TO_BSPLINE_BAD_DATA', msg, {
        hint: 'Check the native pcurve knots, multiplicities, poles and [first, last] domain.',
      })
    }
    return {
      kind: 'bspline',
      degree: trimmed.degree,
      poles: trimmed.poles.map((pole) => [pole[0]!, pole[1]!] as [number, number]),
      weights: trimmed.weights,
      knots: trimmed.knots,
      multiplicities: trimmed.multiplicities,
      rational: trimmed.rational,
      periodic: false,
      first,
      last,
      parameterMapping: { kind: 'identity' },
    }
  }

  return unsupportedKind(kind)
}
