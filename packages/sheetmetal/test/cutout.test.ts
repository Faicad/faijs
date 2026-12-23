import type { Wire } from '../src/types.js';
import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import {isOk, isErr, unwrap, measureVolume, getEdges, getFaces, getSurfaceType, curveStartPoint, curveEndPoint} from '@faicad/faijs/api';

import { author } from '../src/api.js';
import { addCutout, addCutouts, addHole, addSlot, addPolygonCutout } from '../src/cutoutFns.js';
import { unfold } from '../src/unfoldFns.js';
import { fold, partToFlatInput } from '../src/foldFns.js';
import { flatPatternToDXF } from '../src/dxfFns.js';
import type { BendRule, CutoutSpec, SheetMetalPart } from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

const rule: BendRule = { innerRadius: 2, kFactor: 0.44 };

async function basePart(): Promise<SheetMetalPart> {
  return unwrap(await author({ thickness: 1, base: { length: 40, width: 40 }, flanges: [] }));
}

async function flangePart(): Promise<SheetMetalPart> {
  return unwrap(
    await author({
      thickness: 1,
      base: { length: 40, width: 40 },
      flanges: [{ id: 'fy', length: 20, angleDeg: 90, rule, side: 'ymax' }],
    })
  );
}

function vol(part: SheetMetalPart): number {
  return measureVolume(part.solid ?? (() => { throw new Error('no solid'); })());
}

function centroid(wire: Wire): [number, number] {
  const pts = getEdges(wire).map((e) => curveStartPoint(e));
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p[0];
    cy += p[1];
  }
  return [cx / pts.length, cy / pts.length];
}

describe('addHole — circular hole on the base', () => {
  it('drops the volume by ~π(d/2)²·thickness and emits one interior loop', async () => {
    const base = await basePart();
    const v0 = vol(base);
    const holed = await addHole(base, 'base', 20, 20, 6);
    expect(isOk(holed)).toBe(true);
    if (!isOk(holed)) return;

    const drop = v0 - vol(holed.value);
    expect(drop).toBeCloseTo(Math.PI * 9 * 1, 0);

    const pattern = unwrap(unfold(holed.value)).pattern;
    expect(pattern.holes.length).toBe(1);
  });

  it('drops the developed area by the hole area and places the loop at the matching spot', async () => {
    const base = await basePart();
    const area0 = unwrap(unfold(base)).pattern.developedArea;
    const holed = unwrap(await addHole(base, 'base', 12, 28, 6));

    const pattern = unwrap(unfold(holed)).pattern;
    // V2 develops the hole from the solid's exact circular face (π·r²), tighter
    // than the 48-gon polyline recorded on the cutout feature.
    expect(area0 - pattern.developedArea).toBeCloseTo(Math.PI * 9, 6);

    // Base region developed frame is identity (origin 0, u=+X, v=+Y). V2 carries the
    // analytic circle on the hole loop: verify its centre and radius directly.
    const seg = pattern.holeLoops?.[0]?.[0];
    expect(seg?.kind).toBe('arc');
    if (seg?.kind === 'arc') {
      expect(seg.center[0]).toBeCloseTo(12, 6);
      expect(seg.center[1]).toBeCloseTo(28, 6);
      expect(seg.radius).toBeCloseTo(3, 6);
    }
  });
});

describe('addHole — hole on a folded flange', async () => {
  it('lands the cut on the flange face (same volume drop as a flat hole)', async () => {
    const part = await flangePart();
    const v0 = vol(part);
    const holed = await addHole(part, 'fy', 10, 10, 6);
    expect(isOk(holed)).toBe(true);
    if (!isOk(holed)) return;
    expect(v0 - vol(holed.value)).toBeCloseTo(Math.PI * 9 * 1, 0);
  });

  it('positions the developed loop at the flange location, not the base plane', async () => {
    const part = await flangePart();
    const holed = unwrap(await addHole(part, 'fy', 10, 10, 6));
    const pattern = unwrap(unfold(holed)).pattern;
    expect(pattern.holes.length).toBe(1);

    const [, cy] = centroid(pattern.holes[0] as Wire);
    // The flange develops past the base (width 40) + the developed bend strip, so
    // its hole sits well above y=40 — never on the base.
    expect(cy).toBeGreaterThan(40);
  });
});

