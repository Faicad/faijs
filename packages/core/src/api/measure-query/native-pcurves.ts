/**
 * WP1: native 2D p-curves collected from `occt-wasm.curveOnSurfaceData`.
 *
 * The kernel encodes 2D curves in the existing `CurveData` union with every
 * z coordinate set to 0. This module converts that encoding into the public
 * `PcurveData` shape without changing the default reconstructed output.
 */

import type { CurveData, OcctKernel, ShapeHandle } from 'occt-wasm'
import type { EdgePcurve, FacePcurves, PcurveData } from './index'
import { faijsError } from '../faijs-error'

type NativeKernel = OcctKernel

const Z_TOL = 1e-9

function bad2d(detail: string, details?: Record<string, unknown>): never {
  throw faijsError('E_PCURVES_BAD_2D_DATA', detail, {
    hint: 'The kernel returned malformed native pcurve data.',
    ...(details !== undefined ? { details } : {}),
  })
}

function num(v: unknown, name: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) bad2d(`${name} must be a finite number`)
  return v
}

function vec3(v: unknown, name: string): { x: number; y: number; z: number } {
  if (v === null || typeof v !== 'object') bad2d(`${name} must be a vec3 object`)
  const o = v as { x?: unknown; y?: unknown; z?: unknown }
  return { x: num(o.x, `${name}.x`), y: num(o.y, `${name}.y`), z: num(o.z, `${name}.z`) }
}

function checkZ(z: number, name: string): void {
  if (Math.abs(z) > Z_TOL) bad2d(`${name}.z must be ~0 for a 2D pcurve encoding, got ${z}`)
}

function checkUnitAxis(axis: { x: number; y: number; z: number }, name: string): void {
  if (Math.abs(axis.z) < 1 - Z_TOL) {
    bad2d(`${name}.z must be +1 or -1 (2D chirality sign), got ${axis.z}`)
  }
}

function decodeBsplineFields(
  b: NonNullable<Extract<CurveData, { kind: 'bspline' }>['bspline']> | undefined,
  kind: string,
  first: number,
  last: number,
): PcurveData {
  const base: PcurveData = {
    kind,
    first,
    last,
    source: 'native',
    parameterDomain: 'native',
  }
  if (kind === 'bspline' || kind === 'bezier') {
    if (b === undefined) bad2d(`${kind} pcurve is missing bspline coefficients`)
  }
  if (b === undefined) {
    base.exact = false
    return base
  }
  const degree = num(b.degree, 'bspline.degree')
  if (!Number.isInteger(degree) || degree < 1) bad2d(`bspline.degree must be an integer >= 1, got ${degree}`)
  if (!Array.isArray(b.knots) || !Array.isArray(b.multiplicities)) bad2d('bspline.knots/multiplicities must be arrays')
  if (!Array.isArray(b.poles)) bad2d('bspline.poles must be an array')
  if (b.poles.length % 3 !== 0) bad2d(`bspline.poles flat length must be a multiple of 3, got ${b.poles.length}`)
  const nPoles = b.poles.length / 3
  const periodic = Boolean(b.periodic)
  // OCCT periodic B-splines may store only `degree` poles (closing pole is implicit);
  // non-periodic clamped B-splines require at least `degree + 1` poles.
  const minPoles = periodic ? degree : degree + 1
  if (nPoles < minPoles) bad2d(`bspline has ${nPoles} poles, fewer than ${periodic ? 'degree' : 'degree+1'}=${minPoles}`)
  const knots = b.knots.map((k, i) => num(k, `bspline.knots[${i}]`))
  const multiplicities = b.multiplicities.map((m, i) => num(m, `bspline.multiplicities[${i}]`))
  const poles: Array<[number, number]> = []
  for (let i = 0; i < nPoles; i++) {
    const u = num(b.poles[3 * i], `bspline.poles[${3 * i}]`)
    const v = num(b.poles[3 * i + 1], `bspline.poles[${3 * i + 1}]`)
    const z = num(b.poles[3 * i + 2], `bspline.poles[${3 * i + 2}]`)
    checkZ(z, `bspline.pole[${i}]`)
    poles.push([u, v])
  }
  const rational = Boolean(b.rational)
  let weights: number[]
  if (rational) {
    if (!Array.isArray(b.weights) || b.weights.length !== nPoles) {
      bad2d(`rational bspline weights must have ${nPoles} entries`)
    }
    weights = b.weights.map((w, i) => {
      const val = num(w, `bspline.weights[${i}]`)
      if (!(val > 0)) bad2d(`bspline.weights[${i}] must be > 0`)
      return val
    })
  } else {
    weights = Array.from({ length: nPoles }, () => 1)
  }
  const domainAligned =
    knots.length >= 2 &&
    Math.abs(knots[0]! - first) <= Z_TOL &&
    Math.abs(knots[knots.length - 1]! - last) <= Z_TOL
  base.degree = degree
  base.knots = knots
  base.multiplicities = multiplicities
  base.poles = poles
  base.weights = weights
  base.rational = rational
  base.periodic = periodic
  base.domainAligned = domainAligned
  base.exact = kind === 'bspline' || kind === 'bezier'
  return base
}

