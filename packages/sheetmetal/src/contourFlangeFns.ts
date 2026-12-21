import type { Solid, ValidSolid } from './types.js';
import { cylinder, translate } from './geometryOps.js';
import {type Result, type Vec3, ok, err, kernelError, validationError, box, fuse, cut, intersect, rotate, vecAdd, vecScale, vecSub, vecDot, vecCross, vecNormalize} from '@faicad/faijs/api';
import type {
  BendFeature,
  BendRule,
  ContourFlangeFeature,
  ContourFlangeSpec,
  FlatSide,
  ProfileSegment,
  SheetMetalPart,
} from './types.js';
import { normalizeSolid } from './internal.js';
import { developedLength } from './allowanceFns.js';
import { tryResolveAnglePair, anglePair, radToDeg } from './angles.js';

/**
 * The local frame of one contour-flange segment: the contact origin plus the
 * segment's run, normal and shared bend-axis directions.
 */
export interface SegmentFrame {
  /** Origin of the −normal (bottom) surface at the start of this segment. */
  origin: Vec3;
  /** Outward run direction (the segment's local +X). */
  run: Vec3;
  /** Top-surface normal (+Z), n = bendAxis × run. */
  n: Vec3;
  /** Bend axis along the base edge (+Y), shared by every segment. */
  axis: Vec3;
}

/**
 * Author a contour flange: an OPEN 2D profile (alternating line/arc segments) swept
 * along one straight edge of the base flat. Each arc is a cylindrical bend, each
 * line a flat leg; consecutive segments chain frame-to-frame exactly as
 * {@link authorPart} chains flanges, building one connected multi-bend cross-section
 * (a return, a hat, a J). The recorded {@link ContourFlangeFeature} carries each
 * segment's EXACT developed length (lines: `length`; arcs: the canonical
 * {@link developedLength}) so the unfold lays the strip out straight with no error.
 * Construction stays on the public, OCCT-WASM-safe API.
 * @param part the sheet-metal part the contour flange is added to (must already carry a solid)
 * @param spec the contour-flange specification: profile segments, side, offset, width and optional bend rule
 * @returns a `Result<SheetMetalPart>` — `ok` with the part plus the fused solid and the recorded
 * {@link ContourFlangeFeature}, or `err` with a `validationError` on invalid input
 * @example
 * const cf = await authorContourFlange(part, { id: 'cf1', side: 'xmax', profile: [{ kind: 'arc', radius: 2, angleDeg: 90, direction: 'up' }] })
 * // or in radians: { kind: 'arc', radius: 2, angleRad: Math.PI / 2, direction: 'up' }
 */
