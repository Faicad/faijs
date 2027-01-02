import type { Loop2D, Segment2D, Wire } from './types.js';
import {type Result, type Vec3, ok, err, validationError, getEdges, curveStartPoint, curveEndPoint} from '@faicad/faijs/api';
import { DxfDocument, type DxfModelspace } from '@faicad/faijs/dxf';
import type { FlatPattern } from './types.js';
import { angleRadOf, radToDeg } from './angles.js';

/** Options for the flat-pattern DXF writers. */
export interface DxfOptions {
  textHeight?: number | undefined;
}

const DEFAULT_TEXT_HEIGHT = 2.5;
/** Fabrication layer names (plan §8 P5): outer boundary, holes, bend lines, form cuts, text. */
const LAYER_OUTLINE = 'OUTLINE';
const LAYER_HOLES = 'HOLES';
const LAYER_BEND_LINES = 'BEND_LINES';
const LAYER_FORM_CUTS = 'FORM_CUTS';
const LAYER_TEXT = 'TEXT';

const COLOR_OUTLINE = 7;
const COLOR_HOLES = 3;
const COLOR_BEND_LINES = 1;
const COLOR_FORM_CUTS = 4;
const COLOR_TEXT = 2;

type Pt2 = [number, number];

/**
 * A 2D point transform applied to every emitted vertex. Used by the nesting writer
 * to place each pattern at its `(x, y)` and rotation on the sheet; the default
 * single-pattern writer uses the identity transform.
 */
export type Transform2 = (p: Pt2) => Pt2;

const IDENTITY: Transform2 = (p) => p;

/**
 * Package-local DXF writer for sheet-metal flat patterns, backed by the core
 * `DxfDocument` R2000 writer (`@faicad/faijs/dxf`). Emits `INSUNITS=4` (mm),
 * the five fabrication layers (`OUTLINE`, `HOLES`, `BEND_LINES`, `FORM_CUTS`,
 * `TEXT`) plus the default layer `0`, analytic `LINE`/`ARC`/`CIRCLE`/`SPLINE`
 * entities for loop segments, closed `LWPOLYLINE` for pure-line loops, and
 * `MTEXT` angle/direction annotations on `TEXT`.
 *
 * @param pattern - the flat pattern to serialize.
 * @param options - writer options (e.g. {@link DxfOptions.textHeight}).
 * @returns `Result<string>` — the complete DXF file text when `ok`.
 * @example
 * const dxf = flatPatternToDXF(pattern)
 */
export function flatPatternToDXF(pattern: FlatPattern, options: DxfOptions = {}): Result<string> {
  return multiPatternToDXF([{ pattern, transform: IDENTITY }], options);
}

/** One pattern plus the sheet-placement transform applied to all its geometry. */
export interface PlacedPattern {
  pattern: FlatPattern;
  transform: Transform2;
}

/**
 * Emit one DXF for any number of placed patterns (the nesting per-sheet writer).
 * Each pattern's outline / bend lines / holes / forms are run through its own
 * {@link Transform2} (translate + rotate onto the sheet) before being written, so
 * the nested file is fabrication-ready.
 *
 * @param placed - the patterns to serialize, each with its sheet-placement transform.
 * @param options - writer options (e.g. {@link DxfOptions.textHeight}).
 * @returns `Result<string>` — the complete DXF file text when `ok`.
 * @example
 * const dxf = multiPatternToDXF([{ pattern, transform: (p) => p }])
 */
