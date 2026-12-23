/**
 * unfold/curvedUnfold — develop a profile-base part carrying curved flanges.
 *
 * The base outline keeps its exact 2D sketch geometry (lines, arcs, spline
 * polylines; holes preserved). Each curved flange replaces its parent boundary
 * segment by the developed strip:
 *
 * - arc parent: the exact equidistant curve. The offset radius is
 *   `r + sigma * dev` (sigma = +1 for a CCW convex arc, -1 for a concave arc),
 *   swept over the same angular span (`dev = bendAllowance + length`), joined to
 *   the base boundary by two radial lines of length `dev`.
 * - spline parent: the polyline is resampled into 16 segments, each vertex
 *   offset along the outward normal by `dev`, and the run is tagged
 *   `DEVELOPMENT_APPROXIMATE`.
 *
 * The bend line is the original parent curve. Area, loop bounds and outline
 * wires are computed analytically from the sketch segments.
 *
 * Independent implementation for faijs.
 */

import type {
  BendLine2D,
  BendReport,
  Edge,
  FlatPattern,
  Loop2D,
  Point2D,
  ProfileBaseSpec,
  Segment2D,
  SheetMetalPart,
  SheetMetalWarning,
  UnfoldResultV2,
} from '../types.js';
import { type Result, err, ok, validationError } from '@faicad/faijs/api';
import { arcSweep, chainToWire, loopBounds, loopSignedArea } from './sketch.js';
import { buildOutlineWires } from './outline.js';
import { facesOf } from '../kernel/topology.js';

const pdist = (a: Point2D, b: Point2D): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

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
  return { kind: 'bspline', points: pts, start: pts[0] ?? ([...s.start] as Point2D), end: pts[pts.length - 1] ?? ([...s.end] as Point2D) };
}

/** Resample a polyline into `segments` equal arc-length spans (returns `segments + 1` points). */
function resamplePolyline(points: Point2D[], segments: number): Point2D[] {
  const cum: number[] = [0];
  for (let i = 1; i < points.length; i += 1) {
    cum.push((cum[i - 1] as number) + pdist(points[i - 1] as Point2D, points[i] as Point2D));
  }
  const total = cum[cum.length - 1] as number;
  if (!(total > 1e-12)) return [points[0] as Point2D, points[points.length - 1] as Point2D];
  const out: Point2D[] = [];
  let j = 0;
  for (let k = 0; k <= segments; k += 1) {
    const target = (total * k) / segments;
    while (j < points.length - 2 && (cum[j + 1] as number) < target) j += 1;
    const a = points[j] as Point2D;
    const b = points[j + 1] as Point2D;
    const t0 = cum[j] as number;
    const t1 = cum[j + 1] as number;
    const u = t1 - t0 > 1e-15 ? (target - t0) / (t1 - t0) : 0;
    out.push([a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]);
  }
  return out;
}

/** Outward unit normal (right-hand of traversal) of each vertex of a polyline. */
function polylineOutwardNormals(points: Point2D[]): Point2D[] {
  const n = points.length;
  return points.map((_, i) => {
    const prev = points[Math.max(0, i - 1)] as Point2D;
    const next = points[Math.min(n - 1, i + 1)] as Point2D;
    const tx = next[0] - prev[0];
    const ty = next[1] - prev[1];
    const l = Math.hypot(tx, ty);
    if (l < 1e-15) return [0, 0] as Point2D;
    return [ty / l, -tx / l] as Point2D;
  });
}

/**
 * Develop a profile-base part that carries curved flanges (see
 * {@link ../author/flange.ts addCurvedFlange}). Returns the flat pattern with
 * analytic base outline, offset curved-flange strips, curved bend lines, and
 * diagnostic notes.
 *
 * @param part - an authored part with `baseSpec.kind === 'profile'`.
 * @returns `ok` with the V2 unfold result, or `err` (`DEGENERATE_LAYOUT`,
 *   `WIRE_BUILD_FAILED`, or `NO_ROOT_FACE` when the base is not a profile).
 */