export async function authorContourFlange(
  part: SheetMetalPart,
  spec: ContourFlangeSpec
): Promise<Result<SheetMetalPart>> {
  if (part.solid === undefined) {
    return err(validationError('NO_SOLID', `part has no solid to attach contour flange '${spec.id}'`));
  }
  if (spec.id === '' || spec.id.includes('::')) {
    return err(
      validationError('INVALID_CONTOUR_ID', `contour flange id must be non-empty and must not contain '::', got '${spec.id}'`)
    );
  }
  for (const existing of part.contourFlanges ?? []) {
    if (existing.id === spec.id) {
      return err(validationError('DUPLICATE_CONTOUR', `duplicate contour flange id '${spec.id}'`));
    }
  }
  if (spec.profile.length === 0) {
    return err(validationError('EMPTY_PROFILE', `contour flange '${spec.id}' profile is empty`));
  }

  const thickness = part.thickness;
  const edge = baseEdge(part, spec.side);
  const offset = spec.offset ?? 0;
  const span = spec.width ?? edge.length;
  if (!Number.isFinite(offset) || offset < -1e-9) {
    return err(validationError('INVALID_OFFSET', `contour flange '${spec.id}' offset must be non-negative`));
  }
  if (!Number.isFinite(span) || span <= 0) {
    return err(validationError('INVALID_CONTOUR_WIDTH', `contour flange '${spec.id}' width must be positive`));
  }
  if (offset + span > edge.length + 1e-6) {
    return err(
      validationError('CONTOUR_OUT_OF_BOUNDS', `contour flange '${spec.id}' [${offset}, ${offset + span}] exceeds base edge length ${edge.length}`)
    );
  }

  // The profile is swept across `span` along the base edge starting at `offset`.
  const stripStart = vecAdd(edge.start, vecScale(edge.dir, offset));
  let frame: SegmentFrame = {
    origin: stripStart,
    run: edge.out,
    n: [0, 0, 1],
    axis: edge.dir,
  };

  let solid: Solid = part.solid;
  const bends: BendFeature[] = [];
  const segments: ContourFlangeFeature['segments'] = [];
  let devTotal = 0;
  let arcIndex = 0;

  for (let i = 0; i < spec.profile.length; i += 1) {
    const seg = spec.profile[i];
    if (seg === undefined) continue;
    if (seg.kind === 'line') {
      if (!Number.isFinite(seg.length) || seg.length <= 0) {
        return err(validationError('INVALID_SEGMENT_LENGTH', `contour flange '${spec.id}' line segment ${i} length must be positive`));
      }
      const built = await buildLineLeg(solid, frame, span, thickness, seg.length);
      if (!built.ok) return built;
      solid = built.value.solid;
      frame = built.value.frame;
      segments.push({ kind: 'line', dev: seg.length });
      devTotal += seg.length;
    } else {
      const arcAngle = tryResolveAnglePair(seg, 'angle', {
        required: true,
        label: `contour flange '${spec.id}' arc segment ${i}`,
      });
      if (!arcAngle.ok) return arcAngle;
      const arcAngleRad = arcAngle.value!;
      const rule: BendRule = spec.rule ?? { innerRadius: seg.radius, kFactor: 0.44 };
      const built = await buildArcBend(solid, frame, span, thickness, seg);
      if (!built.ok) return built;
      solid = built.value.solid;
      frame = built.value.frame;

      const devResult = developedLength(radToDeg(arcAngleRad), thickness, { ...rule, innerRadius: seg.radius });
      if (!devResult.ok) return devResult;
      const dev = devResult.value;

      const bendId = `contour::${spec.id}::${arcIndex}`;
      arcIndex += 1;
      bends.push({
        id: bendId,
        axisOrigin: [built.value.axisOrigin[0], built.value.axisOrigin[1], built.value.axisOrigin[2]],
        axisDir: [edge.dir[0], edge.dir[1], edge.dir[2]],
        ...anglePair(arcAngleRad),
        direction: seg.direction,
        rule: { ...rule, innerRadius: seg.radius },
      });
      segments.push({ kind: 'arc', dev, ...anglePair(arcAngleRad), direction: seg.direction, bendId });
      devTotal += dev;
    }
  }

  const feature: ContourFlangeFeature = {
    id: spec.id,
    side: spec.side,
    offset,
    span,
    developedLength: devTotal,
    segments,
  };

  return ok({
    ...part,
    solid: normalizeSolid(solid),
    bends: [...part.bends, ...bends],
    contourFlanges: [...(part.contourFlanges ?? []), feature],
  });
}

/**
 * Result of building one contour-flange segment: the fused solid and the next
 * segment's chained frame.
 */
export interface BuiltSegment {
  solid: Solid;
  frame: SegmentFrame;
}

/**
 * Result of building a cylindrical bend: {@link BuiltSegment} plus the world-space
 * origin of the bend axis.
 */
export interface BuiltArc extends BuiltSegment {
  axisOrigin: Vec3;
}

