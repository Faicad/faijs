/**
 * author/hem — author a hem with a TRUE revolved cross-section
 * ({@link hem}).
 *
 * A hem folds a strip of the parent flat back over itself. The cross-section
 * (in the plane spanned by the parent outward normal `u` and sheet normal `n`)
 * is one continuous curl of total angle `β` at inner radius `r`, followed — for
 * `open` / `teardrop` — by a straight return leg `L` tangent to the curl:
 *
 * | type       | β              | return leg L | default r        |
 * |------------|----------------|--------------|------------------|
 * | `closed`   | 180°           | 0            | `thickness / 2`  |
 * | `open`     | 180°           | `length ?? 0`| `gap / 2`        |
 * | `teardrop` | 180° + γ (γ=30° default) | `length ?? 0` | `thickness` |
 * | `rolled`   | 270°           | 0            | `thickness`      |
 *
 * The closed section polygon (outer boundary + inner boundary) is extruded
 * across the hem span along the parent edge and fused to the parent solid
 * (`healShape`). There is no artificial clearance gap and no sub-arc splitting:
 * the curl is one exact cylindrical face, recorded as the single sub-bend
 * `hem::<id>::0` with its full-curl bend allowance.
 *
 * The development is exact: `developedLength = BA(β) + L`, where `BA(β)` is the
 * table-aware {@link developedLength} at the resolved inner radius. `segments`
 * holds the single arc (dev = BA) followed by the return leg (dev = L) so the
 * legacy feature-tree unfold lays the strip out straight.
 */

import type {
  BendFeature,
  BendRule,
  Edge,
  HemFeature,
  HemSpec,
  SheetMetalPart,
  Solid,
  Wire,
} from '../types.js';
import {
  type Result,
  type Vec3,
  ok,
  err,
  validationError,
  kernelError,
  fuse,
  getSolids,
  isValid,
  vecAdd,
  vecScale,
} from '@faicad/faijs/api';
import { normalizeSolid } from '../internal.js';
import { anglePair, degToRad } from '../angles.js';
import { developedLength } from '../allowanceFns.js';
import { worldFrames } from '../authorFns.js';
import { ROOT_FLAT_ID } from '../featureTreeFns.js';
import { regionEdge, initialSegmentFrame } from '../contourFlangeFns.js';
import { getSheetMetalKernel } from '../kernel/occt.js';
import { wrapEdge, wrapSolid } from '../kernel/topology.js';
import { extrudeFace, healShape, makeFaceFromWire, makeWireFromEdges } from '../kernel/build.js';

/** Resolved hem cross-section: curl angle β (deg), inner radius r, return leg L. */
export interface HemPlan {
  /** Total curl angle in degrees (180 closed/open, 180+γ teardrop, 270 rolled). */
  curlDeg: number;
  /** Inner bend radius of the curl. */
  radius: number;
  /** Straight return leg past the curl (0 for closed/rolled). */
  returnLength: number;
}

/**
 * Resolve a {@link HemSpec} into its curl angle, radius and return length.
 * @param spec - the hem specification.
 * @param thickness - the sheet thickness (mm).
 * @returns the resolved plan, or a validation error.
 */
export function planHem(spec: HemSpec, thickness: number): Result<HemPlan> {
  if (!Number.isFinite(thickness) || thickness <= 0) {
    return err(validationError('INVALID_THICKNESS', `hem thickness must be positive, got ${thickness}`));
  }
  if (spec.radius !== undefined && (!Number.isFinite(spec.radius) || spec.radius <= 0)) {
    return err(
      validationError('INVALID_BEND_RADIUS', `hem radius must be positive, got ${spec.radius}`)
    );
  }

  switch (spec.type) {
    case 'closed': {
      if (spec.length !== undefined) {
        if (!Number.isFinite(spec.length) || spec.length > 0) {
          return err(
            validationError(
              'INVALID_HEM_LENGTH',
              `closed hem folds flat with no return leg; omit length (or pass 0), got length ${spec.length}`
            )
          );
        }
      }
      return ok({ curlDeg: 180, radius: spec.radius ?? thickness / 2, returnLength: 0 });
    }
    case 'open': {
      const returnLength = spec.length ?? 0;
      if (!Number.isFinite(returnLength) || returnLength < 0) {
        return err(
          validationError('INVALID_HEM_LENGTH', `open hem length must be non-negative, got ${spec.length}`)
        );
      }
      const gap = spec.gap ?? thickness;
      if (!Number.isFinite(gap) || gap <= 0) {
        return err(validationError('INVALID_HEM_GAP', `open hem gap must be positive, got ${gap}`));
      }
      // A 180° fold at inner radius r lands the return 2r away: r = gap / 2.
      return ok({ curlDeg: 180, radius: gap / 2, returnLength });
    }
    case 'teardrop': {
      const returnLength = spec.length ?? 0;
      if (!Number.isFinite(returnLength) || returnLength < 0) {
        return err(
          validationError('INVALID_HEM_LENGTH', `teardrop hem length must be non-negative, got ${spec.length}`)
        );
      }
      const radius = spec.radius ?? thickness;
      let gammaDeg = 30;
      if (spec.gap !== undefined) {
        if (!Number.isFinite(spec.gap) || spec.gap <= 0) {
          return err(validationError('INVALID_HEM_GAP', `teardrop hem gap must be positive, got ${spec.gap}`));
        }
        // The opening between the return underside and the parent top is
        // gap = r·(1 + cos γ); solve for γ ∈ (0, 90°).
        const cosG = spec.gap / radius - 1;
        if (!(cosG > 0 && cosG <= 1)) {
          return err(
            validationError(
              'INVALID_HEM_GAP',
              `teardrop hem gap ${spec.gap} is not reachable for radius ${radius} (expected 0 < gap ≤ 2r = ${2 * radius})`
            )
          );
        }
        gammaDeg = (Math.acos(cosG) * 180) / Math.PI;
      }
      return ok({ curlDeg: 180 + gammaDeg, radius, returnLength });
    }
    case 'rolled':
      return ok({ curlDeg: 270, radius: spec.radius ?? thickness, returnLength: 0 });
    default:
      return spec.type satisfies never;
  }
}

