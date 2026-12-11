/**
 * project — single-point conversion between the canonical sketch model and the
 * two downstream projection dialects (§4.5).
 *
 *   canonical  ⇄  FCStd (`fcstd-types`, integer ConstraintType + PointPos)
 *   canonical  ⇄  CadQuery (tag + string constraint names, 0..1 positions)
 *
 * One implementation, two projections: the FCStd side feeds the planegcs solve
 * pipeline; the CadQuery side feeds `cq-compat-sketch`. Constraints with no
 * counterpart in a target dialect raise an explicit `E_SKETCHC_*` — never a
 * silent downgrade.
 */
import { PointPos, GeoId, CONSTRAINT_NAMES, ConstraintType, type FcstdGeoRef, type FcstdSketchGeom, type FcstdSketchCon } from './fcstd-types.js'
import type { At, Ref, SketchConstraint, SketchConstraintKind, ConstraintMeta, SketchGeom, InternalAlignmentSub } from './canonical.js'
import { evalBSpline } from './bspline.js'

/** Projection error with a stable `E_SKETCHC_*` code. */
export class SketchProjectionError extends Error {
  constructor(public readonly code: string, message: string) {
    super(`${code}: ${message}`)
    this.name = 'SketchProjectionError'
  }
}

// ── at / Ref resolution ──

/**
 * Map a canonical `At` to an FCStd `PointPos`. Throws `E_SKETCHC_UNMAPPED` when there is no counterpart.
 *
 * @param at - the canonical position.
 * @returns the FCStd `PointPos` integer.
 */
export function atToFreeCad(at: At | undefined): number {
  if (at === undefined) return PointPos.none
  if (at === 'start') return PointPos.start
  if (at === 'end') return PointPos.end
  if (at === 'center') return PointPos.mid
  if (at === 'mid') {
    throw new SketchProjectionError('E_SKETCHC_UNMAPPED', 'at "mid" (arc/line midpoint) has no FCStd PointPos')
  }
  if (typeof at === 'number') {
    if (at === 0) return PointPos.start
    if (at === 1) return PointPos.end
    throw new SketchProjectionError('E_SKETCHC_UNMAPPED', `parametric at ${at} has no FCStd PointPos`)
  }
  throw new SketchProjectionError('E_SKETCHC_UNMAPPED', `unsupported at ${String(at)}`)
}

/**
 * Map an FCStd `PointPos` to a canonical `At` (`mid` FCStd means the centre).
 *
 * @param pos - the FCStd `PointPos` integer.
 * @returns the canonical position, or `undefined` for `none`.
 */
export function atFromFreeCad(pos: number): At | undefined {
  switch (pos) {
    case PointPos.none: return undefined
    case PointPos.start: return 'start'
    case PointPos.end: return 'end'
    case PointPos.mid: return 'center'
    default: return undefined
  }
}

/**
 * Map a canonical `At` to a CadQuery 0..1 parameter (`null` = the arc-centre `None` argument).
 *
 * @param at - the canonical position.
 * @returns the CadQuery 0..1 parameter, or `null` for centre.
 */
export function atToCadQuery(at: At | undefined): number | null {
  if (at === undefined) return null
  if (at === 'start') return 0
  if (at === 'end') return 1
  if (at === 'mid') return 0.5
  if (at === 'center') return null
  return at
}

/**
 * Map a CadQuery 0..1 parameter to a canonical `At`.
 *
 * @param v - the CadQuery parameter, or `null`/`undefined` for centre.
 * @returns the canonical position, or `undefined` for `null`/`undefined`.
 */
export function atFromCadQuery(v: number | null | undefined): At | undefined {
  if (v === null || v === undefined) return undefined
  if (v === 0) return 'start'
  if (v === 1) return 'end'
  if (v === 0.5) return 'mid'
  return v
}

/**
 * Build the tag → index lookup for a geometry list in one pass.
 *
 * @param geoms - canonical geometry list.
 * @returns tag → geometry index.
 */
export function buildTagIndex(geoms: SketchGeom[]): Map<string, number> {
  const index = new Map<string, number>()
  geoms.forEach((g, i) => {
    if (g.tag !== undefined) index.set(g.tag, i)
  })
  return index
}

/**
 * Resolve a canonical `Ref` to an FCStd `(geoId, pos)` pair.
 *
 * @param ref - the canonical reference (tag or index + at).
 * @param tagIndex - tag → index map (from {@link buildTagIndex}).
 * @param geoms - the geometry array (for bounds checking of index refs).
 * @returns the FCStd `(geoId, pos)` pair.
 * @throws SketchProjectionError `E_SKETCHC_BAD_REF` for unknown tag or out-of-range index.
 */
export function refToFreeCad(ref: Ref, tagIndex: Map<string, number>, geoms: SketchGeom[]): FcstdGeoRef {
  let geoId: number
  if ('tag' in ref) {
    const found = tagIndex.get(ref.tag)
    if (found === undefined) {
      throw new SketchProjectionError('E_SKETCHC_BAD_REF', `unknown tag "${ref.tag}"`)
    }
    geoId = found
  } else if (ref.index === -1 || ref.index === -2) {
    // AXIS ANCHORS (IRON RULE patch, 2026-10-04): canonical Refs may carry the
    // X axis (-1) / Y axis (-2) verbatim so FCStd axis refs round-trip through
    // canonical. The planegcs backend resolves them (`pt()`: -1 → root point,
    // -2 → VAxis point); anything else negative stays invalid.
    geoId = ref.index
  } else if (ref.index <= -3 && ref.index > -2000) {
    // EXTERNAL ANCHORS (IRON RULE patch, 2026-10-04): canonical Refs may carry
    // the external-geometry geoId verbatim; the emitted `cad.createSketch` carries
    // the resolved fixed polylines as its `external` param and the backend
    // (`pt()` + `externalLines`) resolves every ref statically.
    geoId = ref.index
  } else {
    if (!Number.isInteger(ref.index) || ref.index < 0 || ref.index >= geoms.length) {
      throw new SketchProjectionError('E_SKETCHC_BAD_REF', `index ${ref.index} out of range [0, ${geoms.length})`)
    }
    geoId = ref.index
  }
  return { geoId, pos: atToFreeCad(ref.at) }
}