describe('addSlot', async () => {
  it('rectangular slot drops volume by length·width·thickness', async () => {
    const base = await basePart();
    const v0 = vol(base);
    const slotted = await addSlot(base, 'base', { x: 20, y: 20, length: 12, width: 4 });
    expect(isOk(slotted)).toBe(true);
    if (!isOk(slotted)) return;
    expect(v0 - vol(slotted.value)).toBeCloseTo(12 * 4 * 1, 6);
  });

  it('obround slot drops volume by the stadium area', async () => {
    const base = await basePart();
    const v0 = vol(base);
    const slotted = await addSlot(base, 'base', { x: 20, y: 20, length: 12, width: 4, round: true });
    expect(isOk(slotted)).toBe(true);
    if (!isOk(slotted)) return;
    // Stadium = central rectangle (length−width)·width + a full circle of radius width/2.
    const expected = (12 - 4) * 4 + Math.PI * 2 * 2;
    expect(v0 - vol(slotted.value)).toBeCloseTo(expected, 0);
  });

  it('rotating an angled slot keeps the same removed volume', async () => {
    const base = await basePart();
    const v0 = vol(base);
    const slotted = unwrap(await addSlot(base, 'base', { x: 20, y: 20, length: 12, width: 4, angleDeg: 30 }));
    expect(v0 - vol(slotted)).toBeCloseTo(12 * 4 * 1, 6);
  });
});

describe('addPolygonCutout', async () => {
  it('drops volume by the polygon area·thickness', async () => {
    const base = await basePart();
    const v0 = vol(base);
    const tri = await addPolygonCutout(base, 'base', [
      [10, 10],
      [20, 10],
      [15, 18],
    ]);
    expect(isOk(tri)).toBe(true);
    if (!isOk(tri)) return;
    expect(v0 - vol(tri.value)).toBeCloseTo(0.5 * 10 * 8 * 1, 6);
  });
});

describe('cutout validation', async () => {
  it('rejects a cutout extending outside the region extent', async () => {
    const base = await basePart();
    const oob = await addHole(base, 'base', 39, 39, 6);
    expect(isErr(oob)).toBe(true);
    if (isErr(oob)) expect(oob.error.code).toBe('CUTOUT_OUT_OF_BOUNDS');
  });

  it('rejects an obround slot whose true arc crosses the region edge', async () => {
    // The vertices of the developed polyline stay inside (lowest y ≈ 0.0027), but
    // the arc that the tool cuts reaches y ≈ −0.0016.
    const base = await basePart();
    const oob = await addSlot(base, 'base', { x: 20, y: 2.26, length: 12, width: 4, angleDeg: 3.75, round: true });
    expect(isErr(oob)).toBe(true);
    if (isErr(oob)) expect(oob.error.code).toBe('CUTOUT_OUT_OF_BOUNDS');
  });

  it('accepts a hole that touches the region edge', async () => {
    const base = await basePart();
    const flush = await addHole(base, 'base', 20, 37, 6);
    expect(isOk(flush)).toBe(true);
  });

  it('rejects an unknown region', async () => {
    const base = await basePart();
    const bad = await addHole(base, 'nope', 20, 20, 6);
    expect(isErr(bad)).toBe(true);
    if (isErr(bad)) expect(bad.error.code).toBe('UNKNOWN_REGION');
  });

  it('guards against a slot that severs the part into multiple bodies', async () => {
    // A full-width slot spanning the whole base would split it in two.
    const base = await basePart();
    const sever = await addCutout(base, {
      kind: 'polygon',
      region: 'base',
      points: [
        [0, 18],
        [40, 18],
        [40, 22],
        [0, 22],
      ],
    });
    expect(isErr(sever)).toBe(true);
    if (isErr(sever)) expect(sever.error.code).toBe('CUTOUT_SEVERED_SOLID');
  });
});

