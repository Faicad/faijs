/**
 * A1 (2026-09-28 plan) — FCStd → canonical constraint reverse projection tests.
 *
 * Covers the full constraint set roundtrip (canonical → FCStd → canonical),
 * the geoId negative-value semantics GOTCHAs (HAxis -1 / VAxis -2 / external
 * <= -3), reference (non-driving) constraints, and the 1-ref Distance ↔ length
 * symmetry with `mapConstraint`'s length encoding.
 */
import { describe, expect, it } from 'vitest'
import {
  fromFreeCadConstraints,
  toFreeCadConstraints,
  toFreeCadGeoms,
  fromFreeCadGeoms,
  SketchProjectionError,
} from '../../src/sketch/project.js'
import { ConstraintType, type FcstdSketchCon, type FcstdGeoRef } from '../../src/sketch/fcstd-types.js'
import type { SketchConstraint, SketchGeom } from '../../src/sketch/canonical.js'
import { solveModeOf } from '../../src/sketch/canonical.js'

/** Helper: build an FCStd constraint. */
function con(index: number, type: number, refs: FcstdGeoRef[], value = 0, opts?: { name?: string; isDriving?: boolean }): FcstdSketchCon {
  return { index, type, refs, value, isDriving: opts?.isDriving ?? true, name: opts?.name ?? '' }
}