// ── geometry projection ──

/**
 * Spread the `construction` flag when present so reference geometry round-trips
 * through the FCStd projection (canonical ⇄ FCStd). Returns an empty object when
 * the flag is absent, so spreading is a no-op for ordinary geometry.
 */
function con<T extends { construction?: boolean }>(g: T): { construction?: boolean } {
  return g.construction ? { construction: true } : {}
}

/**
 * Project canonical geometry to the FCStd shape consumed by the solver.
 *
 * @param geoms - canonical geometry.
 * @returns FCStd geometry records (same order/index).
 * @throws SketchProjectionError `E_SKETCHC_UNSUPPORTED_GEOM` for reserved kinds.
 */
export function toFreeCadGeoms(geoms: SketchGeom[]): FcstdSketchGeom[] {
  return geoms.map((g, index): FcstdSketchGeom => {
    switch (g.kind) {
      case 'line':
        return { kind: 'line', index, x1: g.x1, y1: g.y1, z1: 0, x2: g.x2, y2: g.y2, z2: 0, ...con(g) }
      case 'circle':
        return { kind: 'circle', index, cx: g.cx, cy: g.cy, cz: 0, radius: g.r, ...con(g) }
      case 'arc': {
        // Pass the canonical signed span (a0, a1) through unchanged. planegcs builds
        // the arc from the pinned start/end endpoints *and* the signed start/end
        // angles, so a CW arc (a1 < a0) is drawn as the short clockwise arc.
        // Normalising a1 into a CCW span would instead produce the long arc through
        // those same endpoints. Arc orientation is carried back to the caller via
        // solveSketch (input ccw preserved), not recovered here.
        const a0 = g.a0
        const a1 = g.a1
        return {
          kind: 'arc', index, cx: g.cx, cy: g.cy, cz: 0, radius: g.r,
          startAngle: a0, endAngle: a1,
          x1: g.cx + g.r * Math.cos(a0), y1: g.cy + g.r * Math.sin(a0), z1: 0,
          x2: g.cx + g.r * Math.cos(a1), y2: g.cy + g.r * Math.sin(a1), z2: 0,
          // Canonical → FCStd orientation carry-through (2026-10-21): FCStd arcs
          // carry no orientation field, and contour.ts used to hard-code ccw:true,
          // so an author-declared CW arc (`ccw:false`) came back mirrored in the
          // extrude/sweep profile path while solveSketch preserved it. Carry the
          // flag as an internal-only extension field (the solver ignores unknown
          // fields); contour.ts reads it to keep the extracted profile on the
          // author's intended side.
          ...(g.ccw !== undefined ? { ccw: g.ccw } : {}),
          ...con(g),
        }
      }
      case 'point':
        // Reopened 2026-09-28: planegcs-backend pushes standalone points and
        // pulls them back; contour extraction skips them (no profile use).
        return { kind: 'point', index, x: g.x, y: g.y, z: 0, ...con(g) }
      case 'bspline': {
        // Reopened 2026-09-29 (fcstd-port A2): the entry used to reject this
        // with E_SKETCHC_UNSUPPORTED_GEOM even though the whole downstream
        // chain already consumed it — planegcs-backend.ts:233 pushes the exact
        // endpoints as a line proxy (so coincident/dimension constraints on the
        // curve ends still solve), planegcs-backend.ts:700 pulls them back,
        // contour.ts:57 de Boor-samples the interior, and verify.ts:30 anchors
        // on the endpoints. Rejecting here was entry-schema narrowness, not a
        // solver capability gap.
        //
        // Endpoints are evaluated at the clamped domain ends rather than read
        // off poles[0]/poles[last]: a periodic or non-clamped knot vector has
        // poles that are NOT on the curve, and evalBSpline already clamps its
        // argument into [knots[degree], knots[n]] (bspline.ts:39-40).
        const d = { poles: g.poles, knots: g.knots, degree: g.degree, periodic: g.periodic ?? false, weights: g.weights }
        const lo = d.knots[d.degree] ?? 0
        const hi = d.knots[d.knots.length - d.degree - 1] ?? lo
        const s = d.poles.length > 0 ? evalBSpline(d, lo) : { x: 0, y: 0 }
        const e = d.poles.length > 0 ? evalBSpline(d, hi) : { x: 0, y: 0 }
        return {
          kind: 'bspline', index,
          poles: g.poles, knots: g.knots, degree: g.degree, periodic: d.periodic,
          ...(g.weights !== undefined ? { weights: g.weights } : {}),
          x1: s.x, y1: s.y, z1: 0, x2: e.x, y2: e.y, z2: 0,
          ...con(g),
        }
      }
      case 'ellipse': {
        // rx/ry ARE the major/minor radii (fromFreeCadGeoms maps them back
        // positionally), `angle` is the major-axis rotation in radians — the
        // same unit contour.ts and planegcs consume for angleXU.
        const angleXU = g.angle ?? 0
        // gp_Elips / GCS 语义要求 major >= minor。端侧可画横扁椭圆（rx<ry）：
        // 必须归一化（交换半径 + 长轴方向转 90°），否则焦点距
        // c = √(major²−minor²) 取到 √(负)→0，焦点塌进中心，椭圆变圆
        // （实测：rx=10/ry=20 extrude 截面 40×40；rx=20/ry=10 正常）。
        const swapped = g.rx < g.ry
        const [major, minor, rot] = swapped
          ? [g.ry, g.rx, angleXU + Math.PI / 2]
          : [g.rx, g.ry, angleXU]
        // first focus pair (computed, mirroring FreeCAD's stored foci)
        const c = Math.sqrt(major * major - minor * minor)
        const ca = Math.cos(rot)
        const sa = Math.sin(rot)
        // Phase 1 (G1-2): when a0/a1 are both present, the ellipse is an arc
        // segment (ArcOfEllipse). The parameter u in the FCStd/GCS frame is
        // the ellipse parameter (not the polar angle). When rx < ry the major
        // axis is rotated 90°, so the parameter must be shifted by -π/2:
        //   u = t - π/2  (cos u = sin t, sin u = -cos t)
        // This keeps the arc endpoints in the correct position.
        const hasArc = g.a0 !== undefined && g.a1 !== undefined
        const startAngle = hasArc
          ? swapped ? (g.a0! - Math.PI / 2) : g.a0!
          : undefined
        const endAngle = hasArc
          ? swapped ? (g.a1! - Math.PI / 2) : g.a1!
          : undefined
        return {
          kind: 'ellipse', index,
          cx: g.cx, cy: g.cy, cz: 0,
          majorRadius: major, minorRadius: minor, angleXU: rot,
          ...(startAngle !== undefined ? { startAngle } : {}),
          ...(endAngle !== undefined ? { endAngle } : {}),
          fx1: g.cx - c * ca, fy1: g.cy - c * sa,
          fx2: g.cx + c * ca, fy2: g.cy + c * sa,
          ...con(g),
        }
      }
      case 'hyperbola': {
        // Phase 5 (G1-1): canonical hyperbola → FCStd hyperbola.
        // `major`/`minor` are the transverse/conjugate semi-axes.
        // `angle` is the major-axis rotation in radians.
        // `u0`/`u1` are hyperbolic parameters (not angles).
        const angleXU = g.angle ?? 0
        const c = Math.sqrt(g.major * g.major + g.minor * g.minor) // focal distance for hyperbola: c² = a² + b²
        const ca = Math.cos(angleXU)
        const sa = Math.sin(angleXU)
        return {
          kind: 'hyperbola', index,
          cx: g.cx, cy: g.cy, cz: 0,
          majorRadius: g.major, minorRadius: g.minor, angleXU,
          startParam: g.u0, endParam: g.u1,
          fx1: g.cx - c * ca, fy1: g.cy - c * sa,
          fx2: g.cx + c * ca, fy2: g.cy + c * sa,
          ...con(g),
        }
      }
      case 'parabola': {
        // Phase 5 (G1-1): canonical parabola → FCStd parabola.
        // `vx`/`vy` is the vertex, `angle` is the axis direction, `focal` is the
        // focal distance, `u0`/`u1` are parabolic parameters.
        const angleXU = g.angle ?? 0
        const fx = g.vx + 2 * g.focal * Math.cos(angleXU)
        const fy = g.vy + 2 * g.focal * Math.sin(angleXU)
        return {
          kind: 'parabola', index,
          vx: g.vx, vy: g.vy, vz: 0,
          angleXU,
          focal: g.focal,
          startParam: g.u0, endParam: g.u1,
          fx, fy,
          ...con(g),
        }
      }
    }
  })
}