/**
 * Add one straight leg of `legLength` extending from `frame.origin` along
 * `frame.run`, full thickness along `frame.n`, across `span` along `frame.axis`.
 * The next segment's frame starts at the leg's far end.
 * @param base the solid the new leg is fused onto
 * @param frame the current segment frame the leg is built in
 * @param span the flange width along the bend axis
 * @param thickness the sheet thickness
 * @param legLength the straight-run length of the leg
 * @returns a `Result<BuiltSegment>` — `ok` with the fused solid and the next segment's
 * frame, or `err` when the boolean fuse fails
 */
export async function buildLineLeg(
  base: Solid,
  frame: SegmentFrame,
  span: number,
  thickness: number,
  legLength: number
): Promise<Result<BuiltSegment>> {
  // Canonical box (legLength × span × thickness) at the origin, mapped onto the
  // current segment frame: +X→run, +Y→axis, +Z→n.
  try {
    const place = frameTransform(frame.run, frame.axis, frame.n, frame.origin);
    const canon = (await box({ width: legLength, depth: span, height: thickness })) as Solid;
    const placed = await place.solid(canon);
    const fused = (await fuse(base, placed)) as Solid;

    const nextOrigin = vecAdd(frame.origin, vecScale(frame.run, legLength));
    return ok({ solid: fused, frame: { ...frame, origin: nextOrigin } });
  } catch (e) {
    return err(kernelError('FUSE_FAILED', `contour line leg: ${e instanceof Error ? e.message : String(e)}`));
  }
}

/**
 * Add one cylindrical bend turning the running direction by `angleDeg`. Mirrors
 * {@link authorPart}'s bend patch: a hollow tube (outer R+T, inner R) intersected
 * with the fold wedge, in a canonical frame mapped onto the current segment frame.
 * The returned frame's run/normal are rotated by the fold so the next leg continues
 * tangentially.
 * @param base the solid the bend is fused onto
 * @param frame the current segment frame the bend turns from
 * @param span the flange width along the bend axis
 * @param thickness the sheet thickness
 * @param seg the arc profile segment: radius, angle and fold direction
 * @returns a `Result<BuiltArc>` — `ok` with the fused solid, the rotated next frame and the
 * world-space bend axis origin, or `err` with a `validationError` on invalid geometry
 */
export async function buildArcBend(
  base: Solid,
  frame: SegmentFrame,
  span: number,
  thickness: number,
  seg: Extract<ProfileSegment, { kind: 'arc' }>
): Promise<Result<BuiltArc>> {
  const r = seg.radius;
  if (!Number.isFinite(r) || r < 0) {
    return err(validationError('INVALID_RADIUS', `contour arc radius must be non-negative, got ${r}`));
  }
  const angleResult = tryResolveAnglePair(seg, 'angle', { required: true, label: 'contour arc' });
  if (!angleResult.ok) return angleResult;
  const angleRad = angleResult.value!;
  if (!Number.isFinite(angleRad) || angleRad <= 0 || angleRad > Math.PI + 1e-12) {
    return err(
      validationError(
        'INVALID_ARC_ANGLE',
        `contour arc angle must be in (0, 180°] / (0, π] rad, got ${angleRad} rad`
      )
    );
  }

  const sign = seg.direction === 'up' ? 1 : -1;
  // Canonical assembly (authorPart convention): bend axis +Y, run +X, top +Z, with
  // the bend-axis centre line at z = T+r (up) / −r (down). The current segment frame
  // maps +X→run, +Y→axis, +Z→n.
  const canonAxisZ = sign > 0 ? thickness + r : -r;
  const canonOrigin: Vec3 = [0, 0, canonAxisZ];
  const place = frameTransform(frame.run, frame.axis, frame.n, frame.origin);

  let fused: Solid;
  try {
    const patch = await buildBendPatch(canonOrigin, angleRad, r, span, thickness, seg.direction);
    if (!patch.ok) return patch;
    const placed = await place.solid(patch.value);
    fused = (await fuse(base, placed)) as Solid;
  } catch (e) {
    return err(kernelError('FUSE_FAILED', `contour arc bend: ${e instanceof Error ? e.message : String(e)}`));
  }

  // Fold run/normal by ∓θ about the axis (authorPart: rotate −sign·θ about +Y).
  const theta = angleRad;
  const a = -sign * theta;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  // Canonical run +X folds to [ca, 0, −sa]; normal +Z to [sa, 0, ca].
  const runC: Vec3 = [ca, 0, -sa];
  const nC: Vec3 = [sa, 0, ca];
  // The post-bend exit point in canonical coords: the near-bottom corner [0,0,0]
  // rotated about the pivot [0,0,axisZ].
  const dz = -canonAxisZ;
  const cornerC: Vec3 = [dz * sa, 0, canonAxisZ + dz * ca];

  const nextOrigin = place.point(cornerC);
  const nextRun = place.vector(runC);
  const nextN = place.vector(nC);
  const axisOrigin = place.point(canonOrigin);

  return ok({
    solid: fused,
    frame: { origin: nextOrigin, run: nextRun, n: nextN, axis: frame.axis },
    axisOrigin,
  });
}

