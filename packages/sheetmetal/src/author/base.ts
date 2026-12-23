/**
 * author/base — construct the base plate solid for each {@link BaseSpec} variant.
 *
 * Three base kinds are supported:
 * - flat: a `length × width × thickness` box (unchanged legacy path);
 * - profile: an arbitrary planar loop (plus holes) extruded through the thickness;
 * - cylindrical: an arc sheet (annular sector profile extruded along the axis).
 *
 * All construction goes through the sheet-metal kernel wrappers (`kernel/build`).
 * Independent implementation for faijs.
 */

import type { BaseSpec, Loop2D, Point2D, Segment2D, Solid } from '../types.js';
import { type Result, ok, err, validationError, box } from '@faicad/faijs/api';
import { getSheetMetalKernel, rawHandle } from '../kernel/occt.js';
import { makeWireFromEdges, makeFaceFromWire, extrudeFace } from '../kernel/build.js';
import { wrapFace } from '../kernel/topology.js';
import { arcSweep, loopSignedArea, orientLoop, segEnd, segmentToEdges, segStart } from '../unfold/sketch.js';
import { normalizeSolid } from '../internal.js';

/** Result of constructing a base plate solid plus its resolved extents. */
export interface BuiltBase {
  solid: Solid;
  /** Base extent along +X (the developed run length for non-flat bases). */
  baseLength: number;
  /** Base cross-width along +Y. */
  width: number;
  /** Normalized base spec stored on the authored part. */
  baseSpec: BaseSpec;
}

const LOOP_TOL = 1e-5;

function pdist(a: Point2D, b: Point2D): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function finitePoint(p: Point2D): boolean {
  return Number.isFinite(p[0]) && Number.isFinite(p[1]);
}

/**
 * Validate that a loop is made of finite, closed segments: each segment ends
 * where the next starts and the last end returns to the first start.
 */
function validateClosedLoop(loop: Loop2D): string | null {
  if (!Array.isArray(loop) || loop.length === 0) return 'loop is empty';
  for (let i = 0; i < loop.length; i += 1) {
    const s = loop[i] as Segment2D;
    const next = loop[(i + 1) % loop.length] as Segment2D;
    if (!finitePoint(segStart(s)) || !finitePoint(segEnd(s))) return `segment ${i} has non-finite coordinates`;
    if (s.kind === 'arc') {
      if (!Number.isFinite(s.radius) || s.radius <= 0) return `segment ${i} arc radius must be positive`;
      if (!finitePoint(s.center) || !finitePoint(s.mid)) return `segment ${i} arc has non-finite geometry`;
    }
    if (s.kind === 'bspline') {
      if (s.points.length < 2) return `segment ${i} bspline needs at least 2 points`;
    }
    if (pdist(segEnd(s), segStart(next)) > LOOP_TOL) {
      return `loop is not closed between segment ${i} and ${(i + 1) % loop.length}`;
    }
  }
  return null;
}

function translateSegment(s: Segment2D, dx: number, dy: number): Segment2D {
  const move = (p: Point2D): Point2D => [p[0] + dx, p[1] + dy];
  if (s.kind === 'line') return { kind: 'line', start: move(s.start), end: move(s.end) };
  if (s.kind === 'arc') {
    return {
      kind: 'arc',
      center: move(s.center),
      radius: s.radius,
      start: move(s.start),
      end: move(s.end),
      mid: move(s.mid),
      ccw: s.ccw,
    };
  }
  const pts = s.points.map(move);
  return { kind: 'bspline', points: pts, start: pts[0] ?? move(s.start), end: pts[pts.length - 1] ?? move(s.end) };
}

function translateLoop(loop: Loop2D, dx: number, dy: number): Loop2D {
  return loop.map((s) => translateSegment(s, dx, dy));
}

/** Bounding box of a loop including arc cardinal extremes and spline points. */
function loopExtents(loop: Loop2D): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const extend = (p: Point2D): void => {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  };
  const tau = 2 * Math.PI;
  const norm = (a: number): number => ((a % tau) + tau) % tau;
  for (const s of loop) {
    extend(segStart(s));
    extend(segEnd(s));
    if (s.kind === 'arc') {
      const sw = arcSweep(s);
      const sa = Math.atan2(s.start[1] - s.center[1], s.start[0] - s.center[0]);
      for (let k = 0; k < 4; k += 1) {
        const ang = (k * Math.PI) / 2;
        const onArc = sw >= 0 ? norm(ang - sa) <= sw + 1e-12 : norm(sa - ang) <= -sw + 1e-12;
        if (onArc) extend([s.center[0] + s.radius * Math.cos(ang), s.center[1] + s.radius * Math.sin(ang)]);
      }
    } else if (s.kind === 'bspline') {
      for (const p of s.points) extend(p);
    }
  }
  return { minX, minY, maxX, maxY };
}