export function unfoldCurvedPart(part: SheetMetalPart): Result<UnfoldResultV2> {
  const tStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const base = part.baseSpec;
  if (base === undefined || (base as { kind?: string }).kind !== 'profile') {
    return err(validationError('NO_ROOT_FACE', 'curved unfold requires a profile base with an outer loop'));
  }
  const profileBase = base as ProfileBaseSpec;
  if (profileBase.loops.length === 0) {
    return err(validationError('NO_ROOT_FACE', 'curved unfold requires a profile base with an outer loop'));
  }
  const outer0 = profileBase.loops[0] as Loop2D;
  const holes0 = profileBase.loops.slice(1);
  const curved = part.curvedFlanges ?? [];
  const tol = 1e-6;
  const warnings: SheetMetalWarning[] = [];
  const notes: string[] = [];
  const outer: Loop2D = [];
  const bendLines: FlatPattern['bendLines'] = [];
  const bendLineSegs: BendLine2D[] = [];
  const reportRows: BendReport['bends'] = [];
  let approx = false;

  for (let i = 0; i < outer0.length; i += 1) {
    const seg = outer0[i] as Segment2D;
    const cf = curved.find((f) => f.segmentIndex === i);
    if (cf === undefined) {
      outer.push(cloneSegment(seg));
      continue;
    }
    const dev = cf.developedLength;
    if (!(dev > 0)) {
      return err(validationError('DEGENERATE_LAYOUT', `curved flange '${cf.id}' has non-positive developed length ${dev}`));
    }
    let inward: Point2D;
    if (seg.kind === 'arc') {
      const sw = arcSweep(seg);
      if (Math.abs(sw) < 1e-12) {
        return err(validationError('DEGENERATE_LAYOUT', `curved flange '${cf.id}': degenerate arc edge`));
      }
      const sigma = sw > 0 ? 1 : -1;
      const c = seg.center;
      const sa = Math.atan2(seg.start[1] - c[1], seg.start[0] - c[0]);
      const ea = sa + sw;
      const midA = sa + sw / 2;
      const rOff = seg.radius + sigma * dev;
      if (!(rOff > tol)) {
        return err(
          validationError('DEGENERATE_LAYOUT', `curved flange '${cf.id}': offset arc radius ${rOff} is not positive (dev=${dev}, r=${seg.radius})`)
        );
      }
      const at = (r: number, a: number): Point2D => [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)];
      const outStart: Point2D = at(rOff, sa);
      const outEnd: Point2D = at(rOff, ea);
      outer.push({ kind: 'line', start: [...seg.start] as Point2D, end: outStart });
      outer.push({
        kind: 'arc',
        center: [...c] as Point2D,
        radius: rOff,
        start: outStart,
        end: outEnd,
        mid: at(rOff, midA),
        ccw: sw > 0,
      });
      outer.push({ kind: 'line', start: outEnd, end: [...seg.end] as Point2D });
      const outward: Point2D = [sigma * Math.cos(midA), sigma * Math.sin(midA)];
      inward = [-outward[0], -outward[1]];
    } else if (seg.kind === 'bspline') {
      approx = true;
      const samples = resamplePolyline(seg.points, 16);
      const normals = polylineOutwardNormals(samples);
      const offPts: Point2D[] = samples.map((p, k) => {
        const n = normals[k] as Point2D;
        return [p[0] + n[0] * dev, p[1] + n[1] * dev];
      });
      const p0 = samples[0] as Point2D;
      const p1 = samples[samples.length - 1] as Point2D;
      outer.push({ kind: 'line', start: p0, end: offPts[0] as Point2D });
      outer.push({
        kind: 'bspline',
        points: offPts,
        start: offPts[0] as Point2D,
        end: offPts[offPts.length - 1] as Point2D,
      });
      outer.push({ kind: 'line', start: offPts[offPts.length - 1] as Point2D, end: p1 });
      const midN = normals[Math.floor(normals.length / 2)] as Point2D;
      inward = [-midN[0], -midN[1]];
    } else {
      outer.push(cloneSegment(seg));
      continue;
    }
    const bendSeg = cloneSegment(seg);
    bendLineSegs.push({ id: cf.id, segment: bendSeg });
    bendLines.push({
      id: cf.id,
      line: chainToWire([cloneSegment(seg)]) as Edge,
      angleDeg: cf.angleDeg,
      angleRad: cf.angleRad,
      direction: cf.direction,
      inward,
    });
    reportRows.push({
      id: cf.id,
      angleDeg: cf.angleDeg,
      angleRad: cf.angleRad,
      radius: cf.rule.innerRadius,
      innerRadius: cf.rule.innerRadius,
      allowance: cf.bendAllowance,
      BA: cf.bendAllowance,
      flatLength: cf.length,
      developedLength: cf.bendAllowance + cf.length,
      direction: cf.direction,
    });
  }

  if (approx) {
    warnings.push({
      code: 'DEVELOPMENT_APPROXIMATE',
      message: 'a spline curved flange edge was discretized into 16 segments in the developed outline',
      featureId: curved.find((f) => f.curve === 'bspline')?.id,
    });
    notes.push('UV_POLYLINS');
  }

  const holes: Loop2D[] = holes0.map((h) => h.map(cloneSegment));
  const allLoops = [outer, ...holes];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const loop of allLoops) {
    const b = loopBounds(loop);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return err(validationError('DEGENERATE_LAYOUT', 'curved unfold layout has no finite extents'));
  }
  const width = maxX - minX;
  const height = maxY - minY;
  if (width <= tol || height <= tol) {
    return err(validationError('DEGENERATE_LAYOUT', `curved unfold layout is degenerate (${width}x${height})`));
  }
  const areaOuter = loopSignedArea(outer);
  const areaHoles = holes.reduce((acc: number, h: Loop2D) => acc + loopSignedArea(h), 0);
  const developedArea = areaOuter + areaHoles;
  if (!(Math.abs(developedArea) > tol * tol)) {
    return err(validationError('DEGENERATE_LAYOUT', 'curved unfold layout has zero area'));
  }

  let wiresResult: Result<{ outline: Edge; holes: Edge[] }>;
  try {
    wiresResult = buildOutlineWires({ outer, holes });
  } catch (e) {
    return err(validationError('WIRE_BUILD_FAILED', e instanceof Error ? e.message : String(e)));
  }
  if (!wiresResult.ok) return wiresResult as unknown as Result<UnfoldResultV2>;

  const loops: Loop2D[] = [outer, ...holes];
  const pattern: FlatPattern = {
    outline: wiresResult.value.outline,
    bendLines,
    holes: wiresResult.value.holes,
    formCuts: [],
    formMarkers: [],
    formHinges: [],
    loftedDevelopments: [],
    developedArea,
    loops,
    holeLoops: holes,
    bendLineSegs,
  };
  const report: BendReport = { bends: reportRows, totalFlatSize: [width, height] };
  const tEnd = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return ok({
    pattern,
    report,
    warnings,
    diagnostics: {
      faceCount: part.solid !== undefined ? facesOf(part.solid).length : 0,
      thickness: { value: part.thickness, method: 'planes' },
      bendCount: reportRows.length,
      timings: { totalMs: tEnd - tStart },
      notes,
    },
    loops,
    outlineLoop: outer,
    holeLoops: holes,
    bendLineSegs,
  });
}
