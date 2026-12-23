/**
 * P1 acceptance: V2 analytic unfold engine (planes + cylinders).
 *
 * Covers the acceptance matrix of the OCCT single-kernel plan
 * (docs/plans/2026-12-23-sheetmetal-occt-single-kernel-plan §5.5 / §8 P1):
 * area, edge length, bend allowance, bend-line placement, round-trip, loops,
 * diagnostics, root-face selection and failure modes.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import {
  box,
  sphere,
  cut,
  fillet,
  isValid,
  measureVolume,
} from '@faicad/faijs/api';
import { resolveBendAllowance } from '../src/bendTableFns.js';
import { authorPart, type AuthorSpec } from '../src/authorFns.js';
import { unfold } from '../src/unfoldFns.js';
import { addCutouts } from '../src/cutoutFns.js';
import { unfoldForeignSolid } from '../src/foreignUnfoldFns.js';
import { unfoldSolidV2 } from '../src/unfold/unfoldSolid.js';
import { patternToFlatInput, fold } from '../src/foldFns.js';
import { buildFaceGraph } from '../src/analyze/faceGraph.js';
import { detectFlatPanels } from '../src/analyze/flatPanels.js';
import { cylinder, rotate, translate } from '../src/geometryOps.js';
import type {
  BendRule,
  Loop2D,
  Point2D,
  Segment2D,
  SheetMetalWarning,
  Solid,
  UnfoldOptions,
  UnfoldResultV2,
} from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

const T = 1;
const R = 2;
const K = 0.5;
const rule: BendRule = { innerRadius: R, kFactor: K };

/** π/180·|θ|·(R + K·T) — the independent reference bend allowance. */
function devLength(angleDeg: number, innerRadius: number, kFactor: number, thickness: number): number {
  return (Math.PI / 180) * angleDeg * (innerRadius + kFactor * thickness);
}

function baOf(r: BendRule, angleDeg: number, thickness: number): number {
  const res = resolveBendAllowance(r, angleDeg, thickness);
  if (!res.ok) throw new Error(res.error.message);
  return res.value;
}

function sweepOfArc(a: Extract<Segment2D, { kind: 'arc' }>): number {
  const d = Math.hypot(a.start[0] - a.end[0], a.start[1] - a.end[1]);
  if (d <= 1e-9) return a.ccw ? 2 * Math.PI : -2 * Math.PI;
  const a0 = Math.atan2(a.start[1] - a.center[1], a.start[0] - a.center[0]);
  const a1 = Math.atan2(a.end[1] - a.center[1], a.end[0] - a.center[0]);
  let span = a1 - a0;
  while (span <= 0) span += 2 * Math.PI;
  while (span > 2 * Math.PI) span -= 2 * Math.PI;
  return a.ccw ? span : -(2 * Math.PI - span);
}

function segLength(s: Segment2D): number {
  if (s.kind === 'line') return Math.hypot(s.end[0] - s.start[0], s.end[1] - s.start[1]);
  if (s.kind === 'arc') return s.radius * Math.abs(sweepOfArc(s));
  let total = 0;
  for (let i = 0; i + 1 < s.points.length; i += 1) {
    const a = s.points[i] as Point2D;
    const b = s.points[i + 1] as Point2D;
    total += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return total;
}

function loopLength(loop: Loop2D): number {
  let total = 0;
  for (const s of loop) total += segLength(s);
  return total;
}

/** Exact signed area of a loop (CCW positive; arcs contribute their circular segment). */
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

function loopsNetArea(loops: Loop2D[]): number {
  let total = 0;
  for (const l of loops) total += loopArea(l);
  return total;
}

function loopBounds(loop: Loop2D): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const push = (p: Point2D): void => {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  };
  for (const s of loop) {
    if (s.kind === 'line') {
      push(s.start);
      push(s.end);
    } else if (s.kind === 'bspline') {
      for (const p of s.points) push(p);
    } else {
      for (let i = 0; i <= 64; i += 1) {
        const sw = sweepOfArc(s);
        const a0 = Math.atan2(s.start[1] - s.center[1], s.start[0] - s.center[0]);
        const a = a0 + (sw * i) / 64;
        push([s.center[0] + s.radius * Math.cos(a), s.center[1] + s.radius * Math.sin(a)]);
      }
    }
  }
  return { minX, minY, maxX, maxY };
}

