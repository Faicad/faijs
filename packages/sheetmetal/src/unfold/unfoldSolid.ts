/**
 * unfold/unfoldSolid — the V2 analytic unfold engine (face graph based).
 *
 * Pipeline (synchronous): validate -> tangent face graph -> root face ->
 * thickness -> flat panels -> bend bands -> spanning tree over panels/bends ->
 * per-panel 2D placements -> boundary + bend strip segments -> loop chaining /
 * cleanup -> outer outline + holes + bend lines + report.
 *
 * Both `unfoldForeignSolid` (solid only) and the author-side `unfold(part)`
 * (when the part carries a solid and no legacy-only feature) run through this
 * engine; authored metadata (bend ids, bend rules, seams) is supplied as hints.
 *
 * Independent implementation for faijs; algorithmic background follows general
 * sheet-metal unfolding practice (analytic face graph, spanning-tree flattening,
 * bend allowance) and the OCCT analytic geometry API. No code, comments or
 * structure is copied from FreeCAD_SheetMetal (LGPL-2.1).
 */

import { type Result, ok, err, validationError, line, isValid } from '@faicad/faijs/api';
import type {
  BendLine2D,
  BendReport,
  BendRule,
  Edge,
  Face,
  FlatPattern,
  Loop2D,
  Point2D,
  Segment2D,
  SheetMetalPart,
  SheetMetalWarning,
  Solid,
  UnfoldDiagnostics,
  UnfoldOptions,
  UnfoldResult,
  UnfoldResultV2,
  Wire,
} from '../types.js';
import type { Vec3T } from '../kernel/surface.js';
import { describeSurface } from '../kernel/surface.js';
import { edgeCurve } from '../kernel/edge2d.js';
import { edgesOf, facesOf, sharedEdgeList } from '../kernel/topology.js';
import { getSheetMetalKernel, rawHandle } from '../kernel/occt.js';
import { MERGE_TOL, THICKNESS_TOL } from '../kernel/tangent.js';
import { buildFaceGraph, rootComponent, selectRootFace } from '../analyze/faceGraph.js';
import { estimateThickness } from '../analyze/thickness.js';
import { detectBends, type BendBand } from '../analyze/bends.js';
import { detectFlatPanels, type FlatPanel } from '../analyze/flatPanels.js';
import { detectConicalShell, detectCylindricalShell } from '../analyze/shells.js';
import { boundarySamples, faceCentroid, pointLiesOnFace } from '../analyze/scan.js';
import {
  asVec3T,
  kRule,
  resolveBendAllowance,
  rotateVectorAboutAxis,
  vadd,
  vcross,
  vdot,
  vlen,
  vscale,
  vsub,
  vunit,
  validateKFactor,
} from './transforms.js';
import { edgeToSegments, mapPoint2D, mapVector2D, type Placement } from './develop.js';
import { arcSweep, chainSegments, loopBounds, loopSignedArea, segEnd, segStart, type ChainResult } from './sketch.js';
import { buildOutlineWires, classifyLoops } from './outline.js';

/** Author-side bend metadata used to label detected bend bands. */
export interface BendHint {
  id: string;
  angleDeg: number;
  angleRad?: number | undefined;
  direction?: 'up' | 'down' | undefined;
  rule?: BendRule | undefined;
  axisOrigin?: Vec3T | undefined;
  axisDir?: Vec3T | undefined;
  seam?: boolean | undefined;
}

/** Internal options (not part of the public `UnfoldOptions` surface). */
export interface UnfoldSolidInternalOptions {
  /** Root panel orientation override (author parts: xDir = +X, normal = +Z). */
  rootFrame?: { xDir?: Vec3T | undefined; normal?: Vec3T | undefined } | undefined;
  /** Author-provided thickness (validated against the measured value). */
  thickness?: number | undefined;
  /** Bend metadata hints (ids, rules, seam flags, directions). */
  bendHints?: BendHint[] | undefined;
}

interface BandSide {
  panel: number;
  face: Face;
  edges: Edge[];
}

interface BandConnection {
  band: BendBand;
  bandIndex: number;
  sides: [BandSide, BandSide];
  hint?: BendHint | undefined;
}

interface TraversedBend {
  conn: BandConnection;
  parentPanel: number;
  childPanel: number;
  id: string;
  angleDeg: number;
  angleRad: number;
  direction: 'up' | 'down';
  radius: number;
  allowance: number;
  flatLength: number;
  d2: Point2D;
  bendA: Point2D;
  bendB: Point2D;
  stripFarA: Point2D;
  stripFarB: Point2D;
  parentPlacement: Placement;
  childPlacement: Placement;
}

function makeErr(code: string, message: string): Error & { code: string } {
  const e = new Error(message) as Error & { code: string };
  e.code = code;
  return e;
}

function errorCode(e: unknown): string {
  if (e instanceof Error && typeof (e as Error & { code?: unknown }).code === 'string') {
    return (e as Error & { code: string }).code;
  }
  return 'UNFOLD_FAILED';
}

function sub2(a: Point2D, b: Point2D): Point2D {
  return [a[0] - b[0], a[1] - b[1]];
}
function add2(a: Point2D, b: Point2D): Point2D {
  return [a[0] + b[0], a[1] + b[1]];
}
function scale2(a: Point2D, s: number): Point2D {
  return [a[0] * s, a[1] * s];
}
function unit2(a: Point2D): Point2D {
  const l = Math.hypot(a[0], a[1]);
  return l < 1e-15 ? [0, 0] : [a[0] / l, a[1] / l];
}

function findSide(panel: FlatPanel, band: BendBand): { face: Face; edges: Edge[] } | null {
  const cylFaces = [band.innerFaceShape, band.outerFaceShape];
  for (const face of [panel.rep, panel.other]) {
    const edges: Edge[] = [];
    for (const cf of cylFaces) {
      for (const e of sharedEdgeList(face, cf)) {
        if (!edges.some((x) => sameEdge(x, e))) edges.push(e);
      }
    }
    if (edges.length > 0) return { face, edges };
  }
  return null;
}