/**
 * Project FCStd geometry back to the canonical model (reserved kinds are reported).
 *
 * @param geoms - FCStd geometry records from the solver.
 * @returns canonical geometry (same order/index).
 */
export function fromFreeCadGeoms(geoms: FcstdSketchGeom[]): SketchGeom[] {
  return geoms.map((g): SketchGeom => {
    switch (g.kind) {
      case 'line':
        return { kind: 'line', x1: g.x1, y1: g.y1, x2: g.x2, y2: g.y2, ...con(g) }
      case 'circle':
        return { kind: 'circle', cx: g.cx, cy: g.cy, r: g.radius, ...con(g) }
      case 'arc': {
        const ccw = normalizeArcCcw(g.startAngle, g.endAngle)
        return { kind: 'arc', cx: g.cx, cy: g.cy, r: g.radius, a0: g.startAngle, a1: g.endAngle, ccw, ...con(g) }
      }
      case 'point':
        return { kind: 'point', x: g.x, y: g.y, ...con(g) }
      case 'ellipse': {
        // Phase 1 (G1-2): read back startAngle/endAngle as a0/a1 when present.
        //
        // The FCStd form always has majorRadius >= minorRadius (GCS semantics).
        // The forward path (toFreeCadGeoms) normalizes rx < ry by swapping
        // radii and rotating +π/2; on readback rx = major, ry = minor, so
        // rx >= ry and no re-swap occurs. The startAngle/endAngle are in the
        // GCS parameter space (major axis along x). For the rx >= ry case
        // (no swap on forward path), a0 = startAngle directly.
        //
        // Limitation: for rx < ry arcs, the forward path shifts parameters by
        // -π/2; on readback we cannot detect the swap from the FCStd form
        // alone. The roundtrip produces a geometrically equivalent ellipse
        // with rx/ry swapped. This is acceptable per U7 (no legacy compat
        // burden); the rx >= ry case (the common path) is exact.
        const hasArc = g.startAngle !== undefined && g.endAngle !== undefined
        return {
          kind: 'ellipse', cx: g.cx, cy: g.cy,
          rx: g.majorRadius, ry: g.minorRadius, angle: g.angleXU,
          ...(hasArc ? { a0: g.startAngle, a1: g.endAngle } : {}),
          ...con(g),
        }
      }
      case 'bspline':
        return { kind: 'bspline', poles: g.poles, knots: g.knots, degree: g.degree, periodic: g.periodic, ...(g.weights !== undefined ? { weights: g.weights } : {}), ...con(g) }
      case 'hyperbola': {
        // Phase 5 (G1-1): FCStd hyperbola → canonical hyperbola.
        // FCStd stores majorRadius/minorRadius (transverse/conjugate semi-axes),
        // angleXU (major-axis rotation), startParam/endParam (hyperbolic parameters).
        return {
          kind: 'hyperbola', cx: g.cx, cy: g.cy,
          major: g.majorRadius, minor: g.minorRadius,
          angle: g.angleXU, u0: g.startParam, u1: g.endParam,
          ...con(g),
        }
      }
      case 'parabola': {
        // Phase 5 (G1-1): FCStd parabola → canonical parabola.
        // FCStd stores vertex (vx/vy/vz), angleXU (axis direction), focal,
        // startParam/endParam (parabolic parameters).
        return {
          kind: 'parabola', vx: g.vx, vy: g.vy,
          angle: g.angleXU, focal: g.focal,
          u0: g.startParam, u1: g.endParam,
          ...con(g),
        }
      }
    }
  })
}