/** Every bend line must sit BA away from the outer boundary on its child side. */
function assertBendLinesSpacedByBA(res: UnfoldResultV2): void {
  const outerEdges: { a: Point2D; b: Point2D }[] = [];
  for (const s of res.outlineLoop) {
    if (s.kind === 'line') outerEdges.push({ a: s.start, b: s.end });
  }
  for (const bl of res.bendLineSegs) {
    expect(bl.segment.kind).toBe('line');
    if (bl.segment.kind !== 'line') continue;
    const a = bl.segment.start;
    const b = bl.segment.end;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    expect(len).toBeGreaterThan(0);
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    // Signed perpendicular offsets of the parallel outer edges.
    const offsets: number[] = [];
    for (const e of outerEdges) {
      const ex = e.b[0] - e.a[0];
      const ey = e.b[1] - e.a[1];
      const elen = Math.hypot(ex, ey);
      if (elen < 1e-9) continue;
      if (Math.abs((ex * nx + ey * ny) / elen) < 1 - 1e-6) continue;
      offsets.push((e.a[0] - a[0]) * nx + (e.a[1] - a[1]) * ny);
    }
    const row = res.report.bends.find((r) => r.id === bl.id);
    expect(row, `report row for ${bl.id}`).toBeDefined();
    if (row === undefined) continue;
    // On the child (strip) side a parallel outer edge sits BA + flatLength away.
    const expected = row.flatLength + row.allowance;
    expect(offsets.some((o) => Math.abs(Math.abs(o) - expected) < 1e-6)).toBe(true);
  }
}

async function authorOrThrow(spec: AuthorSpec) {
  const part = await authorPart(spec);
  if (!part.ok) throw new Error(part.error.message);
  return part.value;
}

