/**
 * author/junction — closed-corner geometry between two adjacent flanges
 * ({@link addJunction}).
 *
 * Two perpendicular flanges folded up from adjacent edges of the same base leave
 * an open corner notch. A junction fuses a square corner post into that corner
 * (overlapping the base corner and both flange ends so the result is one solid)
 * and records the developed-plane rectangle the post adds to the flat pattern.
 *
 * Supported: two root-base flanges on adjacent sides (`xmax`/`xmin` ×
 * `ymax`/`ymin`), both folded 90° in the same direction. Anything else returns a
 * validation error instead of fabricating geometry.
 *
 * Independent implementation for faijs.
 */

import type {
  FlangeFeature,
  FlatSide,
  JunctionFeature,
  JunctionSpec,
  SheetMetalPart,
  Solid,
} from '../types.js';
import {
  type Result,
  ok,
  err,
  validationError,
  kernelError,
  box,
  fuse,
  getSolids,
  isValid,
  vecCross,
  vecNormalize,
} from '@faicad/faijs/api';
import { normalizeSolid } from '../internal.js';
import { healShape } from '../kernel/build.js';
import { translate } from '../geometryOps.js';

const EPS = 1e-6;

/**
 * Close the corner between two adjacent perpendicular flanges with a square corner
 * post fused to the part.
 *
 * @param part - the sheet-metal part whose corner is closed.
 * @param spec - the junction specification (two flange ids).
 * @returns the updated part with the junction recorded, or an error.
 * @example
 * const closed = await addJunction(part, { flangeA: 'f1', flangeB: 'f2' })
 */
export async function addJunction(
  part: SheetMetalPart,
  spec: JunctionSpec
): Promise<Result<SheetMetalPart>> {
  if (part.solid === undefined) {
    return err(validationError('NO_SOLID', 'addJunction: part has no folded solid'));
  }
  const id = spec.id ?? `junction-${spec.flangeA}-${spec.flangeB}`;
  if (id.includes('::')) {
    return err(validationError('INVALID_JUNCTION_ID', `junction id must not contain '::', got '${id}'`));
  }
  for (const existing of part.junctions ?? []) {
    const same =
      existing.id === id ||
      (existing.flangeA === spec.flangeA && existing.flangeB === spec.flangeB) ||
      (existing.flangeA === spec.flangeB && existing.flangeB === spec.flangeA);
    if (same) {
      return err(validationError('DUPLICATE_JUNCTION', `junction '${spec.flangeA}' × '${spec.flangeB}' already recorded`));
    }
  }
  if (spec.flangeA === spec.flangeB) {
    return err(validationError('INVALID_JUNCTION', 'addJunction: flangeA and flangeB must differ'));
  }
  const flangeA = part.flanges.find((f) => f.id === spec.flangeA);
  const flangeB = part.flanges.find((f) => f.id === spec.flangeB);
  const bendA = part.bends.find((b) => b.id === spec.flangeA);
  const bendB = part.bends.find((b) => b.id === spec.flangeB);
  if (flangeA === undefined || flangeB === undefined || bendA === undefined || bendB === undefined) {
    return err(validationError('UNKNOWN_FLANGE', `addJunction: flange '${spec.flangeA}' or '${spec.flangeB}' not found`));
  }
  const axisA = vecNormalize(bendA.axisDir);
  const axisB = vecNormalize(bendB.axisDir);
  if (Math.hypot(...vecCross(axisA, axisB)) < EPS) {
    return err(
      validationError('PARALLEL_FLANGES', 'addJunction: flange bend axes are parallel; no corner to close')
    );
  }

  const sideA = sideOf(flangeA);
  const sideB = sideOf(flangeB);
  const aX = sideA === 'xmax' || sideA === 'xmin';
  const bX = sideB === 'xmax' || sideB === 'xmin';
  if (aX === bX) {
    return err(
      validationError('INVALID_JUNCTION', 'addJunction: flanges must fold off adjacent (perpendicular) base sides')
    );
  }
  if (!isRoot(flangeA) || !isRoot(flangeB)) {
    return err(
      validationError('JUNCTION_UNSUPPORTED', 'addJunction: only flanges folded directly off the base are supported')
    );
  }
  const dirA = flangeA.direction ?? 'up';
  const dirB = flangeB.direction ?? 'up';
  if (dirA !== dirB) {
    return err(validationError('JUNCTION_UNSUPPORTED', 'addJunction: flanges fold in opposite directions'));
  }
  if (Math.abs(Math.abs(flangeA.angleDeg) - 90) > 1e-6 || Math.abs(Math.abs(flangeB.angleDeg) - 90) > 1e-6) {
    return err(validationError('JUNCTION_UNSUPPORTED', 'addJunction: only 90° flanges are supported'));
  }

  const T = part.thickness;
  const rMax = Math.max(flangeA.rule.innerRadius, flangeB.rule.innerRadius);
  const extend = rMax + T;
  const sideX = aX ? sideA : sideB;
  const sideY = aX ? sideB : sideA;

  // Axis-aligned corner post footprint: overlaps the base corner by T along both
  // axes and extends `extend` outward past the base corner.
  const x0 = sideX === 'xmax' ? part.baseLength - T : -extend;
  const x1 = sideX === 'xmax' ? part.baseLength + extend : T;
  const y0 = sideY === 'ymax' ? part.width - T : -extend;
  const y1 = sideY === 'ymax' ? part.width + extend : T;

  const hMin = Math.min(flangeA.length, flangeB.length);
  const reach = T + 2 * rMax + T + hMin;
  const z0 = dirA === 'up' ? 0 : -reach;
  const z1 = dirA === 'up' ? reach : T;

  let solid: Solid;
  try {
    const raw = (await box({ width: x1 - x0, depth: y1 - y0, height: z1 - z0 })) as Solid;
    const placed = (await translate(raw, [x0, y0, z0])) as Solid;
    solid = normalizeSolid(healShape(normalizeSolid((await fuse(part.solid, placed)) as Solid)));
  } catch (e) {
    return err(kernelError('FUSE_FAILED', `addJunction: ${e instanceof Error ? e.message : String(e)}`));
  }
  if (!isValid(solid) || getSolids(solid).length > 1) {
    return err(
      validationError('JUNCTION_INVALID_SOLID', `addJunction: post between '${spec.flangeA}' and '${spec.flangeB}' did not produce a single valid body`)
    );
  }

  const flatRect: [number, number, number, number] = [x0, y0, x1, y1];
  const flatArea = (x1 - x0) * (y1 - y0) - T * T;
  const feature: JunctionFeature = {
    id,
    flangeA: spec.flangeA,
    flangeB: spec.flangeB,
    post: [x0, y0, x1, y1],
    flatRect,
    flatArea,
  };
  return ok({ ...part, solid, junctions: [...(part.junctions ?? []), feature] });
}

function sideOf(f: FlangeFeature): FlatSide {
  return f.baseEdge.side ?? 'xmax';
}

function isRoot(f: FlangeFeature): boolean {
  const p = f.baseEdge.parentId;
  return p === undefined || p === 'root' || p === 'base' || p === 'face-0';
}