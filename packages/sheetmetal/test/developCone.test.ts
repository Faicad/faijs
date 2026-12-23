/**
 * P2 acceptance: conical / cylindrical shell development and STEP round-trip.
 *
 * Covers the acceptance matrix of the OCCT single-kernel implementation plan
 * (§6.1 / §8 P2): cone lateral development (sector angle == 2π·sin α, slant
 * radii, analytic area, CONICAL_SHELL note), cylindrical shell development
 * (CYLINDRICAL_SHELL), and STEP export → import → unfold consistency.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import { isOk, isValid } from '@faicad/faijs/api';
import { authorPart } from '../src/authorFns.js';
import { unfoldSolidV2 } from '../src/unfold/unfoldSolid.js';
import { getSheetMetalKernel, rawHandle } from '../src/kernel/occt.js';
import { wrapEdge, wrapSolid } from '../src/kernel/topology.js';
import { makeWireFromEdges, makeFaceFromWire, revolveFace } from '../src/kernel/build.js';
import type { Point2D, Segment2D, Solid } from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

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

function expectClosed(loop: Segment2D[], tol = 1e-6): void {
  for (let i = 0; i < loop.length; i += 1) {
    const a = loop[i] as Segment2D;
    const b = loop[(i + 1) % loop.length] as Segment2D;
    expect(Math.hypot(a.end[0] - b.start[0], a.end[1] - b.start[1])).toBeLessThanOrEqual(tol);
  }
}

const T = 2;

/** Build the exact truncated-cone shell solid by revolving an annular trapezoid profile. */
function makeConeShell(ri0: number, ro0: number, h: number, tanA: number): Solid {
  const { occt } = getSheetMetalKernel();
  const ri1 = ri0 + h * tanA;
  const ro1 = ro0 + h * tanA;
  const pts: [number, number][] = [
    [ri0, 0],
    [ro0, 0],
    [ro1, h],
    [ri1, h],
  ];
  const edges = pts.map((p, i) => {
    const q = pts[(i + 1) % 4] as [number, number];
    return wrapEdge(occt.makeLineEdge({ x: p[0], y: 0, z: p[1] }, { x: q[0], y: 0, z: q[1] }));
  });
  const face = makeFaceFromWire(makeWireFromEdges(edges));
  return revolveFace(face, { point: [0, 0, 0], direction: [0, 0, 1] }, 2 * Math.PI);
}

