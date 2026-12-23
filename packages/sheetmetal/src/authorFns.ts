import type { Bounds3D, Solid, ValidSolid } from './types.js';
import { translate } from './geometryOps.js';
import {type Result, type Vec3, ok, err, kernelError, validationError, fuse, rotate, vecAdd, vecSub, vecScale, vecDot, vecCross, vecNormalize} from '@faicad/faijs/api';
import type {
  BaseSpec,
  BendFeature,
  BendRule,
  Edge,
  FlangeFeature,
  LocalBendFeature,
  InPlaneBendSpec,
  EdgeRef,
  FlatSide,
  MaterialSpec,
  MiterSpec,
  RegionPt2,
  RegionShape,
  SheetMetalPart,
} from './types.js';
import { normalizeSolid } from './internal.js';
import { ROOT_FLAT_ID, featureTree, type FeatureTree } from './featureTreeFns.js';
import { tryResolveAnglePair, angleRadOf, anglePair } from './angles.js';
import { applyInPlaneBend } from './localBendFns.js';
import { buildBase } from './author/base.js';
import { makeWireFromEdges, makeFaceFromWire, extrudeFace, healShape } from './kernel/build.js';
import { getSheetMetalKernel } from './kernel/occt.js';
import { wrapEdge } from './kernel/topology.js';
import { loopToWire } from './unfold/sketch.js';

export type { BaseSpec, BaseFlatSpec, ProfileBaseSpec, CylindricalBaseSpec } from './types.js';

/** Which edge a flange folds off (of the base, or of its parent flange). */
export type FlangeSide = FlatSide;

/** A single flange to author off an edge of its parent flat. */
export interface FlangeSpec {
  id: string;
  /** Flat length measured from the end of the bend along the flange plane (at the `offset` end). */
  length: number;
  /** Flat length at the `offset + width` end for a tapered flange. Defaults to `length`. */
  lengthEnd?: number | undefined;
  /** Fold angle in degrees, mutually exclusive with `angleRad`. Must be in (0, 180°]. */
  angleDeg?: number | undefined;
  /** Fold angle in radians, mutually exclusive with `angleDeg`. Must be in (0, π]. */
  angleRad?: number | undefined;
  rule: BendRule;
  /** Parent edge to attach to. Default `'xmax'` (the leading +X edge). */
  side?: FlangeSide | undefined;
  /** Fold direction relative to the parent face normal. Default `'up'`. */
  direction?: 'up' | 'down' | undefined;
  /** Id of another flange this flange folds off (its distal edge). Default = base flat. */
  parent?: string | undefined;
  /** Start position along the parent edge. Default `0`. */
  offset?: number | undefined;
  /** Extent along the parent edge. Default = full parent-edge length. */
  width?: number | undefined;
  miter?: MiterSpec | undefined;
}

/**
 * A seam: a bend connecting two already-authored flats that is intentionally left
 * unfolded (a free edge). Closing the last wall of a box/tube back onto an earlier
 * flat produces a cyclic feature graph; the feature tree turns this edge into a
 * SEAM_CUT, and the unfold leaves the flats connected through the spanning tree.
 */
export interface SeamSpec {
  /** Flat id the seam folds from (an authored flange, or `'root'`/`'face-0'` for the base). */
  parent: string;
  /** Flat id the seam meets (must already be authored; `'root'`/`'face-0'` = base). */
  child: string;
  /** Seam bend angle in degrees, mutually exclusive with `angleRad`. */
  angleDeg?: number | undefined;
  /** Seam bend angle in radians, mutually exclusive with `angleDeg`. */
  angleRad?: number | undefined;
  rule: BendRule;
}

/** Inputs for {@link authorPart}. */
export interface AuthorSpec {
  thickness: number;
  /** Base plate: a flat rectangle (`{length,width}`), a planar profile (`kind:'profile'`), or a cylindrical arc sheet (`kind:'cylindrical'`). */
  base: BaseSpec;
  flanges: FlangeSpec[];
  material?: MaterialSpec | undefined;
  /** Optional seams that close a profile into a tube/box (left unfolded). */
  seams?: SeamSpec[] | undefined;
  /** In-plane bends applied to the base (and earlier local-bend regions) before flanges. */
  localBends?: InPlaneBendSpec[] | undefined;
}

/**
 * Stable edge reference for flange attachment. The base flat is `face-0`; every
 * flange face is `face-<n+1>` in authoring order. The leading edge of a flat is
 * `edgeIndex 0`. The reference also carries `parentId`/`side`/`offset`/`extent`
 * so the feature tree and recursive unfold can resolve the exact parent edge a
 * flange folds from without reading topology back out of the B-rep.
 *
 * @param faceIndex - the face index of the flat: `0` for the base, `n+1` for the
 *   flange authored in the `n`-th position.
 * @returns an {@link EdgeRef} pointing at the flat's leading edge (`edgeIndex 0`).
 * @example
 * const ref = baseEdgeRef(0)
 */
export function baseEdgeRef(faceIndex: number): EdgeRef {
  return { kind: 'index', faceIndex, edgeIndex: 0 };
}

/**
 * A flat in the part: the base, or a placed flange face. Each carries the world
 * frame (origin + orthonormal axes) of its top surface so a child flange can be
 * built directly off any of its four edges, at any fold direction.
 */
export interface FlatFrame {
  id: string;
  /** Near corner of the flat on its −normal (bottom) surface; the flat spans
   * `thickness` along +n. Local `(x, y)` maps to `origin + x·u + y·v`. */
  origin: Vec3;
  /** In-plane direction; the flat spans `[0, uLen]` along it. */
  u: Vec3;
  /** In-plane direction; the flat spans `[0, vLen]` along it. */
  v: Vec3;
  /** Outward face normal of the top surface (n = u × v). */
  n: Vec3;
  uLen: number;
  vLen: number;
  /** Local `(u, v)` polygon boundary when the region is not a plain rectangle. */
  shape?: RegionShape | undefined;
}

/**
 * Local polygon and side mapping of a plain `uLen × vLen` rectangular region.
 *
 * @param uLen - extent along the local u axis.
 * @param vLen - extent along the local v axis.
 * @returns the CCW rectangle outline and four side records.
 */
