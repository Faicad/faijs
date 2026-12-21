import { getBounds } from './geometryOps.js';
import type { Solid } from './types.js';
import { translate } from './geometryOps.js';
import {type Result, type Vec3, ok, err, kernelError, validationError, box, cut, rotate, vecSub, vecAdd, vecScale, vecCross, vecDot, vecNormalize} from '@faicad/faijs/api';
import type { BendFeature, SheetMetalPart } from './types.js';
import { normalizeSolid } from './internal.js';

/** An oriented cutting plane: material on the `+normal` side is removed. */
export interface MiterPlane {
  origin: Vec3;
  normal: Vec3;
}

/**
 * General miter primitive: cut a sheet-metal part by a plane, removing the
 * material on the `+normal` side. The tool is a half-space block sized to the
 * part's bounding box, so the cut is exact regardless of part extent.
 *
 * @param part - the sheet metal part to cut.
 * @param plane - the miter plane definition.
 * @returns the updated part with the miter cut applied, or an error.
 * @example
 * const cut = await miterCut(part, { origin: [0, 0, 0], normal: [1, 0, 0] })
 */
export async function miterCut(part: SheetMetalPart, plane: MiterPlane): Promise<Result<SheetMetalPart>> {
  const solid = part.solid;
  if (solid === undefined) {
    return err(validationError('NO_SOLID', 'miterCut: part has no folded solid to cut'));
  }
  let solidOut: Solid;
  try {
    const tool = await halfSpaceTool(solid, plane);
    if (!tool.ok) return tool;
    solidOut = normalizeSolid((await cut(solid, tool.value)) as Solid);
  } catch (e) {
    return err(kernelError('CUT_FAILED', `miter cut: ${e instanceof Error ? e.message : String(e)}`));
  }

  return ok({ ...part, solid: solidOut });
}

/**
 * Auto corner-miter between two adjacent flanges. The miter plane is vertical at
 * their shared corner, bisects the two directions that point out of the part, and
 * is offset outward by half the gap. The single cut trims the ends of both flanges
 * to a clean mitered corner and leaves the base flat and the bend lines whole.
 *
 * @param part - the sheet metal part to miter.
 * @param flangeIdA - the first flange ID.
 * @param flangeIdB - the second flange ID.
 * @param gap - the gap between flanges (default 0).
 * @returns the updated part with the miter corner applied, or an error.
 * @example
 * const mitered = await autoMiterCorner(part, 'f1', 'f2')
 */
export async function autoMiterCorner(
  part: SheetMetalPart,
  flangeIdA: string,
  flangeIdB: string,
  gap = 0
): Promise<Result<SheetMetalPart>> {
  if (part.solid === undefined) {
    return err(validationError('NO_SOLID', 'autoMiterCorner: part has no folded solid'));
  }
  if (!Number.isFinite(gap) || gap < 0) {
    return err(validationError('INVALID_GAP', `miter gap must be a finite, non-negative number, got ${gap}`));
  }
  const bendA = part.bends.find((b) => b.id === flangeIdA);
  const bendB = part.bends.find((b) => b.id === flangeIdB);
  if (bendA === undefined || bendB === undefined) {
    return err(
      validationError('UNKNOWN_FLANGE', `autoMiterCorner: flange '${flangeIdA}' or '${flangeIdB}' not found`)
    );
  }

  const axisA = vecNormalize(bendA.axisDir);
  const axisB = vecNormalize(bendB.axisDir);
  const corner = cornerPoint(bendA.axisOrigin, axisA, bendB.axisOrigin, axisB);

  // The miter plane is vertical at the corner, and its normal bisects the two
  // directions that point out of the part across each bend line. The cut removes
  // the +normal side, which holds only the ends of the two flanges.
  const planeNormal = miterNormal(
    axisA,
    bendLineMid(part, bendA, axisA),
    axisB,
    bendLineMid(part, bendB, axisB),
    corner
  );
  if (planeNormal === undefined) {
    return err(
      validationError('PARALLEL_FLANGES', 'autoMiterCorner: flange bend axes are parallel; no corner to miter')
    );
  }
  const origin = vecAdd(corner, vecScale(planeNormal, gap * 0.5));

  const cutResult = await miterCut(part, { origin, normal: planeNormal });
  if (!cutResult.ok) return cutResult;

  return ok({
    ...cutResult.value,
    miters: [...(part.miters ?? []), { flangeA: flangeIdA, flangeB: flangeIdB, gap }],
  });
}

