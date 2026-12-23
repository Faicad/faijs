/**
 * P2 acceptance: curved (arc / spline) parent-edge flanges.
 *
 * Covers the acceptance matrix of the OCCT single-kernel implementation plan
 * (§6.2 / §8 P2): convex and concave arc parents (up/down, angle/radius/K
 * variants), analytic developed area, bend line == parent curve, developed length
 * `BA + length`, loop closure, spline parent 16-segment approximation with
 * DEVELOPMENT_APPROXIMATE, facade entries, and the error paths.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import { isErr, isOk, isValid, unwrap } from '@faicad/faijs/api';
import { authorPart, type AuthorSpec } from '../src/authorFns.js';
import { unfold } from '../src/unfoldFns.js';
import { addCurvedFlange } from '../src/author/flange.js';
import { resolveBendAllowance } from '../src/bendTableFns.js';
import { sheetMetal, fromPart, SheetMetalError } from '../src/facade.js';
import type {
  BendRule,
  CurvedFlangeSpec,
  Loop2D,
  Point2D,
  Segment2D,
  SheetMetalPart,
  UnfoldResultV2,
} from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

const pdist = (a: Point2D, b: Point2D): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

function sweepOfArc(a: Extract<Segment2D, { kind: 'arc' }>): number {
  const d = pdist(a.start, a.end);
  if (d <= 1e-9) return a.ccw ? 2 * Math.PI : -2 * Math.PI;
  const a0 = Math.atan2(a.start[1] - a.center[1], a.start[0] - a.center[0]);
  const a1 = Math.atan2(a.end[1] - a.center[1], a.end[0] - a.center[0]);
  let span = a1 - a0;
  while (span <= 0) span += 2 * Math.PI;
  while (span > 2 * Math.PI) span -= 2 * Math.PI;
  return a.ccw ? span : -(2 * Math.PI - span);
}

function loopArea(loop: Loop2D): number {
  let area = 0;
  for (const s of loop) {
    if (s.kind === 'line') {
      area += 0.5 * (s.start[0] * s.end[1] - s.end[0] * s.start[1]);
    } else if (s.kind === 'arc') {
      const r = s.radius;
      const cx = s.center[0];
      const cy = s.center[1];
      const a0 = Math.atan2(s.start[1] - cy, s.start[0] - cx);
      const sw = sweepOfArc(s);
      const a1 = a0 + sw;
      area +=
        0.5 *
        (r * cx * (Math.sin(a1) - Math.sin(a0)) - r * cy * (Math.cos(a1) - Math.cos(a0)) + r * r * sw);
    } else {
      const pts = s.points;
      for (let i = 0; i + 1 < pts.length; i += 1) {
        const a = pts[i] as Point2D;
        const b = pts[i + 1] as Point2D;
        area += 0.5 * (a[0] * b[1] - b[0] * a[1]);
      }
    }
  }
  return area;
}

function expectClosed(loop: Loop2D, tol = 1e-6): void {
  for (let i = 0; i < loop.length; i += 1) {
    const s = loop[i] as Segment2D;
    const next = loop[(i + 1) % loop.length] as Segment2D;
    expect(pdist(s.end, next.start), `loop gap between segment ${i} and ${(i + 1) % loop.length}`).toBeLessThanOrEqual(tol);
  }
}

function baOf(rule: BendRule, angleDeg: number, thickness: number): number {
  const r = resolveBendAllowance(rule, angleDeg, thickness);
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}

/** 40×40 plate whose right side bulges out as a semicircle of radius 20 (convex parent arc). */
const CONVEX_ARC: Extract<Segment2D, { kind: 'arc' }> = {
  kind: 'arc',
  center: [40, 20],
  radius: 20,
  start: [40, 0],
  end: [40, 40],
  mid: [60, 20],
  ccw: true,
};