describe('addPolygonCutout on a flange that folds down', () => {
  it.each(['up', 'down'] as const)('cuts a 10 x 4 window in a flange that folds %s', async (direction) => {
    const part = unwrap(
      await author({
        thickness: 1,
        base: { length: 100, width: 60 },
        flanges: [{ id: 'f', length: 10, angleDeg: 90, side: 'ymin', direction, rule: { innerRadius: 1, kFactor: 0.44 } }],
      })
    );
    const cutout = await addPolygonCutout(part, 'f', [[40, 3], [50, 3], [50, 7], [40, 7]]);
    expect(isOk(cutout)).toBe(true);
    if (!isOk(cutout)) return;
    const authored = part.solid;
    const windowed = cutout.value.solid;
    if (authored === undefined || windowed === undefined) throw new Error('missing solid');
    expect(vol(part) - measureVolume(windowed)).toBeCloseTo(10 * 4 * 1, 6);
  });
});

describe('round cutouts keep true curves in the solid', () => {
  async function curvedAndPlanar(part: SheetMetalPart): Promise<{ cylinders: number; planes: number }> {
    const types: string[] = [];
    for (const f of getFaces(part.solid ?? (() => { throw new Error('no solid'); })())) {
      const t = getSurfaceType(f);
      if (t.ok) types.push(t.value);
    }
    return {
      cylinders: types.filter((t) => t === 'cylinder').length,
      planes: types.filter((t) => t === 'plane').length,
    };
  }

  it('a hole adds one cylindrical face and removes π·r²·thickness', async () => {
    const base = await basePart();
    const holed = unwrap(await addHole(base, 'base', 20, 20, 6));
    expect(await curvedAndPlanar(holed)).toEqual({ cylinders: 1, planes: 6 });
    expect(vol(base) - vol(holed)).toBeCloseTo(Math.PI * 9 * 1, 6);
    // The developed loop stays a polyline, so the flat pattern and its DXF do not change.
    expect(holed.cutouts?.[0]?.loop).toHaveLength(48);
  });

  it('an obround slot adds two cylindrical faces and two planar faces', async () => {
    const base = await basePart();
    const slotted = unwrap(
      await addSlot(base, 'base', { x: 20, y: 20, length: 12, width: 4, angleDeg: 30, round: true })
    );
    expect(await curvedAndPlanar(slotted)).toEqual({ cylinders: 2, planes: 8 });
    expect(vol(base) - vol(slotted)).toBeCloseTo((8 * 4 + Math.PI * 4) * 1, 5);
  });

  it('an obround slot as wide as it is long is a circle', async () => {
    const base = await basePart();
    const slotted = unwrap(await addSlot(base, 'base', { x: 20, y: 20, length: 6, width: 6, round: true }));
    expect(vol(base) - vol(slotted)).toBeCloseTo(Math.PI * 9 * 1, 5);
  });

  it('accepts radians for the slot angle', async () => {
    const base = await basePart();
    const a = unwrap(await addSlot(base, 'base', { x: 20, y: 20, length: 12, width: 4, angleDeg: 30, round: true }));
    const b = unwrap(await addSlot(base, 'base', { x: 20, y: 20, length: 12, width: 4, angleRad: Math.PI / 6, round: true }));
    expect(vol(a)).toBeCloseTo(vol(b), 6);
  });
});

