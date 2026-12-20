import { describe, it, expect, beforeAll } from 'vitest';
import { isErr, measureVolume } from '@faicad/faijs/api';
import { initOCCT } from './setup.js';
import { authorPart, unfold, addSlot, patternToFlatInput } from '../src/index.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

const rule = { innerRadius: 1, kFactor: 0.44 };

describe('sheetmetal angle dual input/output', () => {
  it('authorPart accepts angleRad and records both angleDeg and angleRad', async () => {
    const byRad = await authorPart({
      thickness: 1,
      base: { length: 40, width: 30 },
      flanges: [{ id: 'f1', side: 'xmax', length: 20, angleRad: Math.PI / 2, rule }],
    });
    const byDeg = await authorPart({
      thickness: 1,
      base: { length: 40, width: 30 },
      flanges: [{ id: 'f1', side: 'xmax', length: 20, angleDeg: 90, rule }],
    });
    expect(byRad.ok).toBe(true);
    expect(byDeg.ok).toBe(true);
    if (!byRad.ok || !byDeg.ok) return;

    expect(measureVolume(byRad.value.solid!)).toBeCloseTo(measureVolume(byDeg.value.solid!), 3);

    const bend = byRad.value.bends[0]!;
    expect(bend.angleDeg).toBeCloseTo(90, 9);
    expect(bend.angleRad).toBeCloseTo(Math.PI / 2, 9);
    const flange = byRad.value.flanges[0]!;
    expect(flange.angleDeg).toBeCloseTo(90, 9);
    expect(flange.angleRad).toBeCloseTo(Math.PI / 2, 9);

    const flat = unfold(byRad.value);
    expect(flat.ok).toBe(true);
    if (!flat.ok) return;
    const bl = flat.value.pattern.bendLines[0]!;
    expect(bl.angleDeg).toBeCloseTo(90, 9);
    expect(bl.angleRad).toBeCloseTo(Math.PI / 2, 9);
    const rep = flat.value.report.bends[0]!;
    expect(rep.angleDeg).toBeCloseTo(90, 9);
    expect(rep.angleRad).toBeCloseTo(Math.PI / 2, 9);

    const recovered = patternToFlatInput(flat.value.pattern, { thickness: 1, ruleFor: () => rule });
    expect(recovered.ok).toBe(true);
    if (!recovered.ok) return;
    expect(recovered.value.regions[0]!.angleRad).toBeCloseTo(Math.PI / 2, 9);
    expect(recovered.value.regions[0]!.angleDeg).toBeUndefined();
  });

  it('rejects conflicting / legacy / missing flange angle fields', async () => {
    const base = { thickness: 1, base: { length: 40, width: 30 } };
    const both = await authorPart({
      ...base,
      flanges: [{ id: 'f1', side: 'xmax', length: 20, angleDeg: 90, angleRad: Math.PI / 2, rule }],
    });
    expect(isErr(both)).toBe(true);
    if (isErr(both)) expect(both.error.code).toBe('E_ANGLE_UNIT_CONFLICT');

    const legacy = await authorPart({
      ...base,
      flanges: [{ id: 'f1', side: 'xmax', length: 20, angle: 90, rule } as never],
    });
    expect(isErr(legacy)).toBe(true);
    if (isErr(legacy)) expect(legacy.error.code).toBe('E_ANGLE_LEGACY_FIELD');

    const missing = await authorPart({
      ...base,
      flanges: [{ id: 'f1', side: 'xmax', length: 20, rule }],
    });
    expect(isErr(missing)).toBe(true);
    if (isErr(missing)) expect(missing.error.code).toBe('E_ANGLE_MISSING');
  });

  it('addSlot accepts angleRad and produces the same solid as angleDeg', async () => {
    const authored = await authorPart({
      thickness: 1,
      base: { length: 60, width: 40 },
      flanges: [],
    });
    expect(authored.ok).toBe(true);
    if (!authored.ok) return;

    const byRad = await addSlot(authored.value, 'base', {
      x: 30,
      y: 20,
      length: 20,
      width: 6,
      angleRad: Math.PI / 6,
    });
    const byDeg = await addSlot(authored.value, 'base', {
      x: 30,
      y: 20,
      length: 20,
      width: 6,
      angleDeg: 30,
    });
    expect(byRad.ok).toBe(true);
    expect(byDeg.ok).toBe(true);
    if (!byRad.ok || !byDeg.ok) return;
    expect(measureVolume(byRad.value.solid!)).toBeCloseTo(measureVolume(byDeg.value.solid!), 3);

    const conflict = await addSlot(authored.value, 'base', {
      x: 30,
      y: 20,
      length: 20,
      width: 6,
      angleDeg: 30,
      angleRad: Math.PI / 6,
    });
    expect(isErr(conflict)).toBe(true);
    if (isErr(conflict)) expect(conflict.error.code).toBe('E_ANGLE_UNIT_CONFLICT');
  });
});