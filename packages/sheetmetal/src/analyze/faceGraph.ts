/**
 * analyze/faceGraph — tangent face graph of a B-rep solid.
 *
 * Nodes are faces (with exact analytic surface parameters and area); edges are
 * pairs of faces that share an edge and are tangent across it. Only tangent
 * adjacency is recorded: a bend cylinder is tangent to its two panels, two
 * panels meeting at a sharp corner are not connected.
 *
 * Independent implementation for faijs.
 */

import type { Edge, Face, Solid, UnfoldOptions } from '../types.js';
import { getSheetMetalKernel, rawHandle } from '../kernel/occt.js';
import { facesOf, sharedEdgeList } from '../kernel/topology.js';
import { describeSurface, type SurfaceProps, type Vec3T } from '../kernel/surface.js';
import { facesTangent, type TangentProbe } from '../kernel/tangent.js';
import { edgePointAt, edgeCurve } from '../kernel/edge2d.js';
import { faceNormalAt } from './scan.js';

/** One face of the graph with its exact surface description and area. */
export interface FaceNode {
  index: number;
  face: Face;
  surface: SurfaceProps;
  area: number;
}

/** A tangency edge between two face nodes. */
export interface TangentEdge {
  a: number;
  b: number;
  sharedEdges: Edge[];
}

/** Tangent face graph of a solid. */
export interface FaceGraph {
  solid: Solid;
  nodes: FaceNode[];
  edges: TangentEdge[];
}

function surfaceArea(face: Face): number {
  const { l1 } = getSheetMetalKernel();
  const a = Number(l1.getSurfaceArea(rawHandle(face)));
  return Number.isFinite(a) ? a : 0;
}

function probeFromEdges(edges: Edge[], faceA: Face, faceB: Face): TangentProbe {
  const points: Vec3T[] = [];
  const normalsA: Vec3T[] = [];
  const normalsB: Vec3T[] = [];
  for (const e of edges) {
    const { first, last } = edgeCurve(e);
    for (const f of [0.25, 0.5, 0.75]) {
      const p = edgePointAt(e, first + (last - first) * f);
      const pv: Vec3T = [p[0], p[1], p[2]];
      points.push(pv);
      const na = faceNormalAt(faceA, pv);
      const nb = faceNormalAt(faceB, pv);
      normalsA.push([na[0], na[1], na[2]]);
      normalsB.push([nb[0], nb[1], nb[2]]);
    }
  }
  return { points, normalsA, normalsB };
}

/** Build the tangent face graph of a solid.
 * @param solid - Solid whose faces and edges are analysed.
 * @returns Tangent face graph of the solid.
 */
export function buildFaceGraph(solid: Solid): FaceGraph {
  const faces = facesOf(solid);
  const nodes: FaceNode[] = faces.map((face, index) => ({
    index,
    face,
    surface: describeSurface(face),
    area: surfaceArea(face),
  }));
  const edges: TangentEdge[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const ni = nodes[i];
    if (ni === undefined) continue;
    for (let j = i + 1; j < nodes.length; j += 1) {
      const nj = nodes[j];
      if (nj === undefined) continue;
      const shared = sharedEdgeList(ni.face, nj.face, solid);
      if (shared.length === 0) continue;
      const freeForm = (kind: string): boolean => kind === 'bspline' || kind === 'torus' || kind === 'other';
      const needsProbe = freeForm(ni.surface.kind) || freeForm(nj.surface.kind);
      const probe = needsProbe ? probeFromEdges(shared, ni.face, nj.face) : undefined;
      if (facesTangent(ni.surface, nj.surface, probe)) {
        edges.push({ a: i, b: j, sharedEdges: shared });
      }
    }
  }
  return { solid, nodes, edges };
}

/** Connected component of the tangent graph containing `rootFace`.
 * @param graph - Tangent face graph.
 * @param rootFace - Index of the root face.
 * @returns Connected component nodes and edges reachable from the root face.
 */