describe('addCutouts — many cutouts in one cut', () => {
  // A hole, an obround slot and a polygon on the base, a slot on the flange, and a hole
  // that overlaps the polygon.
  const specs: CutoutSpec[] = [
    { kind: 'hole', region: 'base', x: 8, y: 8, diameter: 5 },
    { kind: 'slot', region: 'base', x: 28, y: 10, length: 12, width: 4, angleDeg: 30, round: true },
    { kind: 'polygon', region: 'base', points: [[6, 24], [16, 24], [16, 32], [6, 32]] },
    { kind: 'slot', region: 'fy', x: 20, y: 10, length: 10, width: 4 },
    { kind: 'hole', region: 'base', x: 16, y: 28, diameter: 4 },
  ];

  it('gives the solid and the features of a chain of addCutout calls', async () => {
    const start = await flangePart();
    let chained = start;
    for (const spec of specs) chained = unwrap(await addCutout(chained, spec));
    const batched = unwrap(await addCutouts(start, specs));

    // The face count is not compared: a kernel can split faces in a different way
    // for one n-way cut and for a chain of cuts.
    expect(vol(batched)).toBeCloseTo(vol(chained), 5);
    expect(batched.cutouts).toEqual(chained.cutouts);
    // The Ø4 hole straddles the polygon cutout's edge, so the two cuts merge into
    // one interior loop: 5 cut features produce 4 hole loops.
    expect(unwrap(unfold(batched)).pattern.holes).toHaveLength(specs.length - 1);
  });

  it('returns the part for an empty list', async () => {
    const base = await basePart();
    const result = await addCutouts(base, []);
    expect(isOk(result)).toBe(true);
    if (isOk(result)) expect(result.value).toBe(base);
  });

  it('makes no cutout when one spec is outside its region', async () => {
    const base = await basePart();
    const bad = await addCutouts(base, [
      { kind: 'hole', region: 'base', x: 20, y: 20, diameter: 6 },
      { kind: 'hole', region: 'base', x: 39, y: 20, diameter: 6 },
    ]);
    expect(isErr(bad)).toBe(true);
    if (isErr(bad)) expect(bad.error.code).toBe('CUTOUT_OUT_OF_BOUNDS');
  });

  it('guards against a batch that severs the part', async () => {
    const base = await basePart();
    const sever = await addCutouts(base, [
      { kind: 'polygon', region: 'base', points: [[0, 18], [22, 18], [22, 22], [0, 22]] },
      { kind: 'polygon', region: 'base', points: [[18, 18], [40, 18], [40, 22], [18, 22]] },
    ]);
    expect(isErr(sever)).toBe(true);
    if (isErr(sever)) expect(sever.error.code).toBe('CUTOUT_SEVERED_SOLID');
  });

  it('fails on a missing solid before checking an empty list', async () => {
    const base = await basePart();
    const noSolid: SheetMetalPart = { ...base, solid: undefined };
    const result = await addCutouts(noSolid, []);
    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.code).toBe('NO_SOLID');
  });
});

describe('cutout round-trip', async () => {
  it('author hole on the base → partToFlatInput → fold preserves the volume', async () => {
    const holed = unwrap(await addHole(await basePart(), 'base', 20, 12, 6));
    const flatInput = unwrap(partToFlatInput(holed));
    expect(flatInput.baseCutouts?.length).toBe(1);

    const refolded = unwrap(await fold(flatInput));
    expect(refolded.cutouts?.length).toBe(1);
    expect(vol(refolded)).toBeCloseTo(vol(holed), 5);
  });

  it('author hole on a flange → partToFlatInput → fold preserves the volume', async () => {
    const holed = unwrap(await addHole(await flangePart(), 'fy', 20, 10, 6));
    const flatInput = unwrap(partToFlatInput(holed));
    const withCutout = flatInput.regions.filter((r) => (r.cutouts?.length ?? 0) > 0);
    expect(withCutout.length).toBe(1);

    const refolded = unwrap(await fold(flatInput));
    expect(vol(refolded)).toBeCloseTo(vol(holed), 5);
  });

  it('fails loudly rather than dropping a cutout whose region cannot be recovered', async () => {
    const holed = unwrap(await addHole(await flangePart(), 'fy', 20, 10, 6));
    const cutouts = holed.cutouts ?? [];
    const orphaned: SheetMetalPart = {
      ...holed,
      cutouts: cutouts.map((c) => ({ ...c, region: 'ghost-flange' })),
    };
    const result = partToFlatInput(orphaned);
    expect(isErr(result)).toBe(true);
    if (isErr(result)) expect(result.error.code).toBe('CUTOUT_REGION_UNMAPPED');
  });
});

describe('cutouts in DXF', async () => {
  it('writes each cutout loop on the HOLES layer', async () => {
    const holed = unwrap(await addHole(await basePart(), 'base', 20, 20, 6));
    const pattern = unwrap(unfold(holed)).pattern;
    const dxf = unwrap(flatPatternToDXF(pattern));
    expect(dxf).toContain('HOLES');
    // The analytic V2 hole loop is a full circle → DXF CIRCLE on HOLES; the outer
    // outline stays a closed LWPOLYLINE on OUTLINE.
    expect(dxf).toContain('CIRCLE');
    const polylineCount = dxf.split('LWPOLYLINE').length - 1;
    expect(polylineCount).toBeGreaterThanOrEqual(1);
  });
});