interface PlacedTransform {
  solid: (s: Solid) => Promise<Solid>;
  point: (p: Vec3) => Vec3;
  vector: (v: Vec3) => Vec3;
}

/**
 * Rigid map of a canonical assembly (run +X, axis +Y, normal +Z, contact at the
 * origin) onto a world frame: align +X→`runT`, +Y→`axisT`, +Z→`nT`, then translate
 * the origin to `origin`.
 */
function frameTransform(runT: Vec3, axisT: Vec3, nT: Vec3, origin: Vec3): PlacedTransform {
  const m: number[] = [
    runT[0], axisT[0], nT[0],
    runT[1], axisT[1], nT[1],
    runT[2], axisT[2], nT[2],
  ];
  const aa = matrixToAxisAngle(m);
  const applyR = (v: Vec3): Vec3 =>
    vecAdd(vecAdd(vecScale(runT, v[0]), vecScale(axisT, v[1])), vecScale(nT, v[2]));
  return {
    solid: async (s: Solid): Promise<Solid> => {
      const rotated = aa.angleRad === 0 ? s : await rotate(s, aa.angleRad, { at: [0, 0, 0], axis: aa.axis });
      return (await translate(rotated, origin)) as Solid;
    },
    point: (p: Vec3) => vecAdd(applyR(p), origin),
    vector: applyR,
  };
}

/**
 * One of the four straight edges of a flat region, resolved into the start line a
 * profile is chained from: edge direction, outward normal, start point and length.
 */
export interface BaseEdge {
  dir: Vec3;
  out: Vec3;
  start: Vec3;
  length: number;
}

/**
 * Resolve one of the four edges of the base flat (the contour-flange root).
 * @param part the sheet-metal part whose base flat edge is resolved
 * @param side which of the four base-flat edges to resolve (`'xmax'`/`'xmin'`/`'ymax'`/`'ymin'`)
 * @returns the resolved {@link BaseEdge} — edge direction, outward normal, start point and length
 */
export function baseEdge(part: SheetMetalPart, side: FlatSide): BaseEdge {
  const o: Vec3 = [0, 0, 0];
  const u: Vec3 = [1, 0, 0];
  const v: Vec3 = [0, 1, 0];
  const n: Vec3 = [0, 0, 1];
  const uLen = part.baseLength;
  const vLen = part.width;

  const uTop = vecAdd(o, vecScale(u, uLen));
  const vTop = vecAdd(o, vecScale(v, vLen));
  const uvTop = vecAdd(uTop, vecScale(v, vLen));

  let out: Vec3;
  let length: number;
  let a: Vec3;
  let b: Vec3;
  switch (side) {
    case 'xmax':
      out = u;
      length = vLen;
      a = uTop;
      b = uvTop;
      break;
    case 'xmin':
      out = vecScale(u, -1);
      length = vLen;
      a = o;
      b = vTop;
      break;
    case 'ymax':
      out = v;
      length = uLen;
      a = vTop;
      b = uvTop;
      break;
    case 'ymin':
      out = vecScale(v, -1);
      length = uLen;
      a = o;
      b = uTop;
      break;
  }
  const dir = vecNormalize(vecCross(n, out));
  const toB = vecSub(b, a);
  const start = vecDot(toB, dir) >= 0 ? a : b;
  return { dir, out, start, length };
}