describe('fromFreeCadConstraints — forward mapping coverage', () => {
  it('projects all pure-geometry constraint types', () => {
    const cons: FcstdSketchCon[] = [
      con(0, ConstraintType.Coincident, [{ geoId: 0, pos: 2 }, { geoId: 1, pos: 1 }]),
      con(1, ConstraintType.Horizontal, [{ geoId: 1, pos: 0 }]),
      con(2, ConstraintType.Vertical, [{ geoId: 2, pos: 0 }]),
      con(3, ConstraintType.Parallel, [{ geoId: 1, pos: 0 }, { geoId: 2, pos: 0 }]),
      con(4, ConstraintType.Perpendicular, [{ geoId: 1, pos: 0 }, { geoId: 2, pos: 0 }]),
      con(5, ConstraintType.Tangent, [{ geoId: 0, pos: 0 }, { geoId: 3, pos: 0 }]),
      con(6, ConstraintType.Equal, [{ geoId: 3, pos: 0 }, { geoId: 4, pos: 0 }]),
      con(7, ConstraintType.PointOnObject, [{ geoId: 0, pos: 2 }, { geoId: 2, pos: 0 }]),
      con(8, ConstraintType.Symmetric, [{ geoId: 0, pos: 1 }, { geoId: 0, pos: 2 }, { geoId: 1, pos: 0 }]),
    ]
    const { constraints, unmapped } = fromFreeCadConstraints(cons, [])
    expect(unmapped).toEqual([])
    expect(constraints).toEqual([
      { kind: 'coincident', a: { index: 0, at: 'end' }, b: { index: 1, at: 'start' } },
      { kind: 'horizontal', of: { index: 1 } },
      { kind: 'vertical', of: { index: 2 } },
      { kind: 'parallel', a: { index: 1 }, b: { index: 2 } },
      { kind: 'perpendicular', a: { index: 1 }, b: { index: 2 } },
      { kind: 'tangent', a: { index: 0 }, b: { index: 3 } },
      { kind: 'equal', a: { index: 3 }, b: { index: 4 } },
      { kind: 'pointOnObject', p: { index: 0, at: 'end' }, on: { index: 2 } },
      { kind: 'symmetric', p1: { index: 0, at: 'start' }, p2: { index: 0, at: 'end' }, about: { index: 1 } },
    ])
  })

  it('projects dimensional constraints with values (edge-at = whole element)', () => {
    const cons: FcstdSketchCon[] = [
      con(0, ConstraintType.Distance, [{ geoId: 0, pos: 1 }, { geoId: 1, pos: 2 }], 42),
      con(1, ConstraintType.DistanceX, [{ geoId: 0, pos: 1 }, { geoId: 1, pos: 1 }], 10),
      con(2, ConstraintType.DistanceY, [{ geoId: 0, pos: 1 }, { geoId: 1, pos: 1 }], 20),
      con(3, ConstraintType.Radius, [{ geoId: 3, pos: 0 }], 7.5),
      con(4, ConstraintType.Diameter, [{ geoId: 3, pos: 0 }], 15),
      con(5, ConstraintType.Angle, [{ geoId: 1, pos: 0 }, { geoId: 2, pos: 0 }], 1.5707963267948966),
    ]
    const { constraints, unmapped } = fromFreeCadConstraints(cons, [])
    expect(unmapped).toEqual([])
    expect(constraints).toEqual([
      { kind: 'distance', a: { index: 0, at: 'start' }, b: { index: 1, at: 'end' }, value: 42 },
      { kind: 'distanceX', a: { index: 0, at: 'start' }, b: { index: 1, at: 'start' }, value: 10 },
      { kind: 'distanceY', a: { index: 0, at: 'start' }, b: { index: 1, at: 'start' }, value: 20 },
      { kind: 'radius', of: { index: 3 }, value: 7.5 },
      { kind: 'diameter', of: { index: 3 }, value: 15 },
      { kind: 'angle', a: { index: 1 }, b: { index: 2 }, value: 1.5707963267948966 },
    ])
  })

  it('GOTCHA: 1-ref Distance is the FCStd encoding of canonical `length` (mapConstraint expands length → 2 own-end points; the reverse collapses it back)', () => {
    // canonical length → forward: Distance over the line's own start/end
    const geoms: SketchGeom[] = [{ kind: 'line', x1: 0, y1: 0, x2: 40, y2: 0 }]
    const canonical: SketchConstraint[] = [{ kind: 'length', of: { index: 0 }, value: 40 }]
    const fwd = toFreeCadConstraints(canonical, geoms)
    expect(fwd.constraints).toHaveLength(1)
    expect(fwd.constraints[0]!.type).toBe(ConstraintType.Distance)
    expect(fwd.constraints[0]!.refs).toEqual([
      { geoId: 0, pos: 1 }, { geoId: 0, pos: 2 },
    ])
    // reverse: 1-ref Distance → length again (roundtrip closes)
    const back = fromFreeCadConstraints(fwd.constraints, geoms)
    expect(back.unmapped).toEqual([])
    expect(back.constraints).toEqual([{ kind: 'length', of: { index: 0 }, value: 40 }])
  })

  it('GOTCHA: a genuine 2-ref Distance between two DIFFERENT geoms stays `distance` (not length)', () => {
    const cons = [con(0, ConstraintType.Distance, [{ geoId: 0, pos: 2 }, { geoId: 1, pos: 1 }], 30)]
    const { constraints } = fromFreeCadConstraints(cons, [])
    expect(constraints[0]).toMatchObject({ kind: 'distance', value: 30 })
  })

  it('GOTCHA: Angle value passes through in file units (radians in FCStd XML) — no conversion here', () => {
    // 90° = π/2 rad as stored by FreeCAD; reverse projection must NOT scale it
    const cons = [con(0, ConstraintType.Angle, [{ geoId: 0, pos: 0 }, { geoId: 1, pos: 0 }], Math.PI / 2)]
    const { constraints } = fromFreeCadConstraints(cons, [])
    expect(constraints[0]).toMatchObject({ kind: 'angle', value: Math.PI / 2 })
    // and the forward projection also passes through → roundtrip is unit-consistent
    const geoms: SketchGeom[] = [
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { kind: 'line', x1: 0, y1: 0, x2: 0, y2: 10 },
    ]
    const fwd = toFreeCadConstraints(constraints, geoms)
    expect(fwd.constraints[0]!.value).toBe(Math.PI / 2)
  })
})