/** True when the arc span is counter-clockwise as stored. */
function normalizeArcCcw(startAngle: number, endAngle: number): boolean {
  let sweep = endAngle - startAngle
  while (sweep <= 0) sweep += 2 * Math.PI
  while (sweep > 2 * Math.PI) sweep -= 2 * Math.PI
  return sweep > 0
}

// ── constraint projection ──

/** FCStd constraint shape produced by one canonical constraint. */
interface FcstdConstraintShape {
  type: number
  refs: FcstdGeoRef[]
  value?: number
}

/** `'noop'`: no FCStd constraint is needed (the implicit fixed frame covers it). */
type Mapped = FcstdConstraintShape | 'noop'

function mapConstraint(c: SketchConstraint, tagIndex: Map<string, number>, geoms: SketchGeom[]): Mapped {
  const ref = (r: Ref): FcstdGeoRef => refToFreeCad(r, tagIndex, geoms)
  switch (c.kind) {
    case 'fixed':
      // FCStd has no explicit fixed constraint — the implicit fixed frame
      // (RtPnt + H/V axes) absorbs the rigid-body DoF (§4.5).
      return 'noop'
    case 'coincident':
      return { type: ConstraintType.Coincident, refs: [ref(c.a), ref(c.b)] }
    case 'horizontal':
      return { type: ConstraintType.Horizontal, refs: [ref(c.of)] }
    case 'vertical':
      return { type: ConstraintType.Vertical, refs: [ref(c.of)] }
    case 'parallel':
      return { type: ConstraintType.Parallel, refs: [ref(c.a), ref(c.b)] }
    case 'perpendicular':
      return { type: ConstraintType.Perpendicular, refs: [ref(c.a), ref(c.b)] }
    case 'tangent':
      return { type: ConstraintType.Tangent, refs: [ref(c.a), ref(c.b)] }
    case 'distance':
      return { type: ConstraintType.Distance, refs: [ref(c.a), ref(c.b)], value: c.value }
    case 'distanceX':
      return { type: ConstraintType.DistanceX, refs: [ref(c.a), ref(c.b)], value: c.value }
    case 'distanceY':
      return { type: ConstraintType.DistanceY, refs: [ref(c.a), ref(c.b)], value: c.value }
    case 'length': {
      // Length is expressed as a point-to-point Distance over the element ends.
      const base = ref(c.of)
      const start = { geoId: base.geoId, pos: PointPos.start }
      const end = { geoId: base.geoId, pos: PointPos.end }
      return { type: ConstraintType.Distance, refs: [start, end], value: c.value }
    }
    case 'angle':
      return { type: ConstraintType.Angle, refs: [ref(c.a), ref(c.b)], value: c.value }
    case 'orientation':
      // Reverse of the 1-ref Angle projection: emit a single-reference FCStd
      // Angle (absolute line orientation, radians). The planegcs backend lowers a
      // 1-ref Angle to `p2p_angle` on the line's own endpoints.
      return { type: ConstraintType.Angle, refs: [ref(c.of)], value: Math.atan2(c.dir[1], c.dir[0]) }
    case 'radius':
      return { type: ConstraintType.Radius, refs: [ref(c.of)], value: c.value }
    case 'diameter':
      return { type: ConstraintType.Diameter, refs: [ref(c.of)], value: c.value }
    case 'arcAngle':
      // Phase 2 (G2-2): arcAngle has no FCStd counterpart — it is a faijs-internal
      // constraint type (100) that the planegcs backend lowers to a `difference`
      // constraint on the arc's start_angle/end_angle parameters. The FCStd
      // constraint shape carries the arc ref (pos=none, edge-level) and the value.
      return { type: ConstraintType.ArcAngle, refs: [ref(c.of)], value: c.value }
    case 'equal':
      return { type: ConstraintType.Equal, refs: [ref(c.a), ref(c.b)] }
    case 'pointOnObject':
      return { type: ConstraintType.PointOnObject, refs: [ref(c.p), ref(c.on)] }
    case 'symmetric':
      return { type: ConstraintType.Symmetric, refs: [ref(c.p1), ref(c.p2), ref(c.about)] }
    // Phase 4 (G2-5): new constraint kinds
    case 'block':
      // Block is not projected to FCStd as a constraint — the backend removes
      // the blocked geometry's parameters from the free parameter set.
      return 'noop'
    case 'weight':
      return { type: ConstraintType.Weight, refs: [ref(c.pole)], value: c.value }
    case 'snellsLaw':
      return { type: ConstraintType.SnellsLaw, refs: [ref(c.n1), ref(c.n2), ref(c.ray1), ref(c.ray2)], value: c.ratio }
    case 'text':
      // Text is a non-solving constraint — carried for round-trip only.
      // The text content is written to the `name` field by toFreeCadConstraints.
      return { type: ConstraintType.Text, refs: [ref(c.anchor)] }
    case 'internalAlignment': {
      // Phase 5 (G2-1): InternalAlignment projects to FCStd type 15 with
      // internalAlignmentType integer. The refs are the aligned geometry +
      // the reference point/line on the parent geometry.
      const iaType = IA_SUB_TO_INT[c.sub]
      if (iaType === undefined) return 'noop'
      return { type: ConstraintType.InternalAlignment, refs: c.refs.map(r => ref(r)) }
    }
  }
}

