/**
 * 2D curve → 3D plane placement primitives (E2, occt-only bridge layer).
 *
 * This is the "lift" half of `sketchOnPlane`: it maps a pure-2D `Curve2dObj[]`
 * (or `Blueprint`) onto an arbitrary plane and assembles the resulting 3D edges
 * into a wire. `curvesAsEdgesOnPlane` / `assembleWire` mirror the plan's E2 work
 * items. The kernel edge/wire primitives are accepted as `Pick<BrepEngineApi, …>`
 * (the bridge may import the kernel contract, only `api/` is off-limits) so
 * callers pass `getBrepApi()` directly with no casts.
 * @module
 */
import type { BrepEngineApi, OcctBrepEngineApi } from '../../brep/engine/primitives'
import type { BrepHandle } from '../../brep/engine/types'
import type { Curve2dObj, BSpline2d } from '../curve2d'
import { evaluateCurve2d } from '../curve2d'
import type { Blueprint } from '../blueprint'
import { namedPlane, liftPointToPlane, type Plane, type Vec3 } from './plane'

/**
 * Minimal kernel edge/wire surface needed for planar placement (plus the
 * NURBS/curve primitives the spline segments need: an exact parametric edge
 * cannot be built or trimmed without them).
 */
export type PlaneWireKernel = Pick<
  BrepEngineApi,
  | 'makeLineEdge'
  | 'makeArcEdge'
  | 'makeBezierEdge'
  | 'makeBSplineEdge'
  | 'makeCircleEdge'
  | 'makeEllipseEdge'
  | 'makeEllipseArc'
  | 'makeHyperbolaArc'
  | 'makeParabolaArc'
  | 'curveParameters'
  | 'makeWire'
  | 'rotate'
> & { curveSplit?: OcctBrepEngineApi['curveSplit'] }

/**
 * Build the 3D edge(s) for a single 2D curve lifted onto a plane. Line, bezier
 * and bspline build exact analytic edges; a full circle becomes one closed
 * kernel circle edge and a trimmed circle a true arc edge from three on-plane
 * lift points; ellipse (Phase 3 G1-7) builds a real kernel ellipse edge (full)
 * or makeEllipseArc (trimmed).
 *
 * Full-circle handling: the lift always emits ONE closed kernel circle edge
 * (`makeCircleEdge`) for a whole circle, never two half-arcs. This started as a
 * workaround for a brepkit limitation (2026-09-30 实证: a closed wire built from
 * exactly TWO `makeArcEdge` halves made `makeFaceFromWire` cover only 1/3 of the
 * disc — measured extrude volume 523.6 vs πr²·5 = 1570.8 — while 3-/4-arc wires
 * and one `makeCircleEdge` were exact). That limitation has since been fixed by
 * brepkit (2026-10-13 实测: the two-half-arc wire is exact), but the single-edge
 * lift is kept: one edge, one seam, no endpoint concatenation.
 * @param kernel - the kernel edge primitives.
 * @param plane - the target plane frame.
 * @param c - the ordered 2D curve to lift.
 * @returns the lifted 3D edge handle(s), in curve order.
 */