export function rectRegionShape(uLen: number, vLen: number): RegionShape {
  return {
    outline: [[0, 0], [uLen, 0], [uLen, vLen], [0, vLen]],
    sides: {
      xmax: { start: [uLen, 0], end: [uLen, vLen], dir: [0, 1], out: [1, 0], length: vLen },
      xmin: { start: [0, vLen], end: [0, 0], dir: [0, -1], out: [-1, 0], length: vLen },
      ymin: { start: [0, 0], end: [uLen, 0], dir: [1, 0], out: [0, -1], length: uLen },
      ymax: { start: [uLen, vLen], end: [0, vLen], dir: [-1, 0], out: [0, 1], length: uLen },
    },
  };
}

/**
 * Local trapezoid polygon and side mapping of a flange with depths `length` / `lengthEnd`.
 *
 * @param span - extent along the parent bend edge (local u).
 * @param length - flange depth at the offset end (local v at u=0).
 * @param lengthEnd - flange depth at the offset+span end (local v at u=span).
 * @returns the CCW trapezoid outline and its four side records.
 */
export function trapezoidRegionShape(span: number, length: number, lengthEnd: number): RegionShape {
  const dx = -span;
  const dy = length - lengthEnd;
  const farLen = Math.hypot(dx, dy);
  const farDir: RegionPt2 = farLen > 0 ? [dx / farLen, dy / farLen] : [-1, 0];
  // Outward normal of the far edge: rotate the CCW edge direction clockwise.
  const farOut: RegionPt2 = [farDir[1], -farDir[0]];
  return {
    outline: [[0, 0], [span, 0], [span, lengthEnd], [0, length]],
    sides: {
      xmax: { start: [span, 0], end: [span, lengthEnd], dir: [0, 1], out: [1, 0], length: lengthEnd },
      xmin: { start: [0, length], end: [0, 0], dir: [0, -1], out: [-1, 0], length },
      ymin: { start: [0, 0], end: [span, 0], dir: [1, 0], out: [0, -1], length: span },
      ymax: { start: [span, lengthEnd], end: [0, length], dir: farDir, out: farOut, length: farLen },
    },
  };
}

/**
 * Polygon boundary of a frame: its explicit shape or the plain rectangle.
 *
 * @param f - flat frame whose boundary is requested.
 * @returns the frame's local outline and side mapping.
 */
export function frameRegionShape(f: FlatFrame): RegionShape {
  return f.shape ?? rectRegionShape(f.uLen, f.vLen);
}

/**
 * Attach the true trapezoid boundary to a flange frame when `lengthEnd` differs
 * from `length`. Rectangular frames keep the legacy omitted-shape path so every
 * existing rectangular result is bit-for-bit unchanged.
 *
 * @param frame - base flange frame positioned in world space.
 * @param span - flange extent along the parent edge.
 * @param length - flange depth at the offset end.
 * @param lengthEnd - flange depth at the far end of the span.
 * @returns the frame with `vLen` set to the maximum depth and a trapezoid shape when tapered.
 */
export function attachFlangeShape(
  frame: FlatFrame,
  span: number,
  length: number,
  lengthEnd: number
): FlatFrame {
  if (Math.abs(lengthEnd - length) <= 1e-12) return frame;
  return {
    ...frame,
    vLen: Math.max(length, lengthEnd),
    shape: trapezoidRegionShape(span, length, lengthEnd),
  };
}

/**
 * Author a sheet-metal part: a base flat plus an arbitrary tree of flanges. Each
 * flange folds off one of the four edges of its parent flat (the base by default,
 * or another flange via `parent`), in the requested direction (up/down), over an
 * optional sub-span of that edge (`offset`/`width`). Returns a {@link SheetMetalPart}
 * carrying the folded 3D solid and the recorded bend feature tree the unfold
 * consumes. All construction stays on the public, OCCT-WASM-safe API.
 *
 * Every flange **requires** an angle: `angleDeg` (the fold angle in degrees) or
 * `angleRad` (the fold angle in radians), mutually exclusive, with **no default**,
 * and must be in **(0, 180°] / (0, π] rad**. `side` is one of `xmin` | `xmax` |
 * `ymin` | `ymax` (the parent edge to fold off; default `'xmax'`). `direction` is
 * `'up'` | `'down'` (fold direction relative to the parent face normal; default
 * `'up'`). Omitting both angle fields fails validation with
 * `E_ANGLE_MISSING` / `INVALID_FLANGE_ANGLE`.
 *
 * @param spec - the authoring spec: sheet thickness, base flat dimensions, the
 *   flange list, optional material, and optional closing seams. Every flange must
 *   carry `angleDeg` or `angleRad` (exactly one, in (0, 180°] / (0, π] rad), a `side`
 *   of `xmin` | `xmax` | `ymin` | `ymax`, and `direction` `'up'` | `'down'`.
 * @returns a `Result<SheetMetalPart>` — `ok` with the folded part on success, or
 *   `err` with a `validationError` for an invalid thickness / base / flange /
 *   seam specification.
 * @example
 * // 一块 50×60 平板，xmax 边向上折弯 90°（内侧半径 1.5、kFactor 0.44）。
 * const part = await authorPart({
 *   thickness: 1.5,
 *   base: { length: 50, width: 60 },
 *   flanges: [{
 *     id: 'fold', side: 'xmax', length: 50, angleDeg: 90, direction: 'up',
 *     rule: { innerRadius: 1.5, kFactor: 0.44 },
 *   }],
 * })
 * const solid = solidOf(part) // 折弯后的实体
 */