/** Result of projecting canonical constraints to FCStd. */
export interface ProjectedConstraints {
  /** FCStd constraints (index matches the canonical constraint order for kept items). */
  constraints: FcstdSketchCon[]
  /** canonical constraint indices mapped to a deliberate no-op (fixed). */
  noops: number[]
}

/**
 * Project canonical constraints to the FCStd shape the solver consumes.
 *
 * @param constraints - canonical constraints.
 * @param geoms - canonical geometry (for tag/index resolution).
 * @returns FCStd constraints plus the no-op (`fixed`) indices.
 */
export function toFreeCadConstraints(constraints: SketchConstraint[], geoms: SketchGeom[]): ProjectedConstraints {
  const tagIndex = buildTagIndex(geoms)
  const out: FcstdSketchCon[] = []
  const noops: number[] = []
  constraints.forEach((c, index) => {
    const mapped = mapConstraint(c, tagIndex, geoms)
    if (mapped === 'noop') {
      noops.push(index)
      return
    }
    out.push({
      index, type: mapped.type, refs: mapped.refs, value: mapped.value ?? 0,
      isDriving: c.driving !== false,
      name: c.kind === 'text' ? (c as { text: string }).text : (c.name ?? ''),
      ...(c.id !== undefined ? { id: c.id } : {}),
      ...(c.virtual ? { virtual: true } : {}),
      ...(c.constraintOrientation ? { constraintOrientation: c.constraintOrientation } : {}),
      // Phase 5 (G2-1): InternalAlignment subtype integer
      ...(c.kind === 'internalAlignment' && IA_SUB_TO_INT[(c as { sub: InternalAlignmentSub }).sub] !== undefined
        ? { internalAlignmentType: IA_SUB_TO_INT[(c as { sub: InternalAlignmentSub }).sub] }
        : {}),
    })
  })
  return { constraints: out, noops }
}

// ── FCStd → canonical constraint projection (reverse) ──

/** One FCStd constraint that has no canonical counterpart (kept for the fidelity ledger). */
export interface UnmappedConstraint {
  /** index in the input FCStd constraint array */
  index: number
  /** raw ConstraintType integer */
  type: number
  /** human-readable type name (debugging) */
  typeName: string
  /** why it could not be projected */
  reason: 'unsupported-type' | 'external-or-axis-ref' | 'reference-driven' | 'ambiguous-refs'
}

/** Result of projecting FCStd constraints back to canonical form. */
export interface FromFreeCadConstraints {
  /** canonical constraints, in input order for all projected items */
  constraints: SketchConstraint[]
  /** input indices of constraints that could NOT be projected, with reasons */
  unmapped: UnmappedConstraint[]
}

/**
 * Minimum number of refs each FCStd constraint type must carry before
 * {@link fromFreeCadConstraints} can express it.
 *
 * GOTCHA (2026-09-28, `Bathroom_cabinet_sink.FCStd` Sketch259): FreeCAD stores
 * an implicit axis/origin as GeoUndef, so a "vertical distance from the X axis"
 * arrives as a **1-ref** `DistanceY`. `two()`/`ref()` then dereferenced the
 * absent second ref and threw `Cannot read properties of undefined (reading
 * 'pos')`, which the converter reports as `solver-throw` and which failed
 * 436/900 corpus files. Only types the projection switch actually handles are
 * listed here: anything absent (InternalAlignment, Block, Weight …) keeps
 * flowing to the `default:` branch and is still reported as `unsupported-type`.
 */
const REFS_REQUIRED: Partial<Record<number, number>> = {
  [ConstraintType.Horizontal]: 1,
  [ConstraintType.Vertical]: 1,
  [ConstraintType.Distance]: 1, // 1-ref Distance is a length (see the case below)
  [ConstraintType.Angle]: 1, // the case below flags a 1-ref Angle as ambiguous
  [ConstraintType.Radius]: 1,
  [ConstraintType.Diameter]: 1,
  [ConstraintType.Coincident]: 2,
  [ConstraintType.Parallel]: 2,
  [ConstraintType.Tangent]: 2,
  [ConstraintType.DistanceX]: 1,
  [ConstraintType.DistanceY]: 1,
  [ConstraintType.Perpendicular]: 2,
  [ConstraintType.Equal]: 2,
  [ConstraintType.PointOnObject]: 2,
  [ConstraintType.Symmetric]: 3,
  [ConstraintType.ArcAngle]: 1,
  // Phase 4 (G2-5): new constraint types
  [ConstraintType.SnellsLaw]: 4,
  [ConstraintType.Weight]: 1,
  [ConstraintType.Text]: 1,
  [ConstraintType.Block]: 1,
  // Phase 5 (G2-1): InternalAlignment requires at least 2 refs (aligned + parent)
  [ConstraintType.InternalAlignment]: 2,
}

