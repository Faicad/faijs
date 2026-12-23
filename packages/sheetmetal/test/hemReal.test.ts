/**
 * P3 acceptance: hem authoring with a TRUE revolved cross-section.
 *
 * Each of the four hem types is checked against its analytic cross-section:
 * extruded volume == sectionArea × span, developed length == BA(β) + L with
 * BA = βrad·(r + k·t), a single recorded curl bend (`hem::<id>::0`), valid
 * single-body solid, closed flat outline, and the validation error codes of
 * the P3 contract (INVALID_BEND_RADIUS / INVALID_HEM_GAP / INVALID_HEM_LENGTH).
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import { isValid, isSolid, getSolids, measureVolume } from '@faicad/faijs/api';
import { authorPart } from '../src/authorFns.js';
import { hem } from '../src/author/hem.js';
import { unfold } from '../src/unfoldFns.js';
import { getBounds } from '../src/geometryOps.js';
import type { BendRule, HemSpec, SheetMetalPart } from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

const T = 1;
const K = 0.44;
const rule: BendRule = { innerRadius: 2, kFactor: K };

async function basePart(): Promise<SheetMetalPart> {
  const base = await authorPart({ thickness: T, base: { length: 50, width: 30 }, flanges: [] });
  if (!base.ok) throw new Error('base author failed');
  return base.value;
}

function singleSolid(part: SheetMetalPart): boolean {
  const s = part.solid;
  if (s === undefined) return false;
  if (isSolid(s)) return true;
  return getSolids(s).length === 1;
}

/** Annular-sector area of sweep β (rad), inner radius r, thickness t. */
function curlArea(r: number, t: number, betaRad: number): number {
  return 0.5 * betaRad * ((r + t) * (r + t) - r * r);
}

const BA = (betaDeg: number, r: number, k = K, t = T): number => ((betaDeg * Math.PI) / 180) * (r + k * t);

