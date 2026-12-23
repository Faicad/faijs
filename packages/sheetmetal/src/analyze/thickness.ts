/**
 * analyze/thickness — sheet thickness estimation from the tangent face graph.
 *
 * Priority 1: concentric cylinder pairs (radius difference = thickness).
 * Priority 2: antiparallel planar face pairs (plane distance cluster).
 * Each candidate is weighted by face area so the large panel faces decide the
 * thickness rather than small rims (a 20x20x2 box has 20 mm side pairs too).
 *
 * Independent implementation for faijs.
 */

import { type Result, ok, err, validationError } from '@faicad/faijs/api';
import type { Solid } from '../types.js';
import { THICKNESS_TOL } from '../kernel/tangent.js';
import type { FaceGraph } from './faceGraph.js';
import type { SurfaceProps } from '../kernel/surface.js';

/** A thickness candidate with an area-based weight. */
interface Candidate {
  value: number;
  weight: number;
}

/** Weighted mode of candidate values clustered within `tol`. */
function weightedMode(candidates: Candidate[], tol: number): { value: number; weight: number } | null {
  if (candidates.length === 0) return null;
  const sorted = [...candidates].sort((a, b) => a.value - b.value);
  let best: { value: number; weight: number } | null = null;
  let i = 0;
  while (i < sorted.length) {
    const first = sorted[i];
    if (first === undefined) break;
    let sumW = 0;
    let sumVW = 0;
    let j = i;
    while (j < sorted.length) {
      const c = sorted[j];
      if (c === undefined || c.value - first.value > tol) break;
      sumW += c.weight;
      sumVW += c.value * c.weight;
      j += 1;
    }
    const value = sumW > 0 ? sumVW / sumW : first.value;
    if (best === null || sumW > best.weight + 1e-12 || (Math.abs(sumW - best.weight) <= 1e-12 && value < best.value)) {
      best = { value, weight: sumW };
    }
    i = j;
  }
  return best;
}

function distanceToLine(p: readonly [number, number, number], origin: readonly [number, number, number], dir: readonly [number, number, number]): number {
  const w = [p[0] - origin[0], p[1] - origin[1], p[2] - origin[2]] as const;
  const along = w[0] * dir[0] + w[1] * dir[1] + w[2] * dir[2];
  return Math.hypot(w[0] - dir[0] * along, w[1] - dir[1] * along, w[2] - dir[2] * along);
}

/**
 * Estimate the sheet thickness of a solid.
 *
 * @param solid - the solid (unused except for future probes).
 * @param graph - the tangent face graph.
 * @returns `ok({ value, method })` or `err(DETECTION_INCOMPLETE)`.
 */
export function estimateThickness(
  solid: Solid,
  graph: FaceGraph
): Result<{ value: number; method: 'cylinders' | 'planes' }> {
  void solid;
  // Priority 1: concentric cylinder pairs.
  const cyl = graph.nodes.filter(
    (n): n is typeof n & { surface: Extract<SurfaceProps, { kind: 'cylinder' }> } => n.surface.kind === 'cylinder'
  );
  const cylCandidates: Candidate[] = [];
  for (let i = 0; i < cyl.length; i += 1) {
    const a = cyl[i];
    if (a === undefined) continue;
    for (let j = i + 1; j < cyl.length; j += 1) {
      const b = cyl[j];
      if (b === undefined) continue;
      const dot = Math.abs(
        a.surface.axisDir[0] * b.surface.axisDir[0] +
          a.surface.axisDir[1] * b.surface.axisDir[1] +
          a.surface.axisDir[2] * b.surface.axisDir[2]
      );
      if (dot < 1 - 1e-9) continue;
      if (distanceToLine(b.surface.axisPoint, a.surface.axisPoint, a.surface.axisDir) > 1e-4) continue;
      const diff = Math.abs(a.surface.radius - b.surface.radius);
      if (diff <= 1e-7) continue;
      cylCandidates.push({ value: diff, weight: Math.min(a.area, b.area) });
    }
  }
  const cylMode = weightedMode(cylCandidates, 1e-4);
  if (cylMode !== null) {
    return ok({ value: cylMode.value, method: 'cylinders' });
  }

  // Priority 2: antiparallel planar pairs.
  const planes = graph.nodes.filter(
    (n): n is typeof n & { surface: Extract<SurfaceProps, { kind: 'plane' }> } => n.surface.kind === 'plane'
  );
  const planeCandidates: Candidate[] = [];
  for (let i = 0; i < planes.length; i += 1) {
    const a = planes[i];
    if (a === undefined) continue;
    for (let j = i + 1; j < planes.length; j += 1) {
      const b = planes[j];
      if (b === undefined) continue;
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
      if (gap <= 1e-7) continue;
      planeCandidates.push({ value: gap, weight: Math.min(a.area, b.area) });
    }
  }
  const planeMode = weightedMode(planeCandidates, 1e-4);
  if (planeMode !== null) {
    return ok({ value: planeMode.value, method: 'planes' });
  }

  return err(
    validationError(
      'DETECTION_INCOMPLETE',
      'could not detect a sheet thickness (no concentric cylinders or opposed planar pairs)'
    )
  );
}

/** True when a caller-provided thickness differs from the measured one.
 * @param measured - Measured thickness (mm).
 * @param given - Provided thickness (mm).
 * @returns True when the values differ beyond `THICKNESS_TOL`.
 */
export function thicknessMismatch(measured: number, given: number): boolean {
  return Math.abs(measured - given) > THICKNESS_TOL;
}
