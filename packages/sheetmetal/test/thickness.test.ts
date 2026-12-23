/**
 * P1: analyze/thickness — sheet thickness estimation from the tangent face graph.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { initOCCT } from './setup.js';
import { box, sphere } from '@faicad/faijs/api';
import { authorPart } from '../src/authorFns.js';
import { buildFaceGraph } from '../src/analyze/faceGraph.js';
import { estimateThickness, thicknessMismatch } from '../src/analyze/thickness.js';
import { cylinder } from '../src/geometryOps.js';
import type { Solid } from '../src/types.js';

beforeAll(async () => {
  await initOCCT();
}, 30000);

const rule = { innerRadius: 2, kFactor: 0.5 };

describe('estimateThickness', () => {
  it('uses opposed planar face pairs for a flat box', async () => {
    const b = (await box({ width: 20, depth: 20, height: 2 })) as unknown as Solid;
    const res = estimateThickness(b, buildFaceGraph(b));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.method).toBe('planes');
    expect(res.value.value).toBeCloseTo(2, 9);
  });

  it('prefers concentric cylinder pairs on an authored bracket', async () => {
    const part = await authorPart({
      thickness: 1,
      base: { length: 40, width: 40 },
      flanges: [
        { id: 'fx', length: 18, angleDeg: 90, rule, side: 'xmax' },
        { id: 'fy', length: 18, angleDeg: 90, rule, side: 'ymax' },
      ],
    });
    expect(part.ok).toBe(true);
    if (!part.ok) return;
    const solid = part.value.solid as Solid;
    const res = estimateThickness(solid, buildFaceGraph(solid));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.method).toBe('cylinders');
    expect(res.value.value).toBeCloseTo(1, 9);
  });

  it('measures a thicker authored part from its bend cylinders', async () => {
    const part = await authorPart({
      thickness: 2,
      base: { length: 40, width: 20 },
      flanges: [{ id: 'f1', length: 15, angleDeg: 90, rule: { innerRadius: 3, kFactor: 0.5 } }],
    });
    expect(part.ok).toBe(true);
    if (!part.ok) return;
    const solid = part.value.solid as Solid;
    const res = estimateThickness(solid, buildFaceGraph(solid));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.method).toBe('cylinders');
    expect(res.value.value).toBeCloseTo(2, 9);
  });

  it('falls back to plane pairs for a plain plate and ignores the 20 mm side pairs', async () => {
    const plate = (await box({ width: 60, depth: 40, height: 1.5 })) as unknown as Solid;
    const res = estimateThickness(plate, buildFaceGraph(plate));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.value.method).toBe('planes');
    expect(res.value.value).toBeCloseTo(1.5, 9);
  });

  it('falls back to planes for a single solid cylinder (end caps)', async () => {
    const cyl = (await cylinder(10, 10, { at: [0, 0, 0], axis: [0, 0, 1] })) as unknown as Solid;
    const res = estimateThickness(cyl, buildFaceGraph(cyl));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // Only one cylinder face: no concentric pair, so the opposed end caps decide.
    expect(res.value.method).toBe('planes');
    expect(res.value.value).toBeCloseTo(10, 6);
  });

  it('reports DETECTION_INCOMPLETE when no candidate pair exists (sphere)', async () => {
    const sph = (await sphere({ radius: 8 })) as unknown as Solid;
    const res = estimateThickness(sph, buildFaceGraph(sph));
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('DETECTION_INCOMPLETE');
  });
});

describe('thicknessMismatch', () => {
  it('flags a caller thickness that differs from the measured one beyond THICKNESS_TOL', () => {
    expect(thicknessMismatch(1.0, 1.0)).toBe(false);
    expect(thicknessMismatch(1.0, 1.0 + 1e-8)).toBe(false);
    expect(thicknessMismatch(1.0, 1.01)).toBe(true);
    expect(thicknessMismatch(1.0, 0.99)).toBe(true);
  });
});
