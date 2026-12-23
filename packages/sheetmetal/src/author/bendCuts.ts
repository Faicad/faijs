/**
 * author/bendCuts — cut end clearance notches into a bend band ({@link addBendCuts}).
 *
 * A bend cut removes material from the bend zone at one or both ends of the bend
 * line so the corner clears the adjacent flange. The 3D tool is a box in the bend's
 * analytic frame (outward across the bend, along the bend axis, through the sheet
 * thickness) that spans the full curl radius `r + t` around the exact bend axis
 * recorded on the {@link BendFeature}; the cut is exact for straight bends.
 *
 * Independent implementation for faijs.
 */

import type { BendCutsFeature, BendCutsSpec, BendWaveCuts, SheetMetalPart, Solid } from '../types.js';
import { planWaveCuts } from './waveCuts.js';
import {
  type Result,
  type Vec3,
  ok,
  err,
  validationError,
  kernelError,
  cut,
  box,
  applyMatrix,
  getSolids,
  isValid,
  vecAdd,
  vecScale,
  vecCross,
  vecDot,
  vecNormalize,
  vecSub,
} from '@faicad/faijs/api';
import { normalizeSolid } from '../internal.js';
import { worldFrames } from '../authorFns.js';
import { regionEdge } from '../contourFlangeFns.js';
import { ROOT_FLAT_ID } from '../featureTreeFns.js';
import { healShape } from '../kernel/build.js';

const MARGIN = 1;

/**
 * Add end clearance cuts to a bend (flange).
 *
 * `mode: 'straight'` (default) removes a `width`-wide axial slice of the bend
 * band at the selected end(s) from the 3D solid; the cut is exact (analytic
 * cylinder axis + box tool) for straight bends. `mode: 'wave'` leaves the solid
 * untouched and lays out rounded laser relief slots alternating across the
 * bend line in the flat pattern (parameters default to thickness multiples:
 * `maxCut=6T, bridge=T, edgeOffset=T, gap=0.6T, depth=T`; a bend too short for
 * one slot is left uncut). Curved-flange ids are rejected with
 * `CURVED_BEND_UNSUPPORTED`.
 *
 * @param part - the sheet-metal part to cut.
 * @param spec - the bend cut specification.
 * @returns the updated part with the bend cut recorded, or an error.
 * @example
 * const cutPart = await addBendCuts(part, { flangeId: 'f1', width: 1 })
 * const wavePart = await addBendCuts(part, { flangeId: 'f1', mode: 'wave' })
 */