export function rootComponent(graph: FaceGraph, rootFace?: number): { nodes: number[]; edges: TangentEdge[] } {
  const total = graph.nodes.length;
  let start = rootFace;
  if (start === undefined || start < 0 || start >= total) {
    let best = -1;
    let bestArea = -Infinity;
    for (const n of graph.nodes) {
      if (n.surface.kind === 'plane' && n.area > bestArea) {
        bestArea = n.area;
        best = n.index;
      }
    }
    start = best;
  }
  if (start === undefined || start < 0) return { nodes: [], edges: [] };
  const adjacency = new Map<number, TangentEdge[]>();
  for (const e of graph.edges) {
    const la = adjacency.get(e.a) ?? [];
    la.push(e);
    adjacency.set(e.a, la);
    const lb = adjacency.get(e.b) ?? [];
    lb.push(e);
    adjacency.set(e.b, lb);
  }
  const visited = new Set<number>([start]);
  const queue = [start];
  const inside = new Set<TangentEdge>();
  while (queue.length > 0) {
    const cur = queue.shift() as number;
    for (const e of adjacency.get(cur) ?? []) {
      inside.add(e);
      const other = e.a === cur ? e.b : e.a;
      if (!visited.has(other)) {
        visited.add(other);
        queue.push(other);
      }
    }
  }
  const edges = [...inside].filter((e) => visited.has(e.a) && visited.has(e.b));
  return { nodes: [...visited].sort((x, y) => x - y), edges };
}

function makeError(code: string, message: string): Error & { code: string } {
  const e = new Error(message) as Error & { code: string };
  e.code = code;
  return e;
}

/**
 * Resolve the root face index: explicit index, a point (+ optional normal)
 * on a planar face, or the largest planar face of the graph.
 * Throws an Error with `code = 'NO_ROOT_FACE'` when none matches.
  * @param graph - Tangent face graph.
 * @param solid - Part solid.
 * @param opts - Root-face selection options (face index or point + normal).
 * @returns Index of the selected planar root face.
 */
export function selectRootFace(graph: FaceGraph, solid: Solid, opts?: UnfoldOptions): number {
  const spec = opts?.rootFace;
  if (typeof spec === 'number') {
    const node = graph.nodes[spec];
    if (node === undefined || node.surface.kind !== 'plane') {
      throw makeError('NO_ROOT_FACE', `rootFace index ${spec} is not a planar face of the solid`);
    }
    return spec;
  }
  if (spec !== undefined) {
    const at = spec.at;
    let best = -1;
    let bestDist = Infinity;
    for (const n of graph.nodes) {
      if (n.surface.kind !== 'plane') continue;
      if (spec.normal !== undefined) {
        const d =
          n.surface.normal[0] * spec.normal[0] +
          n.surface.normal[1] * spec.normal[1] +
          n.surface.normal[2] * spec.normal[2];
        const nl = Math.hypot(spec.normal[0], spec.normal[1], spec.normal[2]);
        if (Math.abs(d) / Math.max(nl, 1e-12) < 1 - 1e-6) continue;
      }
      const dist = Math.abs(
        (at[0] - n.surface.origin[0]) * n.surface.normal[0] +
          (at[1] - n.surface.origin[1]) * n.surface.normal[1] +
          (at[2] - n.surface.origin[2]) * n.surface.normal[2]
      );
      // Point must lie on the face's plane and inside its trimmed boundary.
      if (dist > 1e-4) continue;
      if (!pointInsideFace(n, at)) continue;
      if (dist < bestDist) {
        bestDist = dist;
        best = n.index;
      }
    }
    if (best < 0) {
      throw makeError('NO_ROOT_FACE', 'no planar face contains the specified root point');
    }
    return best;
  }
  let best = -1;
  let bestArea = -Infinity;
  for (const n of graph.nodes) {
    if (n.surface.kind === 'plane' && n.area > bestArea) {
      bestArea = n.area;
      best = n.index;
    }
  }
  if (best < 0) {
    throw makeError('NO_ROOT_FACE', 'solid has no planar face to serve as the root panel');
  }
  void solid;
  return best;
}

function pointInsideFace(node: FaceNode, point: readonly [number, number, number]): boolean {
  try {
    const { occt } = getSheetMetalKernel();
    const h = rawHandle(node.face);
    const q = occt.projectPointOnFace(h as never, { x: point[0], y: point[1], z: point[2] } as never) as {
      x: number;
      y: number;
      z: number;
    };
    return Math.hypot(q.x - point[0], q.y - point[1], q.z - point[2]) <= 1e-4;
  } catch {
    return false;
  }
}
