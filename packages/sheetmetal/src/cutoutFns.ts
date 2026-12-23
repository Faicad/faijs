import type { Solid, Edge } from './types.js';
import {type Result, type Vec3, ok, err, kernelError, validationError, line, tangentArc, wireLoop, face, extrude, cut, getSolids, isValid, isPlanarWire, vecAdd, vecSub, vecScale} from '@faicad/faijs/api';
import type { CutoutSpec, CutoutFeature, SheetMetalPart } from './types.js';
import { normalizeSolid } from './internal.js';
import { worldFrames, type FlatFrame } from './authorFns.js';
import { layoutTree, type Frame2, type TreeLayout } from './unfoldFns.js';
import { featureTree, ROOT_FLAT_ID, type FeatureTree } from './featureTreeFns.js';
import { tryResolveAnglePair } from './angles.js';
import { cylinder } from './geometryOps.js';
import type { RegionShape } from './types.js';
import { pointInPolygonInclusive } from './regionPolygonFns.js';
import { healShape } from './kernel/build.js';

const EPS = 1e-6;
/** A hair of over-cut so the tool pokes through both faces cleanly. */
const HAIR = 0.05;
/** Polyline segments approximating a circular boundary (hole / obround end cap). */
const CIRCLE_SEGMENTS = 48;

type Pt2 = [number, number];

/**
 * Punch a cutout (hole / slot / polygon) through a named flat region's thickness.
 * The 2D profile is built in the region's LOCAL frame, then placed onto the correct
 * folded face via the region's world {@link FlatFrame} (origin/u/v/n) and extruded
 * through the sheet, so a feature authored at local `(x, y)` lands on the matching
 * face whether the region is the base or a folded flange. The same local profile is
 * mapped through the region's developed {@link Frame2} and recorded as a
 * {@link CutoutFeature}, so {@link unfold} emits the matching loop in the flat
 * pattern and {@link fold} can replay it. Guards a valid, single-bodied solid.
 *
 * @param part - the sheet metal part to cut.
 * @param spec - the cutout specification (kind, region, geometry).
 * @returns the updated part with the cutout feature recorded, or an error.
 * @example
 * const cut = await addCutout(part, { kind: 'hole', region: 'base', x: 20, y: 20, diameter: 6 })
 */
export async function addCutout(part: SheetMetalPart, spec: CutoutSpec): Promise<Result<SheetMetalPart>> {
  return punch(part, [spec], 'addCutout');
}

/**
 * Punch many cutouts in one boolean cut. The result matches a chain of
 * {@link addCutout} calls, with the features recorded in `specs` order, but the
 * boolean cost does not grow with the square of the count. A spec that fails
 * validation fails the whole call, and no cutout is made.
 *
 * @param part - the sheet metal part to cut.
 * @param specs - the cutout specifications.
 * @returns the updated part with all cutout features recorded, or an error.
 * @example
 * const cut = await addCutouts(part, [
 *   { kind: 'hole', region: 'base', x: 20, y: 20, diameter: 6 },
 *   { kind: 'hole', region: 'base', x: 40, y: 20, diameter: 6 },
 * ])
 */
export async function addCutouts(
  part: SheetMetalPart,
  specs: readonly CutoutSpec[]
): Promise<Result<SheetMetalPart>> {
  return punch(part, specs, 'addCutouts');
}