/**
 * Project FCStd sketch constraints back to the canonical model — the reverse of
 * {@link toFreeCadConstraints} / `mapConstraint`. This is the bridge the fcstd
 * converter uses to emit `cad.createSketch({ geoms, constraints })` from a parsed
 * `Sketcher::SketchObject` (2026-09-28 plan A1).
 *
 * Mapping notes / GOTCHAs (validated against `mapConstraint` + the planegcs
 * backend):
 * - `length` is stored FCStd-side as a point-to-point Distance over the line's
 *   own start/end — a 1-ref Distance projects back to `length` (GOTCHA: a
 *   genuine 2-ref Distance between two distinct points is NOT a length).
 * - `fixed` has no FCStd counterpart (the implicit frame absorbs it), so it can
 *   never appear in FCStd input — nothing to project back.
 * - Angle values pass through UNCHANGED in both directions: FreeCAD serializes
 *   Angle constraint `Value` in radians in the XML, and the planegcs backend
 *   forwards it verbatim. Consumers wanting canonical degrees must convert at
 *   the boundary that knows the file unit (GOTCHA 2026-09-28: forward
 *   projection also passes through, so roundtrips are unit-consistent).
 * - Constraints referencing the axes (geoId -1/-2) or external geometry
 *   (geoId <= -3) have no canonical Ref (canonical refs are own-geometry
 *   indices only) — reported in `unmapped` with reason
 *   `external-or-axis-ref` instead of being silently dropped.
 * - `isDriving === false` (reference/driven) constraints carry no solve
 *   information — reported with reason `reference-driven`.
 * - A constraint with fewer refs than its type requires (e.g. a 1-ref
 *   `DistanceY`, which FreeCAD writes when the axis is implicit) is reported
 *   with reason `ambiguous-refs`; see `REFS_REQUIRED`. This projection never
 *   throws on such input.
 *
 * @param cons - FCStd constraints (e.g. from `parseSketchObject`).
 * @param _geoms - unused; kept for signature symmetry with the projection pipeline.
 * @returns canonical constraints plus the unmapped ledger.
 */