function sameEdge(a: Edge, b: Edge): boolean {
  const { occt } = getSheetMetalKernel();
  try {
    return occt.isSame(rawHandle(a) as never, rawHandle(b) as never);
  } catch {
    return false;
  }
}

function planeOf(face: Face): { origin: Vec3T; normal: Vec3T } {
  const props = describeSurface(face);
  if (props.kind !== 'plane') {
    throw makeErr('UNSUPPORTED_FACE', 'expected a planar face adjacent to a bend');
  }
  return { origin: props.origin, normal: props.normal };
}

function edgeMid3(edge: Edge): Vec3T {
  const info = edgeCurve(edge);
  return [info.mid[0], info.mid[1], info.mid[2]];
}

function matchHintsToBands(
  connections: BandConnection[],
  hints: BendHint[]
): { matched: Map<number, BendHint>; seamBands: Set<number> } {
  const matched = new Map<number, BendHint>();
  const seamBands = new Set<number>();
  const used = new Set<number>();
  for (let ci = 0; ci < connections.length; ci += 1) {
    const conn = connections[ci];
    if (conn === undefined) continue;
    const band = conn.band;
    let best = -1;
    let bestScore = Infinity;
    for (let hi = 0; hi < hints.length; hi += 1) {
      const h = hints[hi];
      if (h === undefined || used.has(hi)) continue;
      if (Math.abs(h.angleDeg - band.angleDeg) > Math.max(0.75, 0.005 * band.angleDeg)) continue;
      if (h.axisOrigin !== undefined && h.axisDir !== undefined) {
        const l = Math.hypot(h.axisDir[0], h.axisDir[1], h.axisDir[2]);
        if (l < 1e-12) continue;
        const hd = [h.axisDir[0] / l, h.axisDir[1] / l, h.axisDir[2] / l] as Vec3T;
        const parallel = Math.abs(vdot(hd, band.axisDir));
        if (parallel < 0.99) continue;
        const w = vsub(asVec3T(h.axisOrigin), band.axisOrigin);
        const along = vdot(w, band.axisDir);
        const lineDist = vlen(vsub(w, vscale(band.axisDir, along)));
        const scale = 1 + vlen(band.axisOrigin);
        if (lineDist > 1e-3 * scale) continue;
        if (h.rule !== undefined && Math.abs(h.rule.innerRadius - band.radius) > 1e-3 * (1 + band.radius)) continue;
        const score = Math.abs(h.angleDeg - band.angleDeg) + lineDist;
        if (score < bestScore) {
          bestScore = score;
          best = hi;
        }
      } else if (h.rule !== undefined) {
        if (Math.abs(h.rule.innerRadius - band.radius) > 1e-3 * (1 + band.radius)) continue;
        const score = Math.abs(h.angleDeg - band.angleDeg) + Math.abs(h.rule.innerRadius - band.radius);
        if (score < bestScore) {
          bestScore = score;
          best = hi;
        }
      } else {
        const score = Math.abs(h.angleDeg - band.angleDeg);
        if (score < bestScore) {
          bestScore = score;
          best = hi;
        }
      }
    }
    if (best >= 0) {
      const hint = hints[best] as BendHint;
      used.add(best);
      conn.hint = hint;
      matched.set(ci, hint);
      if (hint.seam === true || hint.id.startsWith('seam::')) seamBands.add(ci);
    }
  }
  return { matched, seamBands };
}