async function punch(
  part: SheetMetalPart,
  specs: readonly CutoutSpec[],
  label: string
): Promise<Result<SheetMetalPart>> {
  if (part.solid === undefined) {
    return err(validationError('NO_SOLID', `${label}: part has no folded solid to cut`));
  }
  if (specs.length === 0) return ok(part);

  // Walk the feature tree once and thread it into the world-frame and
  // developed-frame lookups of every cutout.
  const treeResult = featureTree(part);
  if (!treeResult.ok) return treeResult;
  const tree = treeResult.value;
  const framesResult = worldFrames(part, tree);
  if (!framesResult.ok) return framesResult;
  const layout = layoutTree(part, tree, part.baseLength, part.width);
  if (!layout.ok) return layout;

  const tools: Solid[] = [];
  const features: CutoutFeature[] = [];
  for (const spec of specs) {
    const regionId = resolveRegionId(spec.region);
    const worldFrame = framesResult.value.get(regionId);
    if (worldFrame === undefined) {
      return err(validationError('UNKNOWN_REGION', `${label}: region '${spec.region}' not found`));
    }

    const localResult = localLoop(spec);
    if (!localResult.ok) return localResult;
    const local = localResult.value;

    const boundsResult = outlineBounds(spec, local);
    if (!boundsResult.ok) return boundsResult;
    const boundaryPts = containmentPoints(spec, local);
    const oob = checkInRegion(boundaryPts, boundsResult.value, regionExtent(part, regionId, worldFrame));
    if (oob !== undefined) {
      return err(validationError('CUTOUT_OUT_OF_BOUNDS', oob));
    }

    const dev = developedFrame(layout.value, regionId);
    if (!dev.ok) return dev;

    const toolResult = await buildTool(spec, local, worldFrame, part.thickness);
    if (!toolResult.ok) return toolResult;
    tools.push(toolResult.value);

    const loop = local.map((p) => mapToFrame2(p, dev.value));
    features.push({ spec, region: regionId, loop, area: polygonArea(loop) });
  }

  let solid: Solid;
  try {
    const [only] = tools;
    const cutResult =
      tools.length === 1 && only !== undefined
        ? await cut(part.solid, only)
        : await cut(part.solid, ...tools);
    // Heal the boolean result: fixShape → unifySameDomain → removeDegenerateEdges.
    solid = normalizeSolid(healShape(normalizeSolid(cutResult as Solid)));
  } catch (e) {
    return err(kernelError('CUT_FAILED', `${label}: ${e instanceof Error ? e.message : String(e)}`));
  }
  if (!isValid(solid) || getSolids(solid).length > 1) {
    const [first] = specs;
    const what =
      specs.length === 1 && first !== undefined
        ? `${first.kind} on region '${first.region}' severs`
        : `the ${specs.length} cutouts sever`;
    return err(
      validationError('CUTOUT_SEVERED_SOLID', `${label}: ${what} the part into multiple bodies`)
    );
  }

  return ok({ ...part, solid, cutouts: [...(part.cutouts ?? []), ...features] });
}

/**
 * Punch a circular hole of `diameter` centred at region-local `(x, y)`.
 * @param part - the sheet metal part to cut.
 * @param region - the region name to cut into.
 * @param x - the region-local x coordinate of the hole centre.
 * @param y - the region-local y coordinate of the hole centre.
 * @param diameter - the hole diameter.
 * @returns the updated part with the hole feature recorded, or an error.
 * @example
 * const holed = await addHole(part, 'base', 20, 20, 6)
 */
export async function addHole(
  part: SheetMetalPart,
  region: string,
  x: number,
  y: number,
  diameter: number
): Promise<Result<SheetMetalPart>> {
  return addCutout(part, { kind: 'hole', region, x, y, diameter });
}

/**
 * Punch a slot centred at `(x, y)`: `length` along the slot axis by `width` across.
 * @param part - the sheet metal part to cut.
 * @param region - the region name to cut into.
 * @param opts - slot geometry (x, y, length, width, angleDeg?/angleRad?, round?).
 * @returns the updated part with the slot feature recorded, or an error.
 * @example
 * const slotted = await addSlot(part, 'base', { x: 20, y: 20, length: 10, width: 4 })
 */
export async function addSlot(
  part: SheetMetalPart,
  region: string,
  opts: {
    x: number;
    y: number;
    length: number;
    width: number;
    /** In-plane rotation in degrees, mutually exclusive with `angleRad`. */
    angleDeg?: number;
    /** In-plane rotation in radians, mutually exclusive with `angleDeg`. */
    angleRad?: number;
    round?: boolean;
  }
): Promise<Result<SheetMetalPart>> {
  return addCutout(part, { kind: 'slot', region, ...opts });
}