export async function authorPart(spec: AuthorSpec): Promise<Result<SheetMetalPart>> {
  const { thickness } = spec;
  if (!Number.isFinite(thickness) || thickness <= 0) {
    return err(validationError('INVALID_THICKNESS', `thickness must be positive, got ${thickness}`));
  }
  const baseKind = (spec.base as { kind?: string }).kind ?? 'flat';
  if (baseKind === 'cylindrical' && (spec.flanges.length > 0 || (spec.seams?.length ?? 0) > 0 || (spec.localBends?.length ?? 0) > 0)) {
    return err(
      validationError('INVALID_BASE', 'flanges/seams/local bends are not supported on a cylindrical base yet')
    );
  }
  const builtBase = await buildBase(spec.base, thickness);
  if (!builtBase.ok) return builtBase;
  const baseLen = builtBase.value.baseLength;
  const width = builtBase.value.width;

  const seen = new Set<string>();
  for (const flange of spec.flanges) {
    // `::` is reserved as the seam-bend id delimiter (`seam::<parent>::<child>`);
    // allowing it in a flange id would make the seam parent/child ambiguous to parse.
    // `root`/`face-0` are reserved sentinels for the base flat — a flange reusing
    // either would silently overwrite the base frame and fold off wrong geometry.
    if (flange.id === '' || flange.id.includes('::') || flange.id === ROOT_FLAT_ID || flange.id === 'face-0') {
      return err(
        validationError('INVALID_FLANGE_ID', `flange id must be non-empty, must not contain '::', and must not reuse the reserved ids 'root'/'face-0', got '${flange.id}'`)
      );
    }
    if (seen.has(flange.id)) {
      return err(validationError('DUPLICATE_FLANGE', `duplicate flange id '${flange.id}'`));
    }
    seen.add(flange.id);
  }

  // Two flanges on the same parent edge must not overlap along that edge.
  const overlap = checkEdgeOverlaps(spec.flanges, baseLen, width);
  if (!overlap.ok) return overlap;

  const ROOT = ROOT_FLAT_ID;
  let frames = new Map<string, FlatFrame>();
  // Frame origin sits on the sheet's −normal (bottom) surface; the flat spans
  // `thickness` along +n. This matches the canonical assembly, whose z=0 plane is
  // the sheet bottom and whose bend cylinder sits at z = T+r (up) / −r (down).
  frames.set(ROOT, {
    id: ROOT,
    origin: [0, 0, 0],
    u: [1, 0, 0],
    v: [0, 1, 0],
    n: [0, 0, 1],
    uLen: baseLen,
    vLen: width,
  });

  let solid: Solid = builtBase.value.solid;
  const flanges: FlangeFeature[] = [];
  let bends: BendFeature[] = [];
  let localBends: LocalBendFeature[] = [];

  // Apply in-plane bends to the base (and to earlier local-bend child regions)
  // before authoring flanges, so a flange may name a newly created region as parent.
  for (const lbSpec of spec.localBends ?? []) {
    const tempPart: SheetMetalPart = {
      thickness,
      baseLength: baseLen,
      width,
      ...(spec.material !== undefined ? { material: spec.material } : {}),
      flanges: [],
      bends,
      localBends,
      solid,
    };
    const applied = await applyInPlaneBend(tempPart, lbSpec);
    if (!applied.ok) return applied;
    solid = applied.value.solid as Solid;
    bends = applied.value.bends;
    localBends = applied.value.localBends ?? [];
  }
  if (localBends.length > 0) {
    const tempPart: SheetMetalPart = {
      thickness,
      baseLength: baseLen,
      width,
      ...(spec.material !== undefined ? { material: spec.material } : {}),
      flanges: [],
      bends,
      localBends,
      solid,
    };
    const framesResult = worldFrames(tempPart);
    if (!framesResult.ok) return framesResult;
    frames = new Map(framesResult.value);
  }

  // Author in spec order; a chained flange must follow its parent. Resolve the
  // parent frame by flange id (or the base for a root flange).
  for (const flange of spec.flanges) {
    const parentId = flange.parent ?? ROOT;
    const parentFrame = frames.get(parentId);
    if (parentFrame === undefined) {
      return err(
        validationError('UNKNOWN_PARENT', `flange '${flange.id}' parent '${flange.parent}' not authored yet`)
      );
    }
    const built = await buildFlange(solid, parentFrame, thickness, flange);
    if (!built.ok) return built;
    solid = built.value.solid;
    flanges.push(built.value.flange);
    bends.push(built.value.bend);
    frames.set(flange.id, built.value.childFrame);
  }

  for (const seam of spec.seams ?? []) {
    const seamParent = seam.parent === 'face-0' ? ROOT : seam.parent;
    const seamChild = seam.child === 'face-0' ? ROOT : seam.child;
    if (!frames.has(seamParent) || !frames.has(seamChild)) {
      return err(
        validationError('UNKNOWN_SEAM_FLAT', `seam ${seam.parent}↔${seam.child} references an unauthored flat`)
      );
    }
    const seamAngle = tryResolveAnglePair(seam, 'angle', { required: true, label: `seam ${seam.parent}↔${seam.child}` });
    if (!seamAngle.ok) return seamAngle;
    const seamAngleRad = seamAngle.value!;
    if (!Number.isFinite(seamAngleRad) || seamAngleRad <= 0 || seamAngleRad > Math.PI + 1e-12) {
      return err(
        validationError(
          'INVALID_SEAM_ANGLE',
          `seam ${seam.parent}↔${seam.child} angle must be in (0, 180°] / (0, π] rad, got ${seamAngleRad} rad`
        )
      );
    }
    if (!Number.isFinite(seam.rule.innerRadius) || seam.rule.innerRadius < 0) {
      return err(
        validationError('INVALID_SEAM_RADIUS', `seam ${seam.parent}↔${seam.child} innerRadius must be non-negative`)
      );
    }
    const parentFrame = frames.get(seamParent) as FlatFrame;
    bends.push({
      id: `seam::${seamParent}::${seamChild}`,
      axisOrigin: [parentFrame.origin[0], parentFrame.origin[1], parentFrame.origin[2]],
      axisDir: [parentFrame.u[0], parentFrame.u[1], parentFrame.u[2]],
      ...anglePair(seamAngleRad),
      direction: 'up',
      rule: seam.rule,
    });
  }

  return ok({
    thickness,
    baseLength: baseLen,
    width,
    baseSpec: builtBase.value.baseSpec,
    ...(spec.material !== undefined ? { material: spec.material } : {}),
    flanges,
    bends: [...bends],
    ...(localBends.length > 0 ? { localBends: [...localBends] } : {}),
    solid: normalizeSolid(solid),
  });
}

/**
 * World {@link FlatFrame} of every flat region of an authored part, keyed by region
 * id (`'root'` for the base). Reconstructed from the recorded bend/flange feature
 * tree using the exact same edge/transform/child-frame math {@link authorPart} uses
 * to place the geometry, so a cutout authored in a region's local `(x, y)` lands on
 * the matching folded face. Walks the feature tree in BFS order so a chained
 * flange's parent frame is always known first.
 *
 * @param part - the authored sheet-metal part whose flat regions to resolve.
 * @param tree - optional pre-built {@link FeatureTree}; when omitted the tree is
 *   reconstructed from `part` via {@link featureTree}.
 * @returns a `Result<Map<string, FlatFrame>>` — `ok` with a map of region id
 *   (`'root'` for the base, otherwise the flange id) to its world {@link FlatFrame},
 *   or `err` when a flange's parent frame is missing from the tree.
 */
