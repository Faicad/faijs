/**
 * author/flange — author a flange folded off a CURVED parent edge
 * ({@link addCurvedFlange}).
 *
 * Geometry: the parent region must be a profile base whose outer loop carries an
 * arc or spline segment. At the start of that segment a planar cross-section is
 * built in the plane spanned by the outward in-plane normal and +Z: the bend
 * annulus (inner radius `rule.innerRadius`, thickness `T`, sweep = fold angle)
 * joined to the straight flange leg of `length`. The section is swept along the
 * parent edge curve (`sweepProfile`) and fused to the parent solid, so the bend
 * zone follows the curve exactly instead of being extruded along a straight axis.
 *
 * The development is handled by `unfold/curvedUnfold.ts`: each curved flange is
 * mapped as an equidistant curve of the base outline, offset by
 * `developedLength = bendAllowance + length` (arc-length preserving for arcs,
 * 16-segment polyline for splines with `DEVELOPMENT_APPROXIMATE`).
 *
 * Independent implementation for faijs.
 */

import type {
  BaseSpec,
  BendRule,
  CurvedFlangeFeature,
  CurvedFlangeSpec,
  Edge,
  Loop2D,
  Point2D,
  ProfileBaseSpec,
  Segment2D,
  SheetMetalPart,
  SheetMetalWarning,
  Solid,
  Wire,
} from '../types.js';
import { type Result, err, kernelError, ok, validationError, fuse } from '@faicad/faijs/api';
import { resolveBendAllowance } from '../bendTableFns.js';
import { anglePair, tryResolveAnglePair } from '../angles.js';
import { getSheetMetalKernel } from '../kernel/occt.js';
import { wrapEdge } from '../kernel/topology.js';
import { healShape, makeWireFromEdges, sweepProfile } from '../kernel/build.js';
import { ROOT_FLAT_ID } from '../featureTreeFns.js';
import { normalizeSolid } from '../internal.js';
import { arcSweep } from '../unfold/sketch.js';

const pdist = (a: Point2D, b: Point2D): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

type Vec3Arr = [number, number, number];

function v3(p: readonly [number, number, number]): { x: number; y: number; z: number } {
  return { x: p[0], y: p[1], z: p[2] };
}

function lineEdge(a: Vec3Arr, b: Vec3Arr): Edge {
  const { occt } = getSheetMetalKernel();
  return wrapEdge(occt.makeLineEdge(v3(a), v3(b)));
}

function arcEdge(a: Vec3Arr, mid: Vec3Arr, b: Vec3Arr): Edge {
  const { occt } = getSheetMetalKernel();
  return wrapEdge(occt.makeArcEdge(v3(a), v3(mid), v3(b)));
}

function cloneSegment(s: Segment2D): Segment2D {
  if (s.kind === 'line') return { kind: 'line', start: [...s.start] as Point2D, end: [...s.end] as Point2D };
  if (s.kind === 'arc') {
    return {
      kind: 'arc',
      center: [...s.center] as Point2D,
      radius: s.radius,
      start: [...s.start] as Point2D,
      end: [...s.end] as Point2D,
      mid: [...s.mid] as Point2D,
      ccw: s.ccw,
    };
  }
  const pts = s.points.map((p) => [...p] as Point2D);
  return { kind: 'bspline', points: pts, start: pts[0] ?? [...s.start] as Point2D, end: pts[pts.length - 1] ?? [...s.end] as Point2D };
}

/** First matching curved segment index in the base outer loop. */
function findCurvedSegment(loops: Loop2D[], curve: 'arc' | 'bspline'): number {
  const outer = loops[0] ?? [];
  for (let i = 0; i < outer.length; i += 1) {
    const s = outer[i] as Segment2D;
    if (s.kind !== curve) continue;
    if (s.kind === 'arc' && pdist(s.start, s.end) <= 1e-9) continue; // full circle has no free edge
    if (s.kind === 'bspline' && s.points.length < 2) continue;
    return i;
  }
  return -1;
}