/**
 * Punch an arbitrary polygon cutout from its region-local `points` (≥ 3).
 * @param part - the sheet metal part to cut.
 * @param region - the region name to cut into.
 * @param points - the polygon vertices in region-local coordinates (≥ 3).
 * @returns the updated part with the polygon cutout feature recorded, or an error.
 * @example
 * const cut = await addPolygonCutout(part, 'base', [[0, 0], [10, 0], [10, 10]])
 */
export async function addPolygonCutout(
  part: SheetMetalPart,
  region: string,
  points: [number, number][]
): Promise<Result<SheetMetalPart>> {
  return addCutout(part, { kind: 'polygon', region, points });
}

/**
 * `'base'` is an alias for the base region; everything else passes through.
 * @param region - the region name to resolve.
 * @returns the canonical region ID.
 */
export function resolveRegionId(region: string): string {
  return region === 'base' || region === 'face-0' ? ROOT_FLAT_ID : region;
}

/**
 * Resolve a region's world {@link FlatFrame} and developed {@link Frame2} in one
 * shared feature-tree walk — the lookup tabs/forms need to place geometry on the
 * correct folded face and emit the matching developed-plane loops. Mirrors the
 * frame resolution {@link addCutout} performs inline.
 * @param part - the sheet metal part.
 * @param region - the region name.
 * @returns the region ID, world frame, and developed frame, or an error.
 */
export function regionFrames(
  part: SheetMetalPart,
  region: string
): Result<{ regionId: string; world: FlatFrame; dev: Frame2 }> {
  const regionId = resolveRegionId(region);
  const treeResult = featureTree(part);
  if (!treeResult.ok) return treeResult;
  const tree = treeResult.value;
  const framesResult = worldFrames(part, tree);
  if (!framesResult.ok) return framesResult;
  const world = framesResult.value.get(regionId);
  if (world === undefined) {
    return err(validationError('UNKNOWN_REGION', `region '${region}' not found`));
  }
  const layout = layoutTree(part, tree, part.baseLength, part.width);
  if (!layout.ok) return layout;
  const dev = developedFrame(layout.value, regionId);
  if (!dev.ok) return dev;
  return ok({ regionId, world, dev: dev.value });
}

/**
 * Developed-plane (u, v) extent of a region: base dims, or a flange frame's lengths.
 * @param part - the sheet metal part.
 * @param regionId - the canonical region ID.
 * @param world - the region's world frame.
 * @returns the developed-plane extent.
 */
export function regionDevExtent(part: SheetMetalPart, regionId: string, world: FlatFrame): Extent {
  return regionExtent(part, regionId, world);
}

/** Closed local-plane loop (CCW, no closing-point duplicate) for a cutout spec. */
function localLoop(spec: CutoutSpec): Result<Pt2[]> {
  switch (spec.kind) {
    case 'hole': {
      if (!Number.isFinite(spec.diameter) || spec.diameter <= 0) {
        return err(validationError('INVALID_CUTOUT', `hole diameter must be positive, got ${spec.diameter}`));
      }
      return ok(circlePts([spec.x, spec.y], spec.diameter / 2));
    }
    case 'slot': {
      if (!Number.isFinite(spec.length) || spec.length <= 0 || !Number.isFinite(spec.width) || spec.width <= 0) {
        return err(validationError('INVALID_CUTOUT', `slot length/width must be positive`));
      }
      if (spec.round && spec.width > spec.length + EPS) {
        return err(validationError('INVALID_CUTOUT', `obround slot width must not exceed its length`));
      }
      const slotAngle = tryResolveAnglePair(spec, 'angle', { defaultDeg: 0, label: 'slot' });
      if (!slotAngle.ok) return slotAngle;
      return ok(slotPts(spec.x, spec.y, spec.length, spec.width, slotAngle.value!, spec.round ?? false));
    }
    case 'polygon': {
      if (spec.points.length < 3) {
        return err(validationError('INVALID_CUTOUT', `polygon cutout needs ≥ 3 points, got ${spec.points.length}`));
      }
      return ok(spec.points.map((p) => [p[0], p[1]] as Pt2));
    }
    default:
      return spec satisfies never;
  }
}