export function worldFrames(
  part: SheetMetalPart,
  tree?: FeatureTree
): Result<Map<string, FlatFrame>> {
  const treeResult = tree !== undefined ? ok(tree) : featureTree(part);
  if (!treeResult.ok) return treeResult;
  const resolvedTree = treeResult.value;
  const frames = new Map<string, FlatFrame>();
  const rootNode = resolvedTree.nodes.get(resolvedTree.rootId);
  frames.set(resolvedTree.rootId, {
    id: resolvedTree.rootId,
    origin: [0, 0, 0],
    u: [1, 0, 0],
    v: [0, 1, 0],
    n: [0, 0, 1],
    uLen: part.baseLength,
    vLen: part.width,
    ...(rootNode?.shape !== undefined ? { shape: rootNode.shape } : {}),
  });

  const flangeById = new Map<string, FlangeFeature>();
  for (const f of part.flanges) flangeById.set(f.id, f);

  for (const tb of resolvedTree.bends) {
    const childNode = resolvedTree.nodes.get(tb.child);
    const parent = frames.get(tb.parent);
    if (parent === undefined) {
      return err(validationError('UNKNOWN_PARENT', `worldFrames: parent '${tb.parent}' missing for '${tb.child}'`));
    }

    const localFeature =
      childNode?.localBend?.feature ?? part.localBends?.find((lb) => lb.bendId === tb.bend.id);
    if (tb.bend.id.startsWith('localBend::') || localFeature !== undefined) {
      if (localFeature === undefined) {
        return err(validationError('UNKNOWN_PARENT', `worldFrames: local bend '${tb.bend.id}' has no feature record`));
      }
      const moved = applyLocalBendFrame(parent, localFeature, part.thickness, childNode?.shape);
      moved.id = tb.child;
      frames.set(tb.child, moved);
      continue;
    }

    const flange = childNode?.flange ?? flangeById.get(tb.child) ?? flangeById.get(tb.bend.id);
    if (flange === undefined) continue;
    const side: FlatSide = flange.baseEdge.side ?? 'xmax';
    const direction: 'up' | 'down' = flange.direction ?? 'up';
    const offset = flange.offset ?? flange.baseEdge.offset ?? 0;
    const r = flange.rule.innerRadius;
    const edge = parentEdge(parent, side);
    const span = flange.span;
    const edgeOffset = edge.reversed ? edge.length - offset - span : offset;
    const rawLengthEnd = flange.lengthEnd ?? flange.length;
    const canonLength = edge.reversed ? rawLengthEnd : flange.length;
    const sign = direction === 'up' ? 1 : -1;
    const place = frameTransform(edge.dir, edge.out, parent.n, edge.start, edgeOffset);
    const baseFrame0 = computeChildFrame(
      tb.child,
      place,
      span,
      angleRadOf(flange) ?? 0,
      part.thickness,
      r,
      sign,
      canonLength
    );
    const baseFrame = edge.reversed ? mirrorFrameU(baseFrame0, span) : baseFrame0;
    let childFrame: FlatFrame;
    if (childNode?.shape !== undefined) {
      const maxLen = Math.max(flange.length, rawLengthEnd);
      childFrame = { ...baseFrame, uLen: span, vLen: maxLen, shape: childNode.shape };
    } else {
      childFrame = attachFlangeShape(baseFrame, span, flange.length, rawLengthEnd);
    }
    frames.set(tb.child, childFrame);
  }

  return ok(frames);
}

/**
 * World {@link FlatFrame} of the moving side of an in-plane bend, derived by
 * translating the parent local frame along the bend line normal by the bend
 * allowance and rotating it about the canonical bend axis with the same up/down
 * convention as {@link authorPart}. The result's local axes and local `(u, v)`
 * coordinates stay aligned with the target region's local coordinate system; only
 * the origin and axes move.
 *
 * @param parent - world frame of the fixed parent region.
 * @param feature - the recorded local bend feature.
 * @param thickness - sheet thickness.
 * @param shapeOverride - optional cropped boundary shape for this moving node.
 * @returns the moving region's world frame.
 */
export function applyLocalBendFrame(
  parent: FlatFrame,
  feature: LocalBendFeature,
  thickness: number,
  shapeOverride?: RegionShape | undefined
): FlatFrame {
  const dx = feature.intersection.end[0] - feature.intersection.start[0];
  const dy = feature.intersection.end[1] - feature.intersection.start[1];
  const axisLocal: RegionPt2 = [dx / feature.lineLength, dy / feature.lineLength];
  const moveLocal = feature.moveDir;
  const vecToWorld = (local: RegionPt2): Vec3 =>
    vecAdd(vecScale(parent.u, local[0]), vecScale(parent.v, local[1]));
  const moveWorld = vecNormalize(vecToWorld(moveLocal));
  const axisWorld = vecNormalize(vecToWorld(axisLocal));
  const p0 = feature.intersection.start;
  const p0Base = vecAdd(
    vecAdd(parent.origin, vecScale(parent.u, p0[0])),
    vecScale(parent.v, p0[1])
  );
  const placePoint = (q: Vec3): Vec3 =>
    vecAdd(vecAdd(vecAdd(p0Base, vecScale(moveWorld, q[0])), vecScale(axisWorld, q[1])), vecScale(parent.n, q[2]));
  const placeVector = (q: Vec3): Vec3 =>
    vecAdd(vecAdd(vecScale(moveWorld, q[0]), vecScale(axisWorld, q[1])), vecScale(parent.n, q[2]));

  const angleRad = angleRadOf(feature.bend) ?? 0;
  const direction = feature.bend.direction;
  const axisZ = direction === 'up' ? thickness + feature.bend.rule.innerRadius : -feature.bend.rule.innerRadius;
  const a = direction === 'up' ? -angleRad : angleRad;
  const ca = Math.cos(a);
  const sa = Math.sin(a);

  const qx = -vecDot([p0[0], p0[1], 0], [moveLocal[0], moveLocal[1], 0]);
  const qy = -vecDot([p0[0], p0[1], 0], [axisLocal[0], axisLocal[1], 0]);
  const rx = qx * ca - axisZ * sa;
  const rz = -qx * sa - axisZ * ca + axisZ;
  const origin = placePoint([rx, qy, rz]);

  const rotateLocalVector = (du: number, dv: number): Vec3 => {
    const cdx = moveLocal[0] * du + moveLocal[1] * dv;
    const cdy = axisLocal[0] * du + axisLocal[1] * dv;
    return placeVector([cdx * ca, cdy, -cdx * sa]);
  };
  const u = vecNormalize(rotateLocalVector(1, 0));
  const v = vecNormalize(rotateLocalVector(0, 1));
  const n = vecNormalize(placeVector([sa, 0, ca]));
  return {
    id: parent.id,
    origin,
    u,
    v,
    n,
    uLen: parent.uLen,
    vLen: parent.vLen,
    shape: shapeOverride ?? feature.movingShape,
  };
}