export async function addBendCuts(
  part: SheetMetalPart,
  spec: BendCutsSpec
): Promise<Result<SheetMetalPart>> {
  const mode = spec.mode ?? 'straight';
  const id = spec.id ?? `bendCuts-${spec.flangeId}`;
  if (id.includes('::')) {
    return err(validationError('INVALID_BENDCUTS_ID', `bendCuts id must not contain '::', got '${id}'`));
  }
  for (const existing of part.bendCuts ?? []) {
    if (existing.id === id) {
      return err(validationError('DUPLICATE_BENDCUTS', `duplicate bendCuts id '${id}'`));
    }
  }
  if ((part.curvedFlanges ?? []).some((c) => c.id === spec.flangeId)) {
    return err(
      validationError(
        'CURVED_BEND_UNSUPPORTED',
        `addBendCuts: bend band of curved flange '${spec.flangeId}' is not straight; curved bend cuts are not supported`
      )
    );
  }
  const flange = part.flanges.find((f) => f.id === spec.flangeId);
  const bend = part.bends.find((b) => b.id === spec.flangeId);
  if (flange === undefined || bend === undefined) {
    return err(validationError('UNKNOWN_FLANGE', `addBendCuts: flange '${spec.flangeId}' not found`));
  }
  const span = flange.span;

  if (mode === 'wave') {
    const t = part.thickness;
    const resolved = {
      maxCut: spec.maxCut ?? 6 * t,
      bridge: spec.bridge ?? t,
      edgeOffset: spec.edgeOffset ?? t,
      gap: spec.gap ?? 0.6 * t,
      depth: spec.depth ?? t,
    };
    const planned = planWaveCuts(span, resolved);
    if (!planned.ok) return planned;
    const wave: BendWaveCuts = {
      ...planned.value.params,
      span: planned.value.span,
      slots: planned.value.slots,
    };
    const feature: BendCutsFeature = {
      id,
      flangeId: spec.flangeId,
      width: resolved.gap,
      ranges: [],
      removedArea: planned.value.removedArea,
      mode: 'wave',
      wave,
    };
    return ok({ ...part, bendCuts: [...(part.bendCuts ?? []), feature] });
  }

  if (part.solid === undefined) {
    return err(validationError('NO_SOLID', 'addBendCuts: part has no folded solid to cut'));
  }
  const width = spec.width ?? part.thickness;
  if (!Number.isFinite(width) || width <= 0) {
    return err(validationError('INVALID_BENDCUTS_WIDTH', `bendCuts width must be positive, got ${width}`));
  }
  if (width >= span - 1e-9) {
    return err(
      validationError('INVALID_BENDCUTS_WIDTH', `bendCuts width ${width} must be less than bend span ${span}`)
    );
  }
  const ends = spec.ends ?? 'both';
  const cutStart = ends === 'start' || ends === 'both';
  const cutEnd = ends === 'end' || ends === 'both';

  // Analytic bend frame: axial start point on the parent edge, outward direction
  // across the bend, and the bend axis direction.
  const framesResult = worldFrames(part);
  if (!framesResult.ok) return framesResult;
  const parentId =
    flange.baseEdge.parentId === undefined || flange.baseEdge.parentId === 'base'
      ? ROOT_FLAT_ID
      : flange.baseEdge.parentId === 'face-0'
        ? ROOT_FLAT_ID
        : flange.baseEdge.parentId;
  const parentFrame = framesResult.value.get(parentId);
  if (parentFrame === undefined) {
    return err(validationError('UNKNOWN_PARENT', `addBendCuts: parent region '${parentId}' of '${spec.flangeId}' not found`));
  }
  const side = flange.baseEdge.side ?? 'xmax';
  if (parentFrame.shape !== undefined && parentFrame.shape.sides[side] === undefined) {
    return err(validationError('INVALID_REGION_EDGE', `addBendCuts: side '${side}' is not a single segment on '${parentId}'`));
  }
  const edge = regionEdge(parentFrame, side);
  const offset = flange.offset ?? flange.baseEdge.offset ?? 0;
  const axisPoint: Vec3 = [bend.axisOrigin[0], bend.axisOrigin[1], bend.axisOrigin[2]];
  const axisDir = vecNormalize(bend.axisDir as Vec3);
  const out = vecNormalize(edge.out);
  const axialOrigin = vecAdd(edge.start, vecScale(edge.dir, offset));
  const bendStart = vecDot(vecSub(axisPoint, axialOrigin), axisDir);

  const r = bend.rule.innerRadius;
  const reach = r + part.thickness + MARGIN;
  const e1 = out;
  const e2 = axisDir;
  const e3 = vecNormalize(vecCross(e1, e2));
  const linear = [e1[0], e2[0], e3[0], e1[1], e2[1], e3[1], e1[2], e2[2], e3[2]];

  const ranges: [number, number][] = [];
  if (cutStart) ranges.push([0, width]);
  if (cutEnd) ranges.push([span - width, span]);

  let solid: Solid = part.solid;
  try {
    for (const [s0, s1] of ranges) {
      const a0 = bendStart + s0 - MARGIN;
      const a1 = bendStart + s1 + MARGIN;
      const tool = (await box({ width: reach + MARGIN, depth: a1 - a0, height: 2 * reach })) as Solid;
      const placed = (await applyMatrix(tool, {
        linear,
        translation: [
          axisPoint[0] + e2[0] * a0 - e1[0] * MARGIN,
          axisPoint[1] + e2[1] * a0 - e1[1] * MARGIN,
          axisPoint[2] + e2[2] * a0 - e1[2] * MARGIN,
        ],
      } as never)) as Solid;
      solid = normalizeSolid(healShape(normalizeSolid((await cut(solid, placed)) as Solid)));
    }
  } catch (e) {
    return err(kernelError('CUT_FAILED', `bendCuts: ${e instanceof Error ? e.message : String(e)}`));
  }
  if (!isValid(solid) || getSolids(solid).length > 1) {
    return err(
      validationError('BENDCUTS_SEVERED_SOLID', `addBendCuts: width ${width} severs flange '${spec.flangeId}' into multiple bodies`)
    );
  }

  const count = ranges.length;
  const removedArea = count * width * devOf(bend, part.thickness);
  const feature: BendCutsFeature = { id, flangeId: spec.flangeId, width, ranges, removedArea };
  return ok({ ...part, solid, bendCuts: [...(part.bendCuts ?? []), feature] });
}

/** Bend allowance of the bend (develop width of the removed slice). */
function devOf(
  bend: { angleDeg: number; rule: { innerRadius: number; kFactor: number } },
  thickness: number
): number {
  const theta = (Math.abs(bend.angleDeg) * Math.PI) / 180;
  return theta * (bend.rule.innerRadius + bend.rule.kFactor * thickness);
}