/**
 * Resolve one of the four edges of an arbitrary flat region (its world top-surface
 * frame), the region-aware generalization of {@link baseEdge}: the base is the
 * special case where `origin = 0`, `u = +X`, `v = +Y`, `n = +Z`. Used by hems and
 * jogs to chain their profile off a named flange (or the base) edge.
 * @param frame the region's world top-surface frame (origin, u/v/n axes and extents)
 * @param side which of the four region edges to resolve
 * @returns the resolved {@link BaseEdge} — edge direction, outward normal, start point and length
 */
export function regionEdge(
  frame: {
    origin: Vec3;
    u: Vec3;
    v: Vec3;
    n: Vec3;
    uLen: number;
    vLen: number;
    shape?: { outline: [number, number][]; sides: Partial<Record<FlatSide, { start: [number, number]; end: [number, number]; dir: [number, number]; out: [number, number]; length: number }>> } | undefined;
  },
  side: FlatSide
): BaseEdge {
  const o = frame.origin;
  const info = frame.shape?.sides[side];
  if (info !== undefined) {
    const toWorld = (p: [number, number]): Vec3 =>
      vecAdd(vecAdd(o, vecScale(frame.u, p[0])), vecScale(frame.v, p[1]));
    const dirWorld = (p: [number, number]): Vec3 =>
      vecNormalize(vecAdd(vecScale(frame.u, p[0]), vecScale(frame.v, p[1])));
    return {
      dir: dirWorld(info.dir),
      out: dirWorld(info.out),
      start: toWorld(info.start),
      length: info.length,
    };
  }
  const uTop = vecAdd(o, vecScale(frame.u, frame.uLen));
  const vTop = vecAdd(o, vecScale(frame.v, frame.vLen));
  const uvTop = vecAdd(uTop, vecScale(frame.v, frame.vLen));

  let out: Vec3;
  let length: number;
  let a: Vec3;
  let b: Vec3;
  switch (side) {
    case 'xmax':
      out = frame.u;
      length = frame.vLen;
      a = uTop;
      b = uvTop;
      break;
    case 'xmin':
      out = vecScale(frame.u, -1);
      length = frame.vLen;
      a = o;
      b = vTop;
      break;
    case 'ymax':
      out = frame.v;
      length = frame.uLen;
      a = vTop;
      b = uvTop;
      break;
    case 'ymin':
      out = vecScale(frame.v, -1);
      length = frame.uLen;
      a = o;
      b = uTop;
      break;
  }
  const dir = vecNormalize(vecCross(frame.n, out));
  const toB = vecSub(b, a);
  const start = vecDot(toB, dir) >= 0 ? a : b;
  return { dir, out, start, length };
}

/**
 * The starting {@link SegmentFrame} for a profile chained off `edge` at `offset`
 * along it: contact at the edge, run pointing outward, normal = the region normal,
 * bend axis along the edge. Shared by the contour-flange, hem and jog builders.
 * @param edge the resolved region edge the profile starts from
 * @param n the region normal, used as the frame's +Z
 * @param offset the start position along the edge, measured from `edge.start`
 * @returns the {@link SegmentFrame} with contact at the edge at `offset`, run pointing
 * outward and axis along the edge
 */
export function initialSegmentFrame(edge: BaseEdge, n: Vec3, offset: number): SegmentFrame {
  return {
    origin: vecAdd(edge.start, vecScale(edge.dir, offset)),
    run: edge.out,
    n,
    axis: edge.dir,
  };
}