/**
 * Reject two flanges on the same parent edge whose [offset, offset+width] ranges
 * overlap. The edge length a flange's default span fills must be the *resolved*
 * parent-edge length, not the base's: a chained flange folds off another flange
 * whose edges have that flange's own span/length, so keying the default off the
 * base dimensions would compute a bogus span and spuriously reject valid pairs.
 */
function checkEdgeOverlaps(specs: FlangeSpec[], baseLen: number, width: number): Result<void> {
  interface Range {
    id: string;
    lo: number;
    hi: number;
  }
  // Resolved child-frame dims per flange: spanLen along the bend axis, flatLen out.
  // Walked in spec order (a chained flange always follows its parent), mirroring
  // the authoring loop so parent frames are known before their children.
  const dims = new Map<string, { spanLen: number; flatLen: number; flatLenEnd: number }>();
  const edgeLenFor = (parentId: string, side: FlatSide): number => {
    if (parentId === ROOT_FLAT_ID) {
      return side === 'xmax' || side === 'xmin' ? width : baseLen;
    }
    const p = dims.get(parentId);
    if (p === undefined) return side === 'xmax' || side === 'xmin' ? width : baseLen;
    // Parent flange local frame: uLen = span (along the original edge), vLen = depth.
    // xmin side runs along `length`, xmax along `lengthEnd`, ymin is the near edge,
    // ymax the far edge (slanted when tapered).
    switch (side) {
      case 'xmin':
        return p.flatLen;
      case 'xmax':
        return p.flatLenEnd;
      case 'ymin':
        return p.spanLen;
      case 'ymax':
        return Math.hypot(p.spanLen, p.flatLen - p.flatLenEnd);
    }
  };

  const byEdge = new Map<string, Range[]>();
  for (const f of specs) {
    const side: FlatSide = f.side ?? 'xmax';
    const parentId = f.parent ?? ROOT_FLAT_ID;
    const key = `${parentId}::${side}`;
    const edgeLen = edgeLenFor(parentId, side);
    const lo = f.offset ?? 0;
    const span = f.width ?? edgeLen - lo;
    const hi = lo + span;
    const list = byEdge.get(key) ?? [];
    for (const r of list) {
      if (lo < r.hi - 1e-9 && r.lo < hi - 1e-9) {
        return err(
          validationError(
            'OVERLAPPING_FLANGES',
            `flange '${f.id}' overlaps '${r.id}' on edge '${key}' ([${lo}, ${hi}] ∩ [${r.lo}, ${r.hi}])`
          )
        );
      }
    }
    list.push({ id: f.id, lo, hi });
    byEdge.set(key, list);
    dims.set(f.id, {
      spanLen: span,
      flatLen: f.length,
      flatLenEnd: f.lengthEnd ?? f.length,
    });
  }
  return ok(undefined);
}

interface BuiltFlange {
  solid: Solid;
  flange: FlangeFeature;
  bend: BendFeature;
  childFrame: FlatFrame;
}

/**
 * Build one flange off `parent`'s chosen edge and fuse it to `base`. The flange
 * assembly (cylindrical bend patch + flat) is constructed in a canonical frame
 * (bend axis +Y at the origin, outward run +X, top surface +Z) honouring the
 * up/down fold, then rigidly mapped onto the parent edge's world frame.
 */