/** Build the 3D cross-section wire of the curved flange (up or down fold). */
function buildSectionWire(
  map: (u: number, z: number) => Vec3Arr,
  direction: 'up' | 'down',
  thickness: number,
  thetaRad: number,
  innerR: number,
  length: number
): Wire {
  const R = Math.max(innerR, 0);
  const Ro = R + thickness;
  const T = thickness;
  const theta = Math.min(Math.max(thetaRad, 1e-9), Math.PI);
  // Mirror the up-fold section about the sheet mid-plane for a down fold.
  const L = (s: number, z: number): Vec3Arr => map(s, direction === 'up' ? z : T - z);
  const pt = (rho: number, beta: number): Vec3Arr => {
    const s = rho * Math.sin(beta);
    const z = T + R - rho * Math.cos(beta);
    return L(s, z);
  };
  const outerStart = pt(Ro, 0);
  const outerMid = pt(Ro, theta / 2);
  const outerEnd = pt(Ro, theta);
  const legDirU = Math.cos(theta);
  const legDirZ = Math.sin(theta);
  // Extend a section point along the flange leg direction in local (u, z).
  const legPoint = (u: number, z: number, dist: number): Vec3Arr => L(u + dist * legDirU, z + dist * legDirZ);
  const edges: Edge[] = [arcEdge(outerStart, outerMid, outerEnd)];
  const po2 = legPoint(Ro * Math.sin(theta), T + R - Ro * Math.cos(theta), length);
  edges.push(lineEdge(outerEnd, po2));
  const pi = pt(R, theta);
  const pi2 = legPoint(R * Math.sin(theta), T + R - R * Math.cos(theta), length);
  edges.push(lineEdge(po2, pi2));
  edges.push(lineEdge(pi2, pi));
  if (R > 1e-9) {
    const innerMid = pt(R, theta / 2);
    const innerStart = pt(R, 0);
    edges.push(arcEdge(pi, innerMid, innerStart));
    edges.push(lineEdge(innerStart, outerStart));
  } else {
    // r = 0: inner boundary collapses to the bend centre line.
    const innerStart = pt(0, 0);
    edges.push(lineEdge(pi, innerStart));
    edges.push(lineEdge(innerStart, outerStart));
  }
  const wire: Wire = makeWireFromEdges(edges);
  return wire;
}

/** Build the spine wire along the parent arc segment (at z = 0). */
function arcSpine(seg: Extract<Segment2D, { kind: 'arc' }>): Wire {
  const a: Vec3Arr = [seg.start[0], seg.start[1], 0];
  const m: Vec3Arr = [seg.mid[0], seg.mid[1], 0];
  const b: Vec3Arr = [seg.end[0], seg.end[1], 0];
  return makeWireFromEdges([arcEdge(a, m, b)]);
}

/** Build the spine wire along a polyline spline segment (approximated as a B-spline of degree 1). */
function splineSpine(seg: Extract<Segment2D, { kind: 'bspline' }>): Wire {
  const { occt } = getSheetMetalKernel();
  const pts = seg.points;
  const poles = pts.flatMap((p) => [p[0], p[1], 0]);
  const n = pts.length;
  try {
    const knots = Array.from({ length: n }, (_, i) => i);
    const mults = Array.from({ length: n }, (_, i) => (i === 0 || i === n - 1 ? 2 : 1));
    const edge = wrapEdge(occt.makeBSplineEdge(poles, [], knots, mults, 1, false));
    return makeWireFromEdges([edge]);
  } catch {
    // Fallback: connected line segments along the polyline.
    const edges: Edge[] = [];
    for (let i = 1; i < n; i += 1) {
      edges.push(lineEdge([pts[i - 1]![0], pts[i - 1]![1], 0], [pts[i]![0], pts[i]![1], 0]));
    }
    return makeWireFromEdges(edges);
  }
}

function isProfileBase(base: BaseSpec | undefined): base is ProfileBaseSpec {
  return base !== undefined && (base as { kind?: string }).kind === 'profile';
}

