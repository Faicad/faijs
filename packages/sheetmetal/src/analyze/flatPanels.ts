/**
 * analyze/flatPanels — pair antiparallel planar faces into flat panels.
 *
 * A flat panel is a pair of opposed planar faces at the sheet thickness whose
 * footprints overlap; one face is chosen as the representative side (the
 * +Z-facing face when the panel is horizontal, so authored XY parts keep their
 * natural orientation).
 *
 * Independent implementation for faijs.
 */

import type { Edge, Face, Solid } from '../types.js';
import type { Vec3T } from '../kernel/surface.js';
import { THICKNESS_TOL } from '../kernel/tangent.js';
import { edgesOf } from '../kernel/topology.js';
import type { FaceGraph, FaceNode } from './faceGraph.js';
import { boundarySamples, faceCentroid, planarPointInsideFace } from './scan.js';

/** A flat panel: a pair of opposed planar faces at the sheet thickness. */
export interface FlatPanel {
  /** Representative face index (in the solid's face order). */
  face: number;
  /** Opposite face index. */
  mate: number;
  /** Panel area (representative face area, averaged with the opposite face). */
  area: number;
  /** Boundary edges of the representative face. */
  boundary: Edge[];
  /** Representative face shape. */
  rep: Face;
  /** Opposite face shape. */
  other: Face;
  /** Outward normal of the representative face. */
  normal: Vec3T;
  /** A point on the representative face's plane. */
  origin: Vec3T;
  repArea: number;
  otherArea: number;
  repIndex: number;
  otherIndex: number;
}

type PlaneNode = FaceNode & { surface: Extract<FaceNode['surface'], { kind: 'plane' }> };

function planesOnly(graph: FaceGraph): PlaneNode[] {
  const out: PlaneNode[] = [];
  for (const n of graph.nodes) {
    if (n.surface.kind === 'plane') out.push(n as PlaneNode);
  }
  return out;
}

function isPlaneNode(n: FaceNode): n is PlaneNode {
  return n.surface.kind === 'plane';
}

function chooseRep(a: PlaneNode, b: PlaneNode): { rep: PlaneNode; other: PlaneNode } {
  const az = a.surface.normal[2];
  const bz = b.surface.normal[2];
  if (az > bz + 1e-9) return { rep: a, other: b };
  if (bz > az + 1e-9) return { rep: b, other: a };
  if (a.area > b.area + 1e-9) return { rep: a, other: b };
  if (b.area > a.area + 1e-9) return { rep: b, other: a };
  return a.index <= b.index ? { rep: a, other: b } : { rep: b, other: a };
}

/** True when the footprints of the two opposed faces overlap. */
function footprintsOverlap(a: PlaneNode, b: PlaneNode): boolean {
  const samplesA = [faceCentroid(a.face), ...boundarySamples(a.face, 3)];
  for (const p of samplesA) {
    if (planarPointInsideFace(b.face, b.surface, p)) return true;
  }
  const samplesB = [faceCentroid(b.face), ...boundarySamples(b.face, 3)];
  for (const p of samplesB) {
    if (planarPointInsideFace(a.face, a.surface, p)) return true;
  }
  return false;
}

/** Detect flat panels (opposed planar face pairs at the sheet thickness).
 * @param solid - Part solid.
 * @param graph - Tangent face graph.
 * @param thickness - Sheet thickness (mm).
 * @returns Paired flat panels of the part.
 */
export function detectFlatPanels(solid: Solid, graph: FaceGraph, thickness: number): FlatPanel[] {
  void solid;
  const planes = planesOnly(graph).filter(isPlaneNode);
  const order = [...planes].sort((x, y) => y.area - x.area || x.index - y.index);
  const used = new Set<number>();
  const panels: FlatPanel[] = [];
  for (const a of order) {
    if (used.has(a.index)) continue;
    let best: PlaneNode | null = null;
    let bestArea = -Infinity;
    for (const b of planes) {
      if (b.index === a.index || used.has(b.index)) continue;
      const d =
        a.surface.normal[0] * b.surface.normal[0] +
        a.surface.normal[1] * b.surface.normal[1] +
        a.surface.normal[2] * b.surface.normal[2];
      if (d > -1 + 1e-9) continue;
      const gap = Math.abs(
        (b.surface.origin[0] - a.surface.origin[0]) * a.surface.normal[0] +
          (b.surface.origin[1] - a.surface.origin[1]) * a.surface.normal[1] +
          (b.surface.origin[2] - a.surface.origin[2]) * a.surface.normal[2]
      );
      if (Math.abs(gap - thickness) > THICKNESS_TOL + 1e-5) continue;
      if (!footprintsOverlap(a, b)) continue;
      if (b.area > bestArea) {
        bestArea = b.area;
        best = b;
      }
    }
    if (best === null) continue;
    used.add(a.index);
    used.add(best.index);
    const { rep, other } = chooseRep(a, best);
    panels.push({
      face: rep.index,
      mate: other.index,
      area: 0.5 * (rep.area + other.area),
      boundary: edgesOf(rep.face),
      rep: rep.face,
      other: other.face,
      normal: rep.surface.normal,
      origin: rep.surface.origin,
      repArea: rep.area,
      otherArea: other.area,
      repIndex: rep.index,
      otherIndex: other.index,
    });
  }
  return panels;
}
