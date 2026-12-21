import type { Solid, FlatSide, RegionPt2, RegionShape, RegionSide, InPlaneBendSpec, LocalBendFeature, BendFeature, SheetMetalPart } from './types.js';
import {
  type Result,
  type Vec3,
  ok,
  err,
  kernelError,
  validationError,
  fuse,
  cut,
  polygon,
  extrude,
  rotate,
  getSolids,
  isValid,
  vecAdd,
  vecScale,
  vecDot,
  vecCross,
  vecNormalize,
} from '@faicad/faijs/api';
import {
  worldFrames,
  buildBendPatch,
  frameTransform,
  rectRegionShape,
  type FlatFrame,
} from './authorFns.js';
import { featureTree, ROOT_FLAT_ID } from './featureTreeFns.js';
import { tryResolveAnglePair, angleRadOf, anglePair } from './angles.js';
import { developedLength } from './allowanceFns.js';
import { radToDeg } from './angles.js';
import { normalizeSolid } from './internal.js';
import { pointStrictlyInPolygon } from './regionPolygonFns.js';

const EPS = 1e-6;
const LINE_EPS = 1e-7;
const FLAT_SIDES: readonly FlatSide[] = ['xmin', 'xmax', 'ymin', 'ymax'];

/**
 * Add an in-plane bend to an existing sheet-metal part. The target region's
 * polygon is split along the support line into fixed and moving polygons; the
 * moving polygon is rotated about the bend axis and the new bend patch fuses
 * between the two. The input part is not mutated on failure; on success the target region id is replaced by
 * `localBend::<id>::fixed` and `localBend::<id>::moving`.
 *
 * @param part - the part to modify.
 * @param spec - the in-plane bend specification.
 * @returns the updated part, or a validation/kernel error.
 * @example
 * const bent = await addInPlaneBend(part, {
 *   id: 'arm', region: 'base',
 *   line: { start: [20, -5], end: [20, 80] },
 *   angleDeg: 90, direction: 'up', fixedSide: 'left',
 *   rule: { innerRadius: 1, kFactor: 0.44 },
 * })
 */
export async function addInPlaneBend(
  part: SheetMetalPart,
  spec: InPlaneBendSpec
): Promise<Result<SheetMetalPart>> {
  return applyInPlaneBend(part, spec);
}

/**
 * Core implementation shared by {@link addInPlaneBend} and `AuthorSpec.localBends`.
 * Applies one in-plane bend to `part` without mutating it.
 *
 * @param part - the part to modify.
 * @param spec - the in-plane bend specification.
 * @returns the updated part, or a validation/kernel error.
 */