/** Validate the id and parent region; returns the resolved base spec + segment index. */
function resolveParent(
  part: SheetMetalPart,
  spec: CurvedFlangeSpec
):
  | { ok: true; base: ProfileBaseSpec; segmentIndex: number }
  | { ok: false; error: ReturnType<typeof validationError> } {
  const parentId = spec.parent === 'face-0' || spec.parent === 'base' ? ROOT_FLAT_ID : spec.parent;
  const isRoot = parentId === ROOT_FLAT_ID;
  if (!isRoot) {
    const knownFlat = part.flanges.some((f) => f.id === parentId);
    const knownCurved = (part.curvedFlanges ?? []).some((f) => f.id === parentId);
    if (knownFlat || knownCurved) {
      return {
        ok: false,
        error: validationError(
          'INVALID_CURVED_EDGE',
          `curved flange '${spec.id}': parent '${spec.parent}' has no curved boundary edge (only a profile base provides arc/spline edges)`
        ),
      };
    }
    return { ok: false, error: validationError('UNKNOWN_REGION', `curved flange '${spec.id}': parent region '${spec.parent}' does not exist`) };
  }
  const base = part.baseSpec;
  if (!isProfileBase(base)) {
    return {
      ok: false,
      error: validationError(
        'INVALID_CURVED_EDGE',
        `curved flange '${spec.id}': parent has no curved boundary edge (base is not a profile base)`
      ),
    };
  }
  const segmentIndex = findCurvedSegment(base.loops, spec.curve);
  if (segmentIndex < 0) {
    return {
      ok: false,
      error: validationError(
        'INVALID_CURVED_EDGE',
        `curved flange '${spec.id}': base outer loop has no '${spec.curve}' edge`
      ),
    };
  }
  if ((part.curvedFlanges ?? []).some((f) => f.parent === ROOT_FLAT_ID && f.segmentIndex === segmentIndex)) {
    return {
      ok: false,
      error: validationError('DUPLICATE_FLANGE', `curved flange '${spec.id}': base edge ${segmentIndex} already carries a curved flange`),
    };
  }
  return { ok: true, base, segmentIndex };
}

/**
 * Author a flange folded off a curved edge of a profile base. See
 * {@link CurvedFlangeSpec}. The parent edge is chosen by its curve type in the
 * base outer loop (`arc` or `bspline`); the first matching segment is used.
 *
 * @param part - the authored part (must carry a profile base and a solid).
 * @param spec - the curved flange definition.
 * @returns `ok` with the updated part (solid re-fused, `curvedFlanges` appended)
 *   or `err(validationError(...))` with `INVALID_CURVED_EDGE`, `UNKNOWN_REGION`,
 *   `INVALID_BEND_ANGLE`, `INVALID_FLANGE_LENGTH`, `INVALID_RADIUS`, `NO_SOLID`,
 *   `INVALID_FLANGE_ID`, `DUPLICATE_FLANGE`, or `FUSE_FAILED`.
 */