/** Build the planar annular-sector loop of a cylindrical base (mid radius `radius`). */
function cylindricalLoop(innerR: number, outerR: number, angleRad: number): Loop2D {
  const c: Point2D = [0, 0];
  const at = (r: number, a: number): Point2D => [r * Math.cos(a), r * Math.sin(a)];
  const mid = angleRad / 2;
  return [
    { kind: 'line', start: at(innerR, 0), end: at(outerR, 0) },
    {
      kind: 'arc',
      center: c,
      radius: outerR,
      start: at(outerR, 0),
      end: at(outerR, angleRad),
      mid: at(outerR, mid),
      ccw: true,
    },
    { kind: 'line', start: at(outerR, angleRad), end: at(innerR, angleRad) },
    {
      kind: 'arc',
      center: c,
      radius: innerR,
      start: at(innerR, angleRad),
      end: at(innerR, 0),
      mid: at(innerR, mid),
      ccw: false,
    },
  ];
}

/**
 * Construct the base solid for a {@link BaseSpec}. Validates the spec and
 * returns `err(validationError(...))` with `INVALID_BASE` (non-flat kinds) or
 * the legacy `INVALID_BASE_LENGTH` / `INVALID_BASE_WIDTH` codes (flat base).
 *
 * @param base - the base specification (flat / profile / cylindrical).
 * @param thickness - the sheet thickness (mm), > 0.
 * @returns `ok` with the solid, resolved extents and normalized base spec, or `err`.
 */