/**
 * Author a hem: fold a region edge back with a true revolved section (see the
 * module documentation). The curl is one exact cylindrical face; the section is
 * extruded across the span and fused to the parent solid.
 *
 * @param part - the sheet metal part to attach a hem to.
 * @param spec - the hem specification.
 * @returns the updated part with the hem feature recorded, or an error.
 * @example
 * const hemmed = await hem(part, { region: 'base', side: 'xmax', type: 'closed' })
 */
export async function hem(part: SheetMetalPart, spec: HemSpec): Promise<Result<SheetMetalPart>> {
  if (part.solid === undefined) {
    return err(validationError('NO_SOLID', `part has no solid to attach hem '${hemId(spec)}'`));
  }
  const id = hemId(spec);
  if (id.includes('::')) {
    return err(validationError('INVALID_HEM_ID', `hem id must not contain '::', got '${id}'`));
  }
  for (const existing of part.hems ?? []) {
    if (existing.id === id) {
      return err(validationError('DUPLICATE_HEM', `duplicate hem id '${id}'`));
    }
  }

  const thickness = part.thickness;

  const framesResult = worldFrames(part);
  if (!framesResult.ok) return framesResult;
  const regionId = resolveRegion(spec.region);
  const regionFrame = framesResult.value.get(regionId);
  if (regionFrame === undefined) {
    return err(validationError('UNKNOWN_REGION', `hem '${id}' references unknown region '${spec.region}'`));
  }
  if (regionFrame.shape !== undefined && regionFrame.shape.sides[spec.side] === undefined) {
    return err(
      validationError(
        'INVALID_REGION_EDGE',
        `hem '${id}': side '${spec.side}' was cut away or split into multiple segments on region '${spec.region}'`
      )
    );
  }

  // Resolve parameters after the region check so an inapplicable region reports
  // INVALID_REGION_EDGE regardless of the hem parameters.
  const planResult = planHem(spec, thickness);
  if (!planResult.ok) return planResult;
  const plan = planResult.value;

  const edge = regionEdge(regionFrame, spec.side);
  const offset = spec.offset ?? 0;
  const span = spec.width ?? edge.length;
  if (!Number.isFinite(offset) || offset < -1e-9) {
    return err(validationError('INVALID_OFFSET', `hem '${id}' offset must be non-negative`));
  }
  if (!Number.isFinite(span) || span <= 0) {
    return err(validationError('INVALID_HEM_WIDTH', `hem '${id}' width must be positive`));
  }
  if (offset + span > edge.length + 1e-6) {
    return err(
      validationError('HEM_OUT_OF_BOUNDS', `hem '${id}' [${offset}, ${offset + span}] exceeds region edge length ${edge.length}`)
    );
  }

  // The curl radius is the hem's geometric radius; the user's `rule` only
  // overrides the allowance model (kFactor / bend table), not the resolved radius.
  const allowanceRule: BendRule = {
    ...(spec.rule ?? { innerRadius: plan.radius, kFactor: 0.44 }),
    innerRadius: plan.radius,
  };
  const devResult = developedLength(plan.curlDeg, thickness, allowanceRule);
  if (!devResult.ok) return devResult;
  const bendAllowance = devResult.value;

  const frame = initialSegmentFrame(edge, regionFrame.n, offset);
  const hemSolid = buildHemSolid(frame.origin, edge.out, regionFrame.n, edge.dir, span, thickness, plan);
  if (!hemSolid.ok) return hemSolid;

  let solid: Solid;
  try {
    const fused = (await fuse(part.solid, hemSolid.value)) as Solid;
    solid = normalizeSolid(healShape(fused));
  } catch (e) {
    return err(kernelError('FUSE_FAILED', `hem '${id}' fuse: ${e instanceof Error ? e.message : String(e)}`));
  }
  if (!isValid(solid) || getSolids(solid).length > 1) {
    return err(
      validationError('HEM_INVALID_SOLID', `hem '${id}' did not produce a single valid body`)
    );
  }

  const bendId = `hem::${id}::0`;
  const axisOrigin: Vec3 = vecAdd(frame.origin, vecScale(frame.n, thickness + plan.radius));
  const bend: BendFeature = {
    id: bendId,
    axisOrigin: [axisOrigin[0], axisOrigin[1], axisOrigin[2]],
    axisDir: [edge.dir[0], edge.dir[1], edge.dir[2]],
    ...anglePair(degToRad(plan.curlDeg)),
    direction: 'up',
    rule: allowanceRule,
  };

  const segments: HemFeature['segments'] = [
    {
      kind: 'arc',
      dev: bendAllowance,
      ...anglePair(degToRad(plan.curlDeg)),
      direction: 'up',
      bendId,
    },
  ];
  if (plan.returnLength > 0) {
    segments.push({ kind: 'line', dev: plan.returnLength });
  }
  const devTotal = bendAllowance + plan.returnLength;

  const feature: HemFeature = {
    id,
    type: spec.type,
    region: regionId,
    side: spec.side,
    offset,
    span,
    returnLength: plan.returnLength,
    developedLength: devTotal,
    subBends: [bendId],
    segments,
  };

  return ok({
    ...part,
    solid,
    bends: [...part.bends, bend],
    hems: [...(part.hems ?? []), feature],
  });
}