export function liftCurve2dToPlane(kernel: PlaneWireKernel, plane: Plane, c: Curve2dObj): BrepHandle[] {
  const on = (c2: Curve2dObj, t: number): Vec3 => liftPointToPlane(plane, ...evaluateCurve2d(c2, t))
  switch (c.kind2d) {
    case 'line':
      // P2 (2026-09-28, ArchDetail class): a fully-trimmed sketch can carry a
      // ZERO-LENGTH line; makeLineEdge(start, start) is rejected by the OCCT
      // kernel and killed the whole sketchOnPlane call. A zero-length segment
      // contributes nothing to the wire — skip it.
      if (c.len === 0) return []
      return [
        kernel.makeLineEdge(
          liftPointToPlane(plane, c.ox, c.oy),
          liftPointToPlane(plane, c.ox + c.dx * c.len, c.oy + c.dy * c.len),
        ),
      ]
    case 'bezier':
      return [kernel.makeBezierEdge(c.poles.map(([x, y]) => liftPointToPlane(plane, x, y)))]
    case 'bspline':
      return [buildBSplineEdge(kernel, plane, c)]
    case 'circle': {
      // Whole circle → one closed kernel circle edge. The winding sense picks
      // the axis sign so the seam/parametrisation follows the 2D curve.
      const normal = c.sense ? plane.zDir : { x: -plane.zDir.x, y: -plane.zDir.y, z: -plane.zDir.z }
      return [kernel.makeCircleEdge(liftPointToPlane(plane, c.cx, c.cy), normal, c.radius)]
    }
    case 'ellipse': {
      // Phase 3 (G1-7): build a real ellipse edge. The 2D ellipse carries
      // major/minor radii and the xDirAngle (major-axis rotation). The kernel
      // makeEllipseEdge builds a full ellipse on (center, normal, major, minor)
      // with XDirection chosen by the kernel (for +Z normal it defaults to +X).
      // The xDirAngle (angleXU) rotates the major axis away from +X, so after
      // building we must rotate the edge by angleXU around (center, normal).
      const center = liftPointToPlane(plane, c.cx, c.cy)
      const normal = c.sense ? plane.zDir : { x: -plane.zDir.x, y: -plane.zDir.y, z: -plane.zDir.z }
      const edge = kernel.makeEllipseEdge(center, normal, c.majorRadius, c.minorRadius)
      // Ellipse2d.xDirAngle is the major-axis rotation in radians (from +X).
      // OCCT's makeEllipseEdge places major along the kernel's default XDirection
      // (+X for +Z normal), so we rotate the edge by xDirAngle to align.
      if (Math.abs(c.xDirAngle) > 1e-12) {
        return [kernel.rotate(edge, { point: center, direction: normal }, c.xDirAngle)]
      }
      return [edge]
    }
    case 'hyperbola': {
      // Phase 5 (G1-1): build a real hyperbola edge on the plane.
      // The 2D hyperbola carries center (cx,cy), major/minor radii, xDirAngle
      // (major-axis rotation). It is a FULL hyperbola (no trim interval here;
      // arcs come through the 'trimmed' case).
      const center = liftPointToPlane(plane, c.cx, c.cy)
      const normal = c.sense ? plane.zDir : { x: -plane.zDir.x, y: -plane.zDir.y, z: -plane.zDir.z }
      // occt-wasm makeHyperbolaArc uses hyperbolic parameters. For a full
      // hyperbola we use a symmetric parameter range [-large, +large].
      // The kernel validates that arc ends don't overflow.
      const maxParam = 10.0 // reasonable range for a full hyperbola arc
      const edge = kernel.makeHyperbolaArc(center, normal, c.majorRadius, c.minorRadius, -maxParam, maxParam)
      // Rotate by xDirAngle around (center, normal) to align the major axis.
      if (Math.abs(c.xDirAngle) > 1e-12) {
        return [kernel.rotate(edge, { point: center, direction: normal }, c.xDirAngle)]
      }
      return [edge]
    }
    case 'parabola': {
      // Phase 5 (G1-1): build a real parabola edge on the plane.
      // The 2D parabola carries vertex (vx,vy), focal distance, xDirAngle
      // (axis rotation). It is a FULL parabola (no trim interval here;
      // arcs come through the 'trimmed' case).
      const vertex = liftPointToPlane(plane, c.vx, c.vy)
      const normal = c.sense ? plane.zDir : { x: -plane.zDir.x, y: -plane.zDir.y, z: -plane.zDir.z }
      // For a full parabola we use a symmetric parameter range.
      const maxParam = 10.0 * c.focal // reasonable range for a full parabola arc
      const edge = kernel.makeParabolaArc(vertex, normal, c.focal, -maxParam, maxParam)
      // Rotate by xDirAngle around (vertex, normal) to align the axis.
      if (Math.abs(c.xDirAngle) > 1e-12) {
        return [kernel.rotate(edge, { point: vertex, direction: normal }, c.xDirAngle)]
      }
      return [edge]
    }
    case 'trimmed': {
      if (c.basis.kind2d === 'circle') return [kernel.makeArcEdge(on(c, 0), on(c, 0.5), on(c, 1))]
      // Phase 3 (G1-7): trimmed ellipse → makeEllipseArc with the trim angles.
      if (c.basis.kind2d === 'ellipse') {
        const center = liftPointToPlane(plane, c.basis.cx, c.basis.cy)
        const normal = c.basis.sense ? plane.zDir : { x: -plane.zDir.x, y: -plane.zDir.y, z: -plane.zDir.z }
        const edge = kernel.makeEllipseArc(center, normal, c.basis.majorRadius, c.basis.minorRadius, c.tStart, c.tEnd)
        // The major axis rotation is around the plane normal (not the flipped
        // curve normal); a trimmed arc with angleXU was previously unrotated.
        if (Math.abs(c.basis.xDirAngle) > 1e-12) {
          return [kernel.rotate(edge, { point: center, direction: plane.zDir }, c.basis.xDirAngle)]
        }
        return [edge]
      }
      // Phase 5 (G1-1): trimmed hyperbola → makeHyperbolaArc with trim params.
      if (c.basis.kind2d === 'hyperbola') {
        const center = liftPointToPlane(plane, c.basis.cx, c.basis.cy)
        const normal = c.basis.sense ? plane.zDir : { x: -plane.zDir.x, y: -plane.zDir.y, z: -plane.zDir.z }
        const edge = kernel.makeHyperbolaArc(center, normal, c.basis.majorRadius, c.basis.minorRadius, c.tStart, c.tEnd)
        if (Math.abs(c.basis.xDirAngle) > 1e-12) {
          return [kernel.rotate(edge, { point: center, direction: normal }, c.basis.xDirAngle)]
        }
        return [edge]
      }
      // Phase 5 (G1-1): trimmed parabola → makeParabolaArc with trim params.
      if (c.basis.kind2d === 'parabola') {
        const vertex = liftPointToPlane(plane, c.basis.vx, c.basis.vy)
        const normal = c.basis.sense ? plane.zDir : { x: -plane.zDir.x, y: -plane.zDir.y, z: -plane.zDir.z }
        const edge = kernel.makeParabolaArc(vertex, normal, c.basis.focal, c.tStart, c.tEnd)
        if (Math.abs(c.basis.xDirAngle) > 1e-12) {
          return [kernel.rotate(edge, { point: vertex, direction: normal }, c.basis.xDirAngle)]
        }
        return [edge]
      }
      // A trimmed spline is built WHOLE and then cut by the kernel, so the
      // sub-curve is the kernel's own exact subdivision rather than a
      // re-derived control polygon here.
      const full =
        c.basis.kind2d === 'bspline'
          ? buildBSplineEdge(kernel, plane, c.basis)
          : c.basis.kind2d === 'bezier'
            ? kernel.makeBezierEdge(c.basis.poles.map(([x, y]) => liftPointToPlane(plane, x, y)))
            : undefined
      if (full !== undefined) return [trimEdge(kernel, full, c.tStart, c.tEnd)]
      return sampledEdges(kernel, plane, c)
    }
    default:
      return sampledEdges(kernel, plane, c)
  }
}