export function fromFreeCadConstraints(cons: FcstdSketchCon[], _geoms: SketchGeom[] | FcstdSketchGeom[]): FromFreeCadConstraints {
  const ref = (r: FcstdGeoRef): Ref => {
    const at = atFromFreeCad(r.pos)
    return (at === undefined ? { index: r.geoId } : { index: r.geoId, at }) as Ref
  }
  const constraints: SketchConstraint[] = []
  const unmapped: UnmappedConstraint[] = []
  const pushUnmapped = (index: number, type: number, reason: UnmappedConstraint['reason']): void => {
    unmapped.push({ index, type, typeName: CONSTRAINT_NAMES[type] ?? `type#${type}`, reason })
  }

  // Phase 4 (G2-3): reference (non-driving) constraints are KEPT in the
  // canonical model with `driving: false` — they carry measurement metadata
  // (name, value) and their measured values are computed post-solve by the
  // backend. Previously these were silently dropped, breaking round-trip
  // fidelity for reference dimensions.
  const meta = (c: FcstdSketchCon): ConstraintMeta => ({
    ...(c.isDriving === false ? { driving: false } : {}),
    ...(c.name ? { name: c.name } : {}),
    ...(c.id !== undefined ? { id: c.id } : {}),
    ...(c.virtual ? { virtual: true } : {}),
    ...(c.constraintOrientation ? { constraintOrientation: c.constraintOrientation } : {}),
  })

  cons.forEach((c, index) => {
    // External geometry refs (geoId <= -3, down to just above GeoUndef) ride
    // into canonical as negative Ref indices verbatim — the converter resolves
    // the referenced external geometry to fixed polylines at convert time and
    // the emitted `cad.createSketch` carries them as its `external` param, so the
    // planegcs backend (`pt()` + `externalLines`) resolves every ref
    // statically (IRON RULE patch, 2026-10-04: no run-time attempt — a ref the
    // converter could NOT resolve never enters sketchInputs).
    // GOTCHA (2026-10-04, taperedballnose): old-format constraint triples pad
    // unused slots with GeoUndef = -2000 (sketch-parse.ts skips them when
    // building externalGeoIds for the same reason) — a real axis/external ref
    // never reaches -2000. The old `geoId < 0` blanket check here used to
    // reject ~every constraint in such files (20 of 21 in the sample) as
    // `external-or-axis-ref`, mass-gapping otherwise-clean sketches.
    // Ref-count guard (see REFS_REQUIRED) — runs BEFORE any ref dereference so
    // an under-specified constraint is recorded rather than thrown out of the
    // whole projection. Types the switch does not handle (InternalAlignment,
    // Block, Weight …) are absent from the map and stay on the `default:` path,
    // so they keep reporting `unsupported-type`.
    const required = REFS_REQUIRED[c.type]
    if (required !== undefined && c.refs.length < required) {
      pushUnmapped(index, c.type, 'ambiguous-refs')
      return
    }
    const two = (): [Ref, Ref] => [ref(c.refs[0]!), ref(c.refs[1]!)]
    const m = meta(c)
    switch (c.type) {
      case ConstraintType.Coincident: {
        const [a, b] = two()
        constraints.push({ kind: 'coincident', a, b, ...m })
        break
      }
      case ConstraintType.Horizontal:
        // GOTCHA (IRON RULE patch, 2026-10-04, Chair Sketch255): FreeCAD's
        // Horizontal has a TWO-POINT form (refs[1] may be an external point):
        // "these two points are level". The canonical `horizontal` kind only
        // takes one line ref — projecting the 2-ref form to it SILENTLY DROPPED
        // the second point and changed the constraint set (solver DoF mismatch
        // → E_SKETCHC_CONFLICTING at run time). Static equivalent instead:
        // two points level ⟺ distanceY(a, b, 0).
        if (c.refs.length >= 2 && c.refs[1]!.pos !== PointPos.none && c.refs[1]!.geoId !== c.refs[0]!.geoId) {
          constraints.push({ kind: 'distanceY', a: ref(c.refs[0]!), b: ref(c.refs[1]!), value: 0, ...m })
        } else {
          constraints.push({ kind: 'horizontal', of: ref(c.refs[0]!), ...m })
        }
        break
      case ConstraintType.Vertical:
        // symmetric case to Horizontal: two points aligned ⟺ distanceX(a, b, 0)
        if (c.refs.length >= 2 && c.refs[1]!.pos !== PointPos.none && c.refs[1]!.geoId !== c.refs[0]!.geoId) {
          constraints.push({ kind: 'distanceX', a: ref(c.refs[0]!), b: ref(c.refs[1]!), value: 0, ...m })
        } else {
          constraints.push({ kind: 'vertical', of: ref(c.refs[0]!), ...m })
        }
        break
      case ConstraintType.Parallel: {
        const [a, b] = two()
        constraints.push({ kind: 'parallel', a, b, ...m })
        break
      }
      case ConstraintType.Perpendicular: {
        const [a, b] = two()
        constraints.push({ kind: 'perpendicular', a, b, ...m })
        break
      }
      case ConstraintType.Tangent: {
        const [a, b] = two()
        constraints.push({ kind: 'tangent', a, b, ...m })
        break
      }
      case ConstraintType.Distance:
        if (
          c.refs.length >= 2 &&
          // GOTCHA: mapConstraint encodes canonical `length` as a Distance over
          // the SAME geometry's start/end points — a same-geoId start/end pair
          // is a length, not a genuine point-to-point distance.
          !(c.refs[0]!.geoId === c.refs[1]!.geoId && c.refs[0]!.pos === PointPos.start && c.refs[1]!.pos === PointPos.end)
        ) {
          const [a, b] = two()
          constraints.push({ kind: 'distance', a, b, value: c.value, ...m })
        } else {
          // point-to-point Distance over one element's own ends = length
          // (canonical `length` refs the whole element, no `at`)
          constraints.push({ kind: 'length', of: { index: c.refs[0]!.geoId }, value: c.value, ...m })
        }
        break
      case ConstraintType.DistanceX: {
        if (c.refs.length >= 2) {
          const [a, b] = two()
          constraints.push({ kind: 'distanceX', a, b, value: c.value, ...m })
        } else {
          // 1-ref DistanceX = absolute X coordinate of the point/line w.r.t. the
          // Y-axis (VAxis, geoId -2). The planegcs backend special-cases an
          // axis-edge second ref as `coordinate_x` (absolute, not a difference),
          // matching FreeCAD's single-reference DistanceX semantics.
          constraints.push({ kind: 'distanceX', a: ref(c.refs[0]!), b: { index: GeoId.VAxis }, value: c.value, ...m })
        }
        break
      }
      case ConstraintType.DistanceY: {
        if (c.refs.length >= 2) {
          const [a, b] = two()
          constraints.push({ kind: 'distanceY', a, b, value: c.value, ...m })
        } else {
          // 1-ref DistanceY = absolute Y coordinate w.r.t. the X-axis (HAxis=-1).
          constraints.push({ kind: 'distanceY', a: ref(c.refs[0]!), b: { index: GeoId.HAxis }, value: c.value, ...m })
        }
        break
      }
      case ConstraintType.Angle:
        if (c.refs.length >= 2) {
          const [a, b] = two()
          constraints.push({ kind: 'angle', a, b, value: c.value, ...m })
        } else {
          // 1-ref Angle = absolute orientation of a single line w.r.t. the X-axis.
          // Canonical models this as `orientation` (dir = [cos, sin]); the
          // planegcs backend lowers a 1-ref FCStd Angle to `p2p_angle` on the
          // line's own endpoints, and `mapConstraint` re-emits it as a 1-ref
          // Angle on the reverse path.
          constraints.push({ kind: 'orientation', of: ref(c.refs[0]!), dir: [Math.cos(c.value), Math.sin(c.value)], ...m })
        }
        break
      case ConstraintType.Radius:
        constraints.push({ kind: 'radius', of: ref(c.refs[0]!), value: c.value, ...m })
        break
      case ConstraintType.Diameter:
        constraints.push({ kind: 'diameter', of: ref(c.refs[0]!), value: c.value, ...m })
        break
      case ConstraintType.Equal: {
        const [a, b] = two()
        constraints.push({ kind: 'equal', a, b, ...m })
        break
      }
      case ConstraintType.PointOnObject:
        constraints.push({ kind: 'pointOnObject', p: ref(c.refs[0]!), on: ref(c.refs[1]!), ...m })
        break
      case ConstraintType.Symmetric:
        constraints.push({
          kind: 'symmetric',
          p1: ref(c.refs[0]!),
          p2: ref(c.refs[1]!),
          about: ref(c.refs[2]!),
          ...m,
        })
        break
      case ConstraintType.Weight:
        // Phase 4 (G2-5): weight constraint on a B-spline pole.
        constraints.push({ kind: 'weight', pole: ref(c.refs[0]!), value: c.value, ...m })
        break
      case ConstraintType.Block: {
        // Phase 4 (G2-5): block freezes its referenced geometry's parameters.
        // Canonical `block` carries this semantic directly; the backend removes
        // the blocked geometry's parameters from the free parameter set.
        for (const r of c.refs) constraints.push({ kind: 'block', of: ref(r), ...m })
        break
      }
      case ConstraintType.SnellsLaw:
        // Phase 4 (G2-5): Snell's law constraint on two refractive media
        // boundaries. refs = [n1, n2, ray1, ray2], value = ratio.
        constraints.push({
          kind: 'snellsLaw',
          n1: ref(c.refs[0]!), n2: ref(c.refs[1]!),
          ray1: ref(c.refs[2]!), ray2: ref(c.refs[3]!),
          ratio: c.value, ...m,
        })
        break
      case ConstraintType.Text:
        // Phase 4 (G2-5/D6): text constraint — carries text + anchor, does not
        // participate in solving. The text content is in `c.name` (FreeCAD
        // stores it as the constraint's Label/Name).
        constraints.push({ kind: 'text', text: c.name || '', anchor: ref(c.refs[0]!), ...m })
        break
      case ConstraintType.ArcAngle: {
        // Phase 2 (G2-2): faijs-internal type — will not appear in FCStd input
        // (FreeCAD has no arcAngle constraint), but roundtrip through canonical
        // needs to read it back.
        constraints.push({ kind: 'arcAngle', of: ref(c.refs[0]!), value: c.value, ...m })
        break
      }
      case ConstraintType.InternalAlignment: {
        // Phase 5 (G2-1): InternalAlignment — aligns internal geometry points
        // (foci, control points, knots) to reference points on other geometry.
        // The internalAlignmentType integer maps to a canonical InternalAlignmentSub.
        const iaSub = IA_INT_TO_SUB[c.internalAlignmentType ?? 0]
        if (iaSub) {
          constraints.push({
            kind: 'internalAlignment',
            sub: iaSub,
            refs: c.refs.map(r => ref(r)),
            ...m,
          })
        } else {
          pushUnmapped(index, c.type, 'unsupported-type')
        }
        break
      }
      default:
        // Group / …
        pushUnmapped(index, c.type, 'unsupported-type')
    }
  })
  return { constraints, unmapped }
}