/**
 * Convert a kernel `CurveData` 2D-z=0 encoding into public `PcurveData` fields.
 *
 * @param d2 - Decoded `curveOnSurfaceData` value.
 * @returns Public p-curve fields (without edge index / edge parameter domain / tolerance).
 */
export function curveDataTo2D(d2: CurveData): PcurveData {
  if (d2 === null || typeof d2 !== 'object') bad2d('curve data must be an object')
  const kind = String((d2 as { kind?: unknown }).kind ?? '')
  const first = num((d2 as { first?: unknown }).first, 'first')
  const last = num((d2 as { last?: unknown }).last, 'last')
  if (!(last >= first)) bad2d(`pcurve domain must satisfy last >= first, got [${first}, ${last}]`)

  switch (kind) {
    case 'line': {
      const d = d2 as Extract<CurveData, { kind: 'line' }>
      const point = vec3(d.point, 'line.point')
      const direction = vec3(d.direction, 'line.direction')
      checkZ(point.z, 'line.point')
      checkZ(direction.z, 'line.direction')
      const out: PcurveData = {
        kind,
        point: [point.x + first * direction.x, point.y + first * direction.y],
        direction: [direction.x, direction.y],
        first,
        last,
        source: 'native',
        parameterDomain: 'native',
        exact: true,
      }
      return out
    }
    case 'circle': {
      const d = d2 as Extract<CurveData, { kind: 'circle' }>
      const center = vec3(d.center, 'circle.center')
      const axis = vec3(d.axis, 'circle.axis')
      const xd = vec3(d.xDirection, 'circle.xDirection')
      checkZ(center.z, 'circle.center')
      checkZ(xd.z, 'circle.xDirection')
      checkUnitAxis(axis, 'circle.axis')
      const radius = num(d.radius, 'circle.radius')
      if (!(radius > 0)) bad2d(`circle.radius must be > 0, got ${radius}`)
      const xDir: [number, number] = [xd.x, xd.y]
      const s = axis.z >= 0 ? 1 : -1
      const yDir: [number, number] = [s * -xDir[1], s * xDir[0]]
      return {
        kind,
        center: [center.x, center.y],
        radius,
        xDir,
        yDir,
        first,
        last,
        source: 'native',
        parameterDomain: 'native',
        exact: true,
      }
    }
    case 'ellipse':
    case 'hyperbola': {
      const d = d2 as Extract<CurveData, { kind: 'ellipse' | 'hyperbola' }>
      const center = vec3(d.center, `${kind}.center`)
      const axis = vec3(d.axis, `${kind}.axis`)
      const md = vec3(d.majorDirection, `${kind}.majorDirection`)
      checkZ(center.z, `${kind}.center`)
      checkZ(md.z, `${kind}.majorDirection`)
      checkUnitAxis(axis, `${kind}.axis`)
      const majorRadius = num(d.majorRadius, `${kind}.majorRadius`)
      const minorRadius = num(d.minorRadius, `${kind}.minorRadius`)
      if (!(majorRadius > 0)) bad2d(`${kind}.majorRadius must be > 0, got ${majorRadius}`)
      if (!(minorRadius > 0)) bad2d(`${kind}.minorRadius must be > 0, got ${minorRadius}`)
      const xDir: [number, number] = [md.x, md.y]
      const s = axis.z >= 0 ? 1 : -1
      const yDir: [number, number] = [s * -xDir[1], s * xDir[0]]
      return {
        kind,
        center: [center.x, center.y],
        majorRadius,
        minorRadius,
        xDir,
        yDir,
        first,
        last,
        source: 'native',
        parameterDomain: 'native',
        exact: true,
      }
    }
    case 'parabola': {
      const d = d2 as Extract<CurveData, { kind: 'parabola' }>
      const vertex = vec3(d.vertex, 'parabola.vertex')
      const axis = vec3(d.axis, 'parabola.axis')
      const xd = vec3(d.xDirection, 'parabola.xDirection')
      checkZ(vertex.z, 'parabola.vertex')
      checkZ(xd.z, 'parabola.xDirection')
      checkUnitAxis(axis, 'parabola.axis')
      const focal = num(d.focal, 'parabola.focal')
      if (!(focal > 0)) bad2d(`parabola.focal must be > 0, got ${focal}`)
      const xDir: [number, number] = [xd.x, xd.y]
      const s = axis.z >= 0 ? 1 : -1
      const yDir: [number, number] = [s * -xDir[1], s * xDir[0]]
      return {
        kind,
        vertex: [vertex.x, vertex.y],
        focal,
        xDir,
        yDir,
        first,
        last,
        source: 'native',
        parameterDomain: 'native',
        exact: true,
      }
    }
    case 'bspline':
    case 'bezier':
    case 'offset':
    case 'other': {
      const d = d2 as Extract<CurveData, { kind: 'bspline' | 'bezier' | 'offset' | 'other' }>
      return decodeBsplineFields('bspline' in d ? d.bspline : undefined, kind, first, last)
    }
    default:
      bad2d(`unsupported native pcurve kind ${JSON.stringify(kind)}`)
  }
}