/** The hem's id: an explicit `spec.id`, else a deterministic region/side/type key. */
function hemId(spec: HemSpec): string {
  if (spec.id !== undefined) return spec.id;
  const region = spec.region.replace(/::/g, '-');
  return `hem-${region}-${spec.side}-${spec.type}`;
}

function resolveRegion(region: string): string {
  return region === 'base' || region === 'face-0' ? ROOT_FLAT_ID : region;
}

/**
 * Build the hem solid: the closed cross-section polygon (outer boundary + inner
 * boundary) in the plane spanned by `out` (u) and `n` (z), extruded `span` along
 * the edge direction `dir`.
 */
function buildHemSolid(
  origin: Vec3,
  out: Vec3,
  n: Vec3,
  dir: Vec3,
  span: number,
  thickness: number,
  plan: HemPlan
): Result<Solid> {
  const { occt } = getSheetMetalKernel();
  const beta = degToRad(plan.curlDeg);
  const r = plan.radius;
  const ro = r + thickness;
  const L = plan.returnLength;
  const cz = thickness + r;

  const toWorld = (p: [number, number]): Vec3 => vecAdd(vecAdd(origin, vecScale(out, p[0])), vecScale(n, p[1]));
  // Point on the curl of radius rho at sweep angle ang (0 = start at the parent edge).
  const curl = (rho: number, ang: number): [number, number] => [
    rho * Math.sin(ang),
    cz - rho * Math.cos(ang),
  ];
  const toObj = (p: Vec3): { x: number; y: number; z: number } => ({ x: p[0], y: p[1], z: p[2] });
  const arcEdge = (a: [number, number], m: [number, number], b: [number, number]): Edge =>
    wrapEdge(occt.makeArcEdge(toObj(toWorld(a)), toObj(toWorld(m)), toObj(toWorld(b))));
  const lineEdge = (a: [number, number], b: [number, number]): Edge =>
    wrapEdge(occt.makeLineEdge(toObj(toWorld(a)), toObj(toWorld(b))));

  const outerStart = curl(ro, 0);
  const outerMid = curl(ro, beta / 2);
  const outerEnd = curl(ro, beta);
  const innerStart = curl(r, 0);
  const innerMid = curl(r, beta / 2);
  const innerEnd = curl(r, beta);

  const edges: Edge[] = [arcEdge(outerStart, outerMid, outerEnd)];
  if (L > 0) {
    const t: [number, number] = [Math.cos(beta), Math.sin(beta)];
    const outerLegEnd: [number, number] = [outerEnd[0] + L * t[0], outerEnd[1] + L * t[1]];
    const innerLegEnd: [number, number] = [innerEnd[0] + L * t[0], innerEnd[1] + L * t[1]];
    edges.push(lineEdge(outerEnd, outerLegEnd));
    edges.push(lineEdge(outerLegEnd, innerLegEnd));
    edges.push(lineEdge(innerLegEnd, innerEnd));
  } else {
    edges.push(lineEdge(outerEnd, innerEnd));
  }
  edges.push(arcEdge(innerEnd, innerMid, innerStart));
  edges.push(lineEdge(innerStart, outerStart));

  try {
    const wire: Wire = makeWireFromEdges(edges);
    const face = makeFaceFromWire(wire);
    const solid = extrudeFace(face, dir[0] * span, dir[1] * span, dir[2] * span);
    return ok(solid);
  } catch (e) {
    const code = (e as { code?: string }).code ?? 'HEM_BUILD_FAILED';
    return err(kernelError(code, `hem section build: ${e instanceof Error ? e.message : String(e)}`));
  }
}