export async function applyInPlaneBend(
  part: SheetMetalPart,
  spec: InPlaneBendSpec
): Promise<Result<SheetMetalPart>> {
  if (part.solid === undefined) {
    return err(validationError('NO_SOLID', 'addInPlaneBend: part has no folded solid to bend'));
  }
  if (typeof spec.id !== 'string' || spec.id === '' || spec.id.includes('::')) {
    return err(validationError('INVALID_LOCAL_BEND_ID', `local bend id must be non-empty and contain no '::', got '${spec.id}'`));
  }
  if ((part.localBends ?? []).some((lb) => lb.id === spec.id)) {
    return err(validationError('INVALID_LOCAL_BEND_ID', `duplicate local bend id '${spec.id}'`));
  }

  const angleResult = tryResolveAnglePair(spec, 'angle', { required: true, label: `local bend '${spec.id}'` });
  if (!angleResult.ok || angleResult.value === undefined) {
    return err(validationError('INVALID_BEND_ANGLE', `local bend '${spec.id}' requires exactly one of angleDeg/angleRad`));
  }
  const angleRad = angleResult.value;
  if (!Number.isFinite(angleRad) || angleRad <= 0 || angleRad > Math.PI + 1e-12) {
    return err(
      validationError(
        'INVALID_BEND_ANGLE',
        `local bend '${spec.id}' angle must be in (0, 180°] / (0, π] rad, got ${angleRad} rad`
      )
    );
  }
  if (
    spec.rule === undefined ||
    !Number.isFinite(spec.rule.innerRadius) ||
    spec.rule.innerRadius < 0 ||
    !Number.isFinite(spec.rule.kFactor)
  ) {
    return err(validationError('INVALID_BEND_ANGLE', `local bend '${spec.id}' requires a valid BendRule`));
  }
  const direction: 'up' | 'down' = spec.direction ?? 'up';
  if (direction !== 'up' && direction !== 'down') {
    return err(validationError('INVALID_BEND_ANGLE', `local bend '${spec.id}' direction must be 'up' or 'down'`));
  }
  const fixedSide = spec.fixedSide ?? 'left';
  if (fixedSide !== 'left' && fixedSide !== 'right') {
    return err(validationError('INVALID_BEND_LINE', `local bend '${spec.id}' fixedSide must be 'left' or 'right'`));
  }

  const treeResult = featureTree(part);
  if (!treeResult.ok) return treeResult;
  const tree = treeResult.value;
  const regionId =
    spec.region === 'base' || spec.region === 'face-0' ? ROOT_FLAT_ID : spec.region;
  const targetNode = tree.nodes.get(regionId);
  if (targetNode === undefined) {
    return err(validationError('UNKNOWN_REGION', `addInPlaneBend: region '${spec.region}' not found`));
  }
  const framesResult = worldFrames(part, tree);
  if (!framesResult.ok) return framesResult;
  const targetFrame = framesResult.value.get(regionId);
  if (targetFrame === undefined) {
    return err(validationError('UNKNOWN_REGION', `addInPlaneBend: region '${spec.region}' not found`));
  }

  if (isRegionBusy(part, targetNode.id, targetNode.flange?.id)) {
    return err(
      validationError(
        'LOCAL_BEND_REGION_BUSY',
        `addInPlaneBend: region '${spec.region}' already has attached features/subregions`
      )
    );
  }

  const originalShape: RegionShape =
    targetNode.shape ??
    targetFrame.shape ??
    rectRegionShape(
      regionId === ROOT_FLAT_ID ? part.baseLength : targetFrame.uLen,
      regionId === ROOT_FLAT_ID ? part.width : targetFrame.vLen
    );
  const basePoly = normalizePoly(originalShape.outline);

  const line = spec.line;
  if (
    line === undefined ||
    !isFinitePt(line.start) ||
    !isFinitePt(line.end)
  ) {
    return err(validationError('INVALID_BEND_LINE', `local bend '${spec.id}' line must have finite start/end points`));
  }
  const rawDx = line.end[0] - line.start[0];
  const rawDy = line.end[1] - line.start[1];
  const rawLen = Math.hypot(rawDx, rawDy);
  if (rawLen <= EPS) {
    return err(validationError('INVALID_BEND_LINE', `local bend '${spec.id}' line start and end must be distinct`));
  }
  const lineDir: RegionPt2 = [rawDx / rawLen, rawDy / rawLen];

  const splitResult = splitPolygonByLine(basePoly, line.start, lineDir, fixedSide);
  if (!splitResult.ok) {
    return err(validationError('INVALID_BEND_LINE', `local bend '${spec.id}': ${splitResult.reason}`));
  }
  const { intersections, fixedPolygon, movingPolygon } = splitResult.value;

  const leftNormal: RegionPt2 = [-lineDir[1], lineDir[0]];
  const moveDir: RegionPt2 =
    fixedSide === 'left' ? [-leftNormal[0], -leftNormal[1]] : leftNormal;
  const axisLocal: RegionPt2 = [-moveDir[1], moveDir[0]];

  // Sort the two boundary intersections along the canonical +Y (axis) direction.
  const sorted = [...intersections].sort(
    (a, b) => a[0] * axisLocal[0] + a[1] * axisLocal[1] - (b[0] * axisLocal[0] + b[1] * axisLocal[1])
  );
  const p0 = sorted[0] as RegionPt2;
  const p1 = sorted[1] as RegionPt2;
  const lineLength = (p1[0] - p0[0]) * axisLocal[0] + (p1[1] - p0[1]) * axisLocal[1];
  if (!Number.isFinite(lineLength) || lineLength <= EPS) {
    return err(validationError('INVALID_BEND_LINE', `local bend '${spec.id}' has a degenerate bend segment`));
  }

  const devResult = developedLength(radToDeg(angleRad), part.thickness, spec.rule);
  if (!devResult.ok) return devResult;
  const ba = devResult.value;

  const moveWorld = vecNormalize(
    vecAdd(vecScale(targetFrame.u, moveDir[0]), vecScale(targetFrame.v, moveDir[1]))
  );
  const axisWorld = vecNormalize(
    vecAdd(vecScale(targetFrame.u, axisLocal[0]), vecScale(targetFrame.v, axisLocal[1]))
  );
  const p0BaseWorld = vecAdd(
    vecAdd(targetFrame.origin, vecScale(targetFrame.u, p0[0])),
    vecScale(targetFrame.v, p0[1])
  );
  const frameH = frameHandedness(targetFrame);
  const mirrored = frameH < 0;
  const place = frameTransform(
    mirrored ? vecScale(axisWorld, -1) : axisWorld,
    moveWorld,
    targetFrame.n,
    p0BaseWorld,
    0
  );
  const axisZ = direction === 'up' ? part.thickness + spec.rule.innerRadius : -spec.rule.innerRadius;

  const toCanonical = (p: RegionPt2): RegionPt2 => {
    const dx = p[0] - p0[0];
    const dy = p[1] - p0[1];
    const cx = dx * moveDir[0] + dy * moveDir[1];
    const cy = dx * axisLocal[0] + dy * axisLocal[1];
    return mirrored ? [cx, -cy] : [cx, cy];
  };
  const fixedCanon = fixedPolygon.map(toCanonical);
  const movingCanon = movingPolygon.map(toCanonical);

  const pieceResult = await buildLocalBendPiece(
    fixedCanon,
    movingCanon,
    lineLength,
    mirrored ? -lineLength : 0,
    angleRad,
    axisZ,
    part.thickness,
    spec.rule.innerRadius,
    direction,
    place
  );
  if (!pieceResult.ok) return pieceResult;

  // Replace the target region's material in the existing solid with the new piece.
  const targetPrism = await buildPrismPlaced(originalShape.outline, part.thickness, targetFrame);
  if (!targetPrism.ok) return targetPrism;
  let remaining: Solid | undefined;
  try {
    const cutResult = await cut(part.solid, targetPrism.value);
    const solids = getSolids(cutResult as Solid);
    remaining = solids.length > 0 ? normalizeSolid(cutResult as Solid) : undefined;
  } catch (e) {
    return err(kernelError('LOCAL_BEND_BOOLEAN_FAILED', `local bend '${spec.id}' cut: ${e instanceof Error ? e.message : String(e)}`));
  }

  let newSolid: Solid;
  try {
    if (remaining === undefined) {
      newSolid = normalizeSolid(pieceResult.value);
    } else {
      newSolid = normalizeSolid((await fuse(remaining, pieceResult.value)) as Solid);
    }
  } catch (e) {
    return err(kernelError('LOCAL_BEND_BOOLEAN_FAILED', `local bend '${spec.id}' fuse: ${e instanceof Error ? e.message : String(e)}`));
  }
  if (!isValid(newSolid) || getSolids(newSolid).length !== 1) {
    return err(kernelError('LOCAL_BEND_BOOLEAN_FAILED', `local bend '${spec.id}' did not produce a single valid solid`));
  }

  const fixedShape = cropRegionShape(fixedPolygon, originalShape);
  const movingShape = cropRegionShape(movingPolygon, originalShape);
  const fixedId = `localBend::${spec.id}::fixed`;
  const movingId = `localBend::${spec.id}::moving`;
  const bendId = `localBend::${spec.id}`;
  const axisOrigin = place.point([0, 0, axisZ]);
  const bendAxisDir = axisWorld;
  const bend: BendFeature = {
    id: bendId,
    axisOrigin: [axisOrigin[0], axisOrigin[1], axisOrigin[2]],
    axisDir: [bendAxisDir[0], bendAxisDir[1], bendAxisDir[2]],
    ...anglePair(angleRad),
    direction,
    rule: spec.rule,
  };
  const feature: LocalBendFeature = {
    id: spec.id,
    bendId,
    region: regionId,
    fixedId,
    movingId,
    intersection: { start: [p0[0], p0[1]], end: [p1[0], p1[1]] },
    moveDir: [moveDir[0], moveDir[1]],
    fixedPolygon,
    movingPolygon,
    fixedShape,
    movingShape,
    bend,
    ba,
    lineLength,
  };

  return ok({
    ...part,
    solid: newSolid,
    bends: [...part.bends, bend],
    localBends: [...(part.localBends ?? []), feature],
  });
}