/** Internal per-face result carrying the face-local edge handles used as index carriers. */
export type CollectedFacePcurves = FacePcurves & { faceLocalEdgeHandles: ShapeHandle[] }

/**
 * Collect native p-curves for every face handle using `curveOnSurfaceData`.
 *
 * @param raw - Active OCCT kernel facade.
 * @param _rootHandle - Root shape handle (reserved for topology graph reuse).
 * @param faceHandles - Face handles in shape order.
 * @returns One per-face p-curve set per face, preserving edge index alignment.
 */
export function collectNativePCurves(
  raw: NativeKernel,
  _rootHandle: ShapeHandle,
  faceHandles: ShapeHandle[],
): CollectedFacePcurves[] {
  const out: CollectedFacePcurves[] = []
  for (let f = 0; f < faceHandles.length; f++) {
    const fh = faceHandles[f]!
    const surfaceType = String(raw.surfaceType(fh))
    const ub = raw.uvBounds(fh)
    const nativeUvBounds = { uMin: ub.uMin, uMax: ub.uMax, vMin: ub.vMin, vMax: ub.vMax }
    const fTol = raw.shapeTolerance(fh)
    const edgeHandles = raw.getSubShapes(fh, 'edge')
    const items: EdgePcurve[] = []
    for (let i = 0; i < edgeHandles.length; i++) {
      const eh = edgeHandles[i]!
      let d2: CurveData
      try {
        d2 = raw.curveOnSurfaceData(eh, fh)
      } catch (err) {
        const kernelMessage = err instanceof Error ? err.message : String(err)
        throw faijsError(
          'E_PCURVES_NATIVE_MISSING',
          `face ${f} edge ${i}: ${kernelMessage}`,
          {
            hint: 'The edge has no stored native pcurve on this face; use reconstructed pcurves or inspect topology first.',
            details: { faceIndex: f, edgeIndex: i, kernelMessage },
          },
        )
      }
      let eRange: { first: number; last: number }
      try {
        const pr = raw.curveParameters(eh)
        eRange = { first: pr.first, last: pr.last }
      } catch {
        eRange = { first: d2.first, last: d2.last }
      }
      const base = curveDataTo2D(d2)
      items.push({
        ...base,
        edgeIndex: i,
        first: base.first,
        last: base.last,
        edgeFirst: eRange.first,
        edgeLast: eRange.last,
        source: 'native',
        parameterDomain: 'native',
        tolerance: Math.max(raw.shapeTolerance(eh), fTol),
      })
    }
    out.push({
      faceIndex: f,
      surfaceType,
      nativeUvBounds,
      pcurves: items,
      faceLocalEdgeHandles: edgeHandles,
    })
  }
  return out
}

// Re-export the shared type for internal consumers without adding runtime imports.
export type { PcurveData }