/** Point on the line of bend A closest to the line of bend B (their shared corner). */
function cornerPoint(originA: Vec3, dirA: Vec3, originB: Vec3, dirB: Vec3): Vec3 {
  const w0 = vecSub(originA, originB);
  const a = vecDot(dirA, dirA);
  const b = vecDot(dirA, dirB);
  const c = vecDot(dirB, dirB);
  const d = vecDot(dirA, w0);
  const e = vecDot(dirB, w0);
  const denom = a * c - b * b;
  if (Math.abs(denom) < 1e-9) return originA;
  const sc = (b * e - c * d) / denom;
  return vecAdd(originA, vecScale(dirA, sc));
}

/** Midpoint of a bend line. The line starts at the axis origin and runs the span of its flange. */
function bendLineMid(part: SheetMetalPart, bend: BendFeature, axis: Vec3): Vec3 {
  const span = part.flanges.find((f) => f.id === bend.id)?.span ?? 0;
  return vecAdd(bend.axisOrigin, vecScale(axis, span / 2));
}

/**
 * Normal of the miter plane between two flanges whose bend axes are `dirA`/`dirB`:
 * the bisector of the two directions that point out of the part. The outward
 * direction of a flange is perpendicular to its bend axis in the plane of the two
 * axes, and points away from the bend line of the other flange (`midA`/`midB` are
 * the midpoints of the two bend lines). The bend axes do not give this direction:
 * their sum lies along the diagonal of the part, and a cut there removes half of it.
 */
function miterNormal(dirA: Vec3, midA: Vec3, dirB: Vec3, midB: Vec3, corner: Vec3): Vec3 | undefined {
  const up = vecCross(dirA, dirB);
  if (Math.hypot(up[0], up[1], up[2]) < 1e-9) return undefined;
  const outward = (dir: Vec3, otherMid: Vec3): Vec3 => {
    const run = vecNormalize(vecCross(dir, up));
    return vecDot(run, vecSub(otherMid, corner)) > 0 ? vecScale(run, -1) : run;
  };
  return vecNormalize(vecAdd(outward(dirA, midB), outward(dirB, midA)));
}

const Z_AXIS: Vec3 = [0, 0, 1];

async function halfSpaceTool(solid: Solid, plane: MiterPlane): Promise<Result<Solid>> {
  const normal = vecNormalize(plane.normal);
  if (Math.hypot(normal[0], normal[1], normal[2]) < 1e-9) {
    return err(validationError('INVALID_PLANE', 'miter plane normal must be non-zero'));
  }

  const b = getBounds(solid);
  const diag = Math.hypot(b.xMax - b.xMin, b.yMax - b.yMin, b.zMax - b.zMin);
  const size = diag * 2 + 2;

  // A cube whose bottom (−Z) face lies on the XY plane through the origin, extending
  // up in +Z, then rotated so +Z maps onto the plane normal and translated onto the
  // plane origin. After alignment its open boundary is the miter plane and its body
  // fills the +normal half-space.
  try {
    let tool: Solid = (await box({ width: size, depth: size, height: size })) as Solid;
    tool = (await translate(tool, [-size / 2, -size / 2, 0])) as Solid;

    const aligned = await alignZTo(tool, normal);
    return ok((await translate(aligned, plane.origin)) as Solid);
  } catch (e) {
    return err(kernelError('MITER_TOOL_FAILED', `half-space tool: ${e instanceof Error ? e.message : String(e)}`));
  }
}

/** Rotate a shape so its local +Z axis points along `target` (about the origin). */
async function alignZTo(shape: Solid, target: Vec3): Promise<Solid> {
  const dot = vecDot(Z_AXIS, target);
  if (dot > 1 - 1e-9) return shape;
  if (dot < -1 + 1e-9) {
    return (await rotate(shape, Math.PI, { at: [0, 0, 0], axis: [1, 0, 0] })) as Solid;
  }
  const axis = vecNormalize(vecCross(Z_AXIS, target));
  const angleRad = Math.acos(Math.max(-1, Math.min(1, dot)));
  return (await rotate(shape, angleRad, { at: [0, 0, 0], axis })) as Solid;
}