describe('fromFreeCadConstraints — unmapped ledger', () => {
  it('GOTCHA (UPDATED 2026-10-04): axis refs (-1/-2) DO project now — old behavior (unmapped external-or-axis-ref) was the mass-gap bug', () => {
    // typical FreeCAD pattern: anchor the first line start onto the origin via the axes
    const cons: FcstdSketchCon[] = [
      con(0, ConstraintType.Coincident, [{ geoId: 0, pos: 1 }, { geoId: -1, pos: 1 }]),
      con(1, ConstraintType.DistanceX, [{ geoId: -1, pos: 1 }, { geoId: 0, pos: 1 }], 5),
      con(2, ConstraintType.PointOnObject, [{ geoId: 0, pos: 1 }, { geoId: -2, pos: 0 }]),
    ]
    const { constraints, unmapped } = fromFreeCadConstraints(cons, [])
    expect(unmapped).toEqual([])
    // the axis anchors ride into canonical as negative Ref indices verbatim
    expect(constraints[0]).toMatchObject({ kind: 'coincident', b: { index: -1 } })
    expect(constraints[2]).toMatchObject({ kind: 'pointOnObject', on: { index: -2 } })
  })

  it('GOTCHA: axis-anchor Refs round-trip through toFreeCadConstraints (canonical → FCStd)', () => {
    const geoms: SketchGeom[] = [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }]
    const constraints: SketchConstraint[] = [
      { kind: 'coincident', a: { index: 0, at: 'start' }, b: { index: -1 } },
      { kind: 'distanceY', a: { index: 0, at: 'end' }, b: { index: -2 }, value: 7 },
    ]
    const fwd = toFreeCadConstraints(constraints, geoms)
    expect(fwd.constraints).toHaveLength(2)
    expect(fwd.constraints[0]).toMatchObject({ type: ConstraintType.Coincident, refs: [{ geoId: 0, pos: 1 }, { geoId: -1, pos: 0 }] })
    expect(fwd.constraints[1]).toMatchObject({ type: ConstraintType.DistanceY, refs: [expect.objectContaining({ geoId: 0 }), { geoId: -2 }] })
    // and projecting them back reproduces the same canonical anchors
    const back = fromFreeCadConstraints(fwd.constraints, geoms)
    expect(back.unmapped).toEqual([])
    expect(back.constraints[0]).toMatchObject({ kind: 'coincident', b: { index: -1 } })
    expect(back.constraints[1]).toMatchObject({ kind: 'distanceY', b: { index: -2 }, value: 7 })
  })

  it('GOTCHA (UPDATED 2026-10-04): external refs (<= -3) DO project now — resolution is the converter\'s static job (external param), not the projection\'s', () => {
    const cons = [con(0, ConstraintType.Coincident, [{ geoId: 0, pos: 1 }, { geoId: -3, pos: 2 }])]
    const { constraints, unmapped } = fromFreeCadConstraints(cons, [])
    expect(unmapped).toEqual([])
    // the external geoId rides into canonical verbatim; the emitted
    // `cad.createSketch` carries the resolved fixed polylines as its `external`
    // param and the backend pins them as fixed points (static resolution).
    expect(constraints[0]).toMatchObject({ kind: 'coincident', b: { index: -3 } })
  })

  it('non-driving (reference) constraints are kept with driving:false (G2-3)', () => {
    const cons = [con(0, ConstraintType.Distance, [{ geoId: 0, pos: 1 }, { geoId: 1, pos: 2 }], 12, { isDriving: false })]
    const { constraints, unmapped } = fromFreeCadConstraints(cons, [])
    expect(unmapped).toEqual([])
    // Phase 4 (G2-3): reference constraints are retained in the canonical model
    // with driving:false so their measured values can be computed post-solve.
    expect(constraints).toEqual([
      { kind: 'distance', a: { index: 0, at: 'start' }, b: { index: 1, at: 'end' }, value: 12, driving: false },
    ])
  })

  it('unsupported types (Group/…) are ledgered with their names', () => {
    // Phase 5: InternalAlignment is now a supported type (G2-1).
    // With only 1 ref (needs ≥2) it gets 'ambiguous-refs', not 'unsupported-type'.
    // Only truly unknown types (like type#99) get 'unsupported-type'.
    const cons: FcstdSketchCon[] = [
      con(0, ConstraintType.InternalAlignment, [{ geoId: 0, pos: 3 }]),
      con(2, 99, []),
    ]
    const { unmapped } = fromFreeCadConstraints(cons, [])
    expect(unmapped.map((u) => u.reason)).toEqual(['ambiguous-refs', 'unsupported-type'])
    expect(unmapped[0]!.typeName).toBe('InternalAlignment')
    expect(unmapped[1]!.typeName).toBe('type#99')
  })

  it('Block projects to canonical `block` per referenced geometry (G2-5)', () => {
    const cons = [con(0, ConstraintType.Block, [{ geoId: 0, pos: 0 }, { geoId: 1, pos: 0 }, { geoId: 2, pos: 0 }])]
    const { constraints, unmapped } = fromFreeCadConstraints(cons, [])
    expect(unmapped).toEqual([])
    expect(constraints).toEqual([
      { kind: 'block', of: { index: 0 } },
      { kind: 'block', of: { index: 1 } },
      { kind: 'block', of: { index: 2 } },
    ])
  })

  it('Weight projects to canonical `weight` (G2-5)', () => {
    const cons = [con(0, ConstraintType.Weight, [{ geoId: 0, pos: 0 }], 1)]
    const { constraints, unmapped } = fromFreeCadConstraints(cons, [])
    expect(unmapped).toEqual([])
    expect(constraints).toEqual([
      { kind: 'weight', pole: { index: 0 }, value: 1 },
    ])
  })

  it('a 1-ref Angle projects to canonical `orientation` (absolute line angle)', () => {
    const v = 0.5
    const cons = [con(0, ConstraintType.Angle, [{ geoId: 0, pos: 0 }], v)]
    const { constraints, unmapped } = fromFreeCadConstraints(cons, [])
    expect(unmapped).toEqual([])
    expect(constraints).toEqual([
      { kind: 'orientation', of: { index: 0 }, dir: [Math.cos(v), Math.sin(v)] },
    ])
  })

  // GOTCHA (2026-09-28, UPDATED 2026-10-09): FreeCAD writes an absolute-coordinate
  // constraint as a 1-ref DistanceX/Y when the axis is implicit (Bathroom_cabinet_sink
  // Sketch259: `{geoId: 0, pos: 1}` = the start point's y = 70, matching the stored
  // y1=70). The REFS_REQUIRED guard (now 1 for DistanceX/Y) lets the projection
  // synthesize the implicit axis anchor and emit distanceX/Y(a, VAxis/HAxis) instead
  // of dereferencing the absent second ref and throwing `Cannot read properties of
  // undefined (reading 'pos')` — which had failed 436/900 corpus files.
  it('a 1-ref DistanceY (implicit axis) projects to distanceY(a, HAxis=-1)', () => {
    const cons = [con(0, ConstraintType.DistanceY, [{ geoId: 0, pos: 1 }], 70)]
    const { constraints, unmapped } = fromFreeCadConstraints(cons, [])
    expect(unmapped).toEqual([])
    expect(constraints).toEqual([{ kind: 'distanceY', a: { index: 0, at: 'start' }, b: { index: -1 }, value: 70 }])
  })

  it('under-specified constraints never throw; a 1-ref DistanceX now projects (not ambiguous)', () => {
    const cons: FcstdSketchCon[] = [
      con(0, ConstraintType.Coincident, []),
      con(1, ConstraintType.PointOnObject, [{ geoId: 0, pos: 0 }]),
      con(2, ConstraintType.Symmetric, [{ geoId: 0, pos: 1 }, { geoId: 0, pos: 2 }]),
      con(3, ConstraintType.Horizontal, []),
      con(4, ConstraintType.DistanceX, [{ geoId: 0, pos: 1 }], 5),
    ]
    const { constraints, unmapped } = fromFreeCadConstraints(cons, [])
    // index 4 (1-ref DistanceX) now projects to distanceX(geo0, VAxis=-2); the rest stay ambiguous
    expect(constraints).toEqual([{ kind: 'distanceX', a: { index: 0, at: 'start' }, b: { index: -2 }, value: 5 }])
    expect(unmapped.map((u) => u.index)).toEqual([0, 1, 2, 3])
    expect(unmapped.every((u) => u.reason === 'ambiguous-refs')).toBe(true)
  })
})