/** Lift a 2D B-spline onto the plane as one exact NURBS edge (rational included). */
function buildBSplineEdge(kernel: PlaneWireKernel, plane: Plane, c: BSpline2d): BrepHandle {
  const poles: number[] = []
  for (const [x, y] of c.poles) {
    const v = liftPointToPlane(plane, x, y)
    poles.push(v.x, v.y, v.z)
  }
  return kernel.makeBSplineEdge(poles, c.weights ? [...c.weights] : [], c.knots, c.multiplicities, c.degree, c.isPeriodic)
}

/**
 * Cut an edge down to `[first, last]` on its own parameter axis.
 *
 * `curveSplit` requires a STRICTLY interior parameter and rejects a domain end
 * (`curveSplit: parameter out of range`), so each side is only cut when it is
 * actually trimmed — an edge trimmed on one side alone would otherwise throw.
 *
 * @param kernel - the kernel edge primitives.
 * @param edge - the whole basis edge.
 * @param first - trim start on the edge's parameter axis.
 * @param last - trim end on the edge's parameter axis.
 * @returns the sub-edge (the same handle when no trim applies).
 */
function trimEdge(kernel: PlaneWireKernel, edge: BrepHandle, first: number, last: number): BrepHandle {
  const b = kernel.curveParameters(edge)
  const eps = 1e-9 * Math.max(1, Math.abs(b.last - b.first))
  let cur = edge
  if (last < b.last - eps) cur = (kernel.curveSplit as NonNullable<typeof kernel.curveSplit>)(cur, last)[0]
  const b2 = kernel.curveParameters(cur)
  if (first > b2.first + eps) cur = (kernel.curveSplit as NonNullable<typeof kernel.curveSplit>)(cur, first)[1]
  return cur
}

/** Sample a non-analytic curve into a polyline of `makeLineEdge`s on the plane. */
function sampledEdges(kernel: PlaneWireKernel, plane: Plane, c: Curve2dObj): BrepHandle[] {
  const out: BrepHandle[] = []
  for (let k = 0; k < 32; k++) {
    const t0 = k / 32
    const t1 = (k + 1) / 32
    out.push(kernel.makeLineEdge(liftPointToPlane(plane, ...evaluateCurve2d(c, t0)), liftPointToPlane(plane, ...evaluateCurve2d(c, t1))))
  }
  return out
}

/**
 * Lift an ordered list of 2D curves to edges on a plane frame.
 * @param kernel - the kernel edge/wire primitives.
 * @param plane - the target plane.
 * @param curves - the ordered 2D curves (a closed loop stays closed).
 * @returns the lifted 3D edge handles in the same order.
 */
export function curvesAsEdgesOnPlane(kernel: PlaneWireKernel, plane: Plane, curves: readonly Curve2dObj[]): BrepHandle[] {
  const out: BrepHandle[] = []
  for (const c of curves) out.push(...liftCurve2dToPlane(kernel, plane, c))
  return out
}

/**
 * Assemble a Blueprint's curves into a 3D wire on a plane — the shared placement
 * step for all of the profile / draw / sketch sources.
 * @param kernel - the curve kernel/wire primitives.
 * @param planeOrName - a plane frame or a named plane string (`'XY'` / `'XZ'` / …).
 * @param bp - the blueprint whose ordered curves become the wire.
 * @returns the assembled 3D wire.
 */
export function assembleWire(kernel: PlaneWireKernel, planeOrName: Plane | string, bp: Blueprint): BrepHandle {
  const plane = typeof planeOrName === 'string' ? namedPlane(planeOrName) : planeOrName
  return kernel.makeWire(curvesAsEdgesOnPlane(kernel, plane, bp.curves))
}

export { liftPointToPlane, worldToPlane, namedPlane, makePlane, toVec3 } from './plane'
export type { Plane, Vec3, Vec3Input } from './plane'