export async function buildBase(base: BaseSpec, thickness: number): Promise<Result<BuiltBase>> {
  const kind = (base as { kind?: string }).kind ?? 'flat';

  if (kind === 'flat') {
    const flat = base as { length: number; width: number };
    if (!Number.isFinite(flat.length) || flat.length <= 0) {
      return err(validationError('INVALID_BASE_LENGTH', `base.length must be positive, got ${flat.length}`));
    }
    if (!Number.isFinite(flat.width) || flat.width <= 0) {
      return err(validationError('INVALID_BASE_WIDTH', `base.width must be positive, got ${flat.width}`));
    }
    const solid = (await box({ width: flat.length, depth: flat.width, height: thickness })) as Solid;
    return ok({
      solid: normalizeSolid(solid),
      baseLength: flat.length,
      width: flat.width,
      baseSpec: { length: flat.length, width: flat.width },
    });
  }

  if (kind === 'profile') {
    const loops = (base as { loops?: Loop2D[] }).loops;
    if (!Array.isArray(loops) || loops.length === 0) {
      return err(validationError('INVALID_BASE', 'profile base requires at least one outer loop'));
    }
    for (let i = 0; i < loops.length; i += 1) {
      const msg = validateClosedLoop(loops[i] as Loop2D);
      if (msg !== null) {
        return err(validationError('INVALID_BASE', `profile base loop ${i}: ${msg}`));
      }
    }
    const outer0 = loops[0] as Loop2D;
    const ext = loopExtents(outer0);
    const baseLen = ext.maxX - ext.minX;
    const width = ext.maxY - ext.minY;
    if (!(baseLen > LOOP_TOL) || !(width > LOOP_TOL)) {
      return err(validationError('INVALID_BASE', `profile base outer loop has degenerate extents (${baseLen} x ${width})`));
    }
    const dx = -ext.minX;
    const dy = -ext.minY;
    const outer = orientLoop(translateLoop(outer0, dx, dy), true);
    const holes = loops.slice(1).map((h) => orientLoop(translateLoop(h, dx, dy), false));
    // A planar face cannot have a zero net area (holes larger than the outline).
    const outerArea = loopSignedArea(outer);
    const holeArea = holes.reduce((acc, h) => acc + Math.abs(loopSignedArea(h)), 0);
    if (outerArea - holeArea <= LOOP_TOL * LOOP_TOL) {
      return err(validationError('INVALID_BASE', 'profile base outer loop area must exceed its holes'));
    }
    let face;
    try {
      const outerWire = makeWireFromEdges(edgesOfLoop(outer));
      face = makeFaceFromWire(outerWire);
      if (holes.length > 0) {
        const { occt } = getSheetMetalKernel();
        const holeWires = holes.map((h) => rawHandle(makeWireFromEdges(edgesOfLoop(h))) as never);
        face = wrapFace(occt.addHolesInFace(rawHandle(face) as never, holeWires));
      }
      const solid = extrudeFace(face, 0, 0, thickness);
      return ok({
        solid: normalizeSolid(solid),
        baseLength: baseLen,
        width,
        baseSpec: { kind: 'profile', loops: [outer, ...holes] },
      });
    } catch (e) {
      const code = (e as { code?: string }).code ?? 'EXTRUDE_FAILED';
      return err(validationError(code, `profile base build failed: ${e instanceof Error ? e.message : String(e)}`));
    }
  }

  if (kind === 'cylindrical') {
    const spec = base as { radius: number; angleDeg: number; width: number };
    const { radius, angleDeg, width } = spec;
    if (!Number.isFinite(radius) || radius <= 0) {
      return err(validationError('INVALID_BASE', `cylindrical base radius must be positive, got ${radius}`));
    }
    if (!Number.isFinite(angleDeg) || angleDeg <= 0 || angleDeg > 360) {
      return err(validationError('INVALID_BASE', `cylindrical base angleDeg must be in (0, 360], got ${angleDeg}`));
    }
    if (!Number.isFinite(width) || width <= 0) {
      return err(validationError('INVALID_BASE', `cylindrical base width must be positive, got ${width}`));
    }
    const innerR = radius - thickness / 2;
    const outerR = radius + thickness / 2;
    if (innerR <= 1e-9) {
      return err(
        validationError('INVALID_BASE', `cylindrical base radius ${radius} must exceed thickness / 2 (${thickness / 2})`)
      );
    }
    const angleRad = (angleDeg * Math.PI) / 180;
    try {
      let face;
      if (angleRad >= 2 * Math.PI - 1e-12) {
        // Full cylinder: a closed annulus profile (outer circle face + circular
        // hole). The radial side lines of the sector coincide at 2π and would
        // make a degenerate wire, so build the annular face explicitly.
        const at = (r: number, a: number): Point2D => [r * Math.cos(a), r * Math.sin(a)];
        const outerLoop: Loop2D = [
          { kind: 'arc', center: [0, 0], radius: outerR, start: at(outerR, 0), end: at(outerR, 0), mid: at(outerR, Math.PI), ccw: true },
        ];
        const innerLoop: Loop2D = [
          { kind: 'arc', center: [0, 0], radius: innerR, start: at(innerR, 0), end: at(innerR, 0), mid: at(innerR, Math.PI), ccw: false },
        ];
        const outerWire = makeWireFromEdges(edgesOfLoop(outerLoop));
        face = makeFaceFromWire(outerWire);
        const { occt } = getSheetMetalKernel();
        const holeWires = [rawHandle(makeWireFromEdges(edgesOfLoop(innerLoop))) as never];
        face = wrapFace(occt.addHolesInFace(rawHandle(face) as never, holeWires));
      } else {
        const loop = cylindricalLoop(innerR, outerR, angleRad);
        const wire = makeWireFromEdges(edgesOfLoop(loop));
        face = makeFaceFromWire(wire);
      }
      const solid = extrudeFace(face, 0, 0, width);
      const baseLen = radius * angleRad;
      return ok({
        solid: normalizeSolid(solid),
        baseLength: baseLen,
        width,
        baseSpec: { kind: 'cylindrical', radius, angleDeg, width },
      });
    } catch (e) {
      return err(validationError('INVALID_BASE', `cylindrical base build failed: ${e instanceof Error ? e.message : String(e)}`));
    }
  }

  return err(validationError('INVALID_BASE', `unknown base kind '${kind}'`));
}

/** Convert a closed 2D loop to edges in the z=0 plane (via the shared sketch helper). */
function edgesOfLoop(loop: Loop2D): import('../types.js').Edge[] {
  const edges: import('../types.js').Edge[] = [];
  for (const s of loop) segmentToEdges(s, edges);
  return edges;
}