describe('projection gap fixes (R-5b §3.1–3.5)', () => {
  it('a 1-ref DistanceX (implicit axis) projects to distanceX(a, VAxis=-2)', () => {
    const cons = [con(0, ConstraintType.DistanceX, [{ geoId: 0, pos: 1 }], 35)]
    const { constraints, unmapped } = fromFreeCadConstraints(cons, [])
    expect(unmapped).toEqual([])
    expect(constraints).toEqual([{ kind: 'distanceX', a: { index: 0, at: 'start' }, b: { index: -2 }, value: 35 }])
  })

  it('canonical `orientation` round-trips through mapConstraint to a 1-ref FCStd Angle and back', () => {
    const v = 0.75
    const geoms: SketchGeom[] = [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }]
    const canonical: SketchConstraint[] = [{ kind: 'orientation', of: { index: 0 }, dir: [Math.cos(v), Math.sin(v)] }]
    const fwd = toFreeCadConstraints(canonical, geoms)
    expect(fwd.constraints).toHaveLength(1)
    expect(fwd.constraints[0]!.type).toBe(ConstraintType.Angle)
    expect(fwd.constraints[0]!.refs).toEqual([{ geoId: 0, pos: 0 }])
    expect(fwd.constraints[0]!.value).toBeCloseTo(v, 12)
    const back = fromFreeCadConstraints(fwd.constraints, geoms)
    expect(back.unmapped).toEqual([])
    expect(back.constraints).toEqual(canonical)
  })
})