function convexLoop(): Loop2D {
  return [
    { kind: 'line', start: [0, 0], end: [40, 0] },
    { ...CONVEX_ARC },
    { kind: 'line', start: [40, 40], end: [0, 40] },
    { kind: 'line', start: [0, 40], end: [0, 0] },
  ];
}

const CONVEX_BASE_AREA = 1600 + 0.5 * Math.PI * 20 * 20;

/** 40×40 plate with a semicircular notch (radius 10) bitten into the right side (concave parent arc). */
const CONCAVE_ARC: Extract<Segment2D, { kind: 'arc' }> = {
  kind: 'arc',
  center: [40, 20],
  radius: 10,
  start: [40, 10],
  end: [40, 30],
  mid: [30, 20],
  ccw: false,
};

function concaveLoop(): Loop2D {
  return [
    { kind: 'line', start: [0, 0], end: [40, 0] },
    { kind: 'line', start: [40, 0], end: [40, 10] },
    { ...CONCAVE_ARC },
    { kind: 'line', start: [40, 30], end: [40, 40] },
    { kind: 'line', start: [40, 40], end: [0, 40] },
    { kind: 'line', start: [0, 40], end: [0, 0] },
  ];
}

const CONCAVE_BASE_AREA = 1600 - 0.5 * Math.PI * 10 * 10;

/** Rectangular plate whose top edge is a polyline spline bulge. */
const SPLINE_SEG: Extract<Segment2D, { kind: 'bspline' }> = {
  kind: 'bspline',
  points: [
    [40, 40],
    [30, 46],
    [10, 46],
    [0, 40],
  ],
  start: [40, 40],
  end: [0, 40],
};

function splineLoop(): Loop2D {
  return [
    { kind: 'line', start: [0, 0], end: [40, 0] },
    { kind: 'line', start: [40, 0], end: [40, 40] },
    { ...SPLINE_SEG, points: SPLINE_SEG.points.map((p) => [...p] as Point2D) },
    { kind: 'line', start: [0, 40], end: [0, 0] },
  ];
}

/** Expected developed area of a convex/concave arc flange strip on a circle of radius r. */
function arcStripArea(radius: number, sweepAbs: number, dev: number, concave: boolean): number {
  if (!concave) return 0.5 * sweepAbs * ((radius + dev) ** 2 - radius * radius);
  const rOff = radius - dev;
  return 0.5 * sweepAbs * (radius * radius - rOff * rOff);
}

async function profilePart(loops: Loop2D[], thickness: number): Promise<SheetMetalPart> {
  const res = await authorPart({ thickness, base: { kind: 'profile', loops }, flanges: [] });
  if (!res.ok) throw new Error(`profile author failed: ${JSON.stringify(res.error)}`);
  return res.value;
}

const SPEC: CurvedFlangeSpec = {
  id: 'cf1',
  parent: 'root',
  curve: 'arc',
  angleDeg: 90,
  rule: { innerRadius: 2, kFactor: 0.5 },
  length: 10,
};

const T = 2;