describe('unfoldSolidV2 — author-path shapes', () => {
  it('L bracket: loops, area, BA, bend lines, diagnostics, round-trip', async () => {
    const part = await authorOrThrow({
      thickness: T,
      base: { length: 40, width: 40 },
      flanges: [
        { id: 'fx', length: 18, angleDeg: 90, rule, side: 'xmax' },
        { id: 'fy', length: 18, angleDeg: 90, rule, side: 'ymax' },
      ],
    });
    const res = unfold(part);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const v2 = res.value as UnfoldResultV2;

    // V2 author path (not the legacy feature-tree fallback).
    expect(v2.diagnostics).toBeDefined();
    expect(v2.diagnostics.notes).not.toContain('LEGACY_FEATURE_TREE');
    expect(typeof v2.diagnostics.rootFace).toBe('number');
    expect(v2.diagnostics.faceCount).toBeGreaterThanOrEqual(6);
    expect(v2.diagnostics.thickness?.value).toBeCloseTo(T, 9);
    expect(v2.diagnostics.thickness?.method).toBe('cylinders');
    expect(v2.diagnostics.bendCount).toBe(2);
    expect(v2.diagnostics.timings.totalMs).toBeGreaterThan(0);
    expect(Number.isFinite(v2.diagnostics.timings.analyzeMs)).toBe(true);
    expect(v2.warnings).toEqual([]);

    const dev = devLength(90, R, K, T);
    const flat = 18;
    const side = 40 + dev + flat;

    // Loops: one outline, no holes.
    expect(v2.loops).toHaveLength(1);
    expect(v2.holeLoops).toEqual([]);
    expect(v2.outlineLoop.every((s) => s.kind === 'line')).toBe(true);
    expect(v2.outlineLoop).toHaveLength(6);
    expect(loopLength(v2.outlineLoop)).toBeCloseTo(4 * side, 6);
    const bounds = loopBounds(v2.outlineLoop);
    expect(bounds.maxX - bounds.minX).toBeCloseTo(side, 6);
    expect(bounds.maxY - bounds.minY).toBeCloseTo(side, 6);

    // Area: 3D developable area == flat loop area == pattern.developedArea.
    const expectedArea = 40 * 40 + 2 * (dev + flat) * 40;
    expect(Math.abs(v2.pattern.developedArea - expectedArea) / expectedArea).toBeLessThan(1e-6);
    expect(Math.abs(loopsNetArea(v2.loops) - expectedArea) / expectedArea).toBeLessThan(1e-6);
    expect(v2.report.totalFlatSize[0]).toBeCloseTo(side, 6);
    expect(v2.report.totalFlatSize[1]).toBeCloseTo(side, 6);

    // Bend lines: ids, spans, allowance, flat length, placement.
    expect(v2.bendLineSegs).toHaveLength(2);
    expect(v2.pattern.bendLines).toHaveLength(2);
    expect(v2.pattern.bendLines.map((b) => b.id).sort()).toEqual(['fx', 'fy']);
    expect(v2.report.bends.map((b) => b.id).sort()).toEqual(['fx', 'fy']);
    for (const row of v2.report.bends) {
      expect(row.angleDeg).toBeCloseTo(90, 9);
      expect(row.radius).toBeCloseTo(R, 9);
      expect(row.direction).toBe('up');
      expect(row.flatLength).toBeCloseTo(flat, 6);
      expect(Math.abs(row.allowance - baOf(rule, 90, T))).toBeLessThan(1e-6);
      expect(row.allowance).toBeCloseTo(dev, 9);
    }
    const byId = new Map(v2.bendLineSegs.map((b) => [b.id, b.segment]));
    const fy = byId.get('fy');
    const fx = byId.get('fx');
    expect(fy?.kind).toBe('line');
    expect(fx?.kind).toBe('line');
    if (fy?.kind === 'line' && fx?.kind === 'line') {
      expect(segLength(fy)).toBeCloseTo(40, 6);
      expect(segLength(fx)).toBeCloseTo(40, 6);
      // fy lies on the ymax base edge (y = 40), fx on the xmax base edge (x = 40).
      expect(fy.start[1]).toBeCloseTo(40, 6);
      expect(fy.end[1]).toBeCloseTo(40, 6);
      expect(fx.start[0]).toBeCloseTo(40, 6);
      expect(fx.end[0]).toBeCloseTo(40, 6);
    }
    assertBendLinesSpacedByBA(v2);

    // Round-trip: unfold -> patternToFlatInput -> fold reproduces the solid volume.
    const input = patternToFlatInput(v2.pattern, { thickness: T, ruleFor: () => rule });
    expect(input.ok).toBe(true);
    if (!input.ok) return;
    expect(input.value.baseLength).toBeCloseTo(40, 6);
    expect(input.value.width).toBeCloseTo(40, 6);
    expect(input.value.regions).toHaveLength(2);
    const folded = await fold(input.value);
    expect(folded.ok).toBe(true);
    if (!folded.ok) return;
    const vol0 = measureVolume(part.solid as Solid);
    const vol1 = measureVolume(folded.value.solid as Solid);
    expect(Math.abs(vol1 - vol0) / vol0).toBeLessThan(1e-5);
  });

  it('U channel (two opposite flanges): developed rectangle + bend lines', async () => {
    const part = await authorOrThrow({
      thickness: T,
      base: { length: 60, width: 30 },
      flanges: [
        { id: 'left', length: 18, angleDeg: 90, rule, side: 'xmin' },
        { id: 'right', length: 18, angleDeg: 90, rule, side: 'xmax' },
      ],
    });
    const res = unfold(part);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const v2 = res.value as UnfoldResultV2;
    expect(v2.diagnostics.notes).not.toContain('LEGACY_FEATURE_TREE');
    expect(v2.warnings).toEqual([]);

    const dev = devLength(90, R, K, T);
    const expectedArea = 60 * 30 + 2 * (dev + 18) * 30;
    expect(Math.abs(v2.pattern.developedArea - expectedArea) / expectedArea).toBeLessThan(1e-6);
    expect(Math.abs(loopsNetArea(v2.loops) - expectedArea) / expectedArea).toBeLessThan(1e-6);
    expect(v2.report.totalFlatSize[0]).toBeCloseTo(60 + 2 * (dev + 18), 6);
    expect(v2.report.totalFlatSize[1]).toBeCloseTo(30, 6);
    expect(v2.outlineLoop).toHaveLength(4);
    expect(v2.bendLineSegs).toHaveLength(2);
    const segs = v2.bendLineSegs.map((b) => b.segment);
    // Bend lines sit on the base's xmin/xmax edges: x = 0 and x = 60.
    const xs = segs.map((s) => (s.kind === 'line' ? s.start[0] : NaN)).sort((a, b) => a - b);
    expect(xs[0]).toBeCloseTo(0, 6);
    expect(xs[1]).toBeCloseTo(60, 6);
    for (const s of segs) {
      expect(s.kind).toBe('line');
      if (s.kind === 'line') expect(segLength(s)).toBeCloseTo(30, 6);
    }
    // The xmin flange develops into negative X (base anchored at the origin).
    const bounds = loopBounds(v2.outlineLoop);
    expect(bounds.minX).toBeCloseTo(-(dev + 18), 6);
    expect(bounds.maxX).toBeCloseTo(60 + dev + 18, 6);
    expect(bounds.minY).toBeCloseTo(0, 6);
    expect(bounds.maxY).toBeCloseTo(30, 6);
    assertBendLinesSpacedByBA(v2);
  });

  it('chained multi-bend (base -> wall -> return): spanning-tree layout', async () => {
    const part = await authorOrThrow({
      thickness: T,
      base: { length: 40, width: 30 },
      flanges: [
        { id: 'wall', length: 20, angleDeg: 90, rule, side: 'xmax' },
        { id: 'ret', length: 10, angleDeg: 90, rule, side: 'ymax', parent: 'wall' },
      ],
    });
    const res = unfold(part);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const v2 = res.value as UnfoldResultV2;
    expect(v2.diagnostics.notes).not.toContain('LEGACY_FEATURE_TREE');
    expect(v2.diagnostics.bendCount).toBe(2);
    expect(v2.bendLineSegs.map((b) => b.id).sort()).toEqual(['ret', 'wall']);

    const dev = devLength(90, R, K, T);
    const expectedArea = 40 * 30 + (dev + 20) * 30 + (dev + 10) * 30;
    expect(Math.abs(v2.pattern.developedArea - expectedArea) / expectedArea).toBeLessThan(1e-6);
    expect(Math.abs(loopsNetArea(v2.loops) - expectedArea) / expectedArea).toBeLessThan(1e-6);
    // The chain unfolds into a straight strip (base 40 -> wall 20 -> return 10).
    expect(v2.outlineLoop).toHaveLength(4);
    const bounds = loopBounds(v2.outlineLoop);
    expect(bounds.maxX).toBeCloseTo(40 + dev + 20 + dev + 10, 6);
    expect(bounds.maxY).toBeCloseTo(30, 6);
    expect(bounds.minX).toBeCloseTo(0, 6);
    expect(bounds.minY).toBeCloseTo(0, 6);
    // Both bend lines are vertical: base/wall at x = 40, wall/return at x = 40 + dev + 20.
    const chainXs = v2.bendLineSegs
      .map((b) => (b.segment.kind === 'line' ? b.segment.start[0] : NaN))
      .sort((a, b) => a - b);
    expect(chainXs[0]).toBeCloseTo(40, 6);
    expect(chainXs[1]).toBeCloseTo(40 + dev + 20, 6);
    for (const bl of v2.bendLineSegs) {
      if (bl.segment.kind === 'line') expect(segLength(bl.segment)).toBeCloseTo(30, 6);
    }

    // Round-trip through the 2D pattern recovers the chain (child parent = wall).
    const input = patternToFlatInput(v2.pattern, { thickness: T, ruleFor: () => rule });
    expect(input.ok).toBe(true);
    if (!input.ok) return;
    expect(input.value.regions).toHaveLength(2);
    const ret = input.value.regions.find((r) => r.parent !== undefined);
    expect(ret).toBeDefined();
    if (ret === undefined) return;
    expect(ret.length).toBeCloseTo(10, 6);
    const folded = await fold(input.value);
    expect(folded.ok).toBe(true);
    if (!folded.ok) return;
    const vol0 = measureVolume(part.solid as Solid);
    const vol1 = measureVolume(folded.value.solid as Solid);
    expect(Math.abs(vol1 - vol0) / vol0).toBeLessThan(1e-5);
  });

  it('4-sided tray: 12-segment outline, 4 bend lines, round-trip volume', async () => {
    const part = await authorOrThrow({
      thickness: T,
      base: { length: 40, width: 30 },
      flanges: [
        { id: 'xn', length: 12, angleDeg: 90, rule, side: 'xmin' },
        { id: 'xp', length: 12, angleDeg: 90, rule, side: 'xmax' },
        { id: 'yn', length: 12, angleDeg: 90, rule, side: 'ymin' },
        { id: 'yp', length: 12, angleDeg: 90, rule, side: 'ymax' },
      ],
    });
    const res = unfold(part);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const v2 = res.value as UnfoldResultV2;
    expect(v2.warnings).toEqual([]);
    expect(v2.outlineLoop).toHaveLength(12);
    expect(v2.bendLineSegs).toHaveLength(4);
    expect(v2.bendLineSegs.map((b) => b.id).sort()).toEqual(['xn', 'xp', 'yn', 'yp']);
    const dev = devLength(90, R, K, T);
    const expectedArea = 40 * 30 + 2 * (dev + 12) * 30 + 2 * (dev + 12) * 40;
    expect(Math.abs(v2.pattern.developedArea - expectedArea) / expectedArea).toBeLessThan(1e-6);
    expect(Math.abs(loopsNetArea(v2.loops) - expectedArea) / expectedArea).toBeLessThan(1e-6);
    expect(v2.report.totalFlatSize[0]).toBeCloseTo(40 + 2 * (dev + 12), 6);
    expect(v2.report.totalFlatSize[1]).toBeCloseTo(30 + 2 * (dev + 12), 6);

    const input = patternToFlatInput(v2.pattern, { thickness: T, ruleFor: () => rule });
    expect(input.ok).toBe(true);
    if (!input.ok) return;
    const folded = await fold(input.value);
    expect(folded.ok).toBe(true);
    if (!folded.ok) return;
    const vol0 = measureVolume(part.solid as Solid);
    const vol1 = measureVolume(folded.value.solid as Solid);
    expect(Math.abs(vol1 - vol0) / vol0).toBeLessThan(1e-5);
  });

  it('down-bend flange keeps direction down in report and bend lines', async () => {
    const part = await authorOrThrow({
      thickness: T,
      base: { length: 30, width: 12 },
      flanges: [{ id: 'd', length: 16, angleDeg: 90, rule, side: 'xmax', direction: 'down' }],
    });
    const res = unfold(part);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const v2 = res.value as UnfoldResultV2;
    expect(v2.report.bends).toHaveLength(1);
    expect(v2.report.bends[0]?.direction).toBe('down');
    expect(v2.pattern.bendLines[0]?.direction).toBe('down');
    expect(v2.bendLineSegs[0]?.id).toBe('d');
  });

  it('hand-built part without a solid falls back to the legacy feature tree with a note', () => {
    const res = unfold({
      thickness: T,
      baseLength: 40,
      width: 20,
      flanges: [],
      bends: [],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.diagnostics?.notes).toContain('LEGACY_FEATURE_TREE');
  });
});

describe('unfoldSolidV2 — foreign solids (solid only)', () => {
  it('flat plate with a round hole and an obround slot keeps analytic hole loops', async () => {
    const part = await authorOrThrow({ thickness: T, base: { length: 80, width: 50 }, flanges: [] });
    const cutRes = await addCutouts(part, [
      { kind: 'hole', region: 'base', x: 20, y: 20, diameter: 6 },
      { kind: 'slot', region: 'base', x: 50, y: 25, length: 12, width: 4, round: true },
    ]);
    expect(cutRes.ok).toBe(true);
    if (!cutRes.ok) return;
    const solid = cutRes.value.solid as Solid;
    expect(isValid(solid as never)).toBe(true);

    const v2Res = unfoldSolidV2(solid, {});
    expect(v2Res.ok).toBe(true);
    if (!v2Res.ok) return;
    const v2 = v2Res.value;
    expect(v2.warnings).toEqual([]);
    expect(v2.diagnostics.thickness?.value).toBeCloseTo(T, 9);
    expect(v2.diagnostics.thickness?.method).toBe('planes');
    expect(v2.diagnostics.bendCount).toBe(0);

    // Outer rectangle (4 lines, perimeter 2*(80+50) = 260) + 2 hole loops.
    expect(v2.outlineLoop).toHaveLength(4);
    expect(v2.outlineLoop.every((s) => s.kind === 'line')).toBe(true);
    expect(loopLength(v2.outlineLoop)).toBeCloseTo(260, 6);
    expect(v2.loops).toHaveLength(3);
    expect(v2.holeLoops).toHaveLength(2);
    expect(v2.bendLineSegs).toEqual([]);
    expect(v2.report.totalFlatSize[0]).toBeCloseTo(80, 6);
    expect(v2.report.totalFlatSize[1]).toBeCloseTo(50, 6);

    // The circular hole stays a single analytic arc of length 2πr.
    const circleLoop = v2.holeLoops.find((l) => l.length === 1);
    expect(circleLoop).toBeDefined();
    if (circleLoop !== undefined) {
      const arc = circleLoop[0];
      expect(arc?.kind).toBe('arc');
      if (arc?.kind === 'arc') {
        expect(arc.radius).toBeCloseTo(3, 9);
        expect(segLength(arc)).toBeCloseTo(2 * Math.PI * 3, 9);
        expect(Math.abs(loopArea(circleLoop))).toBeCloseTo(Math.PI * 9, 9);
      }
    }
    // The obround slot stays line/arc/line/arc with its exact perimeter and area.
    const slotLoop = v2.holeLoops.find((l) => l.length === 4);
    expect(slotLoop).toBeDefined();
    if (slotLoop !== undefined) {
      expect(slotLoop.map((s) => s.kind)).toContain('arc');
      expect(loopLength(slotLoop)).toBeCloseTo(2 * 8 + 2 * Math.PI * 2, 9);
      expect(Math.abs(loopArea(slotLoop))).toBeCloseTo(8 * 4 + Math.PI * 4, 9);
    }

    const removed = Math.PI * 9 + (8 * 4 + Math.PI * 4);
    const expectedArea = 80 * 50 - removed;
    expect(Math.abs(v2.pattern.developedArea - expectedArea) / expectedArea).toBeLessThan(1e-6);
    expect(Math.abs(loopsNetArea(v2.loops) - expectedArea) / expectedArea).toBeLessThan(1e-6);
    // The flat pattern also carries the V2 loops on its optional fields.
    expect(v2.pattern.loops).toHaveLength(3);
    expect(v2.pattern.holeLoops).toHaveLength(2);
    expect(v2.pattern.bendLineSegs).toEqual([]);

    // unfoldForeignSolid delegates to the same V2 engine (same geometry, legacy result shape).
    const foreign = unfoldForeignSolid(solid, {});
    expect(foreign.ok).toBe(true);
    if (!foreign.ok) return;
    expect(foreign.value.pattern.loops).toHaveLength(3);
    expect(foreign.value.pattern.holeLoops).toHaveLength(2);
    expect(foreign.value.pattern.developedArea).toBeCloseTo(v2.pattern.developedArea, 9);
    expect(foreign.value.diagnostics?.faceCount).toBe(v2.diagnostics.faceCount);
  });

  it('plate with a slanted (cut) corner unfolds to a 6-segment outline matching its volume', async () => {
    const plate = (await box({ width: 60, depth: 40, height: 1 })) as unknown as Solid;
    const raw = (await box({ width: 30, depth: 30, height: 4 })) as unknown;
    const rotated = await rotate(raw as never, Math.PI / 4, { at: [0, 0, 0], axis: [0, 0, 1] });
    const cutter = (await translate(rotated as never, [-12, -12, -1])) as unknown as Solid;
    const solid = (await cut(plate as never, cutter as never)) as unknown as Solid;
    expect(isValid(solid as never)).toBe(true);
    const volume = measureVolume(solid as never);

    const res = unfoldSolidV2(solid, {});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const v2 = res.value;
    expect(v2.warnings).toEqual([]);
    expect(v2.outlineLoop).toHaveLength(6);
    expect(v2.outlineLoop.every((s) => s.kind === 'line')).toBe(true);
    expect(v2.holeLoops).toEqual([]);
    expect(v2.report.totalFlatSize[0]).toBeCloseTo(60, 6);
    expect(v2.report.totalFlatSize[1]).toBeCloseTo(40, 6);
    // Thickness is 1, so the developed area equals the 3D volume.
    expect(Math.abs(v2.pattern.developedArea - volume) / volume).toBeLessThan(1e-6);
    expect(Math.abs(loopsNetArea(v2.loops) - volume) / volume).toBeLessThan(1e-6);
  });

  it('authored L bracket solid unfolded as a foreign solid matches the authored result', async () => {
    const part = await authorOrThrow({
      thickness: T,
      base: { length: 40, width: 40 },
      flanges: [
        { id: 'fx', length: 18, angleDeg: 90, rule, side: 'xmax' },
        { id: 'fy', length: 18, angleDeg: 90, rule, side: 'ymax' },
      ],
    });
    const authored = unfold(part);
    expect(authored.ok).toBe(true);
    if (!authored.ok) return;
    const foreign = unfoldSolidV2(part.solid as Solid, { kFactor: K });
    expect(foreign.ok).toBe(true);
    if (!foreign.ok) return;
    expect(foreign.value.report.bends).toHaveLength(2);
    for (const b of foreign.value.report.bends) {
      expect(b.angleDeg).toBeCloseTo(90, 6);
      expect(b.radius).toBeCloseTo(R, 6);
    }
    expect(foreign.value.pattern.developedArea).toBeCloseTo(authored.value.pattern.developedArea, 6);
    expect(foreign.value.warnings.map((w) => w.code)).not.toContain('SEAM_CUT');
  });

  it('plain box unfolds to a single bend-free panel within the timing budget', async () => {
    const b = (await box({ width: 20, depth: 20, height: 2 })) as unknown as Solid;
    const t0 = performance.now();
    const res = unfoldSolidV2(b, {});
    const elapsed = performance.now() - t0;
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const v2 = res.value;
    expect(v2.report.bends).toEqual([]);
    expect(v2.bendLineSegs).toEqual([]);
    expect(v2.outlineLoop).toHaveLength(4);
    expect(v2.pattern.developedArea).toBeCloseTo(400, 6);
    expect(v2.diagnostics.thickness).toEqual({ value: 2, method: 'planes' });
    expect(v2.diagnostics.timings.totalMs).toBeGreaterThan(0);
    // Soft budget (10 faces or fewer: <= 1000 ms; recorded in diagnostics).
    expect(elapsed).toBeLessThan(1000);
  });
});

describe('unfoldSolidV2 — root face selection and failures', () => {
  async function lSolid(): Promise<Solid> {
    const part = await authorOrThrow({
      thickness: T,
      base: { length: 40, width: 40 },
      flanges: [
        { id: 'fx', length: 18, angleDeg: 90, rule, side: 'xmax' },
        { id: 'fy', length: 18, angleDeg: 90, rule, side: 'ymax' },
      ],
    });
    return part.solid as Solid;
  }

  it('default root is the largest planar panel; explicit index / point+normal agree', async () => {
    const solid = await lSolid();
    const base = unfoldSolidV2(solid, {});
    expect(base.ok).toBe(true);
    if (!base.ok) return;
    const root = base.value.diagnostics.rootFace as number;

    const graph = buildFaceGraph(solid);
    const planeAreas = graph.nodes.filter((n) => n.surface.kind === 'plane').map((n) => n.area);
    const maxArea = Math.max(...planeAreas);
    const rootNode = graph.nodes[root];
    expect(rootNode?.surface.kind).toBe('plane');
    expect(rootNode?.area).toBeCloseTo(maxArea, 6);

    const byIndex = unfoldSolidV2(solid, { rootFace: root });
    expect(byIndex.ok).toBe(true);
    if (byIndex.ok) {
      expect(byIndex.value.diagnostics.rootFace).toBe(root);
      expect(byIndex.value.pattern.developedArea).toBeCloseTo(base.value.pattern.developedArea, 6);
    }

    const plane = rootNode?.surface;
    if (plane?.kind === 'plane') {
      // A point inside the base panel (its centroid) + its normal selects the same face.
      const byPoint = unfoldSolidV2(solid, {
        rootFace: { at: [20, 20, plane.origin[2]], normal: [0, 0, 1] },
      });
      expect(byPoint.ok).toBe(true);
      if (byPoint.ok) expect(byPoint.value.diagnostics.rootFace).toBe(root);
    }
  });

  it('an explicit flange root changes the layout (root face drives the placement)', async () => {
    const solid = await lSolid();
    const graph = buildFaceGraph(solid);
    const panels = detectFlatPanels(solid, graph, T);
    expect(panels.length).toBe(3);
    const flangePanel = panels.find(
      (p) => Math.abs(Math.abs(p.normal[0]) - 1) < 1e-6 || Math.abs(Math.abs(p.normal[1]) - 1) < 1e-6
    );
    expect(flangePanel).toBeDefined();
    if (flangePanel === undefined) return;
    const res = unfoldSolidV2(solid, { rootFace: flangePanel.repIndex });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.diagnostics.rootFace).toBe(flangePanel.repIndex);
    const dev = devLength(90, R, K, T);
    const expectedArea = 40 * 40 + 2 * (dev + 18) * 40;
    expect(Math.abs(res.value.pattern.developedArea - expectedArea) / expectedArea).toBeLessThan(1e-6);
    expect(res.value.report.bends).toHaveLength(2);
    // The root panel's own outline is the base of the (re-rooted) spanning tree:
    // one bend's flat length is now 18 (the original base becomes a child).
    expect(res.value.report.bends.some((b) => Math.abs(b.flatLength - 18) < 1e-6)).toBe(true);
  });

  it('rejects bad root faces with NO_ROOT_FACE', async () => {
    const solid = await lSolid();
    const graph = buildFaceGraph(solid);

    const outOfRange = unfoldSolidV2(solid, { rootFace: 9999 });
    expect(outOfRange.ok).toBe(false);
    if (!outOfRange.ok) expect(outOfRange.error.code).toBe('NO_ROOT_FACE');

    const cylNode = graph.nodes.find((n) => n.surface.kind === 'cylinder');
    expect(cylNode).toBeDefined();
    if (cylNode !== undefined) {
      const onCyl = unfoldSolidV2(solid, { rootFace: cylNode.index });
      expect(onCyl.ok).toBe(false);
      if (!onCyl.ok) expect(onCyl.error.code).toBe('NO_ROOT_FACE');
    }

    const offSolid = unfoldSolidV2(solid, { rootFace: { at: [1000, 1000, 1000] } });
    expect(offSolid.ok).toBe(false);
    if (!offSolid.ok) expect(offSolid.error.code).toBe('NO_ROOT_FACE');

    // A planar face that is not a flat-panel face (a thin rim face) is rejected too.
    const panels = detectFlatPanels(solid, graph, T);
    const panelFaces = new Set<number>();
    for (const p of panels) {
      panelFaces.add(p.repIndex);
      panelFaces.add(p.otherIndex);
    }
    const rim = graph.nodes.find((n) => n.surface.kind === 'plane' && !panelFaces.has(n.index));
    expect(rim).toBeDefined();
    if (rim !== undefined) {
      const onRim = unfoldSolidV2(solid, { rootFace: rim.index });
      expect(onRim.ok).toBe(false);
      if (!onRim.ok) expect(onRim.error.code).toBe('NO_ROOT_FACE');
    }
  });

  it('a bare sphere has no planar root face (NO_ROOT_FACE)', async () => {
    const sph = (await sphere({ radius: 10 })) as unknown as Solid;
    const res = unfoldSolidV2(sph, {});
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('NO_ROOT_FACE');
  });

  it('a torus face tangent to the root component is NON_DEVELOPABLE; allowApproximate warns instead', async () => {
    const cyl = (await cylinder(10, 10, { at: [0, 0, 0], axis: [0, 0, 1] })) as unknown as Solid;
    const filleted = (await fillet(cyl as never, { edges: '>Z', radius: 2 } as never)) as unknown as Solid;
    expect(isValid(filleted as never)).toBe(true);
    const graph = buildFaceGraph(filleted);
    const torus = graph.nodes.find((n) => n.surface.kind === 'torus');
    expect(torus, 'fillet must produce a torus face').toBeDefined();
    const topPlane = graph.nodes.find(
      (n) => n.surface.kind === 'plane' && n.surface.normal[2] > 0.99
    );
    expect(topPlane).toBeDefined();
    if (topPlane === undefined) return;

    const strict: UnfoldOptions = { rootFace: topPlane.index };
    const res = unfoldSolidV2(filleted, strict);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('NON_DEVELOPABLE');

    const approx = unfoldSolidV2(filleted, { rootFace: topPlane.index, allowApproximate: true });
    if (approx.ok) {
      const codes = approx.value.warnings.map((w: SheetMetalWarning) => w.code);
      expect(codes).toContain('DEVELOPMENT_APPROXIMATE');
    } else {
      expect(approx.error.code).not.toBe('NON_DEVELOPABLE');
    }
  });

  it('invalid k-factor is rejected through the shared validation path', async () => {
    const solid = await lSolid();
    const res = unfoldSolidV2(solid, { kFactor: -1 });
    expect(res.ok).toBe(false);
  });
});

