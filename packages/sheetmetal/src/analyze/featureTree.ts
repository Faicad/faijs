/**
 * analyze/featureTree — reconstruct a parametric sheet-metal part (and its
 * feature tree) from a folded BREP solid ({@link reconstructPart}).
 *
 * Pipeline: tangent face graph → thickness estimate → flat panels (opposed
 * planar pairs) → bend bands (coaxial cylinder pairs) → {@link SheetMetalPart}
 * carrying the solid plus bend hints (axis, angle, radius, direction) derived
 * from the solid itself. The resulting part unfolds through the V2 solid engine
 * with the same developed area as the source part.
 *
 * Non-sheet-metal solids (spheres, thick blocks with thickness / largest extent
 * > 1/50, solids without planar panels or measurable thickness) are rejected
 * with `RECONSTRUCT_FAILED`.
 *
 * Independent implementation for faijs.
 */

import type {
  BendFeature,
  FlangeFeature,
  ReconstructOptions,
  ReconstructResult,
  SheetMetalPart,
  SheetMetalWarning,
  Solid,
} from '../types.js';
import { type Result, ok, err, validationError } from '@faicad/faijs/api';
import { buildFaceGraph } from './faceGraph.js';
import { estimateThickness } from './thickness.js';
import { detectFlatPanels, type FlatPanel } from './flatPanels.js';
import { detectBends } from './bends.js';
import { boundarySamples } from './scan.js';
import { featureTree, ROOT_FLAT_ID } from '../featureTreeFns.js';
import { getBounds } from '../geometryOps.js';

const MAX_THICKNESS_RATIO = 1 / 50;

/**
 * Reconstruct a sheet-metal part and its feature tree from a folded solid.
 *
 * @param solid - the folded sheet-metal solid.
 * @param opts - optional root face index and K-factor for the reconstructed rules.
 * @returns `ok({ part, featureTree, diagnostics })` or `err(RECONSTRUCT_FAILED)`.
 * @example
 * const res = await reconstructPart(solid, { kFactor: 0.44 })
 */