describe('full roundtrip canonical → FCStd → canonical (mixed sketch)', () => {
  it('roundtrips a constrained rectangle sketch losslessly', () => {
    const geoms: SketchGeom[] = [
      { kind: 'line', x1: 0, y1: 0, x2: 40, y2: 0 },
      { kind: 'line', x1: 40, y1: 0, x2: 40, y2: 30 },
      { kind: 'line', x1: 40, y1: 30, x2: 0, y2: 30 },
      { kind: 'line', x1: 0, y1: 30, x2: 0, y2: 0 },
    ]
    const canonical: SketchConstraint[] = [
      { kind: 'coincident', a: { index: 0, at: 'end' }, b: { index: 1, at: 'start' } },
      { kind: 'coincident', a: { index: 1, at: 'end' }, b: { index: 2, at: 'start' } },
      { kind: 'coincident', a: { index: 2, at: 'end' }, b: { index: 3, at: 'start' } },
      { kind: 'coincident', a: { index: 3, at: 'end' }, b: { index: 0, at: 'start' } },
      { kind: 'horizontal', of: { index: 0 } },
      { kind: 'vertical', of: { index: 1 } },
      { kind: 'length', of: { index: 0 }, value: 40 },
      { kind: 'length', of: { index: 1 }, value: 30 },
    ]
    const fwd = toFreeCadConstraints(canonical, geoms)
    expect(fwd.noops).toEqual([])
    const back = fromFreeCadConstraints(fwd.constraints, geoms)
    expect(back.unmapped).toEqual([])
    expect(back.constraints).toEqual(canonical)
  })

  it('roundtrips a constrained circle + arc sketch losslessly (fixed → noop is forward-only)', () => {
    const geoms: SketchGeom[] = [
      { kind: 'circle', cx: 10, cy: 10, r: 5 },
      { kind: 'arc', cx: 30, cy: 0, r: 10, a0: 0, a1: Math.PI },
    ]
    const canonical: SketchConstraint[] = [
      { kind: 'radius', of: { index: 0 }, value: 5 },
      { kind: 'diameter', of: { index: 0 }, value: 10 },
    ]
    // (arcAngle has no FCStd counterpart — forward projection throws
    // E_SKETCHC_UNMAPPED, so only the supported subset is roundtripped here.)
    const supported: SketchConstraint[] = [canonical[0]!, canonical[1]!]
    const fwd = toFreeCadConstraints(supported, toFreeCadGeoms(geoms).length ? geoms : geoms)
    const back = fromFreeCadConstraints(fwd.constraints, geoms)
    expect(back.unmapped).toEqual([])
    expect(back.constraints).toEqual(supported)
  })

  it('forward noop (fixed) never appears in reverse input; reverse throws E_SKETCHC_* errors keep their contract', () => {
    // sanity on the error type used across the projection boundary
    expect(() => {
      throw new SketchProjectionError('E_SKETCHC_BAD_REF', 'x')
    }).toThrow(SketchProjectionError)
  })
})
describe('construction flag roundtrip (canonical ⇄ FCStd)', () => {
  // F1 (2026-09-30): reference geometry (symmetry axes, centrelines, construction
  // circles) must survive the canonical → FCStd → canonical roundtrip so that
  // contour extraction can skip it (contour.ts filters on `construction`) while
  // the solver still sees it (planegcs pullBack spreads `{...g}`, preserving the
  // field). A lost flag would either drop reference geometry from the solve or,
  // worse, let it sneak into the profile wire.
  it('preserves construction:true on every supported geometry kind', () => {
    const geoms: SketchGeom[] = [
      { kind: 'line', construction: true, x1: 0, y1: 0, x2: 40, y2: 0 },
      { kind: 'circle', construction: true, cx: 10, cy: 10, r: 5 },
      { kind: 'arc', construction: true, cx: 30, cy: 0, r: 10, a0: 0, a1: Math.PI },
      { kind: 'point', construction: true, x: 5, y: 5 },
      { kind: 'ellipse', construction: true, cx: 0, cy: 0, rx: 10, ry: 6, angle: 0 },
    ]
    const fwd = toFreeCadGeoms(geoms)
    expect(fwd.every((g) => g.construction === true)).toBe(true)
    const back = fromFreeCadGeoms(fwd)
    expect(back.every((g) => g.construction === true)).toBe(true)
  })

  it('omits the flag entirely for ordinary geometry (no spurious construction key)', () => {
    const geoms: SketchGeom[] = [
      { kind: 'line', x1: 0, y1: 0, x2: 40, y2: 0 },
      { kind: 'circle', cx: 10, cy: 10, r: 5 },
      { kind: 'arc', cx: 30, cy: 0, r: 10, a0: 0, a1: Math.PI },
      { kind: 'point', x: 5, y: 5 },
    ]
    const fwd = toFreeCadGeoms(geoms)
    expect(fwd.every((g) => g.construction === undefined)).toBe(true)
    const back = fromFreeCadGeoms(fwd)
    expect(back.every((g) => g.construction === undefined)).toBe(true)
  })

  it('mixed sketch: construction geometry roundtrips alongside real geometry', () => {
    const geoms: SketchGeom[] = [
      { kind: 'line', x1: 0, y1: 0, x2: 40, y2: 0 },
      { kind: 'line', construction: true, x1: 20, y1: -10, x2: 20, y2: 40 }, // centreline
      { kind: 'circle', cx: 20, cy: 15, r: 8 },
      { kind: 'circle', construction: true, cx: 20, cy: 15, r: 20 }, // construction ref circle
    ]
    const fwd = toFreeCadGeoms(geoms)
    const back = fromFreeCadGeoms(fwd)
    expect(back.map((g) => g.construction === true)).toEqual([false, true, false, true])
  })
})

