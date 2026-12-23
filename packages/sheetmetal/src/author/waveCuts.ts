/**
 * author/waveCuts — flat-pattern wave (hinge / cold-bend) relief slots along a
 * straight bend line.
 *
 * Ported from FreeCAD_SheetMetal `SheetMetalBendCuts.build_wave_cuts`: a bend
 * line is broken into alternating rounded slots that open to opposite sides of
 * the bend, leaving uncut material bridges between them. A slot is the Minkowski
 * stroke of a 4-point centerline (45° chevron ends) with radius `gap / 2`
 * (round caps and joins), so its outline is `gap` wide and spans `length`
 * along the bend line.
 *
 * The unlodging geometry is built with straight-line edges sampled from the
 * exact arc boundary (the unfold pipeline is synchronous), so contour extents
 * match the analytic shape to ~1e-5 mm.
 */

import type { Wire, Edge, BendWaveSlot } from '../types.js';
import { ok, err, validationError, line, wireLoop, type Result } from '@faicad/faijs/api';

/** 2D point in the bend-line local frame: x along the bend line, y perpendicular. */
export type WavePt2 = [number, number];

const EPS = 1e-7;
/** Angular step for sampled boundary arcs (radius error ≈ r·step²/8). */
const ARC_STEP = Math.PI / 128;

/** Parameters shared by wave-cut planning and contour construction. */
export interface WaveCutParams {
  maxCut: number;
  bridge: number;
  edgeOffset: number;
  gap: number;
  depth: number;
}

/** Planned wave cut: the resolved parameters plus the slot list and removed area. */
export interface WaveCutPlan {
  params: WaveCutParams;
  span: number;
  slots: BendWaveSlot[];
  removedArea: number;
}

function sub(a: WavePt2, b: WavePt2): WavePt2 {
  return [a[0] - b[0], a[1] - b[1]];
}
function add(a: WavePt2, b: WavePt2): WavePt2 {
  return [a[0] + b[0], a[1] + b[1]];
}
function mul(a: WavePt2, s: number): WavePt2 {
  return [a[0] * s, a[1] * s];
}
function dot(a: WavePt2, b: WavePt2): number {
  return a[0] * b[0] + a[1] * b[1];
}
function cross(a: WavePt2, b: WavePt2): number {
  return a[0] * b[1] - a[1] * b[0];
}
function norm(a: WavePt2): number {
  return Math.hypot(a[0], a[1]);
}
function turnAngle(a: WavePt2, b: WavePt2): number {
  return Math.atan2(cross(a, b), dot(a, b));
}

/**
 * 4-point centerline of a wave slot (45° chevron ends) in bend-line local coords.
 *
 * @param slot - the slot placement (centerline start/end and side).
 * @param depth - slot pocket depth on the slot's side (mm).
 * @returns the 4 centerline points `[x along, y perpendicular]`.
 */
export function waveSlotCenterline(slot: BendWaveSlot, depth: number): WavePt2[] {
  const { a, b, side } = slot;
  return [
    [a, side * depth],
    [a + depth, 0],
    [b - depth, 0],
    [b, side * depth],
  ];
}

/** Minimum distance between two 2D segments. */
function segSegDistance(a0: WavePt2, a1: WavePt2, b0: WavePt2, b1: WavePt2): number {
  const pointSeg = (p: WavePt2, s0: WavePt2, s1: WavePt2): number => {
    const v = sub(s1, s0);
    const len2 = dot(v, v);
    if (len2 <= 1e-18) return norm(sub(p, s0));
    const t = Math.max(0, Math.min(1, dot(sub(p, s0), v) / len2));
    return norm(sub(p, add(s0, mul(v, t))));
  };
  const d = cross(sub(a1, a0), sub(b1, b0));
  if (Math.abs(d) > 1e-15) {
    const t = cross(sub(b0, a0), sub(b1, b0)) / d;
    const u = cross(sub(b0, a0), sub(a1, a0)) / d;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
  }
  return Math.min(
    pointSeg(a0, b0, b1),
    pointSeg(a1, b0, b1),
    pointSeg(b0, a0, a1),
    pointSeg(b1, a0, a1)
  );
}

/** Minimum distance between two open centerline polylines. */
function polylineDistance(p: WavePt2[], q: WavePt2[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < p.length; i += 1) {
    for (let j = 0; j + 1 < q.length; j += 1) {
      best = Math.min(best, segSegDistance(p[i]!, p[i + 1]!, q[j]!, q[j + 1]!));
    }
  }
  return best;
}

/**
 * Area removed by one wave slot: stroke area of its centerline (2r·L + πr²).
 *
 * @param slot - the slot placement.
 * @param gap - slot width (mm).
 * @param depth - slot pocket depth (mm).
 * @returns the removed flat-pattern area (mm²).
 */
