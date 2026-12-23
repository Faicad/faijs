/**
 * P2 acceptance: cylindrical (single-curvature arc sheet) base.
 *
 * Covers the acceptance matrix of the OCCT single-kernel implementation plan
 * (§6.1 / §8 P2): developed width `R * θ` (≤1e-6), developed height == axial
 * width, analytic area, CYLINDRICAL_SHELL diagnostics, facade entry, and the
 * INVALID_BASE error paths.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import { isErr, isOk, isValid, measureVolume } from '@faicad/faijs/api';
import { authorPart } from '../src/authorFns.js';
import { unfold } from '../src/unfoldFns.js';
import { sheetMetal } from '../src/facade.js';
import type { Segment2D, SheetMetalPart, UnfoldResultV2 } from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

const T = 2;

function baseKind(spec: SheetMetalPart['baseSpec']): string | undefined {
  if (spec === undefined) return undefined;
  return (spec as { kind?: string }).kind ?? 'flat';
}

describe('P2 cylindrical base', () => {
  it('develops a 90° arc sheet to R·θ × width with exact area', async () => {
    const radius = 20;
    const angleDeg = 90;
    const width = 30;
    const res = await authorPart({ thickness: T, base: { kind: 'cylindrical', radius, angleDeg, width }, flanges: [] });
    expect(isOk(res), isOk(res) ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    const part = res.value;
    const theta = (angleDeg * Math.PI) / 180;
    const arcLength = radius * theta;

    expect(baseKind(part.baseSpec)).toBe('cylindrical');
    expect(part.baseLength).toBeCloseTo(arcLength, 12);
    expect(part.width).toBeCloseTo(width, 12);
    expect(part.solid).toBeDefined();
    expect(isValid(part.solid!)).toBe(true);
    // Annular-sector prism volume: θ/2·(ro² − ri²)·width = R·θ·width·T.
    const expectedVol = arcLength * width * T;
    const volRel = Math.abs(measureVolume(part.solid!) - expectedVol) / expectedVol;
    expect(volRel, `vol=${measureVolume(part.solid!)} expected=${expectedVol}`).toBeLessThanOrEqual(1e-6);

    const flatRes = unfold(part);
    expect(isOk(flatRes), isOk(flatRes) ? '' : JSON.stringify(flatRes.error)).toBe(true);
    if (!flatRes.ok) return;
    const flat = flatRes.value as UnfoldResultV2;
    expect(flat.report.totalFlatSize[0]).toBeCloseTo(arcLength, 9);
    expect(flat.report.totalFlatSize[1]).toBeCloseTo(width, 9);
    const expectedArea = arcLength * width;
    const rel = Math.abs(flat.pattern.developedArea - expectedArea) / expectedArea;
    expect(rel, `area=${flat.pattern.developedArea} expected=${expectedArea} rel=${rel}`).toBeLessThanOrEqual(1e-6);
    expect(flat.outlineLoop).toHaveLength(4);
    expect(flat.outlineLoop.every((s: Segment2D) => s.kind === 'line')).toBe(true);
    expect(flat.diagnostics.notes).toContain('CYLINDRICAL_SHELL');
    expect(flat.diagnostics.thickness?.method).toBe('cylinders');
    expect(flat.diagnostics.thickness?.value).toBeCloseTo(T, 6);
  });

  it('unfolds a full 360° cylinder to a 2πR × width rectangle', async () => {
    const radius = 20;
    const width = 30;
    const res = await authorPart({ thickness: T, base: { kind: 'cylindrical', radius, angleDeg: 360, width }, flanges: [] });
    expect(isOk(res), isOk(res) ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    expect(isValid(res.value.solid!)).toBe(true);
    const flatRes = unfold(res.value);
    expect(isOk(flatRes), isOk(flatRes) ? '' : JSON.stringify(flatRes.error)).toBe(true);
    if (!flatRes.ok) return;
    const expectedLen = 2 * Math.PI * radius;
    expect(flatRes.value.warnings.some((w) => w.code === 'SEAM_CUT')).toBe(true);
    expect(flatRes.value.diagnostics?.notes ?? []).toContain('CYLINDRICAL_SHELL');
    expect(flatRes.value.report.totalFlatSize[0]).toBeCloseTo(expectedLen, 9);
    expect(flatRes.value.report.totalFlatSize[1]).toBeCloseTo(width, 9);
    const expectedArea = expectedLen * width;
    const rel = Math.abs(flatRes.value.pattern.developedArea - expectedArea) / expectedArea;
    expect(rel, `area=${flatRes.value.pattern.developedArea} expected=${expectedArea}`).toBeLessThanOrEqual(1e-6);
  });

  it('reaches the same part through the fluent facade cylindricalBase() entry', async () => {
    const handle = await sheetMetal({ length: 1, width: 1 }, T)
      .cylindricalBase({ radius: 20, angleDeg: 90, width: 30 })
      .build();
    const part = handle.get();
    expect(part.baseSpec).toEqual({ kind: 'cylindrical', radius: 20, angleDeg: 90, width: 30 });
    const flat = handle.unfold() as UnfoldResultV2;
    const expected = 20 * (Math.PI / 2) * 30;
    expect(flat.pattern.developedArea).toBeCloseTo(expected, 6);
    expect(flat.diagnostics.notes).toContain('CYLINDRICAL_SHELL');
  });

  it('rejects invalid cylindrical parameters with INVALID_BASE', async () => {
    const base = { kind: 'cylindrical' as const, radius: 20, angleDeg: 90, width: 30 };
    const badSpecs: { name: string; spec: typeof base }[] = [
      { name: 'radius 0', spec: { ...base, radius: 0 } },
      { name: 'negative radius', spec: { ...base, radius: -5 } },
      { name: 'NaN radius', spec: { ...base, radius: Number.NaN } },
      { name: 'angleDeg 0', spec: { ...base, angleDeg: 0 } },
      { name: 'negative angleDeg', spec: { ...base, angleDeg: -10 } },
      { name: 'angleDeg > 360', spec: { ...base, angleDeg: 360.001 } },
      { name: 'width 0', spec: { ...base, width: 0 } },
      { name: 'negative width', spec: { ...base, width: -1 } },
      { name: 'radius == T/2', spec: { ...base, radius: T / 2 } },
      { name: 'radius < T/2', spec: { ...base, radius: 0.5 } },
    ];
    for (const c of badSpecs) {
      const r = await authorPart({ thickness: T, base: c.spec, flanges: [] });
      expect(isErr(r), `${c.name}: expected error`).toBe(true);
      if (isErr(r)) expect(r.error.code, `${c.name}: code`).toBe('INVALID_BASE');
    }
  });

  it('does not allow flanges / seams / local bends on a cylindrical base yet', async () => {
    const res = await authorPart({
      thickness: T,
      base: { kind: 'cylindrical', radius: 20, angleDeg: 90, width: 30 },
      flanges: [{ id: 'f', length: 5, angleDeg: 90, side: 'ymax', rule: { innerRadius: 1, kFactor: 0.5 } }],
    });
    expect(isErr(res)).toBe(true);
    if (isErr(res)) expect(res.error.code).toBe('INVALID_BASE');
  });
});