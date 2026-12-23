/**
 * kernel/edge2d — analytic curve information for B-rep edges.
 *
 * Edge curve data comes from OCCT's curve queries (parameter domain, point and
 * tangent evaluation, length). This file never fits curves numerically.
 *
 * Independent implementation for faijs.
 */

import type { Vec3 } from '@faicad/faijs/api';
import type { Edge } from '../types.js';
import { getSheetMetalKernel, rawHandle } from './occt.js';

/** Coarse edge-curve class. */
export type EdgeCurveKind = 'line' | 'circle' | 'ellipse' | 'bspline' | 'other';

/** Analytic summary of an edge curve. */
export interface EdgeCurveInfo {
  kind: EdgeCurveKind;
  first: number;
  last: number;
  length: number;
  start: Vec3;
  end: Vec3;
  mid: Vec3;
}

interface ObjVec3 {
  x: number;
  y: number;
  z: number;
}

function toVec(v: ObjVec3): Vec3 {
  return [v.x, v.y, v.z];
}

function kindOf(raw: string): EdgeCurveKind {
  switch (String(raw ?? '').toLowerCase()) {
    case 'line':
      return 'line';
    case 'circle':
      return 'circle';
    case 'ellipse':
      return 'ellipse';
    case 'bspline':
    case 'bezier':
      return 'bspline';
    default:
      return 'other';
  }
}

/**
 * Analytic summary of an edge: curve kind, parameter bounds, arc length, and
 * the points at the start, middle and end parameter.
 *
 * @param edge - the B-rep edge.
 * @returns the edge summary.
 */
export function edgeCurve(edge: Edge): EdgeCurveInfo {
  const { occt } = getSheetMetalKernel();
  const h = rawHandle(edge);
  const params = occt.curveParameters(h as never) as { first: number; last: number };
  const kind = kindOf(String(occt.curveType(h as never)));
  const length = Number(occt.curveLength(h as never));
  const at = (t: number): Vec3 => toVec(occt.curvePointAtParam(h as never, t) as ObjVec3);
  const midT = 0.5 * (params.first + params.last);
  return {
    kind,
    first: params.first,
    last: params.last,
    length: Number.isFinite(length) ? length : 0,
    start: at(params.first),
    end: at(params.last),
    mid: at(midT),
  };
}

/** Point on an edge's curve at parameter `t`.
 * @param edge - Edge to sample.
 * @param t - Normalized curve parameter in [0, 1].
 * @returns Point on the edge.
 */
export function edgePointAt(edge: Edge, t: number): Vec3 {
  const { occt } = getSheetMetalKernel();
  return toVec(occt.curvePointAtParam(rawHandle(edge) as never, t) as ObjVec3);
}

/** Unit tangent of an edge's curve at parameter `t`.
 * @param edge - Edge to sample.
 * @param t - Normalized curve parameter in [0, 1].
 * @returns Unit tangent at the edge point.
 */
export function edgeTangentAt(edge: Edge, t: number): Vec3 {
  const { occt } = getSheetMetalKernel();
  const v = occt.curveTangent(rawHandle(edge) as never, t) as ObjVec3;
  const len = Math.hypot(v.x, v.y, v.z);
  if (len < 1e-15) return [0, 0, 0];
  return [v.x / len, v.y / len, v.z / len];
}

/**
 * Sample an edge at `count` uniform parameters in `[first, last]` (inclusive).
 *
 * @param edge - the edge to sample.
 * @param count - number of samples (>= 2).
 * @returns the sampled points.
 */
export function sampleEdge(edge: Edge, count: number): Vec3[] {
  const { occt } = getSheetMetalKernel();
  const h = rawHandle(edge);
  const { first, last } = occt.curveParameters(h as never) as { first: number; last: number };
  const n = Math.max(2, count);
  const out: Vec3[] = [];
  for (let i = 0; i < n; i += 1) {
    const t = first + ((last - first) * i) / (n - 1);
    out.push(toVec(occt.curvePointAtParam(h as never, t) as ObjVec3));
  }
  return out;
}
