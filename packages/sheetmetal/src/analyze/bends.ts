/**
 * analyze/bends — detect bend bands as pairs of coaxial cylindrical faces.
 *
 * A bend band is an inner + outer cylindrical face sharing an axis, with radii
 * one sheet thickness apart and overlapping axial extents. Unpaired cylinders
 * are classified as through-sheet features (holes, slots, rounded edges —
 * ignored) or flagged as incomplete detection.
 *
 * Independent implementation for faijs.
 */

import type { Face, SheetMetalWarning, Solid } from '../types.js';
import type { SurfaceProps, Vec3T } from '../kernel/surface.js';
import { GEOM_TOL, THICKNESS_TOL } from '../kernel/tangent.js';
import { edgeCurve } from '../kernel/edge2d.js';
import { edgesOf, sharedEdgeList } from '../kernel/topology.js';
import type { FaceGraph, FaceNode } from './faceGraph.js';
import type { FlatPanel } from './flatPanels.js';
import { detectFlatPanels } from './flatPanels.js';
import { faceAxialRange, faceCentroid, isThroughSheetCylinder } from './scan.js';

type CylNode = FaceNode & { surface: Extract<SurfaceProps, { kind: 'cylinder' }> };

/** A detected bend band (inner + outer cylinder pair). */
export interface BendBand {
  innerFace: number;
  outerFace: number;
  /** Inner bend radius. */
  radius: number;
  angleDeg: number;
  angleRad: number;
  direction: 'up' | 'down';
  axisOrigin: Vec3T;
  axisDir: Vec3T;
  axialMin: number;
  axialMax: number;
  /** Axial extent (the developed strip's span along the bend axis). */
  span: number;
  /** Mid-radius centreline (three points: start, mid, end). */
  centerline: { start: Vec3T; mid: Vec3T; end: Vec3T };
  innerFaceShape: Face;
  outerFaceShape: Face;
}

function sub(a: readonly number[], b: readonly number[]): Vec3T {
  return [(a[0] ?? 0) - (b[0] ?? 0), (a[1] ?? 0) - (b[1] ?? 0), (a[2] ?? 0) - (b[2] ?? 0)];
}
function dot(a: readonly number[], b: readonly number[]): number {
  return (a[0] ?? 0) * (b[0] ?? 0) + (a[1] ?? 0) * (b[1] ?? 0) + (a[2] ?? 0) * (b[2] ?? 0);
}
function len(a: readonly number[]): number {
  return Math.hypot(a[0] ?? 0, a[1] ?? 0, a[2] ?? 0);
}
function unit(a: readonly number[]): Vec3T {
  const l = len(a);
  return l < 1e-15 ? [0, 0, 0] : [(a[0] ?? 0) / l, (a[1] ?? 0) / l, (a[2] ?? 0) / l];
}
function scale(a: readonly number[], s: number): Vec3T {
  return [(a[0] ?? 0) * s, (a[1] ?? 0) * s, (a[2] ?? 0) * s];
}
function add(a: readonly number[], b: readonly number[]): Vec3T {
  return [(a[0] ?? 0) + (b[0] ?? 0), (a[1] ?? 0) + (b[1] ?? 0), (a[2] ?? 0) + (b[2] ?? 0)];
}
function lineDistance(p: readonly number[], origin: readonly number[], dir: readonly number[]): number {
  const w = sub(p, origin);
  const along = dot(w, dir);
  return len(sub(w, scale(dir, along)));
}

function isCylNode(n: FaceNode): n is CylNode {
  return n.surface.kind === 'cylinder';
}

function axialRange(face: Face, axisDir: Vec3T): { min: number; max: number } {
  return faceAxialRange(face, axisDir);
}

/**
 * Detect bend bands of a solid.
 *
 * @param solid - the solid.
 * @param graph - the tangent face graph.
 * @param thickness - sheet thickness (mm).
 * @param panels - flat panels (recomputed when omitted).
 * @returns `{ bands, diagnostics }`.
 */