export function waveSlotArea(slot: BendWaveSlot, gap: number, depth: number): number {
  const pathLen = (slot.b - slot.a) + 2 * depth * (Math.SQRT2 - 1);
  return gap * pathLen + Math.PI * (gap / 2) * (gap / 2);
}

/**
 * Validate wave-cut parameters and lay out the alternating slots along a bend
 * line of length `span`.
 *
 * Mirrors `build_wave_cuts` in FreeCAD_SheetMetal:
 * - invalid parameters (non-positive gap/depth/bridge, negative edgeOffset, or
 *   `maxCut <= 2·depth + gap`) return `INVALID_BENDCUTS_WAVE`;
 * - a bend too short for even one slot (`usable <= 2·depth + gap`) returns an
 *   empty slot list (the bend is left uncut, never cut along its full length);
 * - slots overlapping non-adjacent slots (`count > 2` and contour distance
 *   below `bridge`) return `INVALID_BENDCUTS_WAVE`.
 *
 * @param span - bend line length (mm).
 * @param params - resolved wave parameters.
 * @returns the plan (slots + removed area), or a validation error.
 */
export function planWaveCuts(span: number, params: WaveCutParams): Result<WaveCutPlan> {
  const { maxCut, bridge, edgeOffset, gap, depth } = params;
  const finite = [span, maxCut, bridge, edgeOffset, gap, depth].every((v) => Number.isFinite(v));
  if (
    !finite ||
    Math.min(bridge, gap, depth) <= EPS ||
    edgeOffset < 0 ||
    maxCut <= 2 * depth + gap + EPS
  ) {
    return err(
      validationError(
        'INVALID_BENDCUTS_WAVE',
        `wave: need positive gap/bridge/depth, non-negative edgeOffset, and maxCut > 2·depth + gap (got ${JSON.stringify({ ...params, span })})`
      )
    );
  }
  const usable = span - 2 * edgeOffset;
  if (usable <= 2 * depth + gap + EPS) {
    return ok({ params, span, slots: [], removedArea: 0 });
  }
  // Neighboring end segments are parallel diagonals. For large bridges the
  // nearest points are their rounded tips instead of the diagonal sides.
  const distance = bridge + gap;
  const tipSpacing =
    distance <= 2 * Math.SQRT2 * depth
      ? Math.SQRT2 * distance - 2 * depth
      : Math.sqrt(distance * distance - 4 * depth * depth);
  const spacing = tipSpacing - gap;
  const denom = maxCut + spacing;
  if (denom <= EPS) {
    return err(
      validationError(
        'INVALID_BENDCUTS_WAVE',
        `wave: increase maxCut or bridge width to lay out slots (maxCut=${maxCut}, spacing=${spacing})`
      )
    );
  }
  const count = Math.max(1, Math.floor((usable + spacing) / denom));
  const length = Math.min(maxCut, usable);
  const start = (span - count * length - (count - 1) * spacing) / 2;
  const slots: BendWaveSlot[] = [];
  for (let i = 0; i < count; i += 1) {
    const a = start + i * (length + spacing) + gap / 2;
    const b = a + length - gap;
    slots.push({ a, b, side: i % 2 === 0 ? 1 : -1 });
  }
  if (count > 2) {
    const c0 = waveSlotCenterline(slots[0]!, depth);
    const c2 = waveSlotCenterline(slots[2]!, depth);
    const contourGap = polylineDistance(c0, c2) - gap;
    if (contourGap < bridge - EPS) {
      return err(
        validationError(
          'INVALID_BENDCUTS_WAVE',
          `wave: increase cut length or bridge width to separate non-adjacent slots (gap ${contourGap.toFixed(4)} < bridge ${bridge})`
        )
      );
    }
  }
  const removedArea = slots.reduce((sum, s) => sum + waveSlotArea(s, gap, depth), 0);
  return ok({ params, span, slots, removedArea });
}

/** Intersection of two offset lines through `vertex` (left-normal offset `off`). */
function offsetLineIntersection(
  vertex: WavePt2,
  dA: WavePt2,
  nA: WavePt2,
  dB: WavePt2,
  nB: WavePt2,
  off: number
): WavePt2 {
  const pA = add(vertex, mul(nA, off));
  const pB = add(vertex, mul(nB, off));
  const denom = cross(dA, dB);
  const t = cross(sub(pB, pA), dB) / denom;
  return add(pA, mul(dA, t));
}

/**
 * Closed outline polygon of one wave slot in bend-line local coordinates
 * (`x` along the bend line, `y` perpendicular). The contour is the exact
 * round-capped, round-joined stroke of {@link waveSlotCenterline}, sampled to
 * straight-line points (closed, first point not repeated).
 *
 * @param slot - the slot placement.
 * @param gap - stroke width (mm).
 * @param depth - slot pocket depth on the slot's side of the bend line (mm).
 * @returns ordered boundary polygon points.
 */
