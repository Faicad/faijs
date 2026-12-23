/**
 * kernel/topology — face/edge enumeration, shared boundaries and face identity.
 *
 * All enumeration goes through the dual kernel handle; shapes are rewrapped into
 * faijs Shape wrappers so the rest of the package works on one shape vocabulary.
 *
 * Independent implementation for faijs.
 */

import { fromBrep, fromBrepCurve } from '@faicad/faijs/shape';
import type { Solid, Face, Edge, Wire } from '../types.js';
import { getSheetMetalKernel, rawHandle } from './occt.js';

const EMPTY_MESH = { positions: new Float32Array(0), indices: new Uint32Array(0) };

/** Wrap a raw kernel face handle as a faijs face shape.
 * @param handle - Raw face handle.
 * @returns Wrapped face.
 */
export function wrapFace(handle: unknown): Face {
  return fromBrep(EMPTY_MESH, { solid: handle }) as unknown as Face;
}

/** Wrap a raw kernel edge/wire handle as a faijs curve shape.
 * @param handle - Raw edge handle.
 * @returns Wrapped edge.
 */
export function wrapEdge(handle: unknown): Edge {
  return fromBrepCurve(EMPTY_MESH, { solid: handle }) as unknown as Wire;
}

/** Wrap a raw kernel wire handle as a faijs wire shape.
 * @param handle - Raw wire handle.
 * @returns Wrapped wire.
 */
export function wrapWire(handle: unknown): Wire {
  return fromBrepCurve(EMPTY_MESH, { solid: handle });
}

/** Wrap a raw kernel solid handle as a faijs solid shape.
 * @param handle - Raw solid handle.
 * @returns Wrapped solid.
 */
export function wrapSolid(handle: unknown): Solid {
  return fromBrep(EMPTY_MESH, { solid: handle }) as unknown as Solid;
}

const faceCache = new WeakMap<object, Face[]>();

/** All faces of a solid, in kernel sub-shape order (wrappers cached per shape).
 * @param solid - Part solid.
 * @returns Faces of the solid.
 */
export function facesOf(solid: Solid): Face[] {
  const key = solid as unknown as object;
  const cached = faceCache.get(key);
  if (cached !== undefined) return cached;
  const { l1 } = getSheetMetalKernel();
  const faces = l1.getSubShapes(rawHandle(solid), 'face').map(wrapFace);
  faceCache.set(key, faces);
  return faces;
}

/** All edges of a face (or solid/wire), in kernel sub-shape order.
 * @param shape - Solid, face, or wire.
 * @returns Edges of the shape.
 */
export function edgesOf(shape: Face | Solid | Wire): Edge[] {
  const { l1 } = getSheetMetalKernel();
  return l1.getSubShapes(rawHandle(shape), 'edge').map(wrapEdge);
}

/** All wires (outer + inner) of a face, in kernel sub-shape order.
 * @param face - Target face.
 * @returns Wires (outer and inner) of the face.
 */
export function wiresOf(face: Face): Wire[] {
  const { l1 } = getSheetMetalKernel();
  return l1.getSubShapes(rawHandle(face), 'wire').map(wrapWire);
}

/** The edges shared by two faces.
 * @param a - First face.
 * @param b - Second face.
 * @param _solid - Unused solid context.
 * @returns Edges shared by both faces.
 */
export function sharedEdgeList(a: Face, b: Face, _solid?: Solid): Edge[] {
  const { l1 } = getSheetMetalKernel();
  return l1.sharedEdges(rawHandle(a), rawHandle(b)).map(wrapEdge);
}

/** Map each face of the solid to its kernel sub-shape index.
 * @param solid - Part solid.
 * @returns Map from face to its index in the solid.
 */
export function faceIndexMap(solid: Solid): Map<Face, number> {
  const map = new Map<Face, number>();
  facesOf(solid).forEach((f, i) => map.set(f, i));
  return map;
}

/** Stable signature of a face: sub-shape index, kernel hash and surface area.
 * @param face - Target face.
 * @param solid - Part solid.
 * @returns Face index, hash, and area.
 */
export function faceSignature(face: Face, solid: Solid): { index: number; hash: number; area: number } {
  const { l1, occt } = getSheetMetalKernel();
  const h = rawHandle(face);
  let index = -1;
  const faces = facesOf(solid);
  for (let i = 0; i < faces.length; i += 1) {
    const fi = faces[i];
    if (fi !== undefined && occt.isSame(rawHandle(fi) as never, h as never)) {
      index = i;
      break;
    }
  }
  const hash = Number(occt.hashCode(h as never, 1_000_003));
  const area = Number(l1.getSurfaceArea(h));
  return { index, hash: Number.isFinite(hash) ? hash : -1, area: Number.isFinite(area) ? area : 0 };
}
