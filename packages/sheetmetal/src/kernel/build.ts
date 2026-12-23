/**
 * kernel/build — thin OCCT construction wrappers used by the authoring layer.
 *
 * Each wrapper is a direct pass-through of the OCCT primitive's semantics; on
 * failure it throws an Error carrying a `code` property (never fabricates a
 * fallback solid).
 *
 * Independent implementation for faijs.
 */

import type { Face, Wire, Edge, Solid } from '../types.js';
import { getSheetMetalKernel, rawHandle } from './occt.js';
import { wrapFace, wrapSolid, wrapWire } from './topology.js';

interface ObjVec3 {
  x: number;
  y: number;
  z: number;
}

function v3(v: readonly [number, number, number]): ObjVec3 {
  return { x: v[0], y: v[1], z: v[2] };
}

function fail(code: string, message: string, cause?: unknown): never {
  const err = new Error(`${code}: ${message}`) as Error & { code?: string; cause?: unknown };
  err.code = code;
  if (cause !== undefined) err.cause = cause;
  throw err;
}

function guard<T>(code: string, label: string, fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof Error && (e as Error & { code?: string }).code !== undefined) throw e;
    return fail(code, `${label}: ${e instanceof Error ? e.message : String(e)}`, e);
  }
}

/** Assemble edges into a wire.
 * @param edges - Edges forming a connected chain.
 * @returns Wrapped wire handle.
 */
export function makeWireFromEdges(edges: Edge[]): Wire {
  const { occt } = getSheetMetalKernel();
  return guard('WIRE_BUILD_FAILED', 'makeWireFromEdges', () =>
    wrapWire(occt.makeWire(edges.map((e) => rawHandle(e) as never)))
  );
}

/** Build a planar face from a closed wire.
 * @param wire - Closed planar wire.
 * @returns Wrapped face handle.
 */
export function makeFaceFromWire(wire: Wire): Face {
  const { occt } = getSheetMetalKernel();
  return guard('FACE_BUILD_FAILED', 'makeFaceFromWire', () =>
    wrapFace(occt.makeFace(rawHandle(wire) as never))
  );
}

/** Extrude a face by a vector into a solid.
 * @param face - Face to extrude.
 * @param dx - Extrusion X component (mm).
 * @param dy - Extrusion Y component (mm).
 * @param dz - Extrusion Z component (mm).
 * @returns Extruded solid.
 */
export function extrudeFace(face: Face, dx: number, dy: number, dz: number): Solid {
  const { occt } = getSheetMetalKernel();
  return guard('EXTRUDE_FAILED', 'extrudeFace', () =>
    wrapSolid(occt.extrude(rawHandle(face) as never, dx, dy, dz))
  );
}

/** Revolve a face about an axis by `angleRad` (radians).
 * @param face - Profile face to revolve.
 * @param axis - Axis `{ point, direction }` in model space.
 * @param angleRad - Sweep angle in radians.
 * @returns Revolved solid.
 */
export function revolveFace(
  face: Face,
  axis: { point: readonly [number, number, number]; direction: readonly [number, number, number] },
  angleRad: number
): Solid {
  const { occt } = getSheetMetalKernel();
  return guard('REVOLVE_FAILED', 'revolveFace', () =>
    wrapSolid(
      occt.revolve(rawHandle(face) as never, { point: v3(axis.point), direction: v3(axis.direction) }, angleRad)
    )
  );
}

/** Loft a sequence of section wires into a shell or solid (`loftShell` keeps a shell).
 * @param wires - Ordered section wires.
 * @param ruled - True for a ruled loft.
 * @returns Lofted solid.
 */
export function loftShell(wires: Wire[], ruled: boolean): Solid {
  const { occt } = getSheetMetalKernel();
  return guard('LOFT_FAILED', 'loftShell', () =>
    wrapSolid(occt.loft(wires.map((w) => rawHandle(w) as never), false, ruled))
  );
}

/** Thicken a face into a solid.
 * @param face - Face to thicken.
 * @param thickness - Offset thickness (mm).
 * @param tolerance - Offset tolerance (mm).
 * @returns Thickened solid.
 */
export function thickenFace(face: Face, thickness: number, tolerance = 1e-6): Solid {
  const { occt } = getSheetMetalKernel();
  return guard('THICKEN_FAILED', 'thickenFace', () =>
    wrapSolid(occt.thicken(rawHandle(face) as never, thickness, tolerance))
  );
}

/** Sweep a profile wire along a spine wire into a solid (OCCT pipe shell).
 * @param profile - Profile wire (closed cross-section).
 * @param spine - Spine wire to sweep along.
 * @returns Swept solid.
 */
export function sweepProfile(profile: Wire, spine: Wire): Solid {
  const { occt } = getSheetMetalKernel();
  return guard('SWEEP_FAILED', 'sweepProfile', () =>
    wrapSolid(occt.sweepPipeShell(rawHandle(profile) as never, rawHandle(spine) as never, false, false))
  );
}

/** Repair a shape: fixShape → unifySameDomain → removeDegenerateEdges.
 * @param solid - Solid to repair.
 * @returns Repaired solid.
 */
export function healShape(solid: Solid): Solid {
  const { occt } = getSheetMetalKernel();
  return guard('HEAL_FAILED', 'healShape', () => {
    let h = rawHandle(solid) as never;
    h = occt.fixShape(h) as never;
    h = occt.unifySameDomain(h) as never;
    h = occt.removeDegenerateEdges(h) as never;
    return wrapSolid(h);
  });
}

/** Make a box solid (dx × dy × dz) with a corner at the origin.
 * @param dx - Box size along X (mm).
 * @param dy - Box size along Y (mm).
 * @param dz - Box size along Z (mm).
 * @returns Axis-aligned box solid.
 */
export function makeBox(dx: number, dy: number, dz: number): Solid {
  const { occt } = getSheetMetalKernel();
  return guard('BOX_FAILED', 'makeBox', () => wrapSolid(occt.makeBox(dx, dy, dz)));
}