async function buildFlange(
  base: Solid,
  parent: FlatFrame,
  thickness: number,
  flange: FlangeSpec
): Promise<Result<BuiltFlange>> {
  if (!Number.isFinite(flange.length) || flange.length <= 0) {
    return err(validationError('INVALID_FLANGE_LENGTH', `flange '${flange.id}' length must be positive`));
  }
  const lengthEnd = flange.lengthEnd ?? flange.length;
  if (!Number.isFinite(lengthEnd) || lengthEnd <= 0) {
    return err(
      validationError('INVALID_LENGTH_END', `flange '${flange.id}' lengthEnd must be positive and finite, got ${flange.lengthEnd}`)
    );
  }
  const tapered = Math.abs(lengthEnd - flange.length) > 1e-12;
  if (tapered && flange.miter !== undefined) {
    return err(
      validationError(
        'FLANGE_TAPER_MITER_CONFLICT',
        `flange '${flange.id}' cannot combine a tapered lengthEnd (${lengthEnd} ≠ ${flange.length}) with a miter`
      )
    );
  }
  const angleResult = tryResolveAnglePair(flange, 'angle', { required: true, label: `flange '${flange.id}'` });
  if (!angleResult.ok) return angleResult;
  const angleRad = angleResult.value!;
  if (!Number.isFinite(angleRad) || angleRad <= 0 || angleRad > Math.PI + 1e-12) {
    return err(
      validationError(
        'INVALID_FLANGE_ANGLE',
        `flange '${flange.id}' angle must be in (0, 180°] / (0, π] rad, got ${angleRad} rad`
      )
    );
  }
  const r = flange.rule.innerRadius;
  if (!Number.isFinite(r) || r < 0) {
    return err(validationError('INVALID_RADIUS', `flange '${flange.id}' innerRadius must be non-negative`));
  }

  const side: FlatSide = flange.side ?? 'xmax';
  if (parent.shape !== undefined && parent.shape.sides[side] === undefined) {
    return err(
      validationError(
        'INVALID_REGION_EDGE',
        `flange '${flange.id}': side '${side}' was cut away or split into multiple segments on region '${parent.id}'`
      )
    );
  }
  const direction: 'up' | 'down' = flange.direction ?? 'up';
  const edge = parentEdge(parent, side);
  const offset = flange.offset ?? 0;
  const span = flange.width ?? edge.length - offset;
  if (!Number.isFinite(offset) || offset < -1e-9) {
    return err(validationError('INVALID_OFFSET', `flange '${flange.id}' offset must be non-negative`));
  }
  if (!Number.isFinite(span) || span <= 0) {
    return err(validationError('INVALID_FLANGE_WIDTH', `flange '${flange.id}' width must be positive`));
  }
  if (offset + span > edge.length + 1e-6) {
    return err(
      validationError('FLANGE_OUT_OF_BOUNDS', `flange '${flange.id}' [${offset}, ${offset + span}] exceeds parent edge length ${edge.length}`)
    );
  }

  // Canonical assembly: bend axis +Y, outward run +X, top surface +Z, spanning
  // +Y over [0, span]. The canonical +Y axis maps to the right-handed `edge.dir`;
  // on `ymax`/`xmin` edges that is the negated legacy `along`, so the axis slides
  // from the opposite end (`edge.length - offset - span`) and the canonical span
  // is reversed: canonical Y=0 sits at the feature tree's offset+span end, hence
  // the swapped depths.
  const edgeOffset = edge.reversed ? edge.length - offset - span : offset;
  const canonLength = edge.reversed ? lengthEnd : flange.length;
  const canonLengthEnd = edge.reversed ? flange.length : lengthEnd;
  const canonAxisZ = direction === 'up' ? thickness + r : -r;
  const canonOrigin: Vec3 = [0, 0, canonAxisZ];
  const patch = await buildBendPatch(canonOrigin, angleRad, r, span, thickness, direction);
  if (!patch.ok) return patch;
  const flatResult = await buildFlangeFlat(canonOrigin, angleRad, span, thickness, canonLength, canonLengthEnd, direction);
  if (!flatResult.ok) return flatResult;
  const flat = flatResult.value;

  // World frame the canonical assembly maps onto: bend axis = edge.dir, outward
  // run = edge.out, top normal = parent.n. The bend axis sits at offset along the
  // edge; the canonical contact (axis straight above the base seam) maps onto the
  // parent edge line.
  const place = frameTransform(edge.dir, edge.out, parent.n, edge.start, edgeOffset);
  const patchPlaced = await place.solid(patch.value);
  const flatPlaced = await place.solid(flat);

  let fused: Solid;
  try {
    const fusedPatch = await fuse(base, patchPlaced);
    const fusedAll = (await fuse(fusedPatch, flatPlaced)) as Solid;
    fused = normalizeSolid(healShape(fusedAll));
  } catch (e) {
    return err(kernelError('FUSE_FAILED', `fuse flange: ${e instanceof Error ? e.message : String(e)}`));
  }

  const sign = direction === 'up' ? 1 : -1;
  // Recorded bend axis = the cylinder centre line: parent edge + n·(T+r up | r down).
  const axisOrigin = vecAdd(
    vecAdd(edge.start, vecScale(edge.dir, edgeOffset)),
    vecScale(parent.n, canonAxisZ)
  );
  const bend: BendFeature = {
    id: flange.id,
    axisOrigin: [axisOrigin[0], axisOrigin[1], axisOrigin[2]],
    axisDir: [edge.dir[0], edge.dir[1], edge.dir[2]],
    ...anglePair(angleRad),
    direction,
    rule: flange.rule,
  };

  let baseFrame = computeChildFrame(
    flange.id,
    place,
    span,
    angleRad,
    thickness,
    r,
    sign,
    canonLength
  );
  if (edge.reversed) baseFrame = mirrorFrameU(baseFrame, span);
  const childFrame = attachFlangeShape(baseFrame, span, flange.length, lengthEnd);

  // True folded AABB of the whole flange (bend patch + flat) in world space.
  // Computed from the real placed geometry so chained flanges — whose bend axis
  // sits off the z=0 base plane — get a correct box, not the z=0-flattened one a
  // purely analytic re-fold would produce. The collision check reuses this.
  const foldedBounds = flangeFoldedBounds(childFrame, edge, edgeOffset, span, parent.n, canonAxisZ, thickness);

  const flangeFeature: FlangeFeature = {
    id: flange.id,
    baseEdge: {
      kind: 'index',
      faceIndex: parent.id === ROOT_FLAT_ID ? 0 : -1,
      edgeIndex: 0,
      parentId: parent.id,
      side,
      offset,
      extent: span,
    },
    length: flange.length,
    lengthEnd,
    span,
    offset,
    ...anglePair(angleRad),
    direction,
    rule: flange.rule,
    foldedBounds,
    ...(flange.miter !== undefined ? { miter: flange.miter } : {}),
  };

  return ok({ solid: fused, flange: flangeFeature, bend, childFrame });
}

interface ParentEdge {
  /** Direction along the edge (the bend axis). */
  dir: Vec3;
  /** Outward in-plane direction the flange runs (perpendicular to dir). */
  out: Vec3;
  /** Start corner of the edge (offset 0). */
  start: Vec3;
  /** Edge length. */
  length: number;
  /**
   * True when `dir` opposes the legacy layout's `along` direction (`ymax`/`xmin`
   * on a rectangular frame). The bend axis must stay right-handed (`n × out`), so
   * on these sides `offset` runs from the high-coordinate edge end and the
   * canonical span is reversed relative to the feature tree's `(offset, span)`.
   */
  reversed: boolean;
}

/**
 * Resolve one of the four edges of a flat frame. The bend axis `dir` is chosen so
 * the canonical assembly maps onto it by a proper rotation: `out × dir = n`, i.e.
 * `dir = n × out`. `start` is the edge endpoint from which `dir` runs along the
 * edge, so the flange spans `start + offset·dir` to `start + (offset+span)·dir`.
 */
function parentEdge(f: FlatFrame, side: FlatSide): ParentEdge {
  const o = f.origin;
  const sideInfo = f.shape?.sides[side];
  if (sideInfo !== undefined) {
    const localToWorld = (p: RegionPt2): Vec3 =>
      vecAdd(vecAdd(o, vecScale(f.u, p[0])), vecScale(f.v, p[1]));
    const localDirToWorld = (p: RegionPt2): Vec3 =>
      vecNormalize(vecAdd(vecScale(f.u, p[0]), vecScale(f.v, p[1])));
    const out = localDirToWorld(sideInfo.out);
    // Derive the bend axis from the frame normal (n × out) so the canonical
    // placement always maps by a proper rotation, even on frames whose
    // (u, v, n) triple is left-handed (chained / folded frames).
    const dir = vecNormalize(vecCross(f.n, out));
    const startPt = localToWorld(sideInfo.start);
    const endPt = localToWorld(sideInfo.end);
    const toEnd = vecSub(endPt, startPt);
    const start = vecDot(toEnd, dir) >= 0 ? startPt : endPt;
    return { dir, out, start, length: sideInfo.length, reversed: false };
  }
  const uTop = vecAdd(o, vecScale(f.u, f.uLen));
  const vTop = vecAdd(o, vecScale(f.v, f.vLen));
  const uvTop = vecAdd(uTop, vecScale(f.v, f.vLen));

  let out: Vec3;
  let length: number;
  let a: Vec3;
  let b: Vec3;
  switch (side) {
    case 'xmax':
      out = f.u;
      length = f.vLen;
      a = uTop;
      b = uvTop;
      break;
    case 'xmin':
      out = vecScale(f.u, -1);
      length = f.vLen;
      a = o;
      b = vTop;
      break;
    case 'ymax':
      out = f.v;
      length = f.uLen;
      a = vTop;
      b = uvTop;
      break;
    case 'ymin':
      out = vecScale(f.v, -1);
      length = f.uLen;
      a = o;
      b = uTop;
      break;
  }
  const dir = vecNormalize(vecCross(f.n, out));
  // Pick the endpoint from which `dir` points toward the other endpoint.
  const toB = vecSub(b, a);
  const start = vecDot(toB, dir) >= 0 ? a : b;
  // The legacy layout's `along` is +u for `ymax`/`ymin` and +v for `xmax`/`xmin`
  // (in the region's local frame). Whether the right-handed bend axis `dir =
  // n × out` runs with or against it depends on the frame's handedness.
  const leftHanded = vecDot(vecCross(f.u, f.v), f.n) < 0;
  const reversed = side === 'ymax' || side === 'xmin' ? !leftHanded : leftHanded;
  return { dir, out, start, length, reversed };
}