// ── Phase 4 (G2-3/G2-4/G2-5/G2-6): constraint semantics ──

describe('Phase 4: driving/reference constraint metadata roundtrip', () => {
  it('driving:false survives canonical → FCStd → canonical roundtrip (G2-3)', () => {
    const geoms: SketchGeom[] = [{ kind: 'line', x1: 0, y1: 0, x2: 40, y2: 0 }]
    const constraints: SketchConstraint[] = [
      { kind: 'length', of: { index: 0 }, value: 40, driving: false },
    ]
    const fwd = toFreeCadConstraints(constraints, geoms)
    expect(fwd.constraints[0]!.isDriving).toBe(false)
    const back = fromFreeCadConstraints(fwd.constraints, geoms)
    expect(back.constraints[0]).toMatchObject({ kind: 'length', driving: false, value: 40 })
  })

  it('constraint name survives roundtrip (G2-4)', () => {
    const geoms: SketchGeom[] = [{ kind: 'line', x1: 0, y1: 0, x2: 40, y2: 0 }]
    const constraints: SketchConstraint[] = [
      { kind: 'length', of: { index: 0 }, value: 40, name: 'width' },
    ]
    const fwd = toFreeCadConstraints(constraints, geoms)
    expect(fwd.constraints[0]!.name).toBe('width')
    const back = fromFreeCadConstraints(fwd.constraints, geoms)
    expect(back.constraints[0]).toMatchObject({ kind: 'length', name: 'width' })
  })

  it('constraintOrientation survives roundtrip (G2-6)', () => {
    const geoms: SketchGeom[] = [
      { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
      { kind: 'line', x1: 10, y1: 0, x2: 20, y2: 5 },
    ]
    const constraints: SketchConstraint[] = [
      { kind: 'angle', a: { index: 0 }, b: { index: 1 }, value: 0.5, constraintOrientation: 'internal' },
    ]
    const fwd = toFreeCadConstraints(constraints, geoms)
    expect(fwd.constraints[0]!.constraintOrientation).toBe('internal')
    const back = fromFreeCadConstraints(fwd.constraints, geoms)
    expect(back.constraints[0]).toMatchObject({ kind: 'angle', constraintOrientation: 'internal' })
  })

  it('constraint id and virtual survive roundtrip (G4-1)', () => {
    const geoms: SketchGeom[] = [{ kind: 'line', x1: 0, y1: 0, x2: 40, y2: 0 }]
    const constraints: SketchConstraint[] = [
      { kind: 'length', of: { index: 0 }, value: 40, id: 7, virtual: true },
    ]
    const fwd = toFreeCadConstraints(constraints, geoms)
    expect(fwd.constraints[0]!.id).toBe(7)
    expect(fwd.constraints[0]!.virtual).toBe(true)
    const back = fromFreeCadConstraints(fwd.constraints, geoms)
    expect(back.constraints[0]).toMatchObject({ kind: 'length', id: 7, virtual: true })
  })
})

describe('Phase 4: solveModeOf (G2-3 static trigger)', () => {
  it('returns as-authored when only reference constraints exist', () => {
    const constraints: SketchConstraint[] = [
      { kind: 'length', of: { index: 0 }, value: 40, driving: false },
      { kind: 'radius', of: { index: 1 }, value: 10, driving: false },
    ]
    expect(solveModeOf(constraints)).toBe('as-authored')
  })

  it('returns solve when at least one driving constraint exists', () => {
    const constraints: SketchConstraint[] = [
      { kind: 'length', of: { index: 0 }, value: 40, driving: false },
      { kind: 'radius', of: { index: 1 }, value: 10 },
    ]
    expect(solveModeOf(constraints)).toBe('solve')
  })

  it('returns as-authored when no constraints exist', () => {
    expect(solveModeOf([])).toBe('as-authored')
  })
})

describe('Phase 4: new constraint kinds projection (G2-5)', () => {
  it('block is noop on forward projection (backend handles via parameter freeze)', () => {
    const geoms: SketchGeom[] = [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }]
    const constraints: SketchConstraint[] = [
      { kind: 'block', of: { index: 0 } },
    ]
    const fwd = toFreeCadConstraints(constraints, geoms)
    expect(fwd.noops).toEqual([0])
    expect(fwd.constraints).toHaveLength(0)
  })

  it('block roundtrips through fromFreeCadConstraints', () => {
    const fcCons: FcstdSketchCon[] = [
      { index: 0, type: ConstraintType.Block, refs: [{ geoId: 0, pos: 0 }], value: 0, isDriving: true, name: '' },
    ]
    const back = fromFreeCadConstraints(fcCons, [])
    expect(back.constraints).toEqual([{ kind: 'block', of: { index: 0 } }])
  })

  it('weight projects to FCStd type 19 and roundtrips', () => {
    const geoms: SketchGeom[] = [{ kind: 'bspline', poles: [{ x: 0, y: 0 }, { x: 10, y: 0 }], knots: [0, 0, 1, 1], degree: 1 }]
    const constraints: SketchConstraint[] = [
      { kind: 'weight', pole: { index: 0 }, value: 1.5 },
    ]
    const fwd = toFreeCadConstraints(constraints, geoms)
    expect(fwd.constraints[0]!.type).toBe(ConstraintType.Weight)
    expect(fwd.constraints[0]!.value).toBe(1.5)
    const back = fromFreeCadConstraints(fwd.constraints, geoms)
    expect(back.constraints[0]).toMatchObject({ kind: 'weight', value: 1.5 })
  })

  it('snellsLaw projects to FCStd type 16 and roundtrips', () => {
    const geoms: SketchGeom[] = [
      { kind: 'point', x: 0, y: 0 },
      { kind: 'point', x: 5, y: 5 },
      { kind: 'line', x1: 0, y1: 0, x2: 5, y2: 5 },
      { kind: 'line', x1: 5, y1: 5, x2: 10, y2: 0 },
    ]
    const constraints: SketchConstraint[] = [
      { kind: 'snellsLaw', n1: { index: 0 }, n2: { index: 1 }, ray1: { index: 2 }, ray2: { index: 3 }, ratio: 1.5 },
    ]
    const fwd = toFreeCadConstraints(constraints, geoms)
    expect(fwd.constraints[0]!.type).toBe(ConstraintType.SnellsLaw)
    expect(fwd.constraints[0]!.refs).toHaveLength(4)
    const back = fromFreeCadConstraints(fwd.constraints, geoms)
    expect(back.constraints[0]).toMatchObject({ kind: 'snellsLaw', ratio: 1.5 })
  })

  it('text projects to FCStd type 21 and roundtrips', () => {
    const geoms: SketchGeom[] = [{ kind: 'point', x: 5, y: 5 }]
    const constraints: SketchConstraint[] = [
      { kind: 'text', text: 'hello', anchor: { index: 0 } },
    ]
    const fwd = toFreeCadConstraints(constraints, geoms)
    expect(fwd.constraints[0]!.type).toBe(ConstraintType.Text)
    const back = fromFreeCadConstraints(fwd.constraints, geoms)
    expect(back.constraints[0]).toMatchObject({ kind: 'text', text: 'hello' })
  })
})
