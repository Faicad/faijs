/**
 * FreeCAD_SheetMetal SMTests/testBendCuts.py port + straight-cut boundary
 * regression tests.
 *
 * Ported scenarios:
 * - wave contour layout (count, bounds, alternating sides, slot extents,
 *   adjacent contour spacing, rigid placement invariance);
 * - wave defaults derived from thickness (6T / T / T / 0.6T / T), with custom
 *   values preserved;
 * - short bends left uncut (never exported as a full-length cut);
 * - invalid wave sizes rejected;
 * - straight mode unchanged and explicit-mode equivalence;
 * - unfold/DXF integration (outline + wave slots, area, HOLES layer) and
 *   invalid-edit leaves the part untouched.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import { getEdges, curveStartPoint, curveEndPoint, measureVolume } from '@faicad/faijs/api';
import { authorPart } from '../src/authorFns.js';
import { addBendCuts } from '../src/author/bendCuts.js';
import { planWaveCuts, waveSlotArea, waveSlotBoundary, waveSlotWire } from '../src/author/waveCuts.js';
import { unfold } from '../src/unfoldFns.js';
import { flatPatternToDXF } from '../src/dxfFns.js';
import type {
  BendCutsSpec,
  BendRule,
  FlatPattern,
  SheetMetalPart,
  Wire,
} from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

type Pt2 = [number, number];

const BOX_BASE_T = 1;
const BOX_RULE: BendRule = { innerRadius: 1, kFactor: 0.44 };

async function authorL(width: number, thickness = BOX_BASE_T, baseLength = 40, flangeLength = 20): Promise<SheetMetalPart> {
  const res = await authorPart({
    thickness,
    base: { length: baseLength, width },
    flanges: [{ id: 'f1', length: flangeLength, angleDeg: 90, rule: BOX_RULE, side: 'xmax' }],
  });
  if (!res.ok) throw new Error(`author failed: ${JSON.stringify(res.error)}`);
  return res.value;
}

function unwrap<T>(r: { ok: true; value: T } | { ok: false; error: { code: string; message: string } }): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}

/** Ordered vertex loop of a closed straight-edged wire (one start point per edge). */
function wireVertices(wire: Wire): Pt2[] {
  const edges = getEdges(wire);
  const pts: Pt2[] = [];
  for (const e of edges) {
    const p = curveStartPoint(e);
    pts.push([p[0], p[1]]);
  }
  // Keep vertex order from edges only if edges chain end→start; verify here.
  for (let i = 0; i < edges.length; i += 1) {
    const cur = curveEndPoint(edges[i]!);
    const next = curveStartPoint(edges[(i + 1) % edges.length]!);
    expect(Math.hypot(cur[0] - next[0], cur[1] - next[1])).toBeLessThan(1e-7);
  }
  return pts;
}

function bbox(pts: Pt2[]): { x0: number; y0: number; x1: number; y1: number } {
  return {
    x0: Math.min(...pts.map((p) => p[0])),
    y0: Math.min(...pts.map((p) => p[1])),
    x1: Math.max(...pts.map((p) => p[0])),
    y1: Math.max(...pts.map((p) => p[1])),
  };
}