export async function addCurvedFlange(
  part: SheetMetalPart,
  spec: CurvedFlangeSpec
): Promise<Result<SheetMetalPart>> {
  if (spec.id === '' || spec.id.includes('::') || spec.id === ROOT_FLAT_ID || spec.id === 'face-0') {
    return err(
      validationError(
        'INVALID_FLANGE_ID',
        `flange id must be non-empty, must not contain '::', and must not reuse the reserved ids 'root'/'face-0', got '${spec.id}'`
      )
    );
  }
  if (part.flanges.some((f) => f.id === spec.id) || (part.curvedFlanges ?? []).some((f) => f.id === spec.id)) {
    return err(validationError('DUPLICATE_FLANGE', `duplicate flange id '${spec.id}'`));
  }

  const parentRes = resolveParent(part, spec);
  if (!parentRes.ok) return err(parentRes.error);
  const { base, segmentIndex } = parentRes;
  const segment = (base.loops[0] as Loop2D)[segmentIndex] as Segment2D;

  const angleResult = tryResolveAnglePair(spec, 'angle', { required: true, label: `curved flange '${spec.id}'` });
  if (!angleResult.ok) {
    return err(validationError('INVALID_BEND_ANGLE', angleResult.error.message));
  }
  const angleRad = angleResult.value as number;
  if (!Number.isFinite(angleRad) || angleRad <= 0 || angleRad > Math.PI + 1e-12) {
    return err(
      validationError('INVALID_BEND_ANGLE', `curved flange '${spec.id}' angle must be in (0, 180°] / (0, π] rad, got ${angleRad} rad`)
    );
  }
  const rule: BendRule = spec.rule;
  if (!Number.isFinite(rule.innerRadius) || rule.innerRadius < 0) {
    return err(validationError('INVALID_RADIUS', `curved flange '${spec.id}' innerRadius must be non-negative`));
  }
  if (!Number.isFinite(spec.length) || spec.length <= 0) {
    return err(validationError('INVALID_FLANGE_LENGTH', `curved flange '${spec.id}' length must be positive`));
  }
  if (part.solid === undefined) {
    return err(validationError('NO_SOLID', `curved flange '${spec.id}': part has no solid`));
  }
  const direction: 'up' | 'down' = spec.direction ?? 'up';
  const warnings: SheetMetalWarning[] = [];
  const baRes = resolveBendAllowance(rule, (angleRad * 180) / Math.PI, part.thickness, (w) => warnings.push(w));
  if (!baRes.ok) return err(baRes.error);
  const bendAllowance = baRes.value;
  const developedLength = bendAllowance + spec.length;

  const thickness = part.thickness;
  // Outward normal at the start of the parent curve (2D, in the base plane).
  let p0: Point2D;
  let u0: Point2D;
  let spine: Wire;
  if (segment.kind === 'arc') {
    const sw = arcSweep(segment);
    if (Math.abs(sw) < 1e-12) {
      return err(validationError('INVALID_CURVED_EDGE', `curved flange '${spec.id}': degenerate arc edge`));
    }
    const sa = Math.atan2(segment.start[1] - segment.center[1], segment.start[0] - segment.center[0]);
    const sigma = sw > 0 ? 1 : -1;
    u0 = [sigma * Math.cos(sa), sigma * Math.sin(sa)];
    p0 = segment.start;
    spine = arcSpine(segment);
  } else if (segment.kind === 'bspline') {
    const pts = segment.points;
    const a = pts[0] as Point2D;
    const b = pts[1] as Point2D;
    const tx = b[0] - a[0];
    const ty = b[1] - a[1];
    const tl = Math.hypot(tx, ty);
    if (tl < 1e-12) {
      return err(validationError('INVALID_CURVED_EDGE', `curved flange '${spec.id}': degenerate spline edge`));
    }
    u0 = [ty / tl, -tx / tl];
    p0 = a;
    spine = splineSpine(segment);
  } else {
    return err(validationError('INVALID_CURVED_EDGE', `curved flange '${spec.id}': parent edge is not curved`));
  }

  let profileWire: Wire;
  let swept: Solid;
  try {
    const map = (u: number, z: number): Vec3Arr => [p0[0] + u * u0[0], p0[1] + u * u0[1], z];
    profileWire = buildSectionWire(map, direction, thickness, angleRad, rule.innerRadius, spec.length);
    swept = sweepProfile(profileWire, spine);
  } catch (e) {
    const code = (e as { code?: string }).code ?? 'SWEEP_FAILED';
    return err(kernelError(code, `curved flange '${spec.id}' sweep: ${e instanceof Error ? e.message : String(e)}`));
  }

  let solid: Solid;
  try {
    const fused = (await fuse(part.solid, swept)) as Solid;
    solid = normalizeSolid(healShape(fused));
  } catch (e) {
    return err(kernelError('FUSE_FAILED', `curved flange '${spec.id}' fuse: ${e instanceof Error ? e.message : String(e)}`));
  }

  const feature: CurvedFlangeFeature = {
    id: spec.id,
    parent: ROOT_FLAT_ID,
    segmentIndex,
    curve: spec.curve,
    ...anglePair(angleRad),
    direction,
    rule,
    length: spec.length,
    bendAllowance,
    developedLength,
    segment: cloneSegment(segment),
  };
  const next: SheetMetalPart = {
    ...part,
    solid,
    curvedFlanges: [...(part.curvedFlanges ?? []), feature],
  };
  return ok(next);
}
