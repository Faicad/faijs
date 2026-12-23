import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import { isValid, isSolid, getSolids } from '@faicad/faijs/api';
import { authorPart } from '../src/authorFns.js';
import { addJunction } from '../src/author/junction.js';
import { unfold } from '../src/unfoldFns.js';
import { getBounds } from '../src/geometryOps.js';
import { sheetMetal } from '../src/facade.js';
import type { BendRule, SheetMetalPart } from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

const T = 1;
const K = 0.44;
const rule: BendRule = { innerRadius: 1, kFactor: K };
const BA90 = ((90 * Math.PI) / 180) * (rule.innerRadius + K * T);

async function lCornerPart(): Promise<SheetMetalPart> {
  const res = await authorPart({
    thickness: T,
    base: { length: 40, width: 30 },
    flanges: [
      { id: 'f1', length: 20, angleDeg: 90, rule, side: 'xmax' },
      { id: 'f2', length: 15, angleDeg: 90, rule, side: 'ymax' },
    ],
  });
  if (!res.ok) throw new Error('author failed');
  return res.value;
}

describe('P3 addJunction (closed corner)', () => {
  it('fuses a corner post at the shared base corner: bbox, valid solid, recorded feature', async () => {
    const part = await lCornerPart();
    const res = await addJunction(part, { flangeA: 'f1', flangeB: 'f2' });
    expect(res.ok, res.ok ? '' : JSON.stringify(res.error)).toBe(true);
    if (!res.ok) return;
    const out = res.value;
    expect(isValid(out.solid!)).toBe(true);
    expect(getSolids(out.solid!).length === 1 || isSolid(out.solid!)).toBe(true);
    const j = out.junctions![0]!;
    const extend = rule.innerRadius + T;
    expect(j.flangeA).toBe('f1');
    expect(j.flangeB).toBe('f2');
    expect(j.post[0]).toBeCloseTo(40 - T, 9);
    expect(j.post[1]).toBeCloseTo(30 - T, 9);
    expect(j.post[2]).toBeCloseTo(40 + extend, 9);
    expect(j.post[3]).toBeCloseTo(30 + extend, 9);
    expect(j.flatArea).toBeCloseTo((T + extend) ** 2 - T * T, 9);
    expect(j.flatRect).toEqual(j.post);

    const b0 = getBounds(part.solid!);
    const b = getBounds(out.solid!);
    expect(b.xMax).toBeCloseTo(40 + extend, 6);
    expect(b.yMax).toBeCloseTo(30 + extend, 6);
    // The post stays within the existing flange height envelope.
    expect(b.zMax).toBeCloseTo(b0.zMax, 6);
  });

  it('unfold adds the post rectangle and area to the flat pattern', async () => {
    const part = await lCornerPart();
    const res = await addJunction(part, { flangeA: 'f1', flangeB: 'f2' });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const flat = unfold(res.value);
    expect(flat.ok, flat.ok ? '' : JSON.stringify(flat.error)).toBe(true);
    if (!flat.ok) return;
    const area = 40 * 30 + (BA90 + 20) * 30 + (BA90 + 15) * 40 + res.value.junctions![0]!.flatArea;
    expect(Math.abs(flat.value.pattern.developedArea - area) / area).toBeLessThan(1e-6);
    expect(flat.value.pattern.bendLines).toHaveLength(2);
  });

  it('facade exposes junction()', async () => {
    const handle = await sheetMetal({ length: 40, width: 30 }, T)
      .flange({ id: 'f1', length: 20, angleDeg: 90, rule, side: 'xmax' })
      .flange({ id: 'f2', length: 15, angleDeg: 90, rule, side: 'ymax' })
      .junction({ flangeA: 'f1', flangeB: 'f2' });
    expect((handle.part.junctions ?? []).length).toBe(1);
  });

  it('rejects invalid inputs with the contract error codes', async () => {
    const part = await lCornerPart();
    const noSolid = await addJunction({ ...part, solid: undefined }, { flangeA: 'f1', flangeB: 'f2' });
    expect(noSolid.ok).toBe(false);
    if (!noSolid.ok) expect(noSolid.error.code).toBe('NO_SOLID');

    const unknown = await addJunction(part, { flangeA: 'f1', flangeB: 'missing' });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe('UNKNOWN_FLANGE');

    const same = await addJunction(part, { flangeA: 'f1', flangeB: 'f1' });
    expect(same.ok).toBe(false);
    if (!same.ok) expect(same.error.code).toBe('INVALID_JUNCTION');

    const badId = await addJunction(part, { flangeA: 'f1', flangeB: 'f2', id: 'x::y' });
    expect(badId.ok).toBe(false);
    if (!badId.ok) expect(badId.error.code).toBe('INVALID_JUNCTION_ID');

    // Two parallel flanges on the same side: parallel axes.
    const parallel = await authorPart({
      thickness: T,
      base: { length: 40, width: 30 },
      flanges: [
        { id: 'a', length: 20, angleDeg: 90, rule, side: 'xmax', offset: 0, width: 14 },
        { id: 'b', length: 20, angleDeg: 90, rule, side: 'xmax', offset: 16, width: 14 },
      ],
    });
    expect(parallel.ok).toBe(true);
    if (!parallel.ok) return;
    const par = await addJunction(parallel.value, { flangeA: 'a', flangeB: 'b' });
    expect(par.ok).toBe(false);
    if (!par.ok) expect(par.error.code).toBe('PARALLEL_FLANGES');

    // Non-90° flange: unsupported.
    const angled = await authorPart({
      thickness: T,
      base: { length: 40, width: 30 },
      flanges: [
        { id: 'f1', length: 20, angleDeg: 60, rule, side: 'xmax' },
        { id: 'f2', length: 15, angleDeg: 90, rule, side: 'ymax' },
      ],
    });
    expect(angled.ok).toBe(true);
    if (!angled.ok) return;
    const ang = await addJunction(angled.value, { flangeA: 'f1', flangeB: 'f2' });
    expect(ang.ok).toBe(false);
    if (!ang.ok) expect(ang.error.code).toBe('JUNCTION_UNSUPPORTED');

    // Duplicate junction.
    const first = await addJunction(part, { flangeA: 'f1', flangeB: 'f2' });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const dup = await addJunction(first.value, { flangeA: 'f2', flangeB: 'f1' });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.error.code).toBe('DUPLICATE_JUNCTION');
  });
});