function isFinitePt(p: unknown): p is RegionPt2 {
  return (
    Array.isArray(p) &&
    p.length >= 2 &&
    typeof p[0] === 'number' &&
    typeof p[1] === 'number' &&
    Number.isFinite(p[0]) &&
    Number.isFinite(p[1])
  );
}

function isRegionBusy(part: SheetMetalPart, targetId: string, flangeId?: string): boolean {
  const matches = (region: string | undefined): boolean => {
    if (region === undefined) return false;
    if (region === targetId) return true;
    if (flangeId !== undefined && region === flangeId) return true;
    if (targetId === ROOT_FLAT_ID && (region === 'base' || region === 'face-0')) return true;
    return false;
  };
  for (const f of part.flanges) {
    const ref = f.baseEdge;
    if (ref.parentId === targetId) return true;
    if (targetId === ROOT_FLAT_ID && (ref.parentId === undefined || ref.parentId === ROOT_FLAT_ID || ref.parentId === 'face-0')) {
      return true;
    }
  }
  for (const h of part.hems ?? []) if (matches(h.region)) return true;
  for (const j of part.jogs ?? []) if (matches(j.region)) return true;
  for (const c of part.cutouts ?? []) if (matches(c.region)) return true;
  for (const t of part.tabs ?? []) if (matches(t.region)) return true;
  for (const f of part.forms ?? []) if (matches(f.region)) return true;
  for (const r of part.reliefs ?? []) {
    if (matches(r.flangeA) || matches(r.flangeB)) return true;
  }
  for (const m of part.miters ?? []) if (matches(m.flangeA) || matches(m.flangeB)) return true;
  for (const lb of part.localBends ?? []) {
    if (lb.fixedId === targetId) return true;
  }
  return false;
}

