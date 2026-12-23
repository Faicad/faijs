/**
 * unfold/outline — classify developed loops into the outer outline and holes,
 * and turn 2D loops into faijs wires in the z=0 plane.
 *
 * Independent implementation for faijs.
 */

import { type Result, ok, err, validationError } from '@faicad/faijs/api';
import type { Loop2D, Point2D, Wire } from '../types.js';
import { cleanLoop, loopSignedArea, loopToWire, orientLoop, segPointAt } from './sketch.js';

/** Outer loop + hole loops of a developed flat. */
export interface OutlineClass {
  outer: Loop2D;
  holes: Loop2D[];
}

function loopPolygon(loop: Loop2D, perSeg = 24): Point2D[] {
  const pts: Point2D[] = [];
  for (const s of loop) {
    if (s.kind === 'line') {
      pts.push(s.start);
      continue;
    }
    if (s.kind === 'bspline') {
      for (let i = 0; i < s.points.length - 1; i += 1) {
        const p = s.points[i];
        if (p !== undefined) pts.push(p);
      }
      continue;
    }
    for (let i = 0; i < perSeg; i += 1) pts.push(segPointAt(s, i / perSeg));
  }
  return pts;
}

/** Ray-casting point-in-polygon test.
 * @param loop - Closed 2D loop.
 * @param p - 2D point.
 * @returns True when the point lies inside the loop.
 */
export function pointInLoop(loop: Loop2D, p: Point2D): boolean {
  const poly = loopPolygon(loop);
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const a = poly[i];
    const b = poly[j];
    if (a === undefined || b === undefined) continue;
    const xi = a[0];
    const yi = a[1];
    const xj = b[0];
    const yj = b[1];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function loopCentroid(loop: Loop2D): Point2D {
  const poly = loopPolygon(loop);
  if (poly.length === 0) return [0, 0];
  let sx = 0;
  let sy = 0;
  for (const p of poly) {
    sx += p[0];
    sy += p[1];
  }
  return [sx / poly.length, sy / poly.length];
}

/**
 * Classify loops: the largest absolute area is the outer outline, every other
 * loop whose centroid lies inside it is a hole. Loops outside the outer loop
 * (disconnected islands) are returned as extra loops.
  * @param loops - Closed 2D boundary loops.
 * @returns Outer loop with holes and islands, or `null` when no outer loop exists.
 */
export function classifyLoops(loops: Loop2D[]): { outer: Loop2D; holes: Loop2D[]; islands: Loop2D[] } | null {
  const closed = loops.map((l) => cleanLoop(l)).filter((l) => l.length > 0);
  if (closed.length === 0) return null;
  let outerIdx = 0;
  let outerArea = -1;
  for (let i = 0; i < closed.length; i += 1) {
    const l = closed[i];
    if (l === undefined) continue;
    const a = Math.abs(loopSignedArea(l));
    if (a > outerArea) {
      outerArea = a;
      outerIdx = i;
    }
  }
  const outerRaw = closed[outerIdx];
  if (outerRaw === undefined) return null;
  const outer = orientLoop(outerRaw, true);
  const holes: Loop2D[] = [];
  const islands: Loop2D[] = [];
  for (let i = 0; i < closed.length; i += 1) {
    if (i === outerIdx) continue;
    const l = closed[i];
    if (l === undefined) continue;
    if (pointInLoop(outer, loopCentroid(l))) holes.push(orientLoop(l, false));
    else islands.push(l);
  }
  return { outer, holes, islands };
}

/** Build the outline wire and hole wires from classified loops.
 * @param cls - Classified loops.
 * @returns Outline and hole wires for the flat pattern.
 */
export function buildOutlineWires(cls: OutlineClass): Result<{ outline: Wire; holes: Wire[] }> {
  try {
    const outline = loopToWire(cls.outer);
    const holes: Wire[] = [];
    for (const h of cls.holes) holes.push(loopToWire(h));
    return ok({ outline, holes });
  } catch (e) {
    return err(
      validationError(
        'WIRE_BUILD_FAILED',
        `failed to build the developed outline wires: ${e instanceof Error ? e.message : String(e)}`
      )
    );
  }
}