export function multiPatternToDXF(placed: PlacedPattern[], options: DxfOptions = {}): Result<string> {
  const textHeight = options.textHeight ?? DEFAULT_TEXT_HEIGHT;
  if (!Number.isFinite(textHeight) || textHeight <= 0) {
    return err(validationError('INVALID_TEXT_HEIGHT', `textHeight must be a finite, positive number, got ${textHeight}`));
  }

  const prepared: { pattern: FlatPattern; transform: Transform2; outline: Pt2[] }[] = [];
  for (const p of placed) {
    if (p.pattern.loops !== undefined && p.pattern.loops.length > 0) {
      prepared.push({ pattern: p.pattern, transform: p.transform, outline: [] });
      continue;
    }
    const outlineResult = outlinePoints(p.pattern);
    if (!outlineResult.ok) return outlineResult;
    prepared.push({ pattern: p.pattern, transform: p.transform, outline: outlineResult.value });
  }

  try {
    const doc = new DxfDocument('R2000');
    doc.header.INSUNITS = 4;
    const layers: Array<[string, number]> = [
      [LAYER_OUTLINE, COLOR_OUTLINE],
      [LAYER_HOLES, COLOR_HOLES],
      [LAYER_BEND_LINES, COLOR_BEND_LINES],
      [LAYER_FORM_CUTS, COLOR_FORM_CUTS],
      [LAYER_TEXT, COLOR_TEXT],
    ];
    for (const [name, color] of layers) {
      doc.layers.add(name, { color, linetype: 'CONTINUOUS', plot: true });
    }
    const msp = doc.modelspace();
    for (const p of prepared) {
      writePatternEntities(msp, p.outline, p.pattern, textHeight, p.transform);
    }
    return ok(doc.toDXF());
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    return err(validationError('DXF_WRITE_FAILED', message));
  }
}

function writePatternEntities(msp: DxfModelspace, outline: Pt2[], pattern: FlatPattern, textHeight: number, tf: Transform2): void {
  // Prefer the analytic V2 loops (lines + exact arcs/splines); fall back to the
  // legacy wire-based polyline when a pattern carries no analytic loops.
  if (pattern.loops !== undefined && pattern.loops.length > 0) {
    writeLoop(msp, pattern.loops[0]!, LAYER_OUTLINE, tf);
  } else {
    writePolyline(msp, outline.map(tf), LAYER_OUTLINE);
  }

  for (const bend of pattern.bendLines) {
    const start = tf(toPt2(curveStartPoint(bend.line)));
    const end = tf(toPt2(curveEndPoint(bend.line)));
    writeLine(msp, start, end, LAYER_BEND_LINES);
    const mid: Pt2 = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2];
    const label = annotation(radToDeg(angleRadOf(bend) ?? 0), bend.direction);
    writeMText(msp, mid, label, LAYER_TEXT, textHeight);
  }

  if (pattern.holeLoops !== undefined && pattern.holeLoops.length > 0) {
    for (const hole of pattern.holeLoops) writeLoop(msp, hole, LAYER_HOLES, tf);
  } else {
    for (const hole of pattern.holes) {
      writePolyline(msp, loopPoints(hole).map(tf), LAYER_HOLES);
    }
  }

  // Lofted/ruled transition developed boundaries: closed triangulated outlines on
  // the OUTLINE layer (each a separate developed blank from the rectilinear outline).
  for (const dev of pattern.loftedDevelopments) {
    writePolyline(msp, loopPoints(dev).map(tf), LAYER_OUTLINE);
  }

  // Form features: louver U-cuts are OPEN three-side cut paths (the hinge side is
  // left uncut and drawn separately below), emboss footprints are closed marker
  // polylines, louver hinge lines are LINEs — all on the FORM_CUTS layer.
  for (const cut of pattern.formCuts) {
    writeOpenPolyline(msp, pathPoints(cut).map(tf), LAYER_FORM_CUTS);
  }
  for (const marker of pattern.formMarkers) {
    writePolyline(msp, loopPoints(marker).map(tf), LAYER_FORM_CUTS);
  }
  for (const hinge of pattern.formHinges) {
    writeLine(msp, tf(toPt2(curveStartPoint(hinge))), tf(toPt2(curveEndPoint(hinge))), LAYER_FORM_CUTS);
  }
}

/** Emit a developed loop: pure-line loops become one LWPOLYLINE (legacy shape);
 * loops with arcs/bsplines emit per-segment LINE / ARC / SPLINE entities. */
function writeLoop(msp: DxfModelspace, loop: Loop2D, layer: string, tf: Transform2): void {
  if (loop.every((s) => s.kind === 'line')) {
    const pts = loop.map((s) => tf([(s as Extract<Segment2D, { kind: 'line' }>).start[0], (s as Extract<Segment2D, { kind: 'line' }>).start[1]] as Pt2));
    writePolyline(msp, pts, layer);
    return;
  }
  for (const seg of loop) {
    if (seg.kind === 'line') {
      writeLine(msp, tf(seg.start), tf(seg.end), layer);
    } else if (seg.kind === 'arc') {
      writeArc(msp, seg, layer, tf);
    } else {
      writeSpline(msp, seg, layer, tf);
    }
  }
}

