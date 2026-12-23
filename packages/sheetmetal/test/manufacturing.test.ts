import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import { authorPart } from '../src/authorFns.js';
import { addHole } from '../src/cutoutFns.js';
import { unfold } from '../src/unfoldFns.js';
import { report } from '../src/api.js';
import { validatePart } from '../src/validateFns.js';
import { nest, nestToDXF } from '../src/nestFns.js';
import { flatPatternToDXF } from '../src/dxfFns.js';
import type { BendRule, FlatPattern, Loop2D, SheetMetalPart, Wire } from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

const rule: BendRule = { innerRadius: 2, kFactor: 0.44 };
const T = 2;

async function lPart(): Promise<SheetMetalPart> {
  const p = await authorPart({
    thickness: T,
    base: { length: 40, width: 30 },
    flanges: [{ id: 'f1', length: 10, angleDeg: 90, rule, side: 'xmax' }],
  });
  if (!p.ok) throw new Error(JSON.stringify(p.error));
  return p.value;
}

describe('P5 report fields', () => {
  it('adds innerRadius / BA / developedLength alongside the legacy bend fields', async () => {
    const part = await lPart();
    const rep = report(part);
    expect(rep.ok, rep.ok ? '' : JSON.stringify(rep.error)).toBe(true);
    if (!rep.ok) return;
    const b = rep.value.bends[0]!;
    expect(b.innerRadius).toBe(rule.innerRadius);
    expect(b.radius).toBe(b.innerRadius);
    expect(b.BA).toBeCloseTo(b.allowance, 9);
    expect(b.developedLength).toBeCloseTo(b.allowance + b.flatLength, 9);
    expect(b.direction).toBe('up');
    expect(b.angleDeg).toBeCloseTo(90, 9);
  });
});

describe('P5 validate checks', () => {
  it('flags cutouts closer than the minimum web (CUTOUT_SPACING)', async () => {
    let part = await lPart();
    const a = await addHole(part, 'base', 10, 10, 6);
    if (!a.ok) throw new Error('hole a');
    // Second hole centre 7 apart with Ø6 → edge gap 1 < T=2.
    const b = await addHole(a.value, 'base', 17, 10, 6);
    if (!b.ok) throw new Error('hole b');
    part = b.value;
    const warnings = validatePart(part).filter((w) => w.code === 'CUTOUT_SPACING');
    expect(warnings.length).toBeGreaterThanOrEqual(1);
  });

  it('flags a hole closer to a bend line than 2×T (HOLE_TO_BEND)', async () => {
    const base = await lPart();
    const holed = await addHole(base, 'base', 37.5, 15, 4);
    expect(holed.ok, holed.ok ? '' : JSON.stringify(holed.error)).toBe(true);
    if (!holed.ok) return;
    const warnings = validatePart(holed.value).filter((w) => w.code === 'HOLE_TO_BEND');
    expect(warnings.length).toBeGreaterThanOrEqual(1);
  });
});

describe('P5 nest accepts Loop2D', () => {
  const rect: Loop2D = [
    { kind: 'line', start: [0, 0], end: [20, 0] },
    { kind: 'line', start: [20, 0], end: [20, 10] },
    { kind: 'line', start: [20, 10], end: [0, 10] },
    { kind: 'line', start: [0, 10], end: [0, 0] },
  ];

  it('packs a Loop2D and emits DXF for the nested sheet', async () => {
    const r = nest([rect], { sheet: { width: 50, height: 30 } });
    expect(r.ok, r.ok ? '' : JSON.stringify(r.error)).toBe(true);
    if (!r.ok) return;
    expect(r.value.sheets[0]?.placements).toHaveLength(1);
    expect(r.value.unplaced).toHaveLength(0);
    const dxf = nestToDXF(r.value, [rect], 0);
    expect(dxf.ok, dxf.ok ? '' : JSON.stringify(dxf.error)).toBe(true);
    if (dxf.ok) expect(dxf.value).toContain('OUTLINE');
  });
});

describe('P5 DXF ARC / SPLINE / layers', () => {
  it('emits ARC, SPLINE and CIRCLE entities and the five fabrication layers', () => {
    const outline: Loop2D = [
      { kind: 'line', start: [0, 0], end: [20, 0] },
      { kind: 'arc', center: [20, 5], radius: 5, start: [20, 0], end: [20, 10], mid: [25, 5], ccw: true },
      { kind: 'line', start: [20, 10], end: [10, 10] },
      {
        kind: 'bspline',
        points: [
          [10, 10],
          [6, 8],
          [4, 4],
          [0, 0],
        ],
        start: [10, 10],
        end: [0, 0],
      },
    ];
    const circle: Loop2D = [
      {
        kind: 'arc',
        center: [8, 5],
        radius: 2,
        start: [10, 5],
        end: [10, 5],
        mid: [6, 5],
        ccw: false,
      },
    ];
    const pattern = {
      outline: undefined as unknown as Wire,
      bendLines: [],
      holes: [],
      formCuts: [],
      formMarkers: [],
      formHinges: [],
      loftedDevelopments: [],
      developedArea: 100,
      loops: [outline],
      holeLoops: [circle],
    } as unknown as FlatPattern;
    const r = flatPatternToDXF(pattern);
    expect(r.ok, r.ok ? '' : JSON.stringify(r.error)).toBe(true);
    if (!r.ok) return;
    expect(r.value).toContain('ARC');
    expect(r.value).toContain('SPLINE');
    expect(r.value).toContain('CIRCLE');
    expect(r.value).toContain('OUTLINE');
    expect(r.value).toContain('HOLES');
    expect(r.value).toContain('BEND_LINES');
    expect(r.value).toContain('FORM_CUTS');
    expect(r.value).toContain('TEXT');
  });

  it('unfolds a round hole to a HOLES circle in the DXF', async () => {
    const part = await addHole(await lPart(), 'base', 20, 15, 6);
    if (!part.ok) throw new Error('hole');
    const flat = unfold(part.value);
    if (!flat.ok) throw new Error('unfold');
    const r = flatPatternToDXF(flat.value.pattern);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value).toContain('HOLES');
      expect(r.value).toContain('CIRCLE');
    }
  });
});