describe('unfoldSolidV2 — closed bend loop (seam is cut open)', () => {
  it('authored closed box falls back to the legacy tree with SEAM_CUT; the solid honours the same area', async () => {
    const part = await authorOrThrow({
      thickness: T,
      base: { length: 40, width: 30 },
      flanges: [
        { id: 'w1', length: 20, angleDeg: 90, rule, side: 'xmax' },
        { id: 'w2', length: 30, angleDeg: 90, rule, side: 'xmax', parent: 'w1' },
        { id: 'w3', length: 20, angleDeg: 90, rule, side: 'xmax', parent: 'w2' },
      ],
      seams: [{ parent: 'w3', child: 'root', angleDeg: 90, rule }],
    });
    const dev = devLength(90, R, K, T);
    const expectedArea = 40 * 30 + (dev + 20) * 30 + (dev + 30) * 20 + (dev + 20) * 30;

    const authored = unfold(part);
    expect(authored.ok).toBe(true);
    if (!authored.ok) return;
    expect(authored.value.diagnostics?.notes).toContain('LEGACY_FEATURE_TREE');
    const seam = authored.value.warnings.find((w) => w.code === 'SEAM_CUT');
    expect(seam?.featureId).toMatch(/^seam::/);
    expect(authored.value.pattern.bendLines).toHaveLength(3);
    expect(Math.abs(authored.value.pattern.developedArea - expectedArea) / expectedArea).toBeLessThan(1e-6);

    const foreign = unfoldSolidV2(part.solid as Solid, { kFactor: K });
    expect(foreign.ok).toBe(true);
    if (!foreign.ok) return;
    expect(foreign.value.pattern.bendLines).toHaveLength(3);
    expect(Math.abs(foreign.value.pattern.developedArea - expectedArea) / expectedArea).toBeLessThan(1e-6);
  });
});
