/**
 * GOTCHA regression (2026-12-24): a self-tangent closed wire must not be
 * swallowed by the G1-7 planar arrangement.
 *
 * Real fixture: the Sprocket "Radius" sketch (ISO 606 simplex 1¾x1¼ z21) carries a
 * crescent-shaped groove profile whose two arcs meet the adjacent lines at the
 * crescent tips with antiparallel tangents. The DCEL walk tied between the
 * arriving edge's twin and the correct continuation (same outgoing angle), so it
 * retraced itself into a zero-area figure-eight; every candidate face was then
 * dropped by the area filter, `faces` came back empty, and — because
 * `faces.length !== baselineCount` — the endpoint-chaining fallback was skipped,
 * so `shapeFromGeoms` threw `E_SKETCHC_NO_CONTOUR` on a perfectly valid wire.
 *
 * The fixture coordinates are the FCStd's own values (Part::GeomArcOfCircle
 * CenterX/CenterY/Radius/StartAngle/EndAngle), so this test is independent of any
 * converter.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '@faicad/faijs/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '@faicad/faijs/brep/engine/registry'
import { getBrepApi } from '@faicad/faijs/brep/handle-bridge'
import { configureBackends, CONTRACT_VERSION } from '@faicad/faijs/runtime-state'
import { brepOf } from '@faicad/faijs/shape'
import { shapeFromGeoms } from '../../src/sketch/faces.js'
import { extractContours } from '../../src/sketch/contour.js'
import { extractArrangementContours } from '../../src/sketch/arrangement.js'
import type { SketchGeom } from '../../src/sketch/canonical.js'

beforeAll(async () => {
  await initOcctWasm()
  await registerOcctBrepEngine()
  const brep = (await getActiveBrepEngine()).primitives
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: {},
    kernel: { brep, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: undefined,
    cad: undefined,
  } as never)
}, 120000)

/** The Sprocket crescent profile, in the FCStd's own geometry (8 drawable segments). */
function sprocketCrescent(): SketchGeom[] {
  return [
    { kind: 'line', x1: 138.1284512125365893, y1: 0, x2: 158.5, y2: 0 },
    { kind: 'arc', cx: 138.1284512125365893, cy: 44, r: 44, a0: 4.7123889803846897, a1: 5.1937542648432178 },
    { kind: 'line', x1: 158.5, y1: 5, x2: 158.5, y2: 24.3999999999999986 },
    { kind: 'line', x1: 138.1284512125365893, y1: 29.3999999999999986, x2: 158.5, y2: 29.3999999999999986 },
    { kind: 'arc', cx: 138.1284512125365893, cy: -14.6000000000000014, r: 44, a0: 1.0894310423363682, a1: 1.5707963267948966 },
    { kind: 'line', x1: 158.5, y1: 29.3999999999999986, x2: 178.8715487874634, y2: 29.3999999999999986 },
    { kind: 'line', x1: 178.8715487874634, y1: 29.3999999999999986, x2: 178.8715487874634, y2: 0 },
    { kind: 'line', x1: 178.8715487874634, y1: 0, x2: 158.5, y2: 0 },
  ]
}

/**
 * Independent area oracle: exact signed area of the chained loop via Green's
 * theorem (`½∮(x dy − y dx)`), with the analytic arc contribution. A chord-only
 * shoelace is NOT usable here — the crescent's two arcs are major contributors.
 */
function loopArea(geoms: SketchGeom[]): number {
  // GOTCHA: `extractContours` takes the FCStd-shaped geom record; the canonical
  // sketch geoms used here carry the same fields without index/z1/z2.
  const contours = extractContours(geoms as never[])
  expect(contours.length).toBe(1)
  expect(contours[0]!.closed).toBe(true)
  let area = 0
  for (const s of contours[0]!.segments) {
    if (s.kind === 'line') {
      area += 0.5 * (s.x1 * s.y2 - s.x2 * s.y1)
    } else if (s.kind === 'centerAngleArc') {
      const a0 = s.ccw ? s.startAngle : s.endAngle
      const a1 = s.ccw ? s.endAngle : s.startAngle
      const delta = a1 - a0
      const sign = s.ccw ? 1 : -1
      area += sign * 0.5 * (
        s.radius * s.radius * delta +
        s.radius * s.cx * (Math.sin(a1) - Math.sin(a0)) -
        s.radius * s.cy * (Math.cos(a1) - Math.cos(a0))
      )
    }
  }
  return Math.abs(area)
}

describe('planar arrangement — self-tangent (cusp) loops', () => {
  it('falls back to endpoint chaining when no interior cut exists', () => {
    const geoms = sprocketCrescent()
    // No two primitives cross in their interiors, so the arrangement must defer
    // to `extractContours` (which keeps exact holes / curve fidelity).
    expect(extractArrangementContours(geoms as never[])).toBeUndefined()
  })

  it('builds exactly one face with the chained loop area (no E_SKETCHC_NO_CONTOUR)', () => {
    const geoms = sprocketCrescent()
    const expected = loopArea(geoms)
    const shape = shapeFromGeoms(geoms, 'face', 'XY')
    const handle = brepOf(shape) as never
    const faces = getBrepApi().getSubShapes(handle, 'face' as never) as never[]
    expect(faces.length).toBe(1)
    let totalArea = 0
    for (const f of faces) totalArea += getBrepApi().getSurfaceArea(f)
    expect(totalArea).toBeGreaterThan(0)
    expect(totalArea).toBeCloseTo(expected, 3)
  })
})