describe('P2 develop cone / cylinder shells', () => {
  const ri0 = 20;
  const ro0 = 22;
  const h = 30;
  const tanA = 0.25;
  const sinA = tanA / Math.sqrt(1 + tanA * tanA);
  const alpha = Math.atan(tanA);
  const rhoMin = (ri0 + ro0) / 2;
  const rhoMax = rhoMin + h * tanA;
  const slantMin = rhoMin / sinA;
  const slantMax = rhoMax / sinA;
  const sectorAngle = 2 * Math.PI * sinA;
  const coneArea = 0.5 * sectorAngle * (slantMax * slantMax - slantMin * slantMin);

  it('develops a truncated-cone shell into an annular sector (2π·sin α, slant radii, exact area)', () => {
    const cone = makeConeShell(ri0, ro0, h, tanA);
    const res = unfoldSolidV2(cone);
    expect(isOk(res), isOk(res) ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    const flat = res.value;
    expect(flat.diagnostics.notes).toContain('CONICAL_SHELL');
    expect(flat.diagnostics.bendCount).toBe(0);
    expect(flat.report.bends).toHaveLength(0);
    expect(flat.outlineLoop).toHaveLength(4);
    expectClosed(flat.outlineLoop);
    expect(flat.outlineLoop.filter((s) => s.kind === 'arc')).toHaveLength(2);
    expect(flat.outlineLoop.filter((s) => s.kind === 'line')).toHaveLength(2);

    const arcs = flat.outlineLoop.filter((s): s is Extract<Segment2D, { kind: 'arc' }> => s.kind === 'arc');
    const radii = arcs.map((a) => a.radius).sort((a, b) => a - b);
    expect(radii[0]).toBeCloseTo(slantMin, 6);
    expect(radii[1]).toBeCloseTo(slantMax, 6);
    for (const a of arcs) {
      expect(Math.abs(sweepOfArc(a))).toBeCloseTo(sectorAngle, 6);
      // Both arcs share the cone apex as centre (the sector vertex).
      expect(a.center[0]).toBeCloseTo(arcs[0]!.center[0], 6);
      expect(a.center[1]).toBeCloseTo(arcs[0]!.center[1], 6);
    }
    // The sector is laid out from angle 0 spanning sectorAngle: the bounding box
    // runs from the inner arc start to the outer arc end.
    const expectedWidth = slantMax - slantMin * Math.cos(sectorAngle);
    const expectedHeight = slantMax * Math.sin(sectorAngle);
    expect(flat.report.totalFlatSize[0]).toBeCloseTo(expectedWidth, 6);
    expect(flat.report.totalFlatSize[1]).toBeCloseTo(expectedHeight, 6);

    const rel = Math.abs(flat.pattern.developedArea - coneArea) / coneArea;
    expect(rel, `area=${flat.pattern.developedArea} expected=${coneArea} rel=${rel}`).toBeLessThanOrEqual(1e-6);
    expect(res.value.diagnostics.thickness?.value).toBeGreaterThan(0);
  });

  it('exposes the cone half-angle through the sector angle (2π·sin α) across cone shapes', () => {
    for (const tanAlpha of [0.2, 0.5, 1.0]) {
      const sin = tanAlpha / Math.sqrt(1 + tanAlpha * tanAlpha);
      const solid = makeConeShell(15, 17, 20, tanAlpha);
      const res = unfoldSolidV2(solid);
      expect(isOk(res), `tanA=${tanAlpha}: ${isOk(res) ? '' : JSON.stringify(res.error)}`).toBe(true);
      if (!res.ok) continue;
      const arcs = res.value.outlineLoop.filter((s): s is Extract<Segment2D, { kind: 'arc' }> => s.kind === 'arc');
      expect(arcs).toHaveLength(2);
      for (const a of arcs) expect(Math.abs(sweepOfArc(a))).toBeCloseTo(2 * Math.PI * sin, 6);
      const slMin = ((15 + 17) / 2) / sin;
      const slMax = ((15 + 17) / 2 + 20 * tanAlpha) / sin;
      const expectedArea = 0.5 * 2 * Math.PI * sin * (slMax * slMax - slMin * slMin);
      expect(res.value.pattern.developedArea).toBeCloseTo(expectedArea, 5);
    }
  });

  it('develops a cylindrical shell solid directly with CYLINDRICAL_SHELL', async () => {
    const radius = 20;
    const angleDeg = 90;
    const width = 30;
    const authorRes = await authorPart({
      thickness: T,
      base: { kind: 'cylindrical', radius, angleDeg, width },
      flanges: [],
    });
    expect(isOk(authorRes), isOk(authorRes) ? '' : JSON.stringify(authorRes.error)).toBe(true);
    if (!authorRes.ok) return;
    const solid = authorRes.value.solid!;
    expect(isValid(solid)).toBe(true);

    const res = unfoldSolidV2(solid);
    expect(isOk(res), isOk(res) ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    const arcLength = radius * ((angleDeg * Math.PI) / 180);
    expect(res.value.diagnostics.notes).toContain('CYLINDRICAL_SHELL');
    expect(res.value.pattern.developedArea).toBeCloseTo(arcLength * width, 6);
    expect(res.value.report.totalFlatSize[0]).toBeCloseTo(arcLength, 6);
    expect(res.value.report.totalFlatSize[1]).toBeCloseTo(width, 6);
  });

  it('keeps the cone development identical after a STEP export → import round-trip', () => {
    const { l1 } = getSheetMetalKernel();
    const cone = makeConeShell(ri0, ro0, h, tanA);
    const direct = unfoldSolidV2(cone);
    expect(isOk(direct)).toBe(true);
    if (!direct.ok) return;

    const stepText = l1.exportStep(rawHandle(cone));
    expect(stepText).toContain('ADVANCED_FACE');
    const imported = l1.importStep(stepText);
    const reimported = wrapSolid(imported);
    const res = unfoldSolidV2(reimported);
    expect(isOk(res), isOk(res) ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    expect(res.value.diagnostics.notes).toContain('CONICAL_SHELL');
    const a0 = direct.value.pattern.developedArea;
    const a1 = res.value.pattern.developedArea;
    const rel = Math.abs(a1 - a0) / a0;
    expect(rel, `direct=${a0} step=${a1} rel=${rel}`).toBeLessThanOrEqual(1e-6);
    expect(res.value.report.totalFlatSize[0]).toBeCloseTo(direct.value.report.totalFlatSize[0], 5);
    expect(res.value.report.totalFlatSize[1]).toBeCloseTo(direct.value.report.totalFlatSize[1], 5);
  });

  it('keeps the cylindrical shell development identical after a STEP export → import round-trip', async () => {
    const { l1 } = getSheetMetalKernel();
    const authorRes = await authorPart({
      thickness: T,
      base: { kind: 'cylindrical', radius: 25, angleDeg: 120, width: 40 },
      flanges: [],
    });
    expect(isOk(authorRes), isOk(authorRes) ? '' : JSON.stringify(authorRes.error)).toBe(true);
    if (!authorRes.ok) return;
    const solid = authorRes.value.solid!;
    const direct = unfoldSolidV2(solid);
    expect(isOk(direct)).toBe(true);
    if (!direct.ok) return;

    const stepText = l1.exportStep(rawHandle(solid));
    expect(stepText).toContain('ADVANCED_FACE');
    const reimported = wrapSolid(l1.importStep(stepText));
    const res = unfoldSolidV2(reimported);
    expect(isOk(res), isOk(res) ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    expect(res.value.diagnostics.notes).toContain('CYLINDRICAL_SHELL');
    const a0 = direct.value.pattern.developedArea;
    const a1 = res.value.pattern.developedArea;
    const rel = Math.abs(a1 - a0) / a0;
    expect(rel, `direct=${a0} step=${a1} rel=${rel}`).toBeLessThanOrEqual(1e-6);
  });
});