/** Cylindrical bend patch (hollow tube ∩ fold wedge), mirroring authorFns. */
async function buildBendPatch(
  axisOrigin: Vec3,
  thetaRad: number,
  r: number,
  width: number,
  thickness: number,
  direction: 'up' | 'down'
): Promise<Result<ValidSolid>> {
  const outerR = r + thickness;
  try {
    const outer = await cylinder(outerR, width, { at: axisOrigin, axis: [0, 1, 0] });
    let tube: Solid = outer as Solid;
    if (r > 1e-9) {
      const inner = await cylinder(r, width, { at: axisOrigin, axis: [0, 1, 0] });
      tube = (await cut(outer, inner)) as Solid;
    }
    const wedge = await buildWedge(axisOrigin, thetaRad, outerR, width, direction);
    if (!wedge.ok) return wedge;
    return ok((await intersect(tube, wedge.value)) as ValidSolid);
  } catch (e) {
    return err(kernelError('BEND_PATCH_FAILED', `contour bend patch: ${e instanceof Error ? e.message : String(e)}`));
  }
}

async function buildWedge(
  axisOrigin: Vec3,
  thetaRad: number,
  outerR: number,
  width: number,
  direction: 'up' | 'down'
): Promise<Result<Solid>> {
  const span = outerR * 2 + 2;
  const margin = 1;
  try {
    const blockA = (await box({ width: span, depth: width + 2 * margin, height: 2 * span })) as Solid;
    const halfA: Solid = (await translate(blockA, [axisOrigin[0], axisOrigin[1] - margin, axisOrigin[2] - span])) as Solid;
    const sign = direction === 'up' ? 1 : -1;
    const halfB = await rotate(halfA, sign * (Math.PI - thetaRad), { at: axisOrigin, axis: [0, 1, 0] });
    return ok((await intersect(halfA, halfB)) as Solid);
  } catch (e) {
    return err(kernelError('WEDGE_FAILED', `contour wedge: ${e instanceof Error ? e.message : String(e)}`));
  }
}

/** Axis-angle of a 3×3 rotation matrix (row-major); angle in radians. */
function matrixToAxisAngle(m: number[]): { axis: Vec3; angleRad: number } {
  const m00 = m[0] ?? 0;
  const m01 = m[1] ?? 0;
  const m02 = m[2] ?? 0;
  const m10 = m[3] ?? 0;
  const m11 = m[4] ?? 0;
  const m12 = m[5] ?? 0;
  const m20 = m[6] ?? 0;
  const m21 = m[7] ?? 0;
  const m22 = m[8] ?? 0;

  const trace = m00 + m11 + m22;
  const cos = Math.max(-1, Math.min(1, (trace - 1) / 2));
  const angle = Math.acos(cos);
  if (angle < 1e-9) return { axis: [0, 0, 1], angleRad: 0 };

  if (Math.PI - angle < 1e-6) {
    const xx = (m00 + 1) / 2;
    const yy = (m11 + 1) / 2;
    const zz = (m22 + 1) / 2;
    let axis: Vec3;
    if (xx >= yy && xx >= zz) {
      const x = Math.sqrt(Math.max(xx, 0));
      axis = [x, (m01 + m10) / (4 * x), (m02 + m20) / (4 * x)];
    } else if (yy >= zz) {
      const y = Math.sqrt(Math.max(yy, 0));
      axis = [(m01 + m10) / (4 * y), y, (m12 + m21) / (4 * y)];
    } else {
      const z = Math.sqrt(Math.max(zz, 0));
      axis = [(m02 + m20) / (4 * z), (m12 + m21) / (4 * z), z];
    }
    return { axis: vecNormalize(axis), angleRad: Math.PI };
  }

  const denom = 2 * Math.sin(angle);
  const axis: Vec3 = [(m21 - m12) / denom, (m02 - m20) / denom, (m10 - m01) / denom];
  return { axis: vecNormalize(axis), angleRad: angle };
}