function signedArea(poly: RegionPt2[]): number {
  let sum = 0;
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i] as RegionPt2;
    const b = poly[(i + 1) % poly.length] as RegionPt2;
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return sum / 2;
}

function normalizePoly(poly: RegionPt2[]): RegionPt2[] {
  const out: RegionPt2[] = [];
  for (const p of poly) {
    const last = out[out.length - 1];
    if (last === undefined || Math.hypot(last[0] - p[0], last[1] - p[1]) > 1e-9) out.push([p[0], p[1]]);
  }
  if (out.length > 1) {
    const first = out[0] as RegionPt2;
    const last = out[out.length - 1] as RegionPt2;
    if (Math.hypot(first[0] - last[0], first[1] - last[1]) <= 1e-9) out.pop();
  }
  return signedArea(out) < 0 ? out.reverse() : out;
}

function splitPolygonByLine(
  poly: RegionPt2[],
  origin: RegionPt2,
  dir: RegionPt2,
  fixedSide: 'left' | 'right'
):
  | {
      ok: true;
      value: {
        intersections: [RegionPt2, RegionPt2];
        fixedPolygon: RegionPt2[];
        movingPolygon: RegionPt2[];
      };
    }
  | { ok: false; reason: string } {
  if (poly.length < 3) return { ok: false, reason: 'target polygon has fewer than 3 vertices' };
  const dist = (p: RegionPt2): number => dir[0] * (p[1] - origin[1]) - dir[1] * (p[0] - origin[0]);
  const hits: RegionPt2[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    const a = poly[i] as RegionPt2;
    const b = poly[(i + 1) % poly.length] as RegionPt2;
    const da = dist(a);
    const db = dist(b);
    if (Math.abs(da) <= LINE_EPS && Math.abs(db) <= LINE_EPS) {
      return { ok: false, reason: 'bend line overlaps a boundary edge' };
    }
    if (Math.abs(da) <= LINE_EPS || Math.abs(db) <= LINE_EPS) {
      return { ok: false, reason: 'bend line passes through a boundary vertex' };
    }
    if (da * db < 0) {
      const t = da / (da - db);
      hits.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
    }
  }
  const unique: RegionPt2[] = [];
  for (const h of hits) {
    if (!unique.some((u) => Math.hypot(u[0] - h[0], u[1] - h[1]) <= LINE_EPS)) unique.push(h);
  }
  if (unique.length !== 2) {
    return { ok: false, reason: `bend line must intersect the boundary at exactly two points, got ${unique.length}` };
  }
  const [ia, ib] = unique as [RegionPt2, RegionPt2];
  const chord = Math.hypot(ib[0] - ia[0], ib[1] - ia[1]);
  const midpoint: RegionPt2 = [(ia[0] + ib[0]) / 2, (ia[1] + ib[1]) / 2];
  if (chord <= EPS || !pointStrictlyInPolygon(poly, midpoint)) {
    return { ok: false, reason: 'bend line is tangent or does not pass through the region interior' };
  }
  const fixedPositive = fixedSide === 'left';
  const fixedPoly = clipHalfPlane(poly, origin, dir, fixedPositive);
  const movingPoly = clipHalfPlane(poly, origin, dir, !fixedPositive);
  if (fixedPoly === undefined || movingPoly === undefined) {
    return { ok: false, reason: 'failed to split target polygon' };
  }
  if (Math.abs(signedArea(fixedPoly)) <= EPS || Math.abs(signedArea(movingPoly)) <= EPS) {
    return { ok: false, reason: 'one side of the bend line has zero area' };
  }
  return { ok: true, value: { intersections: [ia, ib], fixedPolygon: fixedPoly, movingPolygon: movingPoly } };
}