describe('P3 hem real cross-section', () => {
  it('closed: β=180°, no return leg, default r=t/2 — exact volume, BA and bbox', async () => {
    const base = await basePart();
    const vol0 = measureVolume(base.solid!);
    const span = 30;
    const r = T / 2;
    const h = await hem(base, { region: 'base', side: 'xmax', type: 'closed', rule });
    expect(h.ok).toBe(true);
    if (!h.ok) return;
    const part = h.value;
    expect(singleSolid(part)).toBe(true);
    expect(isValid(part.solid!)).toBe(true);

    const expectedArea = curlArea(r, T, Math.PI);
    expect(expectedArea).toBeCloseTo(Math.PI * T * (r + T / 2), 12);
    expect(measureVolume(part.solid!) - vol0).toBeCloseTo(expectedArea * span, 4);

    const f = part.hems![0]!;
    expect(f.type).toBe('closed');
    expect(f.returnLength).toBe(0);
    expect(f.subBends).toHaveLength(1);
    expect(f.subBends[0]).toBe(`hem::${f.id}::0`);
    expect(f.segments).toHaveLength(1);
    expect(f.segments[0]?.angleDeg).toBeCloseTo(180, 9);
    expect(f.developedLength).toBeCloseTo(BA(180, r), 9);
    expect(f.segments[0]?.dev).toBeCloseTo(BA(180, r), 9);

    const bend = part.bends.find((b) => b.id === f.subBends[0]);
    expect(bend).toBeDefined();
    expect(bend?.rule.innerRadius).toBeCloseTo(r, 9);
    expect(bend?.angleDeg).toBeCloseTo(180, 9);

    // The curl's outer radius reaches r + T beyond the edge; its top sits at T + 2(r+T)/2…:
    // outer circle centre z = T + r, outer radius r + T → top z = T + 2r + T.
    const b = getBounds(part.solid!);
    expect(b.xMax).toBeCloseTo(50 + r + T, 6);
    expect(b.zMax).toBeCloseTo(T + r + (r + T), 6);
    expect(b.yMin).toBeCloseTo(0, 6);
    expect(b.yMax).toBeCloseTo(30, 6);
  });

  it('open: β=180°, r=gap/2, return leg L — exact volume and developed length', async () => {
    const base = await basePart();
    const vol0 = measureVolume(base.solid!);
    const gap = 3;
    const length = 6;
    const r = gap / 2;
    const offset = 5;
    const span = 12;
    const h = await hem(base, {
      region: 'base',
      side: 'xmax',
      type: 'open',
      offset,
      width: span,
      gap,
      length,
      rule,
    });
    expect(h.ok).toBe(true);
    if (!h.ok) return;
    const part = h.value;
    expect(singleSolid(part)).toBe(true);
    expect(isValid(part.solid!)).toBe(true);

    const expectedArea = curlArea(r, T, Math.PI) + length * T;
    expect(measureVolume(part.solid!) - vol0).toBeCloseTo(expectedArea * span, 4);

    const f = part.hems![0]!;
    expect(f.offset).toBe(offset);
    expect(f.span).toBe(span);
    expect(f.returnLength).toBe(length);
    expect(f.subBends).toHaveLength(1);
    expect(f.segments).toHaveLength(2);
    expect(f.segments[0]?.kind).toBe('arc');
    expect(f.segments[0]?.dev).toBeCloseTo(BA(180, r), 9);
    expect(f.segments[1]?.kind).toBe('line');
    expect(f.segments[1]?.dev).toBe(length);
    expect(f.developedLength).toBeCloseTo(BA(180, r) + length, 9);

    // The curl's outer radius reaches r + T beyond the edge; its top sits at
    // outer-end z = T + r − (r+T)·cos180 = 2T + 2r.
    const b = getBounds(part.solid!);
    expect(b.xMax).toBeCloseTo(50 + r + T, 6);
    expect(b.zMax).toBeCloseTo(2 * T + 2 * r, 6);
    // The parent base still spans x ∈ [0, 50], so the overall bbox starts at 0;
    // the return leg (reaching x = 50 − L) is verified by the volume above.
    expect(b.xMin).toBeCloseTo(0, 6);
  });

  it('teardrop: β=180°+γ (γ default 30°, or derived from gap) — exact volume and BA', async () => {
    // default γ = 30°
    const base = await basePart();
    const vol0 = measureVolume(base.solid!);
    const r = 2;
    const length = 6;
    const h = await hem(base, {
      region: 'base',
      side: 'xmax',
      type: 'teardrop',
      radius: r,
      length,
      rule,
    });
    expect(h.ok).toBe(true);
    if (!h.ok) return;
    const part = h.value;
    expect(singleSolid(part)).toBe(true);
    expect(isValid(part.solid!)).toBe(true);
    const beta = 180 + 30;
    const expectedArea = curlArea(r, T, (beta * Math.PI) / 180) + length * T;
    expect(measureVolume(part.solid!) - vol0).toBeCloseTo(expectedArea * 30, 4);
    const f = part.hems![0]!;
    expect(f.segments[0]?.angleDeg).toBeCloseTo(beta, 9);
    expect(f.segments[0]?.dev).toBeCloseTo(BA(beta, r), 9);
    expect(f.developedLength).toBeCloseTo(BA(beta, r) + length, 9);
    expect(f.subBends).toHaveLength(1);

    // gap-derived γ: radius 2, gap 3 → cos γ = 3/2 − 1 = 0.5 → γ = 60°.
    // Keep the return leg short (L=2) so it clears the parent top (z = T): with
    // β = 240° the leg descends at sin 240° = −√3/2, so L·√3/2 must stay < 3.
    const length2 = 2;
    const h2 = await hem(base, {
      region: 'base',
      side: 'xmax',
      type: 'teardrop',
      radius: r,
      gap: 3,
      length: length2,
      rule,
    });
    expect(h2.ok, h2.ok ? '' : JSON.stringify(h2.error)).toBe(true);
    if (!h2.ok) return;
    const f2 = h2.value.hems![0]!;
    expect(f2.segments[0]?.angleDeg).toBeCloseTo(240, 9);
    expect(f2.developedLength).toBeCloseTo(BA(240, r) + length2, 9);
    const beta2 = (240 * Math.PI) / 180;
    expect(measureVolume(h2.value.solid!) - vol0).toBeCloseTo(
      (curlArea(r, T, beta2) + length2 * T) * 30,
      4
    );
  });

  it('rolled: β=270°, no return leg — exact volume, BA and bbox', async () => {
    const base = await basePart();
    const vol0 = measureVolume(base.solid!);
    const r = 2;
    const h = await hem(base, { region: 'base', side: 'xmax', type: 'rolled', radius: r, rule });
    expect(h.ok).toBe(true);
    if (!h.ok) return;
    const part = h.value;
    expect(singleSolid(part)).toBe(true);
    expect(isValid(part.solid!)).toBe(true);

    const betaRad = (3 * Math.PI) / 2;
    const expectedArea = curlArea(r, T, betaRad);
    expect(measureVolume(part.solid!) - vol0).toBeCloseTo(expectedArea * 30, 4);

    const f = part.hems![0]!;
    expect(f.returnLength).toBe(0);
    expect(f.subBends).toHaveLength(1);
    expect(f.segments).toHaveLength(1);
    expect(f.segments[0]?.angleDeg).toBeCloseTo(270, 9);
    expect(f.developedLength).toBeCloseTo(BA(270, r), 9);

    // Rolled 270° ends pointing back down (tangent −z): the inner end sits at
    // (−r, T+r), so the curl wraps back over the parent by r + T from the edge.
    // The parent base still spans x ∈ [0, 50], so the overall bbox starts at 0.
    const b = getBounds(part.solid!);
    expect(b.xMax).toBeCloseTo(50 + r + T, 6);
    expect(b.xMin).toBeCloseTo(0, 6);
    expect(b.zMax).toBeCloseTo(T + r + (r + T), 6);
  });

  it('unfolds each hem type with the exact developed strip and one bend line', async () => {
    const cases: { spec: HemSpec; beta: number; r: number; L: number }[] = [
      { spec: { region: 'base', side: 'xmax', type: 'closed', rule }, beta: 180, r: T / 2, L: 0 },
      { spec: { region: 'base', side: 'xmax', type: 'open', gap: 2, length: 5, rule }, beta: 180, r: 1, L: 5 },
      { spec: { region: 'base', side: 'xmax', type: 'teardrop', radius: 2, length: 5, rule }, beta: 210, r: 2, L: 5 },
      { spec: { region: 'base', side: 'xmax', type: 'rolled', radius: 2, rule }, beta: 270, r: 2, L: 0 },
    ];
    for (const c of cases) {
      const base = await basePart();
      const h = await hem(base, c.spec);
      expect(h.ok, `hem ${c.spec.type}: ${h.ok ? '' : JSON.stringify(h.error)}`).toBe(true);
      if (!h.ok) continue;
      const flatRes = unfold(h.value);
      expect(flatRes.ok, `unfold ${c.spec.type}`).toBe(true);
      if (!flatRes.ok) continue;
      const flat = flatRes.value;
      const baseArea = 50 * 30;
      const stripLen = BA(c.beta, c.r) + c.L;
      expect(flat.pattern.developedArea, `${c.spec.type} area`).toBeCloseTo(baseArea + stripLen * 30, 6);
      expect(flat.pattern.bendLines).toHaveLength(1);
      expect(flat.pattern.bendLines[0]?.id).toBe(h.value.hems![0]!.subBends[0]);
      expect(flat.pattern.bendLines[0]?.direction).toBe('up');
      expect(flat.pattern.bendLines[0]?.angleDeg).toBeCloseTo(c.beta, 9);
    }
  });

  it('rejects radius <= 0 with INVALID_BEND_RADIUS', async () => {
    for (const bad of [0, -1, Number.NaN]) {
      const h = await hem(await basePart(), { region: 'base', side: 'xmax', type: 'closed', radius: bad, rule });
      expect(h.ok).toBe(false);
      if (!h.ok) expect(h.error.code).toBe('INVALID_BEND_RADIUS');
    }
  });

  it('rejects gap <= 0 (or unreachable teardrop gap) with INVALID_HEM_GAP', async () => {
    for (const bad of [0, -2, Number.NaN]) {
      const h = await hem(await basePart(), { region: 'base', side: 'xmax', type: 'open', gap: bad, length: 5, rule });
      expect(h.ok).toBe(false);
      if (!h.ok) expect(h.error.code).toBe('INVALID_HEM_GAP');
    }
    // teardrop gap must lie in (0, 2r]: gap 5 > 2·2
    const td = await hem(await basePart(), { region: 'base', side: 'xmax', type: 'teardrop', radius: 2, gap: 5, length: 5, rule });
    expect(td.ok).toBe(false);
    if (!td.ok) expect(td.error.code).toBe('INVALID_HEM_GAP');
  });

  it('rejects a closed hem with length > 0 and negative open/teardrop length', async () => {
    const closed = await hem(await basePart(), { region: 'base', side: 'xmax', type: 'closed', length: 3, rule });
    expect(closed.ok).toBe(false);
    if (!closed.ok) expect(closed.error.code).toBe('INVALID_HEM_LENGTH');
    const open = await hem(await basePart(), { region: 'base', side: 'xmax', type: 'open', length: -1, gap: 2, rule });
    expect(open.ok).toBe(false);
    if (!open.ok) expect(open.error.code).toBe('INVALID_HEM_LENGTH');
    const tear = await hem(await basePart(), { region: 'base', side: 'xmax', type: 'teardrop', length: -1, radius: 2, rule });
    expect(tear.ok).toBe(false);
    if (!tear.ok) expect(tear.error.code).toBe('INVALID_HEM_LENGTH');
  });
});