export async function reconstructPart(
  solid: Solid,
  opts?: ReconstructOptions
): Promise<Result<ReconstructResult>> {
  const kFactor = opts?.kFactor ?? 0.44;
  let graph;
  try {
    graph = buildFaceGraph(solid);
  } catch (e) {
    return err(
      validationError('RECONSTRUCT_FAILED', `face graph failed: ${e instanceof Error ? e.message : String(e)}`)
    );
  }
  if (graph.nodes.length === 0) {
    return err(validationError('RECONSTRUCT_FAILED', 'solid has no faces to analyse'));
  }

  const th = estimateThickness(solid, graph);
  if (!th.ok) {
    return err(
      validationError(
        'RECONSTRUCT_FAILED',
        `no sheet thickness could be detected (face types: ${[...new Set(graph.nodes.map((n) => n.surface.kind))].join(', ')}); not a sheet-metal solid`
      )
    );
  }
  const thickness = th.value.value;
  if (!Number.isFinite(thickness) || thickness <= 0) {
    return err(validationError('RECONSTRUCT_FAILED', `invalid thickness ${thickness}`));
  }

  const panels = detectFlatPanels(solid, graph, thickness);
  if (panels.length === 0) {
    return err(
      validationError(
        'RECONSTRUCT_FAILED',
        'no flat sheet panels (opposed planar face pairs at the sheet thickness) were found; not a sheet-metal solid'
      )
    );
  }

  const bounds = getBounds(solid);
  const maxExtent = Math.max(bounds.xMax - bounds.xMin, bounds.yMax - bounds.yMin, bounds.zMax - bounds.zMin);
  if (maxExtent > 0 && thickness / maxExtent > MAX_THICKNESS_RATIO) {
    return err(
      validationError(
        'RECONSTRUCT_FAILED',
        `thickness-to-size ratio ${(thickness / maxExtent).toFixed(4)} exceeds 1/50 (thickness ${thickness} mm, largest extent ${maxExtent.toFixed(3)} mm); not a sheet-metal part`
      )
    );
  }

  const detected = detectBends(solid, graph, thickness, panels);
  const diagnostics: SheetMetalWarning[] = [...detected.diagnostics];
  const allFeatures = [...detected.diagnostics].every((w) => w.code !== 'UNSUPPORTED_FACE');

  // Root panel: the panel whose representative face matches `opts.rootFace`, else
  // the largest flat panel.
  const rootPanel =
    (opts?.rootFace === undefined
      ? undefined
      : panels.find((p) => p.face === opts.rootFace || p.mate === opts.rootFace)) ??
    [...panels].sort((a, b) => b.area - a.area)[0];
  if (rootPanel === undefined) {
    return err(validationError('RECONSTRUCT_FAILED', 'no root flat panel could be selected'));
  }
  const { length: baseLength, width } = panelExtents(rootPanel);

  const fi = rootFaceIndex(rootPanel, graph);
  const bends: BendFeature[] = [];
  const flanges: FlangeFeature[] = [];
  detected.bands.forEach((band, i) => {
    if (!Number.isFinite(band.angleDeg) || band.angleDeg <= 0 || band.angleDeg >= 360) return;
    if (!Number.isFinite(band.radius) || band.radius <= 0) return;
    const id = `bend-${i}`;
    const rule = { innerRadius: band.radius, kFactor };
    bends.push({
      id,
      axisOrigin: [band.axisOrigin[0], band.axisOrigin[1], band.axisOrigin[2]],
      axisDir: [band.axisDir[0], band.axisDir[1], band.axisDir[2]],
      angleDeg: band.angleDeg,
      angleRad: band.angleRad,
      direction: band.direction,
      rule,
    });
    flanges.push({
      id,
      baseEdge: { kind: 'index', faceIndex: fi, edgeIndex: 0, parentId: ROOT_FLAT_ID },
      length: Math.max(thickness, (band.angleRad * band.radius) / Math.max(1, band.angleRad)),
      lengthEnd: Math.max(thickness, band.radius),
      span: band.span,
      offset: 0,
      angleDeg: band.angleDeg,
      angleRad: band.angleRad,
      direction: band.direction,
      rule,
    });
  });

  const part: SheetMetalPart = {
    thickness,
    baseLength,
    width,
    baseSpec: { length: baseLength, width },
    flanges,
    bends,
    solid,
  };

  const tree = featureTree(part);
  if (!tree.ok) {
    return err(
      validationError(
        'RECONSTRUCT_FAILED',
        `feature tree could not be built: ${tree.error.message}${allFeatures ? '' : ' (unsupported faces present)'}`
      )
    );
  }
  if (detected.bands.length === 0) {
    diagnostics.push({
      code: 'DETECTION_INCOMPLETE',
      message: 'no bend bands were detected; the solid reconstructs as a single flat panel',
    });
  }
  return ok({ part, featureTree: tree.value, diagnostics });
}

/** In-plane extents (length along X-ish, width along the perpendicular) of a panel. */
function panelExtents(panel: FlatPanel): { length: number; width: number } {
  const n = panel.normal;
  const ref: [number, number, number] = Math.abs(n[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
  let e1: [number, number, number] = [
    ref[0] - n[0] * (ref[0] * n[0] + ref[1] * n[1] + ref[2] * n[2]),
    ref[1] - n[1] * (ref[0] * n[0] + ref[1] * n[1] + ref[2] * n[2]),
    ref[2] - n[2] * (ref[0] * n[0] + ref[1] * n[1] + ref[2] * n[2]),
  ];
  const l1 = Math.hypot(e1[0], e1[1], e1[2]);
  if (l1 < 1e-9) e1 = [1, 0, 0];
  else e1 = [e1[0] / l1, e1[1] / l1, e1[2] / l1];
  const e2: [number, number, number] = [
    n[1] * e1[2] - n[2] * e1[1],
    n[2] * e1[0] - n[0] * e1[2],
    n[0] * e1[1] - n[1] * e1[0],
  ];
  let minA = Infinity;
  let maxA = -Infinity;
  let minB = Infinity;
  let maxB = -Infinity;
  for (const p of boundarySamples(panel.rep, 4)) {
    const a = p[0] * e1[0] + p[1] * e1[1] + p[2] * e1[2];
    const b = p[0] * e2[0] + p[1] * e2[1] + p[2] * e2[2];
    if (a < minA) minA = a;
    if (a > maxA) maxA = a;
    if (b < minB) minB = b;
    if (b > maxB) maxB = b;
  }
  return { length: Math.max(1e-6, maxA - minA), width: Math.max(1e-6, maxB - minB) };
}

function rootFaceIndex(panel: FlatPanel, graph: { nodes: { index: number; face: unknown }[] }): number {
  void graph;
  return panel.repIndex;
}