function circlePts(center: Pt2, r: number): Pt2[] {
  const pts: Pt2[] = [];
  for (let i = 0; i < CIRCLE_SEGMENTS; i += 1) {
    const a = (2 * Math.PI * i) / CIRCLE_SEGMENTS;
    pts.push([center[0] + r * Math.cos(a), center[1] + r * Math.sin(a)]);
  }
  return pts;
}

/**
 * Slot loop centred at `(cx, cy)`: a `length × width` rectangle (square ends), or an
 * obround (semicircular ends, radius `width/2`) when `round`. Built axis-aligned
 * (length along local +x) then rotated by `angleRad` about the centre.
 */
function slotPts(cx: number, cy: number, length: number, width: number, angleRad: number, round: boolean): Pt2[] {
  const hw = width / 2;
  const pts: Pt2[] = [];
  if (!round) {
    const hl = length / 2;
    pts.push([-hl, -hw], [hl, -hw], [hl, hw], [-hl, hw]);
  } else {
    const straight = length / 2 - hw;
    const half = Math.max(CIRCLE_SEGMENTS / 2, 2);
    // Right semicircle (from bottom to top), then left semicircle.
    for (let i = 0; i <= half; i += 1) {
      const a = -Math.PI / 2 + (Math.PI * i) / half;
      pts.push([straight + hw * Math.cos(a), hw * Math.sin(a)]);
    }
    for (let i = 0; i <= half; i += 1) {
      const a = Math.PI / 2 + (Math.PI * i) / half;
      pts.push([-straight + hw * Math.cos(a), hw * Math.sin(a)]);
    }
  }
  const rad = angleRad;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return pts.map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c]);
}

/** Local-frame extent the cutout must fit within. */
export interface Extent {
  uMax: number;
  vMax: number;
  /** Local polygon boundary when the region is not a plain rectangle. */
  outline?: Pt2[] | undefined;
  shape?: RegionShape | undefined;
}

function regionExtent(part: SheetMetalPart, regionId: string, worldFrame: FlatFrame): Extent {
  if (regionId === ROOT_FLAT_ID) return { uMax: part.baseLength, vMax: part.width };
  // A flange frame's uLen = span (along the bend axis), vLen = maximum flat depth.
  return {
    uMax: worldFrame.uLen,
    vMax: worldFrame.vLen,
    ...(worldFrame.shape !== undefined ? { outline: worldFrame.shape.outline, shape: worldFrame.shape } : {}),
  };
}

