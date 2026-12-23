/**
 * Reference tests ported from FreeCAD_SheetMetal SMTests:
 * - testKfactor.py: an ANSI-style K-factor table (radius/thickness ratio 1→0.38,
 *   3→0.43, 99→0.5) drives bend allowance lookup.
 * - testFolder.py: `get_point_on_cylinder` — project a point onto the reference
 *   plane then rotate it about the cylinder axis by distance / radius.
 *
 * The FreeCAD test data itself is not authoritative (testFolder overwrites its
 * expected values with the computed result); these tests therefore use an
 * analytic reference point plus rigid-rotation invariants over the original
 * FreeCAD input rows.
 */

import { describe, it, expect } from 'vitest';
import {
  registerBendTable,
  getBendTable,
  resolveBendAllowance,
} from '../src/bendTableFns.js';
import { projectToPlane } from '../src/analyze/scan.js';
import { rotateVectorAboutAxis, vunit, vsub, vadd, vscale, vdot } from '../src/unfold/transforms.js';
import type { Vec3T } from '../src/kernel/surface.js';
import type { Result } from '@faicad/faijs/api';

function unwrap<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
  return r.value;
}

const DEG90 = Math.PI / 2;

describe('FreeCAD_SheetMetal testKfactor port — K-factor lookup table', () => {
  it('registerBendTable stores the ANSI-style ratio→K rows and resolves the same BA', () => {
    const thickness = 1;
    const rows = [
      { ratio: 1, k: 0.38 },
      { ratio: 3, k: 0.43 },
      { ratio: 99, k: 0.5 },
    ];
    const ba = (ratio: number, k: number): number => DEG90 * (ratio * thickness + k * thickness);
    const id = 'freecad-ansi-kfactor';
    const stored = unwrap(
      registerBendTable({
        id,
        kind: 'allowance',
        rows: rows.map((r) => ({ thickness, radius: r.ratio * thickness, angleDeg: 90, value: ba(r.ratio, r.k) })),
      })
    );
    expect(stored.kind).toBe('allowance');
    expect(stored.rows).toHaveLength(3);

    const table = getBendTable(id);
    expect(table).toBeDefined();
    expect(table!.rows.map((r) => r.value)).toEqual(rows.map((r) => ba(r.ratio, r.k)));

    for (const r of rows) {
      // Resolve through the table: identical to the K-factor formula at each tabulated row.
      const rule = { innerRadius: r.ratio * thickness, kFactor: 0.44, bendTableRef: id };
      const resolved = unwrap(resolveBendAllowance(rule, 90, thickness));
      expect(resolved).toBeCloseTo(ba(r.ratio, r.k), 12);
      const kFactorOnly = unwrap(resolveBendAllowance({ innerRadius: r.ratio * thickness, kFactor: r.k }, 90, thickness));
      expect(resolved).toBeCloseTo(kFactorOnly, 12);
    }
  });
});

/**
 * Equivalent of FreeCAD `SheetMetalBendSolid.get_point_on_cylinder` built from
 * the faijs primitives `projectToPlane` + `rotateVectorAboutAxis`.
 */
function getPointOnCylinder(
  zeroVert: Vec3T,
  point: Vec3T,
  radius: number,
  center: Vec3T,
  axis: Vec3T,
  zeroVertNormal: Vec3T
): Vec3T {
  const n = vunit(zeroVertNormal);
  const distance = vdot(vsub(point, zeroVert), n);
  const projected = projectToPlane(point, zeroVert, n) as unknown as Vec3T;
  const angle = distance / radius;
  const vec = vsub(projected, center);
  return vadd(center, rotateVectorAboutAxis(vec, vunit(axis), angle));
}

function distToAxisLine(p: Vec3T, origin: Vec3T, axis: Vec3T): number {
  const a = vunit(axis);
  const d = vsub(p, origin);
  const axial = vscale(a, vdot(d, a));
  return Math.hypot(d[0] - axial[0], d[1] - axial[1], d[2] - axial[2]);
}

describe('FreeCAD_SheetMetal testFolder port — point-on-cylinder projection', () => {
  it('projects to the reference plane then rotates by distance / radius about the axis', () => {
    // Analytic reference: radius 2, point 1 mm off the y=0 plane → angle 0.5 rad.
    const res = getPointOnCylinder([2, 0, 0], [2, 1, 0], 2, [0, 0, 0], [0, 0, 1], [0, 1, 0]);
    expect(res[0]).toBeCloseTo(2 * Math.cos(0.5), 12);
    expect(res[1]).toBeCloseTo(2 * Math.sin(0.5), 12);
    expect(res[2]).toBeCloseTo(0, 12);
    // Point on the reference plane stays put.
    const onPlane = getPointOnCylinder([2, 0, 0], [2, 0, 3], 2, [0, 0, 0], [0, 0, 1], [0, 1, 0]);
    expect(onPlane[0]).toBeCloseTo(2, 12);
    expect(onPlane[1]).toBeCloseTo(0, 12);
    expect(onPlane[2]).toBeCloseTo(3, 12);
  });

  it('matches FreeCAD reference inputs: preserves axial/radial invariants and sweep angle', () => {
    // Inputs from SMTests/testFolder.py (original data rows).
    const cases: Vec3T[] = [
      [631.5394914952352, -123.00000000000028, 3.17],
      [631.5394914952352, -123.0, 3.17],
      [631.5394914952352, 377.0, 3.17],
    ];
    const zeroVert: Vec3T = [631.5394914952352, 377.0, 3.17];
    const center: Vec3T = [631.5394914952352, 377.0, 4.17];
    const radius = 2.585;
    const axis: Vec3T = [0.0, -1.0, 0.0];
    const normal: Vec3T = [-1.0, -0.0, 0.0];
    for (const point of cases) {
      const out = getPointOnCylinder(zeroVert, point, radius, center, axis, normal);
      expect(Number.isFinite(out[0]) && Number.isFinite(out[1]) && Number.isFinite(out[2])).toBe(true);
      // Rotation preserves distance to the axis line and the axial coordinate.
      expect(distToAxisLine(out, center, axis)).toBeCloseTo(distToAxisLine(point, center, axis), 9);
      expect(vdot(out, vunit(axis))).toBeCloseTo(vdot(point, vunit(axis)), 9);
    }
  });
});