describe('P2 curved flange — arc parents', () => {
  it('develops a convex 90° arc flange with analytic area, bend line and BA', async () => {
    const base = await profilePart([convexLoop()], T);
    const res = await addCurvedFlange(base, SPEC);
    expect(isOk(res), isOk(res) ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    const part = res.value;
    const feature = part.curvedFlanges?.[0];
    expect(feature).toBeDefined();
    if (feature === undefined) return;

    const ba = baOf(SPEC.rule, 90, T);
    const dev = ba + SPEC.length;
    expect(ba).toBeCloseTo((Math.PI / 2) * (2 + 0.5 * T), 12);
    expect(feature.id).toBe('cf1');
    expect(feature.parent).toBe('root');
    expect(feature.segmentIndex).toBe(1);
    expect(feature.curve).toBe('arc');
    expect(feature.angleDeg).toBeCloseTo(90, 12);
    expect(feature.angleRad).toBeCloseTo(Math.PI / 2, 12);
    expect(feature.direction).toBe('up');
    expect(feature.length).toBe(10);
    expect(feature.bendAllowance).toBeCloseTo(ba, 12);
    expect(feature.developedLength).toBeCloseTo(dev, 12);
    expect(feature.segment).toEqual(CONVEX_ARC);
    expect(part.solid).toBeDefined();
    expect(isValid(part.solid!)).toBe(true);

    const flatRes = unfold(part);
    expect(isOk(flatRes), isOk(flatRes) ? '' : JSON.stringify(flatRes.error)).toBe(true);
    if (!flatRes.ok) return;
    const flat = flatRes.value as UnfoldResultV2;
    const expectedArea = CONVEX_BASE_AREA + arcStripArea(20, Math.PI, dev, false);
    const rel = Math.abs(flat.pattern.developedArea - expectedArea) / expectedArea;
    expect(rel, `area=${flat.pattern.developedArea} expected=${expectedArea} rel=${rel}`).toBeLessThanOrEqual(1e-6);
    expect(flat.outlineLoop).toHaveLength(6);
    expectClosed(flat.outlineLoop);
    expect(loopArea(flat.outlineLoop)).toBeCloseTo(expectedArea, 6);
    // The offset arc keeps the parent curvature centre and radius r + dev.
    const offArc = flat.outlineLoop.find((s): s is Extract<Segment2D, { kind: 'arc' }> => s.kind === 'arc');
    expect(offArc).toBeDefined();
    if (offArc !== undefined) {
      expect(offArc.center[0]).toBeCloseTo(40, 6);
      expect(offArc.center[1]).toBeCloseTo(20, 6);
      expect(offArc.radius).toBeCloseTo(20 + dev, 6);
      expect(Math.abs(sweepOfArc(offArc))).toBeCloseTo(Math.PI, 6);
      expect(offArc.ccw).toBe(true);
    }

    expect(flat.bendLineSegs).toHaveLength(1);
    expect(flat.bendLineSegs[0]?.id).toBe('cf1');
    expect(flat.bendLineSegs[0]?.segment).toEqual(CONVEX_ARC);
    expect(flat.pattern.bendLines).toHaveLength(1);
    expect(flat.pattern.bendLines[0]?.id).toBe('cf1');
    expect(flat.pattern.bendLines[0]?.angleDeg).toBeCloseTo(90, 12);
    expect(flat.pattern.bendLines[0]?.angleRad).toBeCloseTo(Math.PI / 2, 12);
    expect(flat.pattern.bendLines[0]?.direction).toBe('up');
    expect(flat.pattern.bendLines[0]?.inward[0]).toBeCloseTo(-1, 9);
    expect(flat.pattern.bendLines[0]?.inward[1]).toBeCloseTo(0, 9);

    expect(flat.report.bends).toHaveLength(1);
    const row = flat.report.bends[0]!;
    expect(row.id).toBe('cf1');
    expect(row.angleDeg).toBeCloseTo(90, 12);
    expect(row.angleRad).toBeCloseTo(Math.PI / 2, 12);
    expect(row.radius).toBe(2);
    expect(row.allowance).toBeCloseTo(ba, 12);
    expect(row.flatLength).toBe(10);
    expect(row.direction).toBe('up');
    expect(flat.diagnostics.bendCount).toBe(1);
  });

  it.each(['up', 'down'] as const)('develops the same flat area for direction %s', async (direction) => {
    const base = await profilePart([convexLoop()], T);
    const res = await addCurvedFlange(base, { ...SPEC, direction });
    expect(isOk(res), isOk(res) ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    const flat = unwrap(unfold(res.value)) as UnfoldResultV2;
    const ba = baOf(SPEC.rule, 90, T);
    const expectedArea = CONVEX_BASE_AREA + arcStripArea(20, Math.PI, ba + SPEC.length, false);
    expect(flat.pattern.developedArea).toBeCloseTo(expectedArea, 6);
    expect(res.value.curvedFlanges?.[0]?.direction).toBe(direction);
    expect(flat.pattern.bendLines[0]?.direction).toBe(direction);
  });

  it.each([
    { angleDeg: 45, innerRadius: 3, kFactor: 0.44, thickness: 1.5, length: 5 },
    { angleDeg: 90, innerRadius: 1, kFactor: 0.33, thickness: 1, length: 8 },
    { angleDeg: 135, innerRadius: 4, kFactor: 0.5, thickness: 2, length: 12 },
  ])(
    'matches the analytic area for angle=$angleDeg r=$innerRadius k=$kFactor T=$thickness',
    async ({ angleDeg, innerRadius, kFactor, thickness, length }) => {
      const rule: BendRule = { innerRadius, kFactor };
      const base = await profilePart([convexLoop()], thickness);
      const res = await addCurvedFlange(base, {
        id: 'cf1',
        parent: 'root',
        curve: 'arc',
        angleDeg,
        rule,
        length,
      });
      expect(isOk(res), isOk(res) ? '' : JSON.stringify(res.error)).toBe(true);
      if (!res.ok) return;
      const ba = baOf(rule, angleDeg, thickness);
      const dev = ba + length;
      // The convex parent arc keeps its full π sweep regardless of the fold angle.
      const expectedArea = CONVEX_BASE_AREA + arcStripArea(20, Math.PI, dev, false);
      const flat = unwrap(unfold(res.value)) as UnfoldResultV2;
      const rel = Math.abs(flat.pattern.developedArea - expectedArea) / expectedArea;
      expect(rel, `area=${flat.pattern.developedArea} expected=${expectedArea}`).toBeLessThanOrEqual(1e-6);
      const row = flat.report.bends[0]!;
      expect(row.allowance).toBeCloseTo(ba, 12);
      expect(row.angleDeg).toBeCloseTo(angleDeg, 12);
      expect(row.angleRad).toBeCloseTo((angleDeg * Math.PI) / 180, 12);
      expect(dev).toBeCloseTo(ba + length, 12);
      expect(res.value.curvedFlanges?.[0]?.developedLength).toBeCloseTo(dev, 12);
    }
  );

  it('accepts angleRad as the canonical angle input', async () => {
    const base = await profilePart([convexLoop()], T);
    const res = await addCurvedFlange(base, {
      id: 'cf1',
      parent: 'root',
      curve: 'arc',
      angleRad: Math.PI / 6,
      rule: SPEC.rule,
      length: SPEC.length,
    });
    expect(isOk(res), isOk(res) ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    const feature = res.value.curvedFlanges?.[0];
    expect(feature?.angleRad).toBeCloseTo(Math.PI / 6, 12);
    expect(feature?.angleDeg).toBeCloseTo(30, 12);
    const ba = baOf(SPEC.rule, 30, T);
    expect(feature?.bendAllowance).toBeCloseTo(ba, 12);
    expect(feature?.developedLength).toBeCloseTo(ba + SPEC.length, 12);
  });

  it('develops a concave arc flange by inward offset with exact area', async () => {
    const rule: BendRule = { innerRadius: 1, kFactor: 0.5 };
    const length = 4;
    const base = await profilePart([concaveLoop()], T);
    const res = await addCurvedFlange(base, {
      id: 'cf1',
      parent: 'root',
      curve: 'arc',
      angleDeg: 90,
      rule,
      length,
    });
    expect(isOk(res), isOk(res) ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    expect(isValid(res.value.solid!)).toBe(true);
    const ba = baOf(rule, 90, T);
    const dev = ba + length;
    expect(res.value.curvedFlanges?.[0]?.segmentIndex).toBe(2);
    expect(res.value.curvedFlanges?.[0]?.developedLength).toBeCloseTo(dev, 12);

    const flat = unwrap(unfold(res.value)) as UnfoldResultV2;
    const expectedArea = CONCAVE_BASE_AREA + arcStripArea(10, Math.PI, dev, true);
    const rel = Math.abs(flat.pattern.developedArea - expectedArea) / expectedArea;
    expect(rel, `area=${flat.pattern.developedArea} expected=${expectedArea}`).toBeLessThanOrEqual(1e-6);
    expectClosed(flat.outlineLoop);
    const offArc = flat.outlineLoop.find((s): s is Extract<Segment2D, { kind: 'arc' }> => s.kind === 'arc');
    expect(offArc).toBeDefined();
    if (offArc !== undefined) {
      expect(offArc.center[0]).toBeCloseTo(40, 6);
      expect(offArc.center[1]).toBeCloseTo(20, 6);
      expect(offArc.radius).toBeCloseTo(10 - dev, 6);
      expect(Math.abs(sweepOfArc(offArc))).toBeCloseTo(Math.PI, 6);
      expect(offArc.ccw).toBe(false);
    }
    expect(flat.bendLineSegs[0]?.segment).toEqual(CONCAVE_ARC);
    // The flange develops into the notch (toward the arc centre); the parent
    // flat material lies on the opposite side.
    expect(flat.pattern.bendLines[0]?.inward[0]).toBeCloseTo(-1, 9);
    expect(flat.pattern.bendLines[0]?.inward[1]).toBeCloseTo(0, 9);
  });

  it('rejects a concave flange whose offset arc would flip (dev >= radius)', async () => {
    const base = await profilePart([concaveLoop()], T);
    // r = 10, dev = (π/2)(2 + 0.5·2) + 8 = 12.712 > 10 → offset radius < 0.
    const res = await addCurvedFlange(base, {
      id: 'cf1',
      parent: 'root',
      curve: 'arc',
      angleDeg: 90,
      rule: { innerRadius: 2, kFactor: 0.5 },
      length: 8,
    });
    // Authoring may succeed or fail depending on sweep self-intersection; the
    // unfold must report DEGENERATE_LAYOUT when the authoring produced a solid.
    if (isOk(res)) {
      const flatRes = unfold(res.value);
      expect(isErr(flatRes)).toBe(true);
      if (isErr(flatRes)) expect(flatRes.error.code).toBe('DEGENERATE_LAYOUT');
    }
  });
});

describe('P2 curved flange — spline parent', () => {
  it('develops a spline parent with a 16-segment offset and DEVELOPMENT_APPROXIMATE', async () => {
    const base = await profilePart([splineLoop()], T);
    const spec: CurvedFlangeSpec = {
      id: 'cf1',
      parent: 'root',
      curve: 'bspline',
      angleDeg: 90,
      rule: { innerRadius: 2, kFactor: 0.5 },
      length: 8,
    };
    const res = await addCurvedFlange(base, spec);
    expect(isOk(res), isOk(res) ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    expect(isValid(res.value.solid!)).toBe(true);
    const feature = res.value.curvedFlanges?.[0];
    expect(feature?.segmentIndex).toBe(2);
    expect(feature?.curve).toBe('bspline');
    const ba = baOf(spec.rule, 90, T);
    expect(feature?.bendAllowance).toBeCloseTo(ba, 12);
    expect(feature?.developedLength).toBeCloseTo(ba + 8, 12);

    const flat = unwrap(unfold(res.value)) as UnfoldResultV2;
    expectClosed(flat.outlineLoop, 1e-5);
    const spline = flat.outlineLoop.find((s): s is Extract<Segment2D, { kind: 'bspline' }> => s.kind === 'bspline');
    expect(spline).toBeDefined();
    if (spline !== undefined) {
      // resampled polyline of 16 segments has 17 points
      expect(spline.points).toHaveLength(17);
    }
    expect(flat.outlineLoop).toHaveLength(6);
    const approx = flat.warnings.filter((w) => w.code === 'DEVELOPMENT_APPROXIMATE');
    expect(approx).toHaveLength(1);
    expect(approx[0]?.featureId).toBe('cf1');
    expect(flat.diagnostics.notes).toContain('UV_POLYLINS');
    expect(flat.bendLineSegs).toHaveLength(1);
    expect(flat.bendLineSegs[0]?.segment.kind).toBe('bspline');
    expect(flat.bendLineSegs[0]?.segment).toEqual(feature?.segment);
    // The developed area exceeds the base (strip added on the outer side).
    expect(flat.pattern.developedArea).toBeGreaterThan(1600);
  });
});

describe('P2 curved flange — facade and error paths', () => {
  it('is reachable through sheetMetal().profileBase().curvedFlange() and fromPart()', async () => {
    const handle = await sheetMetal({ length: 1, width: 1 }, T).profileBase([convexLoop()]).curvedFlange({ ...SPEC });
    const _part = handle.get();
    const flat = handle.unfold() as UnfoldResultV2;
    const ba = baOf(SPEC.rule, 90, T);
    const expectedArea = CONVEX_BASE_AREA + arcStripArea(20, Math.PI, ba + SPEC.length, false);
    expect(flat.pattern.developedArea).toBeCloseTo(expectedArea, 6);
    expect(flat.pattern.bendLines).toHaveLength(1);

    const base = await profilePart([convexLoop()], T);
    const viaFromPart = fromPart(base).curvedFlange({ ...SPEC, direction: 'down' });
    const res = await viaFromPart;
    expect(res.get().curvedFlanges?.[0]?.direction).toBe('down');
    expect(res.unfold().pattern.developedArea).toBeCloseTo(expectedArea, 6);
  });

  it('throws a SheetMetalError with the validation code from the fluent handle', async () => {
    const base = await profilePart([convexLoop()], T);
    await expect(fromPart(base).curvedFlange({ ...SPEC, parent: 'ghost' })).rejects.toBeInstanceOf(SheetMetalError);
    await expect(fromPart(base).curvedFlange({ ...SPEC, parent: 'ghost' })).rejects.toMatchObject({ code: 'UNKNOWN_REGION' });
  });

  it('rejects unknown parent regions, flat parents and non-curved edges', async () => {
    const base = await profilePart([convexLoop()], T);

    const unknown = await addCurvedFlange(base, { ...SPEC, parent: 'ghost' });
    expect(isErr(unknown)).toBe(true);
    if (isErr(unknown)) expect(unknown.error.code).toBe('UNKNOWN_REGION');

    // Parent is an authored flat flange (no curved boundary).
    const flatSpec: AuthorSpec = {
      thickness: T,
      base: { length: 40, width: 30 },
      flanges: [{ id: 'f', length: 10, angleDeg: 90, side: 'ymax', rule: SPEC.rule }],
    };
    const flatPart = unwrap(await authorPart(flatSpec));
    const onFlange = await addCurvedFlange(flatPart, { ...SPEC, parent: 'f' });
    expect(isErr(onFlange)).toBe(true);
    if (isErr(onFlange)) expect(onFlange.error.code).toBe('INVALID_CURVED_EDGE');

    // Parent is a non-profile (flat) base.
    const flatBase = unwrap(await authorPart({ thickness: T, base: { length: 40, width: 30 }, flanges: [] }));
    const onFlatBase = await addCurvedFlange(flatBase, { ...SPEC, parent: 'root' });
    expect(isErr(onFlatBase)).toBe(true);
    if (isErr(onFlatBase)) expect(onFlatBase.error.code).toBe('INVALID_CURVED_EDGE');

    // Profile base whose outer loop has no arc segment.
    const rectBase = await profilePart(
      [
        [
          { kind: 'line', start: [0, 0], end: [40, 0] },
          { kind: 'line', start: [40, 0], end: [40, 30] },
          { kind: 'line', start: [40, 30], end: [0, 30] },
          { kind: 'line', start: [0, 30], end: [0, 0] },
        ],
      ],
      T
    );
    const noArc = await addCurvedFlange(rectBase, { ...SPEC, parent: 'root', curve: 'arc' });
    expect(isErr(noArc)).toBe(true);
    if (isErr(noArc)) expect(noArc.error.code).toBe('INVALID_CURVED_EDGE');

    const noSpline = await addCurvedFlange(base, { ...SPEC, parent: 'root', curve: 'bspline' });
    expect(isErr(noSpline)).toBe(true);
    if (isErr(noSpline)) expect(noSpline.error.code).toBe('INVALID_CURVED_EDGE');
  });

  it('rejects invalid angles, lengths, radii, ids, duplicates and missing solids', async () => {
    const base = await profilePart([convexLoop()], T);
    const cases: { name: string; spec: Partial<CurvedFlangeSpec> | Record<string, unknown>; code: string }[] = [
      { name: 'angleDeg 0', spec: { angleDeg: 0 }, code: 'INVALID_BEND_ANGLE' },
      { name: 'angleDeg 200', spec: { angleDeg: 200 }, code: 'INVALID_BEND_ANGLE' },
      { name: 'angleRad 0', spec: { angleDeg: undefined, angleRad: 0 }, code: 'INVALID_BEND_ANGLE' },
      { name: 'angleRad > π', spec: { angleDeg: undefined, angleRad: Math.PI + 0.1 }, code: 'INVALID_BEND_ANGLE' },
      { name: 'both angle fields', spec: { angleDeg: 90, angleRad: Math.PI / 2 }, code: 'INVALID_BEND_ANGLE' },
      { name: 'missing angle', spec: { angleDeg: undefined }, code: 'INVALID_BEND_ANGLE' },
      { name: 'length 0', spec: { length: 0 }, code: 'INVALID_FLANGE_LENGTH' },
      { name: 'negative length', spec: { length: -1 }, code: 'INVALID_FLANGE_LENGTH' },
      { name: 'negative innerRadius', spec: { rule: { innerRadius: -1, kFactor: 0.5 } }, code: 'INVALID_RADIUS' },
      { name: 'id root', spec: { id: 'root' }, code: 'INVALID_FLANGE_ID' },
      { name: 'id with ::', spec: { id: 'a::b' }, code: 'INVALID_FLANGE_ID' },
      { name: 'empty id', spec: { id: '' }, code: 'INVALID_FLANGE_ID' },
    ];
    for (const c of cases) {
      const r = await addCurvedFlange(base, { ...SPEC, ...c.spec } as CurvedFlangeSpec);
      expect(isErr(r), `${c.name}: expected error`).toBe(true);
      if (isErr(r)) expect(r.error.code, `${c.name}: code`).toBe(c.code);
    }

    const noSolid: SheetMetalPart = { ...base, solid: undefined };
    const rNoSolid = await addCurvedFlange(noSolid, SPEC);
    expect(isErr(rNoSolid)).toBe(true);
    if (isErr(rNoSolid)) expect(rNoSolid.error.code).toBe('NO_SOLID');

    // Duplicate id and duplicate use of the same parent segment.
    const once = await addCurvedFlange(base, SPEC);
    expect(isOk(once), isOk(once) ? '' : JSON.stringify(once.error)).toBe(true);
    if (!once.ok) return;
    const dupId = await addCurvedFlange(once.value, SPEC);
    expect(isErr(dupId)).toBe(true);
    if (isErr(dupId)) expect(dupId.error.code).toBe('DUPLICATE_FLANGE');
    const dupSeg = await addCurvedFlange(once.value, { ...SPEC, id: 'cf2' });
    expect(isErr(dupSeg)).toBe(true);
    if (isErr(dupSeg)) expect(dupSeg.error.code).toBe('DUPLICATE_FLANGE');
  });
});