interface Bounds2 {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

/**
 * Local-frame bounding box of the outline that the 3D tool cuts. A hole and the
 * ends of an obround slot are true circles, which reach past the vertices of
 * their developed polyline, so their boxes come from the circle centres.
 */
function outlineBounds(spec: CutoutSpec, local: Pt2[]): Result<Bounds2> {
  if (spec.kind === 'hole') {
    const r = spec.diameter / 2;
    return ok({ xMin: spec.x - r, xMax: spec.x + r, yMin: spec.y - r, yMax: spec.y + r });
  }
  if (spec.kind === 'slot' && spec.round === true) {
    const hw = spec.width / 2;
    const straight = Math.max(spec.length / 2 - hw, 0);
    const slotAngle = tryResolveAnglePair(spec, 'angle', { defaultDeg: 0, label: 'slot' });
    if (!slotAngle.ok) return slotAngle;
    const rad = slotAngle.value ?? 0;
    const dx = Math.abs(straight * Math.cos(rad)) + hw;
    const dy = Math.abs(straight * Math.sin(rad)) + hw;
    return ok({ xMin: spec.x - dx, xMax: spec.x + dx, yMin: spec.y - dy, yMax: spec.y + dy });
  }
  const xs = local.map((p) => p[0]);
  const ys = local.map((p) => p[1]);
  return ok({ xMin: Math.min(...xs), xMax: Math.max(...xs), yMin: Math.min(...ys), yMax: Math.max(...ys) });
}

/** Boundary points of the cutout's true profile, for region containment. */
function containmentPoints(spec: CutoutSpec, local: Pt2[]): Pt2[] {
  if (spec.kind === 'hole') return circlePts([spec.x, spec.y], spec.diameter / 2);
  if (spec.kind === 'slot' && spec.round === true) {
    const hw = spec.width / 2;
    const straight = Math.max(spec.length / 2 - hw, 0);
    const slotAngle = tryResolveAnglePair(spec, 'angle', { defaultDeg: 0, label: 'slot' });
    const rad = slotAngle.ok ? (slotAngle.value ?? 0) : 0;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const pts: Pt2[] = [];
    const samples = CIRCLE_SEGMENTS * 2;
    for (let i = 0; i <= samples; i += 1) {
      const ang = -Math.PI / 2 + (Math.PI * i) / samples;
      const cx = straight + hw * Math.cos(ang);
      const cy = hw * Math.sin(ang);
      pts.push([spec.x + cx * c - cy * s, spec.y + cx * s + cy * c]);
    }
    for (let i = 0; i <= samples; i += 1) {
      const ang = Math.PI / 2 + (Math.PI * i) / samples;
      const cx = -straight + hw * Math.cos(ang);
      const cy = hw * Math.sin(ang);
      pts.push([spec.x + cx * c - cy * s, spec.y + cx * s + cy * c]);
    }
    return pts;
  }
  return local;
}

function pointInRectBounds(p: Pt2, ext: Extent): boolean {
  return p[0] >= -EPS && p[0] <= ext.uMax + EPS && p[1] >= -EPS && p[1] <= ext.vMax + EPS;
}

/**
 * Out-of-bounds message, or undefined if every point of the cutout profile lies
 * inside the region polygon (boundary included). Rectangular regions fast-path the
 * bounding test; tapered/general regions use the local polygon.
 */
function checkInRegion(points: Pt2[], b: Bounds2, ext: Extent): string | undefined {
  if (ext.outline === undefined) {
    if (
      b.xMin < -EPS ||
      b.xMax > ext.uMax + EPS ||
      b.yMin < -EPS ||
      b.yMax > ext.vMax + EPS
    ) {
      return `cutout extent [${b.xMin.toFixed(3)}, ${b.xMax.toFixed(3)}]×[${b.yMin.toFixed(3)}, ${b.yMax.toFixed(3)}] lies outside region extent [0,${ext.uMax}]×[0,${ext.vMax}]`;
    }
    return undefined;
  }
  for (const p of points) {
    if (!pointInRectBounds(p, ext) || !pointInPolygonInclusive(ext.outline, p)) {
      return `cutout point (${p[0].toFixed(3)}, ${p[1].toFixed(3)}) lies outside region boundary`;
    }
  }
  return undefined;
}

/**
 * Build the 3D cut tool on the region's bottom surface, a hair below it
 * (`origin + x·u + y·v − HAIR·n`), through the sheet by `thickness + 2·HAIR` along
 * +n. Using the world frame's `u`/`v`/`n` is what lands the cut on the correct
 * folded face. A hole is a true cylinder and an obround slot has true arcs, so a
 * round cutout adds one or two curved faces to the solid, not one planar face for
 * each segment of its developed loop.
 */
async function buildTool(
  spec: CutoutSpec,
  local: Pt2[],
  f: FlatFrame,
  thickness: number
): Promise<Result<Solid>> {
  const base = vecAdd(f.origin, vecScale(f.n, -HAIR));
  const toWorld = ([x, y]: Pt2): Vec3 => vecAdd(vecAdd(base, vecScale(f.u, x)), vecScale(f.v, y));
  const depth = thickness + 2 * HAIR;

  if (spec.kind === 'hole') {
    try {
      const cyl = await cylinder(spec.diameter / 2, depth, { at: toWorld([spec.x, spec.y]), axis: f.n });
      return ok(cyl as Solid);
    } catch (e) {
      return err(kernelError('CUTOUT_TOOL_FAILED', `cylinder tool: ${e instanceof Error ? e.message : String(e)}`));
    }
  }

  try {
    const edges: Edge[] =
      spec.kind === 'slot' && spec.round === true
        ? await obroundEdges(spec, toWorld)
        : polylineEdges(local, toWorld);
    const wire = wireLoop(edges);
    if (!wire.ok) return wire;
    if (!isPlanarWire(wire.value)) {
      return err(validationError('CUTOUT_TOOL_FAILED', 'cutout profile wire is not planar'));
    }
    const profile = face(wire.value);
    if (!profile.ok) return profile;
    return ok((await extrude(profile.value, [f.n[0] * depth, f.n[1] * depth, f.n[2] * depth])) as Solid);
  } catch (e) {
    return err(kernelError('CUTOUT_TOOL_FAILED', `extrude tool: ${e instanceof Error ? e.message : String(e)}`));
  }
}

function polylineEdges(local: Pt2[], toWorld: (p: Pt2) => Vec3): Edge[] {
  const pts = local.map(toWorld);
  return pts.map((a, i) => line(a, pts[(i + 1) % pts.length] ?? a));
}

/**
 * Edges of an obround slot: two straight sides joined by two semicircles of radius
 * `width/2`. A slot as wide as it is long has no straight side, so it is two
 * semicircles (a circle).
 */
async function obroundEdges(
  spec: Extract<CutoutSpec, { kind: 'slot' }>,
  toWorld: (p: Pt2) => Vec3
): Promise<Edge[]> {
  const hw = spec.width / 2;
  const straight = Math.max(spec.length / 2 - hw, 0);
  const slotAngle = tryResolveAnglePair(spec, 'angle', { defaultDeg: 0, label: 'slot' });
  const rad = slotAngle.ok ? (slotAngle.value ?? 0) : 0;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const at = (x: number, y: number): Vec3 => toWorld([spec.x + x * c - y * s, spec.y + x * s + y * c]);

  const rightBottom = at(straight, -hw);
  const rightTop = at(straight, hw);
  const leftTop = at(-straight, hw);
  const leftBottom = at(-straight, -hw);
  // Tangent at the bottom-right start of each arc points along the slot's rotated +x.
  const worldX = vecSub(toWorld([c, s]), toWorld([0, 0]));
  const tang = (sign: number): [number, number, number] => {
    const t = vecScale(worldX, sign);
    return [t[0], t[1], t[2]];
  };
  const vec = (p: Vec3): [number, number, number] => [p[0], p[1], p[2]];
  const edges: Edge[] = [(await tangentArc(vec(rightBottom), tang(1), vec(rightTop))) as Edge];
  if (straight > EPS) edges.push(line(rightTop, leftTop));
  edges.push((await tangentArc(vec(leftTop), tang(-1), vec(leftBottom))) as Edge);
  if (straight > EPS) edges.push(line(leftBottom, rightBottom));
  return edges;
}

/** Developed-plane {@link Frame2} of a region (base or flange) in the unfold layout. */
function developedFrame(layout: TreeLayout, regionId: string): Result<Frame2> {
  const placed = layout.flats.find((p) => p.id === regionId);
  if (placed === undefined) {
    return err(validationError('UNKNOWN_REGION', `developedFrame: region '${regionId}' missing from layout`));
  }
  return ok(placed.frame);
}

/**
 * Map a region-local `(x, y)` into developed-plane coordinates via its {@link Frame2}.
 * @param p - the region-local point.
 * @param f - the developed frame.
 * @returns the developed-plane point.
 */
export function mapToFrame2(p: Pt2, f: Frame2): Pt2 {
  return [
    f.origin[0] + f.u[0] * p[0] + f.v[0] * p[1],
    f.origin[1] + f.u[1] * p[0] + f.v[1] * p[1],
  ];
}

/** Shoelace area (always positive) of a closed loop. */
function polygonArea(loop: Pt2[]): number {
  let sum = 0;
  for (let i = 0; i < loop.length; i += 1) {
    const a = loop[i];
    const b = loop[(i + 1) % loop.length];
    if (a === undefined || b === undefined) continue;
    sum += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(sum) / 2;
}
