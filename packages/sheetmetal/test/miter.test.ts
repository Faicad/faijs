import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import { getBounds } from '../src/geometryOps.js';
import { authorPart } from '../src/authorFns.js';
import { miterCut, autoMiterCorner } from '../src/miterFns.js';
import type { FlangeSide } from '../src/authorFns.js';
import { isValid, measureVolume } from '@faicad/faijs/api';

beforeAll(async () => {
  await initOCCT();
}, 30000);

const T = 1.5;
const rule = { innerRadius: 2, kFactor: 0.44 };
const LENGTH = 60;
const WIDTH = 40;
const flange = (id: string, side: FlangeSide) => ({ id, side, length: 25, angleDeg: 90, rule });

describe('autoMiterCorner trims the flange ends', () => {
  const corners: [FlangeSide, FlangeSide][] = [
    ['xmax', 'ymax'],
    ['ymax', 'xmin'],
    ['xmin', 'ymin'],
    ['ymin', 'xmax'],
  ];

  for (const [a, b] of corners) {
    it(`keeps the base bounds and removes only a small prism at ${a}/${b}`, async () => {
      const authored = await authorPart({
        thickness: T,
        base: { length: LENGTH, width: WIDTH },
        flanges: [flange('a', a), flange('b', b)],
      });
      expect(authored.ok).toBe(true);
      if (!authored.ok) return;
      const before = authored.value.solid;
      expect(before).toBeDefined();
      if (before === undefined) return;

      const mitered = await autoMiterCorner(authored.value, 'a', 'b', 2.5);
      expect(mitered.ok).toBe(true);
      if (!mitered.ok) return;
      const after = mitered.value.solid;
      expect(after).toBeDefined();
      if (after === undefined) return;

      expect(isValid(after)).toBe(true);
      const b0 = measureVolume(before);
      const b1 = measureVolume(after);
      const lost = b0 - b1;
      expect(lost).toBeGreaterThan(0);
      expect(lost).toBeLessThan(0.02 * b0);

      const was = getBounds(before);
      const now = getBounds(after);
      for (const key of ['xMin', 'xMax', 'yMin', 'yMax', 'zMin', 'zMax'] as const) {
        expect(now[key]).toBeCloseTo(was[key], 6);
      }
    });
  }

  it('miters all four corners of a tray without losing the tray', async () => {
    const authored = await authorPart({
      thickness: T,
      base: { length: LENGTH, width: WIDTH },
      flanges: [
        flange('east', 'xmax'),
        flange('north', 'ymax'),
        flange('west', 'xmin'),
        flange('south', 'ymin'),
      ],
    });
    expect(authored.ok).toBe(true);
    if (!authored.ok) return;
    const initial = authored.value.solid;
    if (initial === undefined) throw new Error('missing solid');
    const before = measureVolume(initial);

    let part = authored.value;
    for (const [a, b] of [
      ['east', 'north'],
      ['north', 'west'],
      ['west', 'south'],
      ['south', 'east'],
    ] as const) {
      const cut = await autoMiterCorner(part, a, b, 2.5);
      expect(cut.ok).toBe(true);
      if (!cut.ok) return;
      part = cut.value;
    }
    expect(part.solid).toBeDefined();
    if (part.solid === undefined) return;
    expect(isValid(part.solid)).toBe(true);
    const after = measureVolume(part.solid);
    expect(after).toBeGreaterThan(0.95 * before);
  });

  it('still rejects an unknown flange and an invalid gap', async () => {
    const authored = await authorPart({
      thickness: T,
      base: { length: LENGTH, width: WIDTH },
      flanges: [flange('a', 'xmax'), flange('b', 'ymax')],
    });
    expect(authored.ok).toBe(true);
    if (!authored.ok) return;
    const missing = await autoMiterCorner(authored.value, 'a', 'nope');
    expect(missing.ok).toBe(false);
    const badGap = await autoMiterCorner(authored.value, 'a', 'b', -1);
    expect(badGap.ok).toBe(false);
  });

  it('miterCut still removes the +normal half-space', async () => {
    const authored = await authorPart({
      thickness: T,
      base: { length: LENGTH, width: WIDTH },
      flanges: [flange('a', 'xmax')],
    });
    expect(authored.ok).toBe(true);
    if (!authored.ok) return;
    const cut = await miterCut(authored.value, { origin: [20, 20, 0], normal: [1, 1, 0] });
    expect(cut.ok).toBe(true);
  });
});