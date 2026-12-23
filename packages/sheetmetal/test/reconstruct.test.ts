import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import { box, sphere } from '@faicad/faijs/api';
import { authorPart } from '../src/authorFns.js';
import { hem } from '../src/author/hem.js';
import { reconstructPart } from '../src/analyze/featureTree.js';
import { unfold } from '../src/unfoldFns.js';
import type { BendRule, SheetMetalPart, Solid } from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

const T = 1;
const rule: BendRule = { innerRadius: 1, kFactor: 0.44 };

async function makePart(kind: 'L' | 'U' | 'box' | 'hem' | 'taper'): Promise<SheetMetalPart> {
  const base = { thickness: T, base: { length: 100, width: 60 } };
  if (kind === 'L') {
    const p = await authorPart({
      ...base,
      flanges: [{ id: 'f1', length: 20, angleDeg: 90, rule, side: 'xmax' }],
    });
    if (!p.ok) throw new Error(JSON.stringify(p.error));
    return p.value;
  }
  if (kind === 'U') {
    const p = await authorPart({
      ...base,
      flanges: [
        { id: 'f1', length: 20, angleDeg: 90, rule, side: 'xmax' },
        { id: 'f2', length: 15, angleDeg: 90, rule, side: 'xmin' },
      ],
    });
    if (!p.ok) throw new Error(JSON.stringify(p.error));
    return p.value;
  }
  if (kind === 'box') {
    const p = await authorPart({
      ...base,
      flanges: [
        { id: 'f1', length: 15, angleDeg: 90, rule, side: 'xmax' },
        { id: 'f2', length: 15, angleDeg: 90, rule, side: 'xmin' },
        { id: 'f3', length: 15, angleDeg: 90, rule, side: 'ymax' },
        { id: 'f4', length: 15, angleDeg: 90, rule, side: 'ymin' },
      ],
    });
    if (!p.ok) throw new Error(JSON.stringify(p.error));
    return p.value;
  }
  if (kind === 'hem') {
    const p = await authorPart({ ...base, flanges: [] });
    if (!p.ok) throw new Error(JSON.stringify(p.error));
    const h = await hem(p.value, {
      region: 'base',
      side: 'xmax',
      type: 'open',
      gap: 3,
      length: 6,
      rule: { innerRadius: 2, kFactor: 0.44 },
    });
    if (!h.ok) throw new Error(JSON.stringify(h.error));
    return h.value;
  }
  const p = await authorPart({
    ...base,
    flanges: [{ id: 'f1', length: 5, lengthEnd: 3, angleDeg: 90, rule, side: 'ymax' }],
  });
  if (!p.ok) throw new Error(JSON.stringify(p.error));
  return p.value;
}

describe('P4 reconstructPart — five sheet-metal classes', () => {
  const cases: { kind: 'L' | 'U' | 'box' | 'hem' | 'taper'; bends: number }[] = [
    { kind: 'L', bends: 1 },
    { kind: 'U', bends: 2 },
    { kind: 'box', bends: 4 },
    { kind: 'hem', bends: 1 },
    { kind: 'taper', bends: 1 },
  ];

  it.each(cases)('$kind: rebuilds part + feature tree and unfolds within 1e-5 of direct unfold', async ({ kind, bends }) => {
    const src = await makePart(kind);
    const direct = unfold(src);
    expect(direct.ok, direct.ok ? '' : JSON.stringify(direct.error)).toBe(true);
    if (!direct.ok) return;

    const rec = await reconstructPart(src.solid!);
    expect(rec.ok, rec.ok ? '' : JSON.stringify(rec.error)).toBe(true);
    if (!rec.ok) return;
    const { part, featureTree, diagnostics } = rec.value;

    expect(part.thickness).toBeCloseTo(T, 4);
    expect(part.bends).toHaveLength(bends);
    expect(Array.isArray(diagnostics)).toBe(true);
    expect(featureTree.nodes.size).toBeGreaterThanOrEqual(1 + bends);
    expect(featureTree.bends).toHaveLength(bends);

    const again = unfold(part);
    expect(again.ok, again.ok ? '' : JSON.stringify(again.error)).toBe(true);
    if (!again.ok) return;
    const a0 = direct.value.pattern.developedArea;
    const a1 = again.value.pattern.developedArea;
    expect(Math.abs(a1 - a0) / a0).toBeLessThanOrEqual(1e-5);
    expect(again.value.pattern.bendLines).toHaveLength(direct.value.pattern.bendLines.length);
  });

  it('honours opts.kFactor on reconstructed bend rules', async () => {
    const src = await makePart('L');
    const rec = await reconstructPart(src.solid!, { kFactor: 0.5 });
    expect(rec.ok, rec.ok ? '' : JSON.stringify(rec.error)).toBe(true);
    if (!rec.ok) return;
    expect(rec.value.part.bends[0]?.rule.kFactor).toBe(0.5);
    expect(rec.value.part.bends[0]?.rule.innerRadius).toBeCloseTo(rule.innerRadius, 4);
  });
});

describe('P4 reconstructPart — non-sheet-metal solids fail with RECONSTRUCT_FAILED', () => {
  it('rejects a sphere', async () => {
    const s = (await sphere({ radius: 10 })) as Solid;
    const rec = await reconstructPart(s);
    expect(rec.ok).toBe(false);
    if (!rec.ok) expect(rec.error.code).toBe('RECONSTRUCT_FAILED');
  });

  it('rejects a plain extruded block', async () => {
    const b = (await box({ width: 100, depth: 60, height: 10 })) as Solid;
    const rec = await reconstructPart(b);
    expect(rec.ok).toBe(false);
    if (!rec.ok) expect(rec.error.code).toBe('RECONSTRUCT_FAILED');
  });

  it('rejects a thick plate whose thickness / size ratio exceeds 1/50', async () => {
    const b = (await box({ width: 100, depth: 60, height: 3 })) as Solid;
    const rec = await reconstructPart(b);
    expect(rec.ok).toBe(false);
    if (!rec.ok) {
      expect(rec.error.code).toBe('RECONSTRUCT_FAILED');
      expect(rec.error.message).toMatch(/1\/50|ratio/);
    }
  });
});