/** DXF ARC (CCW from start angle to end angle) for a 2D arc segment. */
function writeArc(msp: DxfModelspace, seg: Extract<Segment2D, { kind: 'arc' }>, layer: string, tf: Transform2): void {
  const c = tf(seg.center);
  const s = tf(seg.start);
  const e = tf(seg.end);
  const m = tf(seg.mid);
  // A full circle (start == end, midpoint opposite) has no DXF ARC equivalent:
  // emit a CIRCLE entity instead.
  if (Math.hypot(seg.start[0] - seg.end[0], seg.start[1] - seg.end[1]) < 1e-9) {
    msp.addCircle(c, seg.radius, { layer });
    return;
  }
  const rad = (p: Pt2): number => {
    const a = Math.atan2(p[1] - c[1], p[0] - c[0]);
    return a < 0 ? a + Math.PI * 2 : a;
  };
  const aS = rad(s);
  const aE = rad(e);
  const aM = rad(m);
  // DXF arcs always run counter-clockwise from start angle to end angle: pick the
  // pair whose CCW sweep contains the transformed midpoint angle.
  const ccwSweep = (from: number, to: number): number => ((to - from) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
  const ccwFromS = ccwSweep(aS, aE);
  const midFromS = ccwSweep(aS, aM);
  const startAngle = midFromS <= ccwFromS + 1e-9 ? aS : aE;
  const endAngle = midFromS <= ccwFromS + 1e-9 ? aE : aS;
  msp.addArc(c, seg.radius, startAngle, endAngle, { layer });
}

/** DXF SPLINE (degree-3 fit-point spline) for a polyline-approximated free-form edge. */
function writeSpline(msp: DxfModelspace, seg: Extract<Segment2D, { kind: 'bspline' }>, layer: string, tf: Transform2): void {
  const pts = seg.points.map(tf);
  msp.addSpline({ fitPoints: pts, degree: 3 }, { layer });
}

function writePolyline(msp: DxfModelspace, points: Pt2[], layer: string): void {
  writeLwPolyline(msp, points, layer, true);
}

/** An OPEN LWPOLYLINE (no closing segment back to the first vertex). */
function writeOpenPolyline(msp: DxfModelspace, points: Pt2[], layer: string): void {
  writeLwPolyline(msp, points, layer, false);
}

function writeLwPolyline(msp: DxfModelspace, points: Pt2[], layer: string, closed: boolean): void {
  msp.addLwPolyline(points, { layer, closed });
}

function writeLine(msp: DxfModelspace, start: Pt2, end: Pt2, layer: string): void {
  msp.addLine(start, end, { layer });
}

function writeMText(msp: DxfModelspace, at: Pt2, text: string, layer: string, height: number): void {
  msp.addMText(text, at, { layer, height, width: height * 10, attachment: 5 });
}

function annotation(angleDeg: number, direction: 'up' | 'down'): string {
  const rounded = Math.round(angleDeg * 100) / 100;
  return `∠${rounded}° ${direction === 'down' ? 'D' : 'U'}`;
}

function outlinePoints(pattern: FlatPattern): Result<Pt2[]> {
  const edges = getEdges(pattern.outline);
  if (edges.length === 0) {
    return err(validationError('EMPTY_OUTLINE', 'flat pattern outline has no edges'));
  }
  const points: Pt2[] = [];
  for (const edge of edges) {
    points.push(toPt2(curveStartPoint(edge)));
  }
  return ok(points);
}

/** Ordered vertices of a closed cutout wire (one per edge start point). */
function loopPoints(wire: Wire): Pt2[] {
  return getEdges(wire).map((e) => toPt2(curveStartPoint(e)));
}

/** Ordered vertices of an OPEN wire: every edge start plus the final endpoint. */
function pathPoints(wire: Wire): Pt2[] {
  const edges = getEdges(wire);
  const pts = edges.map((e) => toPt2(curveStartPoint(e)));
  const last = edges[edges.length - 1];
  if (last !== undefined) pts.push(toPt2(curveEndPoint(last)));
  return pts;
}

function toPt2(v: Vec3): Pt2 {
  return [v[0], v[1]];
}
