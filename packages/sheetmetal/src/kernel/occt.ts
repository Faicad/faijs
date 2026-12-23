/**
 * kernel/occt — the single kernel access point of @faicad/sheetmetal.
 *
 * Sheet-metal geometry is OCCT-only (`faijs.lib.platform: ["occt"]`). All other
 * source files reach the kernel through `getSheetMetalKernel()`, which exposes
 * the two sanctioned handles:
 *
 * - `l1`   — the engine-neutral BREP contract (`getBrepApi()`, L1 face);
 * - `occt` — the OCCT platform face (`getOcctKernel()`, whitelisted methods).
 *
 * Independent implementation for faijs. Algorithmic background follows general
 * sheet-metal unfolding practice and the OCCT analytic-geometry API; no code,
 * comments or structure is copied from FreeCAD_SheetMetal (LGPL-2.1).
 */

import { getBrepApi, brepOf } from '@faicad/faijs/sdk';
import type { OcctBrepEngineApi } from '@faicad/faijs/sdk';
import type { BrepHandle } from '@faicad/faijs/sdk';
import { getOcctKernel } from '@faicad/faijs/occt-kernel/occtKernel';

/** The raw OCCT platform face type (derived from the kernel export, never `occt-wasm`). */
type RawOcct = ReturnType<typeof getOcctKernel>;

/**
 * Whitelisted OCCT platform methods (the kernel contract of this package).
 *
 * Every entry is a direct pass-through of the same-named `OcctKernel` method;
 * no dialect is added. Adding a name here requires `satisfies keyof RawOcct`
 * to accept it, so a kernel rename fails typecheck.
 */
export const SHEETMETAL_OCCT_METHODS = [
  // surface queries
  'surfaceType',
  'surfaceData',
  'getFaceCylinderData',
  'uvBounds',
  'uvFromPoint',
  'pointOnSurface',
  'surfaceNormal',
  'classifyPointOnFace',
  'projectPointOnFace',
  'surfaceCurvature',
  'getSurfaceArea',
  'getSurfaceCenterOfMass',
  'outerWire',
  // edge queries
  'curveType',
  'curveParameters',
  'curvePointAtParam',
  'curveTangent',
  'curveLength',
  'curveData',
  'getNurbsCurveData',
  'curveSplit',
  'projectPointOnEdge',
  // topology
  'getSubShapes',
  'subShapeCount',
  'subShapeHashes',
  'sharedEdges',
  'adjacentFaces',
  'edgeToFaceMap',
  'downcast',
  'shapeOrientation',
  'isSame',
  'hashCode',
  // construction
  'makeVertex',
  'makeLineEdge',
  'makeArcEdge',
  'makeCircleArc',
  'makeEllipseArc',
  'makeBSplineEdge',
  'makeWire',
  'makeFace',
  'makeFaceOnSurface',
  'makeNonPlanarFace',
  'addHolesInFace',
  'makeCylinder',
  'makeCone',
  'makeBox',
  'extrude',
  'revolve',
  'loft',
  'sweepPipeShell',
  'sweepAdvanced',
  'thicken',
  'shell',
  'offsetFaces',
  'sew',
  'sewAndSolidify',
  'makeSolid',
  // booleans and repair
  'fuse',
  'cut',
  'common',
  'split',
  'fuseAll',
  'cutAll',
  'unifySameDomain',
  'simplify',
  'fixShape',
  'healSolid',
  'removeDegenerateEdges',
  'fixFaceOrientations',
  // transforms and measurement
  'transform',
  'translate',
  'rotate',
  'mirror',
  'copy',
  'distanceBetween',
  'getBoundingBox',
  'getVolume',
  'getLength',
  'getCenterOfMass',
  'containsPoint',
  // history (analysis / feature reconstruction only)
  'cutWithHistory',
  'fuseWithHistory',
  'loftWithHistory',
  'revolveWithHistory',
  'transformWithHistory',
] as const satisfies readonly (keyof RawOcct)[];

/** The whitelisted OCCT platform face exposed to this package. */
export type SheetMetalOcct = Pick<RawOcct, (typeof SHEETMETAL_OCCT_METHODS)[number]>;

/** Dual kernel handle: L1 neutral contract + OCCT platform face. */
export interface SheetMetalKernel {
  /** Engine-neutral L1 contract (`BrepEngineApi`). */
  l1: OcctBrepEngineApi;
  /** Whitelisted OCCT platform face. */
  occt: SheetMetalOcct;
}

/**
 * Get the dual kernel handle. Not cached: the host owns the kernel singleton and
 * may switch engines between calls (matches the platform-library convention).
 *
 * @returns `{ l1, occt }` — each call returns a fresh wrapper object.
 * @throws when the kernel is not initialised (propagated from the core exits).
 */
export function getSheetMetalKernel(): SheetMetalKernel {
  const l1 = getBrepApi();
  const raw = getOcctKernel();
  const rawRecord = raw as unknown as Record<string, unknown>;
  const occt: Record<string, unknown> = {};
  for (const name of SHEETMETAL_OCCT_METHODS) {
    const fn = rawRecord[name];
    if (typeof fn !== 'function') {
      throw new Error(`[sheetmetal/kernel] OCCT platform face is missing method '${name}'`);
    }
    occt[name] = (fn as (...args: unknown[]) => unknown).bind(raw);
  }
  return { l1, occt: occt as unknown as SheetMetalOcct };
}

/**
 * Extract the raw numeric BREP handle from a faijs Shape (or pass through a raw
 * numeric handle). Kernel calls in this package take the raw handle.
 *
 * @param shape - faijs shape (Solid/Face/Edge/Wire wrapper) or raw handle.
 * @returns the underlying kernel handle.
 * @throws when the value carries no BREP handle.
 */
export function rawHandle(shape: unknown): BrepHandle {
  if (typeof shape === 'number') return shape as BrepHandle;
  if (shape !== null && typeof shape === 'object') {
    const h = brepOf(shape as never);
    if (typeof h === 'number') return h as BrepHandle;
  }
  throw new Error('[sheetmetal/kernel] E_BAD_HANDLE: value carries no BREP handle');
}