/** Clip a CCW polygon to the positive (keepPositive=true) or negative side of a line. */
function clipHalfPlane(
  poly: RegionPt2[],
  origin: RegionPt2,
  dir: RegionPt2,
  keepPositive: boolean
): RegionPt2[] | undefined {
  const dist = (p: RegionPt2): number =>
    (dir[0] * (p[1] - origin[1]) - dir[1] * (p[0] - origin[0])) * (keepPositive ? 1 : -1);
  const out: RegionPt2[] = [];
  for (let i = 0; i < poly.length; i += 1) {
    const cur = poly[i] as RegionPt2;
    const prev = poly[(i + poly.length - 1) % poly.length] as RegionPt2;
    const dCur = dist(cur);
    const dPrev = dist(prev);
    const inCur = dCur >= -1e-9;
    const inPrev = dPrev >= -1e-9;
    if (inCur) {
      if (!inPrev) {
        const t = dPrev / (dPrev - dCur);
        out.push([prev[0] + t * (cur[0] - prev[0]), prev[1] + t * (cur[1] - prev[1])]);
      }
      out.push([cur[0], cur[1]]);
    } else if (inPrev) {
      const t = dPrev / (dPrev - dCur);
      out.push([prev[0] + t * (cur[0] - prev[0]), prev[1] + t * (cur[1] - prev[1])]);
    }
  }
  if (out.length < 3) return undefined;
  return normalizePoly(out);
}

function cropRegionShape(poly: RegionPt2[], original: RegionShape): RegionShape {
  const outline = normalizePoly(poly);
  const sides: Partial<Record<FlatSide, RegionSide>> = {};
  for (const sideName of FLAT_SIDES) {
    const info = original.sides[sideName];
    if (info === undefined) continue;
    const dir = info.dir;
    const outDir = info.out;
    const length = info.length;
    const lineDist = (p: RegionPt2): number =>
      Math.abs(dir[0] * (p[1] - info.start[1]) - dir[1] * (p[0] - info.start[0]));
    const intervals: [number, number][] = [];
    for (let i = 0; i < outline.length; i += 1) {
      const a = outline[i] as RegionPt2;
      const b = outline[(i + 1) % outline.length] as RegionPt2;
      if (lineDist(a) > 1e-6 || lineDist(b) > 1e-6) continue;
      const ta = (a[0] - info.start[0]) * dir[0] + (a[1] - info.start[1]) * dir[1];
      const tb = (b[0] - info.start[0]) * dir[0] + (b[1] - info.start[1]) * dir[1];
      const lo = Math.max(0, Math.min(ta, tb));
      const hi = Math.min(length, Math.max(ta, tb));
      if (hi - lo > 1e-7) intervals.push([lo, hi]);
    }
    intervals.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const [lo, hi] of intervals) {
      const last = merged[merged.length - 1];
      if (last !== undefined && lo <= last[1] + 1e-6) {
        last[1] = Math.max(last[1], hi);
      } else {
        merged.push([lo, hi]);
      }
    }
    if (merged.length !== 1) continue;
    const [lo, hi] = merged[0] as [number, number];
    if (hi - lo <= EPS) continue;
    sides[sideName] = {
      start: [info.start[0] + dir[0] * lo, info.start[1] + dir[1] * lo],
      end: [info.start[0] + dir[0] * hi, info.start[1] + dir[1] * hi],
      dir: [dir[0], dir[1]],
      out: [outDir[0], outDir[1]],
      length: hi - lo,
    };
  }
  return { outline, sides };
}