function signedArea(pts: Pt2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function segmentDistance(a0: Pt2, a1: Pt2, b0: Pt2, b1: Pt2): number {
  const dist = (p: Pt2, q: Pt2): number => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const pointSeg = (p: Pt2, s0: Pt2, s1: Pt2): number => {
    const vx = s1[0] - s0[0];
    const vy = s1[1] - s0[1];
    const l2 = vx * vx + vy * vy;
    if (l2 <= 1e-18) return dist(p, s0);
    const t = Math.max(0, Math.min(1, ((p[0] - s0[0]) * vx + (p[1] - s0[1]) * vy) / l2));
    return dist(p, [s0[0] + t * vx, s0[1] + t * vy]);
  };
  const cr = (ax: number, ay: number, bx: number, by: number): number => ax * by - ay * bx;
  const rx = a1[0] - a0[0], ry = a1[1] - a0[1];
  const sx = b1[0] - b0[0], sy = b1[1] - b0[1];
  const d = cr(rx, ry, sx, sy);
  if (Math.abs(d) > 1e-15) {
    const t = cr(b0[0] - a0[0], b0[1] - a0[1], sx, sy) / d;
    const u = cr(b0[0] - a0[0], b0[1] - a0[1], rx, ry) / d;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
  }
  return Math.min(pointSeg(a0, b0, b1), pointSeg(a1, b0, b1), pointSeg(b0, a0, a1), pointSeg(b1, a0, a1));
}

function polygonDistance(a: Pt2[], b: Pt2[]): number {
  let best = Infinity;
  for (let i = 0; i < a.length; i += 1) {
    for (let j = 0; j < b.length; j += 1) {
      best = Math.min(best, segmentDistance(a[i]!, a[(i + 1) % a.length]!, b[j]!, b[(j + 1) % b.length]!));
    }
  }
  return best;
}

function polygonPerimeter(pts: Pt2[]): number {
  let len = 0;
  for (let i = 0; i < pts.length; i += 1) {
    const a = pts[i]!;
    const b = pts[(i + 1) % pts.length]!;
    len += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return len;
}

const WAVE_SPEC: BendCutsSpec = {
  flangeId: 'f1',
  mode: 'wave',
  maxCut: 10,
  bridge: 1,
  edgeOffset: 5,
  gap: 0.6,
  depth: 1,
};

describe('FreeCAD_SheetMetal testBendCuts port — wave cuts', () => {
  it('lays out 9 closed alternating slots on a 100 mm bend line with valid spacing', () => {
    const plan = unwrap(planWaveCuts(100, { maxCut: 10, bridge: 1, edgeOffset: 5, gap: 0.6, depth: 1 }));
    expect(plan.slots).toHaveLength(9);
    let globalMinX = Infinity;
    let globalMaxX = -Infinity;
    const polygons: Pt2[][] = [];
    for (let i = 0; i < plan.slots.length; i += 1) {
      const slot = plan.slots[i]!;
      const poly = waveSlotBoundary(slot, 0.6, 1);
      polygons.push(poly);
      const bb = bbox(poly);
      // Each slot spans maxCut along the bend line, and depth + gap across it.
      expect(bb.x1 - bb.x0).toBeCloseTo(10, 2);
      expect(bb.y1 - bb.y0).toBeCloseTo(1.6, 2);
      // Closed simple polygon with positive area matching the analytic stroke area.
      expect(signedArea(poly)).toBeGreaterThan(0);
      expect(signedArea(poly)).toBeCloseTo(waveSlotArea(slot, 0.6, 1), 1);
      // Alternating sides: slot centroid sits above the bend line on even slots,
      // below it on odd slots.
      const cy = poly.reduce((s, p) => s + p[1], 0) / poly.length;
      expect(cy * (i % 2 === 0 ? 1 : -1)).toBeGreaterThan(0);
      // Slot pocket reaches the expected side extremum.
      if (i % 2 === 0) expect(bb.y1).toBeGreaterThan(1);
      else expect(bb.y0).toBeLessThan(-1);
      // Adjacent slot contours are separated by the requested bridge width.
      globalMinX = Math.min(globalMinX, bb.x0);
      globalMaxX = Math.max(globalMaxX, bb.x1);
      if (i > 0) {
        const d = polygonDistance(polygons[i - 1]!, poly);
        expect(Math.abs(d - 1)).toBeLessThan(2e-3);
      }
    }
    // All slots stay inside the edge offsets.
    expect(globalMinX).toBeGreaterThanOrEqual(5 - 1e-6);
    expect(globalMaxX).toBeLessThanOrEqual(95 + 1e-6);

    // General parameter sets keep the same bridge spacing.
    for (const [maxCut, bridge, depth] of [
      [6, 2, 1],
      [8, 2, 1],
      [12, 3, 2],
      [10, 4, 1],
    ] as const) {
      const p = unwrap(planWaveCuts(120, { maxCut, bridge, edgeOffset: 5, gap: 0.5, depth }));
      expect(p.slots.length).toBeGreaterThan(1);
      for (let i = 1; i < p.slots.length; i += 1) {
        const a = waveSlotBoundary(p.slots[i - 1]!, 0.5, depth);
        const b = waveSlotBoundary(p.slots[i]!, 0.5, depth);
        expect(Math.abs(polygonDistance(a, b) - bridge)).toBeLessThan(2e-3);
      }
    }
  });

  it('follows a rotated and translated bend-line frame rigidly', () => {
    const plan = unwrap(planWaveCuts(100, { maxCut: 10, bridge: 1, edgeOffset: 5, gap: 0.6, depth: 1 }));
    const slot = plan.slots[0]!;
    const frame0 = { origin: [0, 0] as Pt2, along: [1, 0] as Pt2, out: [0, 1] as Pt2 };
    const ang = (137 * Math.PI) / 180;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const frame1 = { origin: [20, 30] as Pt2, along: [c, s] as Pt2, out: [-s, c] as Pt2 };
    const w0 = unwrap(waveSlotWire(slot, 0.6, 1, frame0));
    const w1 = unwrap(waveSlotWire(slot, 0.6, 1, frame1));
    const p0 = wireVertices(w0);
    const p1 = wireVertices(w1);
    expect(p1).toHaveLength(p0.length);
    for (let i = 0; i < p0.length; i += 1) {
      const [x, y] = p0[i]!;
      const ex = 20 + c * x - s * y;
      const ey = 30 + s * x + c * y;
      expect(p1[i]![0]).toBeCloseTo(ex, 8);
      expect(p1[i]![1]).toBeCloseTo(ey, 8);
    }
    expect(polygonPerimeter(p1)).toBeCloseTo(polygonPerimeter(p0), 8);
  });

  it('derives wave defaults from thickness and preserves custom values', async () => {
    for (const t of [0.5, 1, 2]) {
      const part = await authorL(30, t);
      const res = await addBendCuts(part, { flangeId: 'f1', mode: 'wave' });
      expect(res.ok, res.ok ? '' : JSON.stringify(res.error)).toBe(true);
      if (!res.ok) continue;
      const wave = res.value.bendCuts![0]!.wave!;
      expect(wave.maxCut).toBeCloseTo(6 * t, 9);
      expect(wave.bridge).toBeCloseTo(t, 9);
      expect(wave.edgeOffset).toBeCloseTo(t, 9);
      expect(wave.gap).toBeCloseTo(0.6 * t, 9);
      expect(wave.depth).toBeCloseTo(t, 9);
      expect(wave.span).toBeCloseTo(30, 9);
      // The 3D solid is never modified by wave cuts.
      expect(measureVolume(res.value.solid!)).toBeCloseTo(measureVolume(part.solid!), 9);
    }
    // A custom value is preserved independently, even when another equals its default.
    const part = await authorL(30, 1);
    const custom = await addBendCuts(part, {
      flangeId: 'f1',
      mode: 'wave',
      maxCut: 12,
      bridge: 4,
      gap: 0.6,
      depth: 1,
      edgeOffset: 2,
    });
    expect(custom.ok).toBe(true);
    if (!custom.ok) return;
    const w = custom.value.bendCuts![0]!.wave!;
    expect(w.maxCut).toBe(12);
    expect(w.bridge).toBe(4);
    expect(w.gap).toBeCloseTo(0.6, 9);
    expect(w.depth).toBe(1);
    expect(w.edgeOffset).toBe(2);
  });

  it('leaves a short bend uncut and never emits a full-length cut', async () => {
    // span 12, edgeOffset 5 → usable 2 ≤ 2·depth + gap (2.6): no slot fits.
    const part = await authorL(12, 1);
    const v0 = measureVolume(part.solid!);
    const res = await addBendCuts(part, {
      flangeId: 'f1',
      mode: 'wave',
      maxCut: 10,
      bridge: 1,
      edgeOffset: 5,
      gap: 0.6,
      depth: 1,
    });
    expect(res.ok, res.ok ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    const feature = res.value.bendCuts![0]!;
    expect(feature.mode).toBe('wave');
    expect(feature.wave!.slots).toEqual([]);
    expect(feature.ranges).toEqual([]);
    expect(feature.removedArea).toBe(0);
    expect(measureVolume(res.value.solid!)).toBeCloseTo(v0, 9);
    const flat = unwrap(unfold(res.value)) as { pattern: FlatPattern };
    expect(flat.pattern.holes).toHaveLength(0);
  });

  it('rejects invalid wave sizes and overlapping non-adjacent slots', async () => {
    const part = await authorL(30, 1);
    const invalid: Partial<BendCutsSpec>[] = [
      { maxCut: 2 }, // ≤ 2·depth + gap (2.6)
      { bridge: 0 },
      { edgeOffset: -1 },
      { gap: 0 },
      { depth: 0 },
      { maxCut: Number.NaN },
    ];
    for (const bad of invalid) {
      const res = await addBendCuts(part, { ...WAVE_SPEC, ...bad });
      expect(res.ok, JSON.stringify(bad)).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('INVALID_BENDCUTS_WAVE');
    }
    // Non-adjacent slots (0 and 2) collide when maxCut is barely above the
    // minimum and the bridge is tiny.
    const wide = await authorL(100, 1);
    const overlap = await addBendCuts(wide, {
      flangeId: 'f1',
      mode: 'wave',
      maxCut: 2.7,
      bridge: 0.01,
      edgeOffset: 0,
      gap: 0.6,
      depth: 1,
    });
    expect(overlap.ok).toBe(false);
    if (!overlap.ok) {
      expect(overlap.error.code).toBe('INVALID_BENDCUTS_WAVE');
      expect(overlap.error.message).toContain('non-adjacent');
    }
  });

  it('keeps straight mode as the default and matches explicit straight mode', async () => {
    const part = await authorL(30, 1);
    const implicit = unwrap(await addBendCuts(part, { flangeId: 'f1', width: 2 }));
    const explicit = unwrap(await addBendCuts(part, { flangeId: 'f1', mode: 'straight', width: 2 }));
    expect(implicit.bendCuts![0]!.mode).toBeUndefined();
    expect(explicit.bendCuts![0]!.mode).toBeUndefined();
    expect(explicit.bendCuts![0]!.ranges).toEqual(implicit.bendCuts![0]!.ranges);
    expect(explicit.bendCuts![0]!.removedArea).toBeCloseTo(implicit.bendCuts![0]!.removedArea, 12);
    expect(measureVolume(explicit.solid!)).toBeCloseTo(measureVolume(implicit.solid!), 6);
  });

  it('unfolds wave slots as closed holes, subtracts their area, and writes them to DXF HOLES', async () => {
    // span 20 with 6/1/1/0.6/1 gives 3 slots (mirrors the FreeCAD export regression).
    const part = await authorL(20, 1);
    const plainFlat = unwrap(unfold(part)) as { pattern: FlatPattern };
    const res = await addBendCuts(part, {
      flangeId: 'f1',
      mode: 'wave',
      maxCut: 6,
      bridge: 1,
      edgeOffset: 1,
      gap: 0.6,
      depth: 1,
    });
    expect(res.ok, res.ok ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    const feature = res.value.bendCuts![0]!;
    expect(feature.wave!.slots).toHaveLength(3);
    expect(feature.removedArea).toBeGreaterThan(0);

    const flat = unwrap(unfold(res.value)) as { pattern: FlatPattern };
    expect(flat.pattern.holes).toHaveLength(3);
    for (const hole of flat.pattern.holes) {
      const pts = wireVertices(hole); // also asserts the wire is closed by chaining
      expect(pts.length).toBeGreaterThan(50);
      expect(Math.abs(signedArea(pts))).toBeGreaterThan(0);
    }
    expect(flat.pattern.developedArea).toBeCloseTo(plainFlat.pattern.developedArea - feature.removedArea, 6);

    const dxf = unwrap(flatPatternToDXF(flat.pattern));
    expect(dxf).toContain('HOLES');
    expect(dxf.split('LWPOLYLINE').length - 1).toBeGreaterThanOrEqual(4); // outline + 3 slots

    // An invalid follow-up edit fails and does not record a feature.
    const bad = await addBendCuts(res.value, { flangeId: 'f1', mode: 'wave', id: 'w2', gap: 0 });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe('INVALID_BENDCUTS_WAVE');
    expect(res.value.bendCuts).toHaveLength(1);
  });
});

describe('straight bendCuts boundary regression', () => {
  it('rejects negative and non-finite widths', async () => {
    const part = await authorL(30, 1);
    for (const width of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const res = await addBendCuts(part, { flangeId: 'f1', width });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe('INVALID_BENDCUTS_WIDTH');
    }
  });

  it('cuts only the requested end and keeps ranges inside the bend span', async () => {
    const part = await authorL(30, 1);
    const res = await addBendCuts(part, { flangeId: 'f1', width: 2, ends: 'end' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const f = res.value.bendCuts![0]!;
    expect(f.ranges).toHaveLength(1);
    expect(f.ranges[0]![0]).toBeCloseTo(30 - 2, 9);
    expect(f.ranges[0]![1]).toBeCloseTo(30, 9);
    // volume drop equals one end slice of the both-ends cut
    const both = unwrap(await addBendCuts(part, { flangeId: 'f1', width: 2 }));
    const v0 = measureVolume(part.solid!);
    expect(v0 - measureVolume(res.value.solid!)).toBeCloseTo((v0 - measureVolume(both.solid!)) / 2, 2);
  });

  it('refuses a short bend whose two end cuts would remove the whole bend line', async () => {
    const narrow = await authorL(2, 1); // span 2
    const narrowRes = await addBendCuts(narrow, { flangeId: 'f1', width: 2 });
    expect(narrowRes.ok).toBe(false);
    if (!narrowRes.ok) expect(narrowRes.error.code).toBe('INVALID_BENDCUTS_WIDTH');

    const part = await authorL(30, 1);
    const overlapping = await addBendCuts(part, { flangeId: 'f1', width: 15.5 });
    expect(overlapping.ok).toBe(false);
    if (!overlapping.ok) {
      expect(['BENDCUTS_SEVERED_SOLID', 'CUT_FAILED', 'INVALID_BENDCUTS_WIDTH']).toContain(overlapping.error.code);
    }
  });
});