// ── CadQuery projection (constraint type names) ──

/** CadQuery constraint names for the canonical kinds it supports (the other 8). */
export const CONSTRAINT_KIND_TO_CADQUERY: Partial<Record<SketchConstraintKind, string>> = {
  fixed: 'FixedPoint',
  coincident: 'Coincident',
  angle: 'Angle',
  length: 'Length',
  distance: 'Distance',
  radius: 'Radius',
  orientation: 'Orientation',
  arcAngle: 'ArcAngle',
}

/**
 * CadQuery constraint name → canonical kind.
 *
 * Beyond the one-name-per-kind reverse of {@link CONSTRAINT_KIND_TO_CADQUERY},
 * CadQuery spells the fixed constraint **two** ways — `Fixed` (whole entity) and
 * `FixedPoint` (a point) — and both mean canonical `fixed` here. The forward
 * direction emits `FixedPoint`; the reverse direction must accept either, or a
 * caller that reads upstream CadQuery scripts (`s.constrain(f, "Fixed")`) gets
 * `E_SKETCHC_UNSUPPORTED_CONSTRAINT` on a name upstream accepts.
 */
export const CADQUERY_TO_CONSTRAINT_KIND: Record<string, SketchConstraintKind> = {
  ...Object.fromEntries(
    Object.entries(CONSTRAINT_KIND_TO_CADQUERY).map(([kind, name]) => [name, kind as SketchConstraintKind]),
  ),
  Fixed: 'fixed',
}

/**
 * Map a canonical constraint kind to its CadQuery name.
 *
 * @param kind - canonical constraint kind.
 * @returns the CadQuery constraint name.
 * @throws SketchProjectionError `E_SKETCHC_UNSUPPORTED_BY_CQ` when CQ has no counterpart.
 */
export function constraintKindToCadQuery(kind: SketchConstraintKind): string {
  const name = CONSTRAINT_KIND_TO_CADQUERY[kind]
  if (!name) {
    throw new SketchProjectionError('E_SKETCHC_UNSUPPORTED_BY_CQ', `constraint "${kind}" is not supported by CadQuery`)
  }
  return name
}

/**
 * Map a CadQuery constraint name to its canonical kind.
 *
 * @param name - CadQuery constraint name.
 * @returns the canonical kind.
 * @throws SketchProjectionError `E_SKETCHC_UNSUPPORTED_CONSTRAINT` for unknown names.
 */
export function constraintKindFromCadQuery(name: string): SketchConstraintKind {
  const kind = CADQUERY_TO_CONSTRAINT_KIND[name]
  if (!kind) {
    throw new SketchProjectionError('E_SKETCHC_UNSUPPORTED_CONSTRAINT', `unknown CadQuery constraint "${name}"`)
  }
  return kind
}

// ── Phase 5 (G2-1): InternalAlignment subtype ↔ FreeCAD integer mapping ──

/**
 * FreeCAD `InternalAlignmentType` integer values (Constraint.h:79-92).
 * Used to map between canonical InternalAlignmentSub and FCStd's integer field.
 */
const IA_INT_TO_SUB: Record<number, InternalAlignmentSub> = {
  1: 'ellipseMajorDiameter',
  2: 'ellipseMinorDiameter',
  3: 'ellipseFocus1',
  4: 'ellipseFocus2',
  5: 'hyperbolaMajor',
  6: 'hyperbolaMinor',
  7: 'hyperbolaFocus',
  8: 'parabolaFocus',
  9: 'parabolaFocalAxis',
  10: 'bsplineControlPoint',
  11: 'bsplineKnotPoint',
}

/** Reverse mapping: canonical InternalAlignmentSub → FreeCAD integer. */
const IA_SUB_TO_INT: Partial<Record<InternalAlignmentSub, number>> = {
  ellipseMajorDiameter: 1,
  ellipseMinorDiameter: 2,
  ellipseFocus1: 3,
  ellipseFocus2: 4,
  hyperbolaMajor: 5,
  hyperbolaMinor: 6,
  hyperbolaFocus: 7,
  parabolaFocus: 8,
  parabolaFocalAxis: 9,
  bsplineControlPoint: 10,
  bsplineKnotPoint: 11,
}