export function waveSlotBoundary(slot: BendWaveSlot, gap: number, depth: number): WavePt2[] {
  const r = gap / 2;
  const pts = waveSlotCenterline(slot, depth);
  const m = pts.length - 1;
  const d: WavePt2[] = [];
  const n: WavePt2[] = [];
  for (let i = 0; i < m; i += 1) {
    const dv = sub(pts[i + 1]!, pts[i]!);
    const l = norm(dv);
    const u: WavePt2 = [dv[0] / l, dv[1] / l];
    d.push(u);
    n.push([-u[1], u[0]]);
  }
  const out: WavePt2[] = [];
  const push = (p: WavePt2): void => {
    const last = out[out.length - 1];
    if (last === undefined || Math.hypot(p[0] - last[0], p[1] - last[1]) > 1e-12) out.push(p);
  };
  const arc = (center: WavePt2, start: WavePt2, sweep: number): void => {
    const rad = norm(sub(start, center));
    const a0 = Math.atan2(start[1] - center[1], start[0] - center[0]);
    const steps = Math.max(2, Math.ceil(Math.abs(sweep) / ARC_STEP));
    for (let k = 1; k <= steps; k += 1) {
      const th = a0 + (sweep * k) / steps;
      push([center[0] + rad * Math.cos(th), center[1] + rad * Math.sin(th)]);
    }
  };

  const n0 = n[0]!;
  push(sub(pts[0]!, mul(n0, r)));
  for (let i = 0; i < m; i += 1) {
    const rend = sub(pts[i + 1]!, mul(n[i]!, r));
    push(rend);
    if (i < m - 1) {
      const t = turnAngle(d[i]!, d[i + 1]!);
      if (t > EPS) {
        // Left turn: the right side is the outer side — round join arc.
        const nextStart = sub(pts[i + 1]!, mul(n[i + 1]!, r));
        arc(pts[i + 1]!, rend, t);
        push(nextStart);
      } else if (t < -EPS) {
        // Right turn: the right side is the inner side — sharp corner.
        const I = offsetLineIntersection(pts[i + 1]!, d[i]!, n[i]!, d[i + 1]!, n[i + 1]!, -r);
        push(I);
      }
    }
  }
  const lastN = n[m - 1]!;
  arc(pts[m]!, sub(pts[m]!, mul(lastN, r)), Math.PI);
  push(add(pts[m]!, mul(lastN, r)));
  for (let i = m - 1; i >= 0; i -= 1) {
    if (i === 0) {
      push(add(pts[0]!, mul(n[0]!, r)));
      break;
    }
    const t = turnAngle(d[i - 1]!, d[i]!);
    if (t < -EPS) {
      // Right turn: the left side is the outer side — round join arc (backward).
      const lstart = add(pts[i]!, mul(n[i]!, r));
      push(lstart);
      arc(pts[i]!, lstart, -t);
      push(add(pts[i]!, mul(n[i - 1]!, r)));
    } else if (t > EPS) {
      // Left turn: the left side is the inner side — sharp corner.
      const I = offsetLineIntersection(pts[i]!, d[i]!, n[i]!, d[i - 1]!, n[i - 1]!, r);
      push(I);
    }
  }
  arc(pts[0]!, add(pts[0]!, mul(n[0]!, r)), Math.PI);
  push(sub(pts[0]!, mul(n[0]!, r)));
  if (out.length > 1 && Math.hypot(out[0]![0] - out[out.length - 1]![0], out[0]![1] - out[out.length - 1]![1]) < 1e-9) {
    out.pop();
  }
  return out;
}

/** Placement of the bend line in the developed flat plane. */
export interface WaveFlatFrame {
  origin: WavePt2;
  along: WavePt2;
  out: WavePt2;
}

/**
 * Closed developed-plane wire for one wave slot on a placed bend line.
 *
 * @param slot - slot placement in bend-axis coordinates.
 * @param gap - slot width (mm).
 * @param depth - slot pocket depth (mm).
 * @param frame - bend-line placement in the developed plane.
 * @returns closed polyline wire, or an error when the wire cannot be closed.
 */
export function waveSlotWire(slot: BendWaveSlot, gap: number, depth: number, frame: WaveFlatFrame): Result<Wire> {
  const local = waveSlotBoundary(slot, gap, depth);
  const flat = local.map(
    ([x, y]): WavePt2 => [
      frame.origin[0] + frame.along[0] * x + frame.out[0] * y,
      frame.origin[1] + frame.along[1] * x + frame.out[1] * y,
    ]
  );
  const edges: Edge[] = [];
  for (let i = 0; i < flat.length; i += 1) {
    const a = flat[i]!;
    const b = flat[(i + 1) % flat.length]!;
    edges.push(line([a[0], a[1], 0], [b[0], b[1], 0]) as Edge);
  }
  const wire = wireLoop(edges);
  if (!wire.ok) return wire;
  return ok(wire.value);
}