/** Mirror a child frame's local u axis so it runs along the legacy layout's `along`. */
function mirrorFrameU(f: FlatFrame, span: number): FlatFrame {
  const origin = vecAdd(f.origin, vecScale(f.u, span));
  return { ...f, origin, u: vecScale(f.u, -1) };
}

/**
 * Frame of the child flange's flat (bottom/−normal surface, near corner), for
 * chaining grandchildren. Derived by folding the canonical flat by ∓θ about the
 * bend axis, then mapping through the same rigid transform that placed the flange.
 */
function computeChildFrame(
  id: string,
  place: PlacedTransform,
  span: number,
  angleRad: number,
  thickness: number,
  r: number,
  sign: number,
  length: number
): FlatFrame {
  const theta = angleRad;
  const axisZ = sign > 0 ? thickness + r : -r;

  // Canonical fold = rotate by −sign·θ about +Y at pivot [0,0,axisZ]. Run +X and
  // normal +Z fold accordingly; the flat's near-bottom corner ([0,0,0]) rotates
  // about the pivot. (rotate by a about +Y: [x,z]→[x cos a + z sin a, −x sin a + z cos a].)
  const a = -sign * theta;
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const runC: Vec3 = [ca, 0, -sa];
  const nC: Vec3 = [sa, 0, ca];
  const dz = -axisZ;
  const cornerC: Vec3 = [dz * sa, 0, axisZ + dz * ca];

  return {
    id,
    origin: place.point(cornerC),
    u: place.vector([0, 1, 0]),
    v: place.vector(runC),
    n: place.vector(nC),
    uLen: span,
    vLen: length,
  };
}

/**
 * World-space AABB of a folded flange: the union of the flat box (from its child
 * frame) and the bend region between the parent edge and the bend-axis cylinder.
 * Built from the real placed corners, so a chained flange folded off a vertical
 * wall is bounded correctly rather than collapsed into the z=0 base plane.
 */
function flangeFoldedBounds(
  child: FlatFrame,
  edge: ParentEdge,
  offset: number,
  span: number,
  parentN: Vec3,
  canonAxisZ: number,
  thickness: number
): Bounds3D {
  const corners: Vec3[] = [];
  // Flat box: child polygon corners extruded [0, thickness] along +n.
  const localOutline: RegionPt2[] = child.shape?.outline ?? [
    [0, 0],
    [child.uLen, 0],
    [child.uLen, child.vLen],
    [0, child.vLen],
  ];
  for (const [u, v] of localOutline) {
    for (const t of [0, thickness]) {
      corners.push(
        vecAdd(
          vecAdd(vecAdd(child.origin, vecScale(child.u, u)), vecScale(child.v, v)),
          vecScale(child.n, t)
        )
      );
    }
  }
  // Bend region: from the parent edge contact (sheet at the seam) out to the bend
  // axis line, over the flange span. Captures the cylindrical patch's footprint.
  const edgeBase = vecAdd(edge.start, vecScale(edge.dir, offset));
  const axisLine = vecAdd(edgeBase, vecScale(parentN, canonAxisZ));
  for (const s of [0, span]) {
    const along = vecScale(edge.dir, s);
    corners.push(vecAdd(edgeBase, along));
    corners.push(vecAdd(vecAdd(edgeBase, along), vecScale(parentN, thickness)));
    corners.push(vecAdd(axisLine, along));
  }
  return aabbOf(corners);
}

function aabbOf(corners: Vec3[]): Bounds3D {
  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  let zMin = Infinity;
  let zMax = -Infinity;
  for (const c of corners) {
    if (c[0] < xMin) xMin = c[0];
    if (c[0] > xMax) xMax = c[0];
    if (c[1] < yMin) yMin = c[1];
    if (c[1] > yMax) yMax = c[1];
    if (c[2] < zMin) zMin = c[2];
    if (c[2] > zMax) zMax = c[2];
  }
  return { xMin, xMax, yMin, yMax, zMin, zMax };
}

/**
 * Rigid transform mapping canonical coordinates onto a frame:
 * canonical X → `runT`, canonical Y → `axisT`, canonical Z → `nT`, with origin at
 * `edgeStart + offset·axisT`. Used for both flange placement and local bends.
 */
export interface PlacedTransform {
  solid: (s: Solid) => Promise<Solid>;
  point: (p: Vec3) => Vec3;
  vector: (v: Vec3) => Vec3;
}

/**
 * Rigid transform mapping the canonical flange assembly (bend axis +Y, run +X,
 * normal +Z, contact at the origin) onto a world edge frame: align +X→`runT`,
 * +Y→`axisT`, +Z→`nT`, then slide the axis to `edgeStart + offset·axisT`.
 *
 * @param axisT - world direction mapped from canonical +Y (the bend axis).
 * @param runT - world direction mapped from canonical +X (the run direction).
 * @param nT - world direction mapped from canonical +Z (the plane normal).
 * @param edgeStart - world point mapped from canonical origin.
 * @param offset - additional translation along `axisT`.
 * @returns a transform exposing solid/point/vector mapping helpers.
 */