/** Root panel placement: e1 = requested/projected x direction, e2 = n × e1. */
function computeRootPlacement(
  panel: FlatPanel,
  rootFace: Face,
  internal: UnfoldSolidInternalOptions | undefined
): Placement {
  let n0: Vec3T;
  if (internal?.rootFrame?.normal !== undefined) {
    const rq = vunit(internal.rootFrame.normal);
    const pn = vunit(panel.normal);
    const d = vdot(rq, pn);
    n0 = Math.abs(d) > 1 - 1e-6 ? rq : pn;
  } else {
    n0 = vunit(panel.normal);
  }
  let xHint: Vec3T | undefined = internal?.rootFrame?.xDir;
  if (xHint === undefined) {
    try {
      const { occt } = getSheetMetalKernel();
      const data = occt.surfaceData(rawHandle(rootFace) as never) as Record<string, unknown>;
      const xd = data.xDirection as { x: number; y: number; z: number } | undefined;
      if (xd !== undefined && Number.isFinite(xd.x)) xHint = [xd.x, xd.y, xd.z];
    } catch {
      /* fall through to edge-based basis */
    }
  }
  let e1: Vec3T = [0, 0, 0];
  if (xHint !== undefined) {
    const proj = vsub(xHint, vscale(n0, vdot(xHint, n0)));
    if (vlen(proj) > 1e-9) e1 = vunit(proj);
  }
  if (vlen(e1) < 1e-9) {
    // Fallback: longest straight boundary edge of the root panel's face.
    let bestLen = -1;
    for (const e of edgesOf(rootFace)) {
      const info = edgeCurve(e);
      if (info.kind !== 'line') continue;
      if (info.length > bestLen) {
        bestLen = info.length;
        const d: Vec3T = [info.end[0] - info.start[0], info.end[1] - info.start[1], info.end[2] - info.start[2]];
        const proj = vsub(d, vscale(n0, vdot(d, n0)));
        if (vlen(proj) > 1e-9) e1 = vunit(proj);
      }
    }
  }
  if (vlen(e1) < 1e-9) {
    const fallback: Vec3T = Math.abs(n0[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    e1 = vunit(vsub(fallback, vscale(n0, vdot(fallback, n0))));
  }
  const e2 = vunit(vcross(n0, e1));
  return { e1, e2, o: [0, 0] };
}

function segmentOverlapsLine(p: Point2D, q: Point2D, a: Point2D, b: Point2D, tol: number): boolean {
  const dir = sub2(b, a);
  const len = Math.hypot(dir[0], dir[1]);
  if (len <= tol) return false;
  const ux = dir[0] / len;
  const uy = dir[1] / len;
  const px = -uy;
  const py = ux;
  const d1 = Math.abs((p[0] - a[0]) * px + (p[1] - a[1]) * py);
  const d2 = Math.abs((q[0] - a[0]) * px + (q[1] - a[1]) * py);
  if (d1 > tol || d2 > tol) return false;
  const t0 = (p[0] - a[0]) * ux + (p[1] - a[1]) * uy;
  const t1 = (q[0] - a[0]) * ux + (q[1] - a[1]) * uy;
  const lo = Math.max(0, Math.min(t0, t1));
  const hi = Math.min(len, Math.max(t0, t1));
  return hi - lo > tol;
}

function translateSegment(s: Segment2D, dx: number, dy: number): Segment2D {
  const move = (p: Point2D): Point2D => [p[0] + dx, p[1] + dy];
  if (s.kind === 'line') return { kind: 'line', start: move(s.start), end: move(s.end) };
  if (s.kind === 'arc') {
    return {
      kind: 'arc',
      center: move(s.center),
      radius: s.radius,
      start: move(s.start),
      end: move(s.end),
      mid: move(s.mid),
      ccw: s.ccw,
    };
  }
  const pts = s.points.map(move);
  return { kind: 'bspline', points: pts, start: pts[0] ?? move(s.start), end: pts[pts.length - 1] ?? move(s.end) };
}

/** Rectangle loop `width x height` in the first quadrant (CCW). */
function rectangleLoop(width: number, height: number): Loop2D {
  return [
    { kind: 'line', start: [0, 0], end: [width, 0] },
    { kind: 'line', start: [width, 0], end: [width, height] },
    { kind: 'line', start: [width, height], end: [0, height] },
    { kind: 'line', start: [0, height], end: [0, 0] },
  ];
}

/** Annular sector loop (CCW) of outer radius `rOut`, inner radius `rIn`, sweep `theta`. */
function annularSectorLoop(rIn: number, rOut: number, theta: number): Loop2D {
  const pt = (r: number, a: number): Point2D => [r * Math.cos(a), r * Math.sin(a)];
  const loop: Loop2D = [
    { kind: 'arc', center: [0, 0], radius: rOut, start: pt(rOut, 0), end: pt(rOut, theta), mid: pt(rOut, theta / 2), ccw: true },
  ];
  if (rIn > 1e-9) {
    loop.push({ kind: 'line', start: pt(rOut, theta), end: pt(rIn, theta) });
    loop.push({
      kind: 'arc',
      center: [0, 0],
      radius: rIn,
      start: pt(rIn, theta),
      end: pt(rIn, 0),
      mid: pt(rIn, theta / 2),
      ccw: false,
    });
    loop.push({ kind: 'line', start: pt(rIn, 0), end: pt(rOut, 0) });
  } else {
    loop.push({ kind: 'line', start: pt(rOut, theta), end: [0, 0] });
    loop.push({ kind: 'line', start: [0, 0], end: pt(rOut, 0) });
  }
  return loop;
}

/** Result packaging for single-surface shell developments (rectangle / sector). */
function finishShellUnfold(
  tStart: number,
  faceCount: number,
  loops: Loop2D[],
  developedArea: number,
  thickness: { value: number; method: 'cylinders' | 'planes' } | undefined,
  warnings: SheetMetalWarning[],
  notes: string[],
  tol: number
): Result<UnfoldResultV2> {
  const outer = loops[0];
  const holes = loops.slice(1);
  if (outer === undefined) return err(validationError('DEGENERATE_LAYOUT', 'shell development has no outer loop'));
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const loop of loops) {
    const b = loopBounds(loop);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return err(validationError('DEGENERATE_LAYOUT', 'shell development has no finite extents'));
  }
  const width = maxX - minX;
  const height = maxY - minY;
  if (width <= tol || height <= tol) {
    return err(validationError('DEGENERATE_LAYOUT', `shell development is degenerate (${width}x${height})`));
  }
  const dx = -minX;
  const dy = -minY;
  const outerS = outer.map((s) => translateSegment(s, dx, dy));
  const holesS = holes.map((h) => h.map((s) => translateSegment(s, dx, dy)));
  let wiresResult: Result<{ outline: Wire; holes: Wire[] }>;
  try {
    wiresResult = buildOutlineWires({ outer: outerS, holes: holesS });
  } catch (e) {
    return err(validationError('WIRE_BUILD_FAILED', e instanceof Error ? e.message : String(e)));
  }
  if (!wiresResult.ok) return wiresResult as unknown as Result<UnfoldResultV2>;
  const loopsS: Loop2D[] = [outerS, ...holesS];
  const pattern: FlatPattern = {
    outline: wiresResult.value.outline,
    bendLines: [],
    holes: wiresResult.value.holes,
    formCuts: [],
    formMarkers: [],
    formHinges: [],
    loftedDevelopments: [],
    developedArea,
    loops: loopsS,
    holeLoops: holesS,
    bendLineSegs: [],
  };
  const report: BendReport = { bends: [], totalFlatSize: [width, height] };
  const tEnd = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const diagnostics: UnfoldDiagnostics = {
    faceCount,
    ...(thickness !== undefined ? { thickness } : {}),
    bendCount: 0,
    timings: { totalMs: tEnd - tStart, outlineMs: tEnd - tStart },
    notes,
  };
  return ok({
    pattern,
    report,
    warnings,
    diagnostics,
    loops: loopsS,
    outlineLoop: outerS,
    holeLoops: holesS,
    bendLineSegs: [],
  });
}

/**
 * Internal V2 engine with author metadata hooks.
  * @param solid - Solid to develop.
 * @param opts - Unfold options.
 * @param internal - Internal hints (bend metadata, root frame, origin shift).
 * @returns V2 unfold result.
 */
export function unfoldSolidInternal(
  solid: Solid,
  opts?: UnfoldOptions,
  internal?: UnfoldSolidInternalOptions
): Result<UnfoldResultV2> {
  const tStart = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (!isValid(solid)) {
    return err(validationError('INVALID_SOLID', 'solid is not a valid B-rep'));
  }
  const kFactor = opts?.kFactor ?? 0.5;
  const kCheck = validateKFactor(kFactor);
  if (!kCheck.ok) return kCheck as unknown as Result<UnfoldResultV2>;
  let tol = opts?.tolerance ?? MERGE_TOL;
  if (!Number.isFinite(tol) || tol <= 0) tol = MERGE_TOL;
  if (tol < 1e-8) tol = 1e-8;

  const faces = facesOf(solid);
  if (faces.length === 0) {
    return err(validationError('EMPTY_SOLID', 'solid has no faces'));
  }
  const warnings: SheetMetalWarning[] = [];
  const notes: string[] = [];

  // --- Single-surface shell fast paths (cylindrical / conical curved plates) --
  const cylShell = detectCylindricalShell(faces);
  if (cylShell !== null) {
    if (internal?.thickness !== undefined && Math.abs(internal.thickness - cylShell.thickness) > THICKNESS_TOL) {
      warnings.push({
        code: 'DETECTION_INCOMPLETE',
        message: `caller thickness ${internal.thickness} differs from measured cylindrical-sheet thickness ${cylShell.thickness}; using the measured value`,
      });
    }
    if (cylShell.angleSpan >= 2 * Math.PI - 1e-4) {
      // A closed cylinder has no natural free edge: cut along one generatrix
      // (seam) to develop it into a flat rectangle.
      warnings.push({
        code: 'SEAM_CUT',
        message: 'closed cylindrical shell: cut along one generatrix to develop the flat pattern',
      });
    }
    return finishShellUnfold(
      tStart,
      faces.length,
      [rectangleLoop(cylShell.arcLength, cylShell.axialWidth)],
      cylShell.arcLength * cylShell.axialWidth,
      { value: cylShell.thickness, method: 'cylinders' },
      warnings,
      ['CYLINDRICAL_SHELL'],
      tol
    );
  }
  const coneShell = detectConicalShell(faces);
  if (coneShell !== null) {
    if (internal?.thickness !== undefined && coneShell.thickness > 0 && Math.abs(internal.thickness - coneShell.thickness) > THICKNESS_TOL) {
      warnings.push({
        code: 'DETECTION_INCOMPLETE',
        message: `caller thickness ${internal.thickness} differs from measured conical-sheet thickness ${coneShell.thickness}; using the measured value`,
      });
    }
    return finishShellUnfold(
      tStart,
      faces.length,
      [annularSectorLoop(coneShell.slantMin, coneShell.slantMax, coneShell.sectorAngleRad)],
      coneShell.developedArea,
      coneShell.thickness > 0 ? { value: coneShell.thickness, method: 'planes' } : undefined,
      warnings,
      ['CONICAL_SHELL'],
      tol
    );
  }

  // --- Analysis -----------------------------------------------------------
  const tAnalyze0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const graph = buildFaceGraph(solid);
  let rootFace: number;
  try {
    rootFace = selectRootFace(graph, solid, opts);
  } catch (e) {
    return err(validationError(errorCode(e), e instanceof Error ? e.message : String(e)));
  }

  // Structural non-developable faces (tangent-connected to the root component).
  const component = rootComponent(graph, rootFace);
  const compSet = new Set(component.nodes);
  for (const n of graph.nodes) {
    if (!compSet.has(n.index)) continue;
    const kind = n.surface.kind;
    if (kind !== 'plane' && kind !== 'cylinder' && kind !== 'cone') {
      if (opts?.allowApproximate === true) {
        warnings.push({
          code: 'DEVELOPMENT_APPROXIMATE',
          message: `face ${n.index} (${kind}) is not developable; approximated/skipped as requested`,
        });
      } else {
        return err(
          validationError(
            'NON_DEVELOPABLE',
            `face ${n.index} (${kind}) in the root component is not developable; pass allowApproximate to approximate`
          )
        );
      }
    }
  }

  const thicknessRes = estimateThickness(solid, graph);
  if (!thicknessRes.ok) {
    return err(validationError('DETECTION_INCOMPLETE', 'could not estimate the sheet thickness'));
  }
  const thickness = thicknessRes.value;

  if (internal?.thickness !== undefined && Math.abs(internal.thickness - thickness.value) > THICKNESS_TOL) {
    warnings.push({
      code: 'DETECTION_INCOMPLETE',
      message: `caller thickness ${internal.thickness} differs from measured thickness ${thickness.value}; using the measured value`,
    });
  }

  const panels = detectFlatPanels(solid, graph, thickness.value);
  if (panels.length === 0) {
    return err(validationError('NO_FLATS', 'no planar panel pairs detected; not a recognizable sheet-metal solid'));
  }
  const bandResult = detectBends(solid, graph, thickness.value, panels);
  warnings.push(...bandResult.diagnostics);

  // --- Bend connections to panels -----------------------------------------
  const bandConnections: BandConnection[] = [];
  for (let bi = 0; bi < bandResult.bands.length; bi += 1) {
    const band = bandResult.bands[bi];
    if (band === undefined) continue;
    const sides: BandSide[] = [];
    for (let pi = 0; pi < panels.length; pi += 1) {
      const panel = panels[pi];
      if (panel === undefined) continue;
      const side = findSide(panel, band);
      if (side !== null) sides.push({ panel: pi, face: side.face, edges: side.edges });
    }
    if (sides.length !== 2 || sides[0]?.panel === sides[1]?.panel) {
      warnings.push({
        code: 'DETECTION_INCOMPLETE',
        message: `bend band at faces ${band.innerFace}/${band.outerFace} does not join exactly two flat panels; omitted`,
      });
      continue;
    }
    bandConnections.push({
      band,
      bandIndex: bi,
      sides: [sides[0] as BandSide, sides[1] as BandSide],
    });
  }
  const { seamBands } = matchHintsToBands(bandConnections, internal?.bendHints ?? []);

  // --- Spanning tree over panels ------------------------------------------
  const panelOfFace = new Map<number, number>();
  panels.forEach((p, i) => {
    panelOfFace.set(p.repIndex, i);
    panelOfFace.set(p.otherIndex, i);
  });
  // Author parts prefer the panel that faces +Z as the root (top view), but
  // only when it actually belongs to a detected flat panel pair.
  const prefNormal = internal?.rootFrame?.normal;
  if (prefNormal !== undefined) {
    const p = vunit(prefNormal);
    let bestArea = -1;
    let picked: number | undefined;
    for (const n of graph.nodes) {
      if (n.surface.kind !== 'plane') continue;
      if (!panelOfFace.has(n.index)) continue;
      if (vdot(n.surface.normal, p) < 1 - 1e-6) continue;
      if (n.area > bestArea) {
        bestArea = n.area;
        picked = n.index;
      }
    }
    if (picked !== undefined) rootFace = picked;
  }
  const rootPanel = panelOfFace.get(rootFace);
  if (rootPanel === undefined) {
    return err(validationError('NO_ROOT_FACE', `root face ${rootFace} is not part of a flat panel`));
  }

  interface AdjEntry {
    connIndex: number;
    other: number;
  }
  const adjacency: AdjEntry[][] = panels.map(() => []);
  bandConnections.forEach((conn, ci) => {
    if (seamBands.has(ci)) return;
    const a = conn.sides[0].panel;
    const b = conn.sides[1].panel;
    adjacency[a]?.push({ connIndex: ci, other: b });
    adjacency[b]?.push({ connIndex: ci, other: a });
  });

  const visitedPanels = new Set<number>([rootPanel]);
  const placements = new Map<number, Placement>();
  const rootPanelData = panels[rootPanel] as FlatPanel;
  placements.set(rootPanel, computeRootPlacement(rootPanelData, faces[rootFace] as Face, internal));

  const traversed: TraversedBend[] = [];
  const internalLines = new Map<number, { a: Point2D; b: Point2D }[]>();
  const addInternalLine = (panel: number, a: Point2D, b: Point2D): void => {
    const list = internalLines.get(panel) ?? [];
    list.push({ a, b });
    internalLines.set(panel, list);
  };
  const treeOrder: number[] = [rootPanel];
  const skippedBands = new Set<number>();
  const treeConns = new Set<number>();
  for (const ci of seamBands) skippedBands.add(ci);

  // BFS over panels: deterministic order by band index.
  for (let qi = 0; qi < treeOrder.length; qi += 1) {
    const cur = treeOrder[qi] as number;
    const pl = placements.get(cur) as Placement;
    const entries = (adjacency[cur] ?? []).slice().sort((x, y) => x.connIndex - y.connIndex);
    for (const entry of entries) {
      if (skippedBands.has(entry.connIndex)) continue;
      if (treeConns.has(entry.connIndex)) continue;
      if (visitedPanels.has(entry.other)) {
        const conn = bandConnections[entry.connIndex];
        if (conn !== undefined) {
          skippedBands.add(entry.connIndex);
          warnings.push({
            code: 'SEAM_CUT',
            message: `closed bend loop: the non-tree bend between panels ${cur} and ${entry.other} was cut open`,
            featureId: conn.hint?.id ?? `bend-${conn.bandIndex}`,
          });
        }
        continue;
      }
      const conn = bandConnections[entry.connIndex] as BandConnection;
      const parentSide = conn.sides.find((s) => s.panel === cur) as BandSide;
      const childSide = conn.sides.find((s) => s.panel === entry.other) as BandSide;
      const band = conn.band;
      if (band.angleDeg >= 359.9 || band.angleRad <= 1e-9) {
        warnings.push({
          code: 'DETECTION_INCOMPLETE',
          message: `bend at faces ${band.innerFace}/${band.outerFace} has an invalid angle; omitted`,
        });
        skippedBands.add(entry.connIndex);
        continue;
      }
      const edgeP = parentSide.edges[0];
      const edgeQ = childSide.edges[0];
      if (edgeP === undefined || edgeQ === undefined) {
        skippedBands.add(entry.connIndex);
        continue;
      }
      const infoP = edgeCurve(edgeP);
      const infoQ = edgeCurve(edgeQ);
      if (infoP.kind !== 'line' || infoQ.kind !== 'line') {
        return err(
          validationError(
            'NON_STRAIGHT_BEND',
            `bend at faces ${band.innerFace}/${band.outerFace} has a curved tangent edge; curved bends are not supported by the P1 engine`
          )
        );
      }
      const hint = conn.hint;
      const angleDeg = hint !== undefined ? hint.angleDeg : band.angleDeg;
      const angleRad = hint?.angleRad ?? (angleDeg * Math.PI) / 180;
      const rule = hint?.rule ?? kRule(band.radius, kFactor);
      const baRes = resolveBendAllowance(rule, angleDeg, thickness.value, (w) => warnings.push(w));
      if (!baRes.ok) return baRes as unknown as Result<UnfoldResultV2>;
      const ba = baRes.value;

      const parentPlane = planeOf(parentSide.face);
      const childPlane = planeOf(childSide.face);
      const A = band.axisOrigin;
      const a = vunit(band.axisDir);
      // Radial directions from the axis toward each adjacent panel plane.
      const footOf = (pl3: { origin: Vec3T; normal: Vec3T }): Vec3T => {
        const d = vdot(vsub(pl3.origin, A), pl3.normal);
        return vunit(vscale(pl3.normal, d));
      };
      let rhatP = footOf(parentPlane);
      let rhatQ = footOf(childPlane);
      if (vlen(rhatP) < 0.5) {
        const m = edgeMid3(edgeP);
        rhatP = vunit(vsub(vsub(m, A), vscale(a, vdot(vsub(m, A), a))));
      }
      if (vlen(rhatQ) < 0.5) {
        const m = edgeMid3(edgeQ);
        rhatQ = vunit(vsub(vsub(m, A), vscale(a, vdot(vsub(m, A), a))));
      }
      const sinPhi = vdot(vcross(rhatQ, rhatP), a);
      const phi = (sinPhi >= 0 ? 1 : -1) * angleRad;
      const e1c = rotateVectorAboutAxis(pl.e1, a, -phi);
      const e2c = rotateVectorAboutAxis(pl.e2, a, -phi);

      // Develop-out direction d3 (in the parent plane, perpendicular to the
      // axis, pointing away from the parent face interior).
      const mE = edgeMid3(edgeP);
      const wRel = vsub(mE, A);
      const radialMid = vunit(vsub(wRel, vscale(a, vdot(wRel, a))));
      let d3 = vunit(vcross(radialMid, a));
      if (vlen(d3) < 0.5) {
        return err(validationError('NON_STRAIGHT_BEND', 'bend tangent edge is parallel to the bend axis'));
      }
      // Probe both sides of the tangent edge on the parent face: the interior
      // side is inside the trimmed face, the develop-out side is outside.
      const eps = Math.max(1e-4, thickness.value * 0.05);
      const pCand = vadd(mE, vscale(d3, eps));
      const pCandNeg = vsub(mE, vscale(d3, eps));
      const posInside = pointLiesOnFace(parentSide.face, [pCand[0], pCand[1], pCand[2]]);
      const negInside = pointLiesOnFace(parentSide.face, [pCandNeg[0], pCandNeg[1], pCandNeg[2]]);
      if (posInside && !negInside) {
        d3 = vscale(d3, -1);
      } else if (!posInside && !negInside) {
        // Fallback: away from the face centroid.
        const cen = faceCentroid(parentSide.face);
        const towardEdge = vsub(mE, [cen[0], cen[1], cen[2]]);
        const perp = vsub(towardEdge, vscale(a, vdot(towardEdge, a)));
        if (vlen(perp) > 1e-9) {
          const cand = vunit(perp);
          d3 = vdot(cand, d3) >= 0 ? d3 : vscale(d3, -1);
        }
      }
      const d2raw = mapVector2D(pl, d3);
      const d2 = unit2(d2raw);
      const d2a = mapVector2D(pl, d3);

      const bendA = mapPoint2D(pl, infoP.start);
      const bendB = mapPoint2D(pl, infoP.end);
      const stripFarA = add2(bendA, scale2(d2, ba));
      const stripFarB = add2(bendB, scale2(d2, ba));

      // Child placement: M_c(p) = M_p(R(p) + BA*d3).
      const dotAo = (v: Vec3T): number => vdot(A, v);
      const oc: Point2D = [
        pl.o[0] + dotAo(pl.e1) - dotAo(e1c) + ba * d2a[0],
        pl.o[1] + dotAo(pl.e2) - dotAo(e2c) + ba * d2a[1],
      ];
      const childPlacement: Placement = { e1: e1c, e2: e2c, o: oc };

      let direction: 'up' | 'down';
      if (hint?.direction !== undefined) {
        direction = hint.direction;
      } else {
        const parentPanelData = panels[cur] as FlatPanel;
        const s = vdot(vsub(A, parentPanelData.origin), parentPanelData.normal);
        direction = s >= 0 ? 'up' : 'down';
      }
      const radius = hint?.rule?.innerRadius ?? band.radius;
      if (radius < thickness.value - 1e-9) {
        warnings.push({
          code: 'MIN_RADIUS',
          message: `bend radius ${radius} is smaller than sheet thickness ${thickness.value}`,
          featureId: hint?.id ?? `bend-${conn.bandIndex}`,
        });
      }

      // Flat (run) length of the child panel from the bend line.
      let flatLength = 0;
      try {
        for (const p of boundarySamples(panels[entry.other]!.rep, 4)) {
          const p2 = mapPoint2D(childPlacement, p);
          const run = (p2[0] - stripFarA[0]) * d2[0] + (p2[1] - stripFarA[1]) * d2[1];
          if (run > flatLength) flatLength = run;
        }
      } catch {
        flatLength = 0;
      }

      treeConns.add(entry.connIndex);
      placements.set(entry.other, childPlacement);
      visitedPanels.add(entry.other);
      treeOrder.push(entry.other);
      addInternalLine(cur, bendA, bendB);
      addInternalLine(entry.other, stripFarA, stripFarB);
      traversed.push({
        conn,
        parentPanel: cur,
        childPanel: entry.other,
        id: hint?.id ?? `bend-${conn.bandIndex}`,
        angleDeg,
        angleRad,
        direction,
        radius,
        allowance: ba,
        flatLength,
        d2,
        bendA,
        bendB,
        stripFarA,
        stripFarB,
        parentPlacement: pl,
        childPlacement,
      });
    }
  }

  // Any seam band that was never reached (e.g., seam excluded from BFS) is a cut.
  for (const ci of seamBands) {
    const conn = bandConnections[ci];
    if (conn === undefined) continue;
    if (!skippedBands.has(ci)) continue;
    if (warnings.some((w) => w.code === 'SEAM_CUT' && w.featureId === (conn.hint?.id ?? `bend-${conn.bandIndex}`))) continue;
    warnings.push({
      code: 'SEAM_CUT',
      message: `closed bend loop: seam bend between panels ${conn.sides[0].panel} and ${conn.sides[1].panel} was cut open`,
      featureId: conn.hint?.id ?? `bend-${conn.bandIndex}`,
    });
  }

  const tAnalyze1 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  // --- Geometry collection ------------------------------------------------
  const boundarySegs: Segment2D[] = [];
  let approxWarned = false;
  const noteApprox = (): void => {
    if (!approxWarned) {
      approxWarned = true;
      warnings.push({
        code: 'DEVELOPMENT_APPROXIMATE',
        message: 'a free-form edge was approximated by a polyline in the developed outline',
      });
      if (!notes.includes('UV_POLYLINS')) notes.push('UV_POLYLINS');
    }
  };

  const chainTol = Math.max(tol * 10, 1e-5);
  for (const panelIndex of treeOrder) {
    const panel = panels[panelIndex];
    const pl = placements.get(panelIndex);
    if (panel === undefined || pl === undefined) continue;
    const lines = internalLines.get(panelIndex) ?? [];
    for (const e of edgesOf(panel.rep)) {
      const res = edgeToSegments(e, pl, tol);
      if (res.approximate) noteApprox();
      for (const seg of res.segments) {
        if (seg.kind === 'line') {
          let internal = false;
          for (const ln of lines) {
            if (segmentOverlapsLine(seg.start, seg.end, ln.a, ln.b, Math.max(tol * 100, 1e-4))) {
              internal = true;
              break;
            }
          }
          if (internal) continue;
        }
        boundarySegs.push(seg);
      }
    }
  }
  // Bend strip short sides are free boundary edges of the developed flat.
  for (const tb of traversed) {
    boundarySegs.push({ kind: 'line', start: tb.bendA, end: tb.stripFarA });
    boundarySegs.push({ kind: 'line', start: tb.bendB, end: tb.stripFarB });
  }

  const chain: ChainResult = chainSegments(boundarySegs, chainTol);
  const cls = classifyLoops(chain.loops);
  if (cls === null || Math.abs(loopSignedArea(cls.outer)) <= Math.max(tol * tol, 1e-12)) {
    return err(
      validationError(
        'DEGENERATE_LAYOUT',
        `the developed layout is degenerate (${chain.loops.length} loops, ${chain.open.length} open chains)`
      )
    );
  }
  if (chain.open.length > 0) {
    warnings.push({
      code: 'DETECTION_INCOMPLETE',
      message: `${chain.open.length} boundary chain(s) did not close; the developed outline may be partial`,
    });
  }
  if (cls.islands.length > 0) {
    warnings.push({
      code: 'DETECTION_INCOMPLETE',
      message: `${cls.islands.length} disconnected boundary loop(s) outside the main outline were ignored`,
    });
  }

  // --- Normalize to the positive quadrant --------------------------------
  const allLoops: Loop2D[] = [cls.outer, ...cls.holes];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const extend = (p: Point2D): void => {
    if (p[0] < minX) minX = p[0];
    if (p[0] > maxX) maxX = p[0];
    if (p[1] < minY) minY = p[1];
    if (p[1] > maxY) maxY = p[1];
  };
  for (const loop of allLoops) {
    for (const s of loop) {
      extend(segStart(s));
      extend(segEnd(s));
      if (s.kind === 'arc') {
        // Full circles have start == end, so include the cardinal arc extremes.
        const sw = arcSweep(s);
        const sa = Math.atan2(s.start[1] - s.center[1], s.start[0] - s.center[0]);
        const tau = 2 * Math.PI;
        const norm = (a: number): number => ((a % tau) + tau) % tau;
        for (let k = 0; k < 4; k += 1) {
          const ang = (k * Math.PI) / 2;
          const onArc = sw >= 0 ? norm(ang - sa) <= sw + 1e-12 : norm(sa - ang) <= -sw + 1e-12;
          if (onArc) extend([s.center[0] + s.radius * Math.cos(ang), s.center[1] + s.radius * Math.sin(ang)]);
        }
      } else if (s.kind === 'bspline') {
        for (const p of s.points) extend(p);
      }
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    return err(validationError('DEGENERATE_LAYOUT', 'the developed layout has no finite extents'));
  }
  const width = maxX - minX;
  const height = maxY - minY;
  if (width <= tol || height <= tol) {
    return err(validationError('DEGENERATE_LAYOUT', `the developed outline is degenerate (${width}x${height})`));
  }
  let dx = -minX;
  let dy = -minY;
  // Authored parts keep the legacy convention: the root (base) panel's lowest
  // corner sits at the origin, so flanges off xmin/ymin edges develop into negative
  // coordinates (downstream `patternToFlatInput`/relief/fold assume the base
  // rectangle starts at (0,0)). Foreign solids keep the bbox-min-at-origin shift.
  if (internal?.rootFrame !== undefined) {
    const rootPl = placements.get(rootPanel);
    const rootPanelData = panels[rootPanel];
    if (rootPl !== undefined && rootPanelData !== undefined) {
      let rMinX = Infinity;
      let rMinY = Infinity;
      for (const p of boundarySamples(rootPanelData.rep, 17)) {
        const q = mapPoint2D(rootPl, p);
        if (q[0] < rMinX) rMinX = q[0];
        if (q[1] < rMinY) rMinY = q[1];
      }
      if (Number.isFinite(rMinX) && Number.isFinite(rMinY)) {
        dx = -rMinX;
        dy = -rMinY;
      }
    }
  }
  const outerFinal = cls.outer.map((s) => translateSegment(s, dx, dy));
  const holeFinals = cls.holes.map((l) => l.map((s) => translateSegment(s, dx, dy)));

  let wiresResult: Result<{ outline: Wire; holes: Wire[] }>;
  try {
    wiresResult = buildOutlineWires({ outer: outerFinal, holes: holeFinals });
  } catch (e) {
    return err(validationError('WIRE_BUILD_FAILED', e instanceof Error ? e.message : String(e)));
  }
  if (!wiresResult.ok) return wiresResult as unknown as Result<UnfoldResultV2>;

  const bendLines: FlatPattern['bendLines'] = [];
  const bendLineSegs: BendLine2D[] = [];
  const reportRows: BendReport['bends'] = [];
  for (const tb of traversed) {
    const a = add2(tb.bendA, [dx, dy]);
    const b = add2(tb.bendB, [dx, dy]);
    bendLines.push({
      id: tb.id,
      line: line([a[0], a[1], 0], [b[0], b[1], 0]),
      angleDeg: tb.angleDeg,
      angleRad: tb.angleRad,
      direction: tb.direction,
      inward: [-tb.d2[0], -tb.d2[1]],
    });
    bendLineSegs.push({ id: tb.id, segment: { kind: 'line', start: a, end: b } });
    reportRows.push({
      id: tb.id,
      angleDeg: tb.angleDeg,
      angleRad: tb.angleRad,
      radius: tb.radius,
      innerRadius: tb.radius,
      allowance: tb.allowance,
      BA: tb.allowance,
      flatLength: tb.flatLength,
      developedLength: tb.allowance + tb.flatLength,
      direction: tb.direction,
    });
  }

  let developedArea = 0;
  for (const pi of treeOrder) {
    const panel = panels[pi];
    if (panel !== undefined) developedArea += panel.area;
  }
  for (const tb of traversed) {
    developedArea += tb.allowance * tb.conn.band.span;
  }

  const loops: Loop2D[] = [outerFinal, ...holeFinals];
  const pattern: FlatPattern = {
    outline: wiresResult.value.outline,
    bendLines,
    holes: wiresResult.value.holes,
    formCuts: [],
    formMarkers: [],
    formHinges: [],
    loftedDevelopments: [],
    developedArea,
    loops,
    holeLoops: holeFinals,
    bendLineSegs,
  };
  const report: BendReport = {
    bends: reportRows,
    totalFlatSize: [width, height],
  };

  const tEnd = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const diagnostics: UnfoldDiagnostics = {
    rootFace,
    faceCount: faces.length,
    thickness: { value: thickness.value, method: thickness.method },
    bendCount: traversed.length,
    timings: {
      totalMs: tEnd - tStart,
      analyzeMs: tAnalyze1 - tAnalyze0,
      outlineMs: tEnd - tAnalyze1,
    },
    notes,
  };

  const result: UnfoldResultV2 = {
    pattern,
    report,
    warnings,
    diagnostics,
    loops,
    outlineLoop: outerFinal,
    holeLoops: holeFinals,
    bendLineSegs,
  };
  return ok(result);
}

/** Public V2 entry: unfold a solid into its developed flat pattern.
 * @param solid - Solid to develop.
 * @param opts - Unfold options.
 * @returns V2 unfold result.
 */
export function unfoldSolidV2(solid: Solid, opts?: UnfoldOptions): Result<UnfoldResultV2> {
  return unfoldSolidInternal(solid, opts, undefined);
}

/** Legacy-only part features keep the feature-tree unfold until migrated.
 * @param part - Authored part.
 * @returns True when the part carries features only the legacy layout handles.
 */
export function hasLegacyOnlyFeatures(part: SheetMetalPart): boolean {
  return (
    (part.hems?.length ?? 0) > 0 ||
    (part.jogs?.length ?? 0) > 0 ||
    (part.localBends?.length ?? 0) > 0 ||
    (part.contourFlanges?.length ?? 0) > 0 ||
    (part.loftedFlanges?.length ?? 0) > 0 ||
    (part.forms?.length ?? 0) > 0 ||
    (part.tabs?.length ?? 0) > 0 ||
    (part.miters?.length ?? 0) > 0 ||
    (part.reliefs?.length ?? 0) > 0 ||
    (part.bendCuts?.length ?? 0) > 0 ||
    (part.junctions?.length ?? 0) > 0
  );
}

/**
 * Author-side V2 unfold: uses the part's solid geometry plus its recorded bend
 * metadata (ids, rules, directions, seam flags).
  * @param part - Authored part with a folded solid.
 * @returns V2 unfold result computed from the solid.
 */
export function unfoldAuthorPart(part: SheetMetalPart): Result<UnfoldResultV2> {
  if (part.solid === undefined) {
    return err(validationError('NO_SOLID', 'part has no solid; use the legacy feature-tree unfold'));
  }
  const hints: BendHint[] = part.bends.map((b) => ({
    id: b.id,
    angleDeg: b.angleDeg,
    angleRad: b.angleRad,
    direction: b.direction,
    rule: b.rule,
    axisOrigin: [b.axisOrigin[0], b.axisOrigin[1], b.axisOrigin[2]],
    axisDir: [b.axisDir[0], b.axisDir[1], b.axisDir[2]],
    seam: b.id.startsWith('seam::'),
  }));
  const res = unfoldSolidInternal(part.solid, {}, {
    rootFrame: { xDir: [1, 0, 0], normal: [0, 0, 1] },
    thickness: part.thickness,
    bendHints: hints,
  });
  if (res.ok) {
    // An authored seam bend that has no geometric bend band in the solid (a butt
    // contact) is still a closed-loop seam: report it as cut open under its own id.
    const foldedIds = new Set(res.value.pattern.bendLines.map((b) => b.id));
    for (const h of hints) {
      if (h.seam !== true || foldedIds.has(h.id)) continue;
      if (res.value.warnings.some((w) => w.code === 'SEAM_CUT' && w.featureId === h.id)) continue;
      res.value.warnings.push({
        code: 'SEAM_CUT',
        message: `closed bend loop: authored seam bend '${h.id}' is left unfolded (cut open)`,
        featureId: h.id,
      });
    }
  }
  return res;
}

/** Convert a V2 result to the legacy result shape (same object).
 * @param r - V2 unfold result.
 * @returns Backward-compatible `UnfoldResult` view.
 */
export function asUnfoldResult(r: UnfoldResultV2): UnfoldResult {
  return r;
}