function frameHandedness(frame: FlatFrame): 1 | -1 {
  return vecDot(vecCross(frame.u, frame.v), frame.n) < 0 ? -1 : 1;
}

async function buildPrismPlaced(
  outline: RegionPt2[],
  thickness: number,
  frame: FlatFrame
): Promise<Result<Solid>> {
  const mirrored = frameHandedness(frame) < 0;
  const localPoly = normalizePoly(
    outline.map(([x, y]) => [x, mirrored ? -y : y] as RegionPt2)
  );
  const pts = localPoly.map(([x, y]) => [x, y, 0] as Vec3);
  const profile = polygon(pts);
  if (!profile.ok) return err(kernelError('LOCAL_BEND_GEOMETRY_FAILED', `polygon: ${profile.error.message}`));
  let prism: Solid;
  try {
    prism = (await extrude(profile.value as never, [0, 0, thickness])) as Solid;
  } catch (e) {
    return err(kernelError('LOCAL_BEND_GEOMETRY_FAILED', `extrude prism: ${e instanceof Error ? e.message : String(e)}`));
  }
  const place = frameTransform(
    mirrored ? vecScale(frame.v, -1) : frame.v,
    frame.u,
    frame.n,
    frame.origin,
    0
  );
  try {
    return ok(await place.solid(prism));
  } catch (e) {
    return err(kernelError('LOCAL_BEND_GEOMETRY_FAILED', `place prism: ${e instanceof Error ? e.message : String(e)}`));
  }
}

async function extrudeCanonical(
  poly: RegionPt2[],
  thickness: number
): Promise<Result<Solid>> {
  const pts = normalizePoly(poly).map(([x, y]) => [x, y, 0] as Vec3);
  const profile = polygon(pts);
  if (!profile.ok) return err(kernelError('LOCAL_BEND_GEOMETRY_FAILED', `polygon: ${profile.error.message}`));
  try {
    return ok((await extrude(profile.value as never, [0, 0, thickness])) as Solid);
  } catch (e) {
    return err(kernelError('LOCAL_BEND_GEOMETRY_FAILED', `extrude local bend polygon: ${e instanceof Error ? e.message : String(e)}`));
  }
}

async function buildLocalBendPiece(
  fixedCanon: RegionPt2[],
  movingCanon: RegionPt2[],
  lineLength: number,
  patchYOffset: number,
  angleRad: number,
  axisZ: number,
  thickness: number,
  innerRadius: number,
  direction: 'up' | 'down',
  place: ReturnType<typeof frameTransform>
): Promise<Result<Solid>> {
  const fixedFlat = await extrudeCanonical(fixedCanon, thickness);
  if (!fixedFlat.ok) return fixedFlat;
  const movingFlat = await extrudeCanonical(movingCanon, thickness);
  if (!movingFlat.ok) return movingFlat;

  try {
    const a = direction === 'up' ? -angleRad : angleRad;
    const rotated = await rotate(movingFlat.value, a, { at: [0, 0, axisZ], axis: [0, 1, 0] });
    const movingPlaced = await place.solid(rotated as Solid);
    const fixedPlaced = await place.solid(fixedFlat.value);

    const patch = await buildBendPatch(
      [0, patchYOffset, axisZ],
      angleRad,
      innerRadius,
      lineLength,
      thickness,
      direction
    );
    if (!patch.ok) return patch;
    const patchPlaced = await place.solid(patch.value);

    const fusedA = (await fuse(fixedPlaced, patchPlaced)) as Solid;
    const fusedB = (await fuse(fusedA, movingPlaced)) as Solid;
    return ok(normalizeSolid(fusedB));
  } catch (e) {
    return err(kernelError('LOCAL_BEND_GEOMETRY_FAILED', `build local bend piece: ${e instanceof Error ? e.message : String(e)}`));
  }
}