export function frameTransform(
  axisT: Vec3,
  runT: Vec3,
  nT: Vec3,
  edgeStart: Vec3,
  offset: number
): PlacedTransform {
  // Rotation matrix R with columns [runT | axisT | nT] sends canonical X,Y,Z to
  // the target basis. Convert to axis-angle and rotate about the origin.
  const m: number[] = [
    runT[0], axisT[0], nT[0],
    runT[1], axisT[1], nT[1],
    runT[2], axisT[2], nT[2],
  ];
  const aa = matrixToAxisAngle(m);
  const target = vecAdd(edgeStart, vecScale(axisT, offset));
  const applyR = (v: Vec3): Vec3 =>
    vecAdd(vecAdd(vecScale(runT, v[0]), vecScale(axisT, v[1])), vecScale(nT, v[2]));
  return {
    solid: async (s: Solid): Promise<Solid> => {
      const rotated = aa.angleRad === 0 ? s : await rotate(s, aa.angleRad, { at: [0, 0, 0], axis: aa.axis });
      return (await translate(rotated, target)) as Solid;
    },
    point: (p: Vec3) => vecAdd(applyR(p), target),
    vector: applyR,
  };
}

/** Axis-angle of a 3×3 rotation matrix (row-major); angle returned in radians. */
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
    // 180°: axis is the column of (R + I) with the largest diagonal.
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

/**
 * Cylindrical bend patch swept by the fold. Built as a hollow tube (outer R+T,
 * inner R) along +Y, intersected with the angular wedge for the fold. For an up
 * bend the axis sits above the base (sweep from −Z toward the flange); for a down
 * bend it sits below (sweep from +Z toward the flange).
 *
 * @param axisOrigin - canonical bend axis point (at canonical [0,0,axisZ]).
 * @param thetaRad - fold angle in radians.
 * @param r - inner bend radius.
 * @param width - axial patch width along canonical +Y.
 * @param thickness - sheet thickness.
 * @param direction - fold direction ('up' or 'down').
 * @returns the bend patch solid, or an error.
 */
export async function buildBendPatch(
  axisOrigin: Vec3,
  thetaRad: number,
  r: number,
  width: number,
  thickness: number,
  direction: 'up' | 'down'
): Promise<Result<ValidSolid>> {
  const R = Math.max(r, 0);
  const Ro = R + thickness;
  const theta = Math.min(Math.max(thetaRad, 1e-9), Math.PI);
  const az = axisOrigin[2];
  const ox = axisOrigin[0];
  const oy = axisOrigin[1];
  if (!(width > 0) || !(Ro > R)) {
    return err(validationError('BEND_PATCH_FAILED', `invalid bend patch parameters (width=${width}, r=${r}, t=${thickness})`));
  }
  // Bend cross-section in the canonical XZ plane (axis along +Y): angle beta runs
  // from the parent sheet plane (beta = 0) toward the flange (+X run).
  const isUp = direction === 'up';
  const pt = (rho: number, beta: number): Vec3 => {
    const z = isUp ? az - rho * Math.cos(beta) : az + rho * Math.cos(beta);
    return [ox + rho * Math.sin(beta), oy, z];
  };
  try {
    const pOutStart = pt(Ro, 0);
    const pOutMid = pt(Ro, theta / 2);
    const pOutEnd = pt(Ro, theta);
    const edges: Edge[] = [arcEdge3(pOutStart, pOutMid, pOutEnd)];
    if (R > 1e-9) {
      const pInEnd = pt(R, theta);
      const pInMid = pt(R, theta / 2);
      const pInStart = pt(R, 0);
      edges.push(lineEdge3(pOutEnd, pInEnd));
      edges.push(arcEdge3(pInEnd, pInMid, pInStart));
      edges.push(lineEdge3(pInStart, pOutStart));
    } else {
      const apex: Vec3 = [ox, oy, az];
      edges.push(lineEdge3(pOutEnd, apex));
      edges.push(lineEdge3(apex, pOutStart));
    }
    const profileFace = makeFaceFromWire(makeWireFromEdges(edges));
    const patch = extrudeFace(profileFace, 0, width, 0);
    return ok(patch as ValidSolid);
  } catch (e) {
    return err(kernelError('BEND_PATCH_FAILED', `build bend patch: ${e instanceof Error ? e.message : String(e)}`));
  }
}

/** Arc edge through three 3D points (start, interior, end). */
function arcEdge3(a: Vec3, mid: Vec3, b: Vec3): Edge {
  const { occt } = getSheetMetalKernel();
  return wrapEdge(
    occt.makeArcEdge({ x: a[0], y: a[1], z: a[2] }, { x: mid[0], y: mid[1], z: mid[2] }, { x: b[0], y: b[1], z: b[2] })
  );
}

/** Straight edge between two 3D points. */
function lineEdge3(a: Vec3, b: Vec3): Edge {
  const { occt } = getSheetMetalKernel();
  return wrapEdge(occt.makeLineEdge({ x: a[0], y: a[1], z: a[2] }, { x: b[0], y: b[1], z: b[2] }));
}

/**
 * The flange flat, built lying along +X past the bend, then folded to angle θ.
 * A rectangular flange is a planar rectangle extruded through the thickness; a
 * tapered flange is the planar trapezoid `(0,0)→(length,0)→(lengthEnd,span)→(0,span)`
 * extruded through the thickness (analytic planar faces, no boolean assembly).
 * Both start in the unfolded sheet band `Z∈[0,T]`, then rotate about the bend
 * axis by ∓θ.
 */
async function buildFlangeFlat(
  axisOrigin: Vec3,
  thetaRad: number,
  width: number,
  thickness: number,
  length: number,
  lengthEnd: number,
  direction: 'up' | 'down'
): Promise<Result<Solid>> {
  const loop = [
    { kind: 'line' as const, start: [0, 0] as [number, number], end: [length, 0] as [number, number] },
    { kind: 'line' as const, start: [length, 0] as [number, number], end: [lengthEnd, width] as [number, number] },
    { kind: 'line' as const, start: [lengthEnd, width] as [number, number], end: [0, width] as [number, number] },
    { kind: 'line' as const, start: [0, width] as [number, number], end: [0, 0] as [number, number] },
  ];
  let flat: Solid;
  try {
    const face = makeFaceFromWire(loopToWire(loop));
    flat = extrudeFace(face, 0, 0, thickness);
  } catch (e) {
    return err(kernelError('FLANGE_FLAT_FAILED', `extrude flange flat: ${e instanceof Error ? e.message : String(e)}`));
  }
  const positioned: Solid = (await translate(flat, [axisOrigin[0], axisOrigin[1], 0])) as Solid;
  const sign = direction === 'up' ? -1 : 1;
  return ok((await rotate(positioned, sign * thetaRad, { at: axisOrigin, axis: [0, 1, 0] })) as Solid);
}
