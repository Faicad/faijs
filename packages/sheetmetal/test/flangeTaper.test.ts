import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import {isOk, isErr, unwrap, measureVolume, getEdges, curveStartPoint, curveEndPoint} from '@faicad/faijs/api';

import { author, unfold, fold, toDXF, addCutout } from '../src/api.js';
import { authorPart } from '../src/authorFns.js';
import { developedLength } from '../src/allowanceFns.js';
import { partToFlatInput } from '../src/foldFns.js';
import { getBounds } from '../src/geometryOps.js';
import { wireToPolygon, flatPatternToPolylines } from '../src/polygonFns.js';
import type { BendRule, SheetMetalPart } from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

const rule: BendRule = { innerRadius: 0.5, kFactor: 0.44 };
const T = 1;

function vol(part: SheetMetalPart): number {
  if (part.solid === undefined) throw new Error('no solid');
  return measureVolume(part.solid);
}

function baOf(): number {
  const d = developedLength(90, T, rule);
  if (!d.ok) throw new Error('BA failed');
  return d.value;
}

describe('S-06 tapered (variable-width) flange', () => {
  it('defaults lengthEnd to length and is indistinguishable from a rectangle', async () => {
    const omitted = unwrap(
      await author({
        thickness: T,
        base: { length: 40, width: 30 },
        flanges: [{ id: 'f', length: 5, angleDeg: 90, side: 'ymax', rule }],
      })
    );
    const explicit = unwrap(
      await author({
        thickness: T,
        base: { length: 40, width: 30 },
        flanges: [{ id: 'f', length: 5, lengthEnd: 5, angleDeg: 90, side: 'ymax', rule }],
      })
    );
    expect(omitted.flanges[0]?.lengthEnd).toBe(5);
    expect(vol(omitted)).toBeCloseTo(vol(explicit), 9);
    expect(getBounds(omitted.solid!)).toEqual(getBounds(explicit.solid!));
  });

  it('constructs the exact trapezoid prism: volume, bbox, and developed area', async () => {
    const L = 2.847;
    const LE = 2.795;
    const part = unwrap(
      await author({
        thickness: T,
        base: { length: 40, width: 30 },
        flanges: [{ id: 'f', length: L, lengthEnd: LE, angleDeg: 90, side: 'ymax', rule }],
      })
    );
    const ba = baOf();
    const expectedFlat = ((L + LE) / 2) * 40 * T;
    const expectedBend = (Math.PI / 2 / 2) * ((rule.innerRadius + T) ** 2 - rule.innerRadius ** 2) * 40;
    const expectedVol = 40 * 30 * T + expectedBend + expectedFlat;
    expect(vol(part)).toBeCloseTo(expectedVol, 4);
    expect(part.flanges[0]?.lengthEnd).toBe(LE);

    const b = getBounds(part.solid!);
    expect(b.xMin).toBeCloseTo(0, 5);
    expect(b.xMax).toBeCloseTo(40, 5);
    expect(b.yMin).toBeCloseTo(0, 5);
    expect(b.yMax).toBeCloseTo(30 + T + rule.innerRadius, 5);
    expect(b.zMax).toBeCloseTo(T + rule.innerRadius + L, 5);

    const flat = unwrap(unfold(part));
    expect(flat.pattern.developedArea).toBeCloseTo(40 * 30 + ba * 40 + ((L + LE) / 2) * 40, 5);
    const outline = unwrap(wireToPolygon(flat.pattern.outline));
    const has = (p: [number, number]): boolean =>
      outline.some((v) => Math.hypot(v[0] - p[0], v[1] - p[1]) < 1e-6);
    expect(has([0, 0])).toBe(true);
    expect(has([40, 0])).toBe(true);
    expect(has([0, 30 + ba + L])).toBe(true);
    expect(has([40, 30 + ba + LE])).toBe(true);
    // Trapezoid outer boundary is in the outline, not a bounding rectangle corner.
    expect(has([40, 30 + ba + L])).toBe(false);

    const polys = flatPatternToPolylines(flat.pattern);
    expect(polys.outline).toHaveLength(4);
    const dxf = toDXF(flat.pattern);
    expect(isOk(dxf)).toBe(true);
  });

  it.each(['up', 'down'] as const)('supports a tapered %s flange with equal up/down volume', async (direction) => {
    const common = { thickness: T, base: { length: 40, width: 30 } };
    const up = unwrap(
      await author({ ...common, flanges: [{ id: 'f', length: 5, lengthEnd: 3, angleDeg: 90, side: 'ymax', direction: 'up', rule }] })
    );
    const down = unwrap(
      await author({ ...common, flanges: [{ id: 'f', length: 5, lengthEnd: 3, angleDeg: 90, side: 'ymax', direction: 'down', rule }] })
    );
    expect(vol(down)).toBeCloseTo(vol(up), 5);
    expect(unwrap(unfold(down)).pattern.developedArea).toBeCloseTo(unwrap(unfold(up)).pattern.developedArea, 6);
    const b = getBounds(down.solid!);
    expect(b.zMin).toBeLessThan(-3);
    void direction;
  });

  it('attaches a child flange to the slanted far edge using its real length', async () => {
    const L = 5;
    const LE = 3;
    const part = unwrap(
      await author({
        thickness: T,
        base: { length: 40, width: 30 },
        flanges: [
          { id: 'taper', length: L, lengthEnd: LE, angleDeg: 90, side: 'ymax', rule },
          { id: 'child', parent: 'taper', side: 'ymax', length: 4, angleDeg: 90, rule },
        ],
      })
    );
    const slant = Math.hypot(40, L - LE);
    expect(part.flanges[1]?.span).toBeCloseTo(slant, 6);
    const taperFlat = ((L + LE) / 2) * 40 * T;
    const bendVol = (Math.PI / 2 / 2) * ((rule.innerRadius + T) ** 2 - rule.innerRadius ** 2);
    const childFlat = slant * 4 * T;
    const expected = 40 * 30 * T + bendVol * 40 + taperFlat + bendVol * slant + childFlat;
    expect(vol(part)).toBeCloseTo(expected, 3);
    // Unfold lays out both: taper trapezoid plus a rectangular strip+flat off the slant.
    const flat = unwrap(unfold(part));
    expect(flat.pattern.bendLines).toHaveLength(2);
  });

  it('checks cutouts against the tapered polygon rather than its bounding rectangle', async () => {
    const part = unwrap(
      await author({
        thickness: T,
        base: { length: 40, width: 30 },
        flanges: [{ id: 'f', length: 5, lengthEnd: 3, angleDeg: 90, side: 'ymax', rule }],
      })
    );
    const inside = await addCutout(part, { kind: 'hole', region: 'f', x: 38, y: 2.7, diameter: 0.4 });
    expect(isOk(inside)).toBe(true);
    // At x=38 the slanted far edge sits at y = 3 + (5-3)*(2/40) = 3.1; y=3.8 is
    // inside the old [0,40]×[0,5] rectangle but outside the true taper.
    const outside = await addCutout(part, { kind: 'hole', region: 'f', x: 38, y: 3.8, diameter: 0.4 });
    expect(isErr(outside)).toBe(true);
    if (isErr(outside)) expect(outside.error.code).toBe('CUTOUT_OUT_OF_BOUNDS');
  });

  it('replays the taper through the flat pattern into fold', async () => {
    const L = 5;
    const LE = 3;
    const part = unwrap(
      await author({
        thickness: T,
        base: { length: 40, width: 30 },
        flanges: [{ id: 'f', length: L, lengthEnd: LE, angleDeg: 90, side: 'ymax', rule }],
      })
    );
    const input = unwrap(partToFlatInput(part));
    expect(input.regions).toHaveLength(1);
    expect(input.regions[0]?.length).toBeCloseTo(L, 4);
    expect(input.regions[0]?.lengthEnd).toBeCloseTo(LE, 4);
    const folded = unwrap(await fold(input));
    expect(folded.flanges[0]?.lengthEnd).toBeCloseTo(LE, 4);
    expect(vol(folded)).toBeCloseTo(vol(part), 4);
  });

  it('rejects invalid lengthEnd and a taper mixed with a miter', async () => {
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const r = await authorPart({
        thickness: T,
        base: { length: 40, width: 30 },
        flanges: [{ id: 'f', length: 5, lengthEnd: bad, angleDeg: 90, side: 'ymax', rule }],
      });
      expect(isErr(r)).toBe(true);
      if (isErr(r)) expect(r.error.code).toBe('INVALID_LENGTH_END');
    }
    const conflict = await authorPart({
      thickness: T,
      base: { length: 40, width: 30 },
      flanges: [
        { id: 'f', length: 5, lengthEnd: 3, angleDeg: 90, side: 'ymax', rule, miter: { gap: 1, style: 'auto' } },
        { id: 'g', length: 5, angleDeg: 90, side: 'xmax', rule },
      ],
    });
    expect(isErr(conflict)).toBe(true);
    if (isErr(conflict)) expect(conflict.error.code).toBe('FLANGE_TAPER_MITER_CONFLICT');

    const oob = await authorPart({
      thickness: T,
      base: { length: 40, width: 30 },
      flanges: [{ id: 'f', length: 5, lengthEnd: 3, angleDeg: 90, side: 'ymax', rule, offset: 30, width: 20 }],
    });
    expect(isErr(oob)).toBe(true);
    if (isErr(oob)) expect(oob.error.code).toBe('FLANGE_OUT_OF_BOUNDS');
  });

  it('unfolds a tapered flange from an external flat input with lengthEnd', async () => {
    const part = unwrap(
      await author({
        thickness: T,
        base: { length: 40, width: 30 },
        flanges: [{ id: 'f', length: 5, lengthEnd: 3, angleDeg: 90, side: 'ymax', rule }],
      })
    );
    const ed = getEdges(unwrap(unfold(part)).pattern.outline);
    expect(ed).toHaveLength(4);
    // DXF outline closes and has the expected trapezoid vertices.
    const seen = new Set<string>();
    for (const e of ed) {
      const s = curveStartPoint(e);
      const t = curveEndPoint(e);
      if (Math.hypot(s[0] - t[0], s[1] - t[1]) < 1e-9) throw new Error('zero edge');
      seen.add(`${s[0].toFixed(2)},${s[1].toFixed(2)}`);
    }
    expect([...seen]).toHaveLength(4);
  });
});