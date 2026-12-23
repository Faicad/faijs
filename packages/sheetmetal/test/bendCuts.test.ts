import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import { isValid, isSolid, getSolids, measureVolume } from '@faicad/faijs/api';
import { authorPart } from '../src/authorFns.js';
import { addBendCuts } from '../src/author/bendCuts.js';
import { unfold } from '../src/unfoldFns.js';
import { sheetMetal } from '../src/facade.js';
import type { BendRule, SheetMetalPart } from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

const T = 1;
const K = 0.44;
const rule: BendRule = { innerRadius: 1, kFactor: K };

async function lPart(): Promise<SheetMetalPart> {
  const res = await authorPart({
    thickness: T,
    base: { length: 40, width: 30 },
    flanges: [{ id: 'f1', length: 20, angleDeg: 90, rule, side: 'xmax' }],
  });
  if (!res.ok) throw new Error('author failed');
  return res.value;
}

const BA = (deg: number, r: number) => ((deg * Math.PI) / 180) * (r + K * T);

describe('P3 addBendCuts', () => {
  it('cuts both bend-band ends exactly: volume, ranges, valid single solid', async () => {
    const part = await lPart();
    const v0 = measureVolume(part.solid!);
    const width = 1;
    const res = await addBendCuts(part, { flangeId: 'f1', width });
    expect(res.ok, res.ok ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    const out = res.value;
    expect(isValid(out.solid!)).toBe(true);
    expect(getSolids(out.solid!).length === 1 || isSolid(out.solid!)).toBe(true);

    const f = out.bendCuts![0]!;
    expect(f.flangeId).toBe('f1');
    expect(f.width).toBe(width);
    expect(f.ranges).toHaveLength(2);
    expect(f.ranges[0]![0]).toBeCloseTo(0, 9);
    expect(f.ranges[0]![1]).toBeCloseTo(width, 9);
    expect(f.ranges[1]![0]).toBeCloseTo(30 - width, 9);
    expect(f.ranges[1]![1]).toBeCloseTo(30, 9);
    expect(f.removedArea).toBeCloseTo(2 * width * BA(90, rule.innerRadius), 9);

    // The cut removes material from the bend zone (and the adjacent corner sliver):
    // the volume must drop, and both ends cut the same amount.
    const dv = v0 - measureVolume(out.solid!);
    expect(dv).toBeGreaterThan(1);
    const single = await addBendCuts(part, { flangeId: 'f1', width, ends: 'start' });
    expect(single.ok).toBe(true);
    if (!single.ok) return;
    const dvOne = v0 - measureVolume(single.value.solid!);
    expect(dvOne).toBeGreaterThan(0.5);
    expect(dv).toBeCloseTo(2 * dvOne, 2);
  });

  it('cuts a single end and defaults width to thickness', async () => {
    const part = await lPart();
    const res = await addBendCuts(part, { flangeId: 'f1', ends: 'start' });
    expect(res.ok, res.ok ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    const f = res.value.bendCuts![0]!;
    expect(f.width).toBe(T);
    expect(f.ranges).toEqual([[0, T]]);
    expect(f.removedArea).toBeCloseTo(T * BA(90, rule.innerRadius), 9);
  });

  it('unfolds with the bend-band slices removed from the outline and area', async () => {
    const part = await lPart();
    const cut = await addBendCuts(part, { flangeId: 'f1', width: 2, ends: 'end' });
    expect(cut.ok).toBe(true);
    if (!cut.ok) return;
    const flat = unfold(cut.value);
    expect(flat.ok, flat.ok ? '' : JSON.stringify(flat.error)).toBe(true);
    if (!flat.ok) return;
    const dev = BA(90, rule.innerRadius);
    const expected = 40 * 30 + (dev + 20) * 30 - 2 * 2 * dev;
    expect(Math.abs(flat.value.pattern.developedArea - expected) / expected).toBeLessThan(1e-6);
    expect(flat.value.pattern.bendLines).toHaveLength(1);
  });

  it('facade exposes bendCuts()', async () => {
    const handle = await sheetMetal({ length: 40, width: 30 }, T)
      .flange({ id: 'f1', length: 20, angleDeg: 90, rule, side: 'xmax' })
      .bendCuts({ flangeId: 'f1', width: 1 });
    const p = handle.part;
    expect((p.bendCuts ?? []).length).toBe(1);
    expect(handle.unfold().pattern.bendLines.length).toBe(1);
  });

  it('rejects invalid inputs with the contract error codes', async () => {
    const part = await lPart();
    const noSolid = await addBendCuts({ ...part, solid: undefined }, { flangeId: 'f1' });
    expect(noSolid.ok).toBe(false);
    if (!noSolid.ok) expect(noSolid.error.code).toBe('NO_SOLID');

    const unknown = await addBendCuts(part, { flangeId: 'nope' });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe('UNKNOWN_FLANGE');

    const badWidth = await addBendCuts(part, { flangeId: 'f1', width: 0 });
    expect(badWidth.ok).toBe(false);
    if (!badWidth.ok) expect(badWidth.error.code).toBe('INVALID_BENDCUTS_WIDTH');

    const tooWide = await addBendCuts(part, { flangeId: 'f1', width: 30 });
    expect(tooWide.ok).toBe(false);
    if (!tooWide.ok) expect(tooWide.error.code).toBe('INVALID_BENDCUTS_WIDTH');

    const badId = await addBendCuts(part, { flangeId: 'f1', id: 'a::b' });
    expect(badId.ok).toBe(false);
    if (!badId.ok) expect(badId.error.code).toBe('INVALID_BENDCUTS_ID');

    const first = await addBendCuts(part, { flangeId: 'f1', id: 'bc1' });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const dup = await addBendCuts(first.value, { flangeId: 'f1', id: 'bc1' });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.error.code).toBe('DUPLICATE_BENDCUTS');

    const curved = await addBendCuts(
      { ...part, curvedFlanges: [{ id: 'cf1' } as never] },
      { flangeId: 'cf1' }
    );
    expect(curved.ok).toBe(false);
    if (!curved.ok) expect(curved.error.code).toBe('CURVED_BEND_UNSUPPORTED');
  });
});