export function detectBends(
  solid: Solid,
  graph: FaceGraph,
  thickness: number,
  panels?: FlatPanel[]
): { bands: BendBand[]; diagnostics: SheetMetalWarning[] } {
  const diagnostics: SheetMetalWarning[] = [];
  const cylinders = graph.nodes.filter(isCylNode);

  // Unsupported faces: anything outside plane/cylinder/cone.
  for (const n of graph.nodes) {
    const kind = n.surface.kind;
    if (kind !== 'plane' && kind !== 'cylinder' && kind !== 'cone') {
      const label = kind === 'other' ? n.surface.rawType : kind;
      diagnostics.push({
        code: 'UNSUPPORTED_FACE',
        message: `face ${n.index}: surface type '${label}' is not a planar panel, cylindrical bend or cone; the unfold ignores it and may be incomplete`,
      });
    }
  }

  const bands: BendBand[] = [];
  const usedCyl = new Set<number>();
  for (let i = 0; i < cylinders.length; i += 1) {
    const a = cylinders[i];
    if (a === undefined || usedCyl.has(a.index)) continue;
    let best: CylNode | null = null;
    let bestRadiusGap = Infinity;
    for (let j = i + 1; j < cylinders.length; j += 1) {
      const b = cylinders[j];
      if (b === undefined || usedCyl.has(b.index)) continue;
      const axisDot = Math.abs(dot(a.surface.axisDir, b.surface.axisDir));
      if (axisDot < 1 - 1e-9) continue;
      if (lineDistance(b.surface.axisPoint, a.surface.axisPoint, a.surface.axisDir) > Math.max(GEOM_TOL * 100, 1e-5)) {
        continue;
      }
      const gap = Math.abs(a.surface.radius - b.surface.radius);
      if (Math.abs(gap - thickness) > THICKNESS_TOL + 1e-5) continue;
      const ra = axialRange(a.face, a.surface.axisDir);
      const rb = axialRange(b.face, b.surface.axisDir);
      if (Math.min(ra.max, rb.max) - Math.max(ra.min, rb.min) <= GEOM_TOL) continue;
      if (gap < bestRadiusGap) {
        bestRadiusGap = gap;
        best = b;
      }
    }
    if (best === null) continue;
    usedCyl.add(a.index);
    usedCyl.add(best.index);

    const innerNode = a.surface.radius <= best.surface.radius ? a : best;
    const outerNode = innerNode === a ? best : a;
    const inner = innerNode.surface;
    const axisDir = unit(inner.axisDir);
    const axisOrigin = inner.axisPoint;
    const axialInner = axialRange(innerNode.face, axisDir);
    const axialOuter = axialRange(outerNode.face, axisDir);
    const axialMin = Math.max(axialInner.min, axialOuter.min);
    const axialMax = Math.min(axialInner.max, axialOuter.max);
    let angleRad = Math.abs(inner.uMax - inner.uMin);
    if (angleRad > 2 * Math.PI) angleRad = angleRad % (2 * Math.PI);
    if (angleRad <= 1e-9) {
      diagnostics.push({
        code: 'DETECTION_INCOMPLETE',
        message: `bend band between faces ${innerNode.index} and ${outerNode.index} has zero angular extent`,
      });
      continue;
    }
    const radius = inner.radius;
    const rMid = radius + 0.5 * thickness;
    const cen = faceCentroid(innerNode.face);
    const w = sub(cen, axisOrigin);
    const rhat = unit(sub(w, scale(axisDir, dot(w, axisDir))));
    const midT = 0.5 * (axialMin + axialMax);
    const pointAt = (t: number): Vec3T => add(add(axisOrigin, scale(axisDir, t)), scale(rhat, rMid));
    const centerline = { start: pointAt(axialMin), mid: pointAt(midT), end: pointAt(axialMax) };
    // Provisional direction relative to +Z; the unfold re-evaluates it
    // relative to the parent panel (and authored metadata overrides it).
    const dz = axisOrigin[2] - cen[2];
    const direction: 'up' | 'down' = dz >= 0 ? 'up' : 'down';
    const angleDeg = (angleRad * 180) / Math.PI;
    if (angleDeg >= 359.9) {
      diagnostics.push({
        code: 'DETECTION_INCOMPLETE',
        message: `bend band between faces ${innerNode.index} and ${outerNode.index} sweeps a full turn; not a bend`,
      });
      continue;
    }
    bands.push({
      innerFace: innerNode.index,
      outerFace: outerNode.index,
      radius,
      angleDeg,
      angleRad,
      direction,
      axisOrigin,
      axisDir,
      axialMin,
      axialMax,
      span: axialMax - axialMin,
      centerline,
      innerFaceShape: innerNode.face,
      outerFaceShape: outerNode.face,
    });
  }

  // Unpaired cylinders: through-sheet features are fine; anything else is a
  // structural gap (e.g. a boss).
  const panelList = panels ?? detectFlatPanels(solid, graph, thickness);
  const panelProxies = panelList.map((p) => ({ face: p.rep, mate: p.other, normal: p.normal }));
  for (const c of cylinders) {
    if (usedCyl.has(c.index)) continue;
    const cylSurface = c.surface;
    if (isThroughSheetCylinder(solid, c.face, cylSurface, panelProxies)) continue;
    diagnostics.push({
      code: 'DETECTION_INCOMPLETE',
      message: `cylindrical face ${c.index} (r=${cylSurface.radius.toFixed(3)}) is not part of a bend pair or a through-sheet feature; ignored`,
    });
  }

  // Panel-sized planar faces without an opposite face at the sheet thickness.
  const usedPlane = new Set<number>();
  for (const p of panelList) {
    usedPlane.add(p.repIndex);
    usedPlane.add(p.otherIndex);
  }
  for (const n of graph.nodes) {
    if (n.surface.kind !== 'plane' || usedPlane.has(n.index)) continue;
    const size = inPlaneSize(n);
    if (size.short > thickness * 4) {
      diagnostics.push({
        code: 'DETECTION_INCOMPLETE',
        message: `a panel-sized planar face (${size.long.toFixed(1)}x${size.short.toFixed(1)}) has no opposite face at the sheet thickness ${thickness.toFixed(3)}; omitted (possible non-uniform thickness)`,
      });
    }
  }

  return { bands, diagnostics };
}

function inPlaneSize(node: FaceNode): { long: number; short: number } {
  const area = node.area;
  let perimeter = 0;
  for (const e of edgesOf(node.face)) perimeter += edgeCurve(e).length;
  const half = perimeter / 2;
  const disc = half * half - 4 * area;
  const short = disc > 0 ? (half - Math.sqrt(disc)) / 2 : half / 2;
  return { long: half - short, short };
}

/** True when two faces share at least one edge.
 * @param a - First face.
 * @param b - Second face.
 * @returns True when the two faces share at least one edge.
 */
export function facesShareEdge(a: Face, b: Face): boolean {
  return sharedEdgeList(a, b).length > 0;
}
