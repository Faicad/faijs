/**
 * Analytic tangency / opposition predicates (pure — no kernel needed).
 */

import { describe, it, expect } from 'vitest';
import { facesTangent, facesOppose, GEOM_TOL } from '../src/kernel/tangent.js';
import type { SurfaceProps } from '../src/kernel/surface.js';

const plane = (origin: [number, number, number], normal: [number, number, number]): SurfaceProps => ({
  kind: 'plane',
  origin,
  normal,
});
const cyl = (
  axisPoint: [number, number, number],
  axisDir: [number, number, number],
  radius: number,
  direct = true
): SurfaceProps => ({
  kind: 'cylinder',
  axisPoint,
  axisDir,
  radius,
  direct,
  uMin: 0,
  uMax: Math.PI / 2,
  vMin: 0,
  vMax: 10,
});

describe('facesTangent — analytic criteria', () => {
  it('plane–plane: coplanar same-direction planes are tangent', () => {
    expect(facesTangent(plane([0, 0, 2], [0, 0, 1]), plane([5, 5, 2], [0, 0, 1]))).toBe(true);
  });

  it('plane–plane: parallel planes apart are not tangent', () => {
    expect(facesTangent(plane([0, 0, 0], [0, 0, 1]), plane([0, 0, 1], [0, 0, 1]))).toBe(false);
  });

  it('plane–plane: antiparallel planes are not tangent', () => {
    expect(facesTangent(plane([0, 0, 0], [0, 0, 1]), plane([0, 0, 0], [0, 0, -1]))).toBe(false);
  });

  it('plane–cylinder: axis parallel to plane at distance == radius is tangent', () => {
    // Plane z = 0, normal +Z; cylinder axis along +Y at (0, -, 2), radius 2.
    expect(facesTangent(plane([0, 0, 0], [0, 0, 1]), cyl([0, 0, 2], [0, 1, 0], 2))).toBe(true);
    expect(facesTangent(cyl([0, 0, 2], [0, 1, 0], 2), plane([0, 0, 0], [0, 0, 1]))).toBe(true);
  });

  it('plane–cylinder: wrong distance or non-parallel axis is not tangent', () => {
    expect(facesTangent(plane([0, 0, 0], [0, 0, 1]), cyl([0, 0, 2.5], [0, 1, 0], 2))).toBe(false);
    expect(facesTangent(plane([0, 0, 0], [0, 0, 1]), cyl([0, 0, 2], [0, 0, 1], 2))).toBe(false);
  });

  it('cylinder–cylinder: coaxial equal-radius continuation is tangent', () => {
    expect(facesTangent(cyl([0, 0, 0], [0, 1, 0], 2), cyl([0, 3, 0], [0, -1, 0], 2))).toBe(true);
  });

  it('cylinder–cylinder: concentric different radii are not tangent', () => {
    expect(facesTangent(cyl([0, 0, 0], [0, 1, 0], 2), cyl([0, 0, 0], [0, 1, 0], 3))).toBe(false);
  });

  it('cone–plane: plane through apex at the half-angle is tangent', () => {
    const cone: SurfaceProps = {
      kind: 'cone',
      apex: [0, 0, 0],
      axisDir: [0, 0, 1],
      halfAngleRad: Math.PI / 6,
      refRadius: 1,
      uMin: 0,
      uMax: 2 * Math.PI,
      vMin: 0,
      vMax: 5,
    };
    // Plane normal perpendicular to the axis at angle (90° - 30°): |n·axis| = sin(30°) = 0.5.
    const n: [number, number, number] = [Math.cos(Math.PI / 6), 0, Math.sin(Math.PI / 6)];
    expect(Math.abs(n[2])).toBeCloseTo(0.5, 12);
    expect(facesTangent(plane([0, 0, 0], n), cone)).toBe(true);
    expect(facesTangent(plane([0, 0, 1], n), cone)).toBe(false);
  });

  it('falls back to the normal probe for free-form surfaces', () => {
    const a: SurfaceProps = { kind: 'bspline', uMin: 0, uMax: 1, vMin: 0, vMax: 1 };
    const b: SurfaceProps = { kind: 'bspline', uMin: 0, uMax: 1, vMin: 0, vMax: 1 };
    expect(facesTangent(a, b)).toBe(false);
    const pts: [number, number, number][] = [[0, 0, 0], [1, 0, 0]];
    expect(
      facesTangent(a, b, {
        points: pts,
        normalsA: [[0, 0, 1], [0, 0, 1]],
        normalsB: [[0, 0, 1], [0, 0, 1]],
      })
    ).toBe(true);
    expect(
      facesTangent(a, b, {
        points: pts,
        normalsA: [[0, 0, 1], [0, 0, 1]],
        normalsB: [[1, 0, 0], [0, 0, 1]],
      })
    ).toBe(false);
  });
});

describe('facesOppose — pairing criteria', () => {
  it('antiparallel planes report their separation', () => {
    const r = facesOppose(plane([0, 0, 0], [0, 0, 1]), plane([0, 0, 1], [0, 0, -1]));
    expect(r.opposed).toBe(true);
    expect(r.distance).toBeCloseTo(1, 12);
  });

  it('same-direction planes do not oppose', () => {
    const r = facesOppose(plane([0, 0, 0], [0, 0, 1]), plane([0, 0, 1], [0, 0, 1]));
    expect(r.opposed).toBe(false);
  });

  it('coaxial cylinders report radius difference as distance', () => {
    const r = facesOppose(cyl([0, 0, 0], [0, 1, 0], 2), cyl([0, 0, 0], [0, 1, 0], 3));
    expect(r.opposed).toBe(true);
    expect(r.distance).toBeCloseTo(1, 12);
  });

  it('non-coaxial cylinders do not oppose', () => {
    const r = facesOppose(cyl([0, 0, 0], [0, 1, 0], 2), cyl([1, 0, 0], [0, 1, 0], 3));
    expect(r.opposed).toBe(false);
  });

  it('GEOM_TOL is a positive millimetre tolerance', () => {
    expect(GEOM_TOL).toBeGreaterThan(0);
    expect(GEOM_TOL).toBeLessThan(1e-5);
  });
});
