import type { Loop2D, Segment2D, Wire } from './types.js';
import {type Result, type Vec3, ok, err, validationError, getEdges, curveStartPoint, curveEndPoint} from '@faicad/faijs/api';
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
 * Package-local DXF writer for sheet-metal flat patterns. The core public writer
 * (`blueprintToDXF`) is R12 LINE/POLYLINE-only with no MTEXT, layer color, or
 * INSUNITS, so it cannot carry the annotated multi-layer output required here.
 *
 * Emits a strict AC1015 (R2000) DXF: `INSUNITS=4` (mm), five fabrication layers
 * (`OUTLINE` outer boundary, `HOLES` cutouts, `BEND_LINES` bend lines with an
 * MTEXT angle/direction annotation on `TEXT`, `FORM_CUTS` form cuts, `TEXT`
 * annotations), analytic `LINE`/`ARC`/`CIRCLE`/`SPLINE` entities when the loop
 * carries curve segments and closed `LWPOLYLINE` for pure-line loops. Every
 * table record and entity carries a unique handle and the AcDb subclass markers
 * R13+ readers (AutoCAD AUDIT, ODA/Teigha) require to parse the file cleanly.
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
 * the nested file is fabrication-ready. Layers/colors/handle scheme match the
 * single-pattern writer exactly.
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

  // Tables + entities consume handles; the header's $HANDSEED must exceed them,
  // so build the body first and seed the header from the next free handle.
  const body = new DxfWriter();
  writeTables(body);
  body.pair(0, 'SECTION');
  body.pair(2, 'ENTITIES');
  for (const p of prepared) {
    writePatternEntities(body, p.outline, p.pattern, textHeight, p.transform);
  }
  body.pair(0, 'ENDSEC');

  const head = new DxfWriter();
  writeHeader(head, body.seedHex());

  return ok([head.text(), body.text(), '0', 'EOF'].join('\n') + '\n');
}

class DxfWriter {
  private readonly lines: string[] = [];
  private nextHandle = 0xa0;

  pair(code: number, value: string | number): void {
    this.lines.push(String(code));
    this.lines.push(typeof value === 'number' ? String(value) : value);
  }

  /** Emit a unique entity/record handle (group code 5). */
  handle(): void {
    this.pair(5, this.nextHandle.toString(16).toUpperCase());
    this.nextHandle += 1;
  }

  /** Next free handle (hex) — written as the header `$HANDSEED`. */
  seedHex(): string {
    return this.nextHandle.toString(16).toUpperCase();
  }

  text(): string {
    return this.lines.join('\n');
  }
}

function writeHeader(w: DxfWriter, handseed: string): void {
  w.pair(0, 'SECTION');
  w.pair(2, 'HEADER');
  w.pair(9, '$ACADVER');
  w.pair(1, 'AC1015');
  w.pair(9, '$INSUNITS');
  w.pair(70, 4);
  w.pair(9, '$HANDSEED');
  w.pair(5, handseed);
  w.pair(0, 'ENDSEC');
}

function writeTables(w: DxfWriter): void {
  w.pair(0, 'SECTION');
  w.pair(2, 'TABLES');
  w.pair(0, 'TABLE');
  w.pair(2, 'LAYER');
  w.handle();
  w.pair(100, 'AcDbSymbolTable');
  w.pair(70, 5);
  writeLayer(w, LAYER_OUTLINE, COLOR_OUTLINE);
  writeLayer(w, LAYER_HOLES, COLOR_HOLES);
  writeLayer(w, LAYER_BEND_LINES, COLOR_BEND_LINES);
  writeLayer(w, LAYER_FORM_CUTS, COLOR_FORM_CUTS);
  writeLayer(w, LAYER_TEXT, COLOR_TEXT);
  w.pair(0, 'ENDTAB');
  w.pair(0, 'ENDSEC');
}

function writeLayer(w: DxfWriter, name: string, color: number): void {
  w.pair(0, 'LAYER');
  w.handle();
  w.pair(100, 'AcDbSymbolTableRecord');
  w.pair(100, 'AcDbLayerTableRecord');
  w.pair(2, name);
  w.pair(70, 0);
  w.pair(62, color);
  w.pair(6, 'CONTINUOUS');
}

function writePatternEntities(w: DxfWriter, outline: Pt2[], pattern: FlatPattern, textHeight: number, tf: Transform2): void {
  // Prefer the analytic V2 loops (lines + exact arcs/splines); fall back to the
  // legacy wire-based polyline when a pattern carries no analytic loops.
  if (pattern.loops !== undefined && pattern.loops.length > 0) {
    writeLoop(w, pattern.loops[0]!, LAYER_OUTLINE, tf);
  } else {
    writePolyline(w, outline.map(tf), LAYER_OUTLINE);
  }

  for (const bend of pattern.bendLines) {
    const start = tf(toPt2(curveStartPoint(bend.line)));
    const end = tf(toPt2(curveEndPoint(bend.line)));
    writeLine(w, start, end, LAYER_BEND_LINES);
    const mid: Pt2 = [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2];
    const label = annotation(radToDeg(angleRadOf(bend) ?? 0), bend.direction);
    writeMText(w, mid, label, LAYER_TEXT, textHeight);
  }

  if (pattern.holeLoops !== undefined && pattern.holeLoops.length > 0) {
    for (const hole of pattern.holeLoops) writeLoop(w, hole, LAYER_HOLES, tf);
  } else {
    for (const hole of pattern.holes) {
      writePolyline(w, loopPoints(hole).map(tf), LAYER_HOLES);
    }
  }

  // Lofted/ruled transition developed boundaries: closed triangulated outlines on
  // the OUTLINE layer (each a separate developed blank from the rectilinear outline).
  for (const dev of pattern.loftedDevelopments) {
    writePolyline(w, loopPoints(dev).map(tf), LAYER_OUTLINE);
  }

  // Form features: louver U-cuts are OPEN three-side cut paths (the hinge side is
  // left uncut and drawn separately below), emboss footprints are closed marker
  // polylines, louver hinge lines are LINEs — all on the FORM_CUTS layer.
  for (const cut of pattern.formCuts) {
    writeOpenPolyline(w, pathPoints(cut).map(tf), LAYER_FORM_CUTS);
  }
  for (const marker of pattern.formMarkers) {
    writePolyline(w, loopPoints(marker).map(tf), LAYER_FORM_CUTS);
  }
  for (const hinge of pattern.formHinges) {
    writeLine(w, tf(toPt2(curveStartPoint(hinge))), tf(toPt2(curveEndPoint(hinge))), LAYER_FORM_CUTS);
  }
}

/** Emit a developed loop: pure-line loops become one LWPOLYLINE (legacy shape);
 * loops with arcs/bsplines emit per-segment LINE / ARC / SPLINE entities. */
function writeLoop(w: DxfWriter, loop: Loop2D, layer: string, tf: Transform2): void {
  if (loop.every((s) => s.kind === 'line')) {
    const pts = loop.map((s) => tf([(s as Extract<Segment2D, { kind: 'line' }>).start[0], (s as Extract<Segment2D, { kind: 'line' }>).start[1]] as Pt2));
    writePolyline(w, pts, layer);
    return;
  }
  for (const seg of loop) {
    if (seg.kind === 'line') {
      writeLine(w, tf(seg.start), tf(seg.end), layer);
    } else if (seg.kind === 'arc') {
      writeArc(w, seg, layer, tf);
    } else {
      writeSpline(w, seg, layer, tf);
    }
  }
}

/** DXF ARC (CCW from start angle to end angle, degrees) for a 2D arc segment. */
function writeArc(w: DxfWriter, seg: Extract<Segment2D, { kind: 'arc' }>, layer: string, tf: Transform2): void {
  const c = tf(seg.center);
  const s = tf(seg.start);
  const e = tf(seg.end);
  const m = tf(seg.mid);
  // A full circle (start == end, midpoint opposite) has no DXF ARC equivalent:
  // emit a CIRCLE entity instead.
  if (Math.hypot(seg.start[0] - seg.end[0], seg.start[1] - seg.end[1]) < 1e-9) {
    w.pair(0, 'CIRCLE');
    w.handle();
    w.pair(100, 'AcDbEntity');
    w.pair(8, layer);
    w.pair(100, 'AcDbCircle');
    w.pair(10, c[0]);
    w.pair(20, c[1]);
    w.pair(30, 0);
    w.pair(40, seg.radius);
    return;
  }
  const deg = (p: Pt2): number => {
    const a = (Math.atan2(p[1] - c[1], p[0] - c[0]) * 180) / Math.PI;
    return a < 0 ? a + 360 : a;
  };
  const aS = deg(s);
  const aE = deg(e);
  const aM = deg(m);
  // DXF arcs always run counter-clockwise from start angle to end angle: pick the
  // pair whose CCW sweep contains the transformed midpoint angle.
  const ccwSweep = (from: number, to: number): number => ((to - from) % 360 + 360) % 360;
  const ccwFromS = ccwSweep(aS, aE);
  const midFromS = ccwSweep(aS, aM);
  const startDeg = midFromS <= ccwFromS + 1e-9 ? aS : aE;
  const endDeg = midFromS <= ccwFromS + 1e-9 ? aE : aS;
  w.pair(0, 'ARC');
  w.handle();
  w.pair(100, 'AcDbEntity');
  w.pair(8, layer);
  w.pair(100, 'AcDbCircle');
  w.pair(10, c[0]);
  w.pair(20, c[1]);
  w.pair(30, 0);
  w.pair(40, seg.radius);
  w.pair(100, 'AcDbArc');
  w.pair(50, startDeg);
  w.pair(51, endDeg);
}

/** DXF SPLINE (degree-3 fit-point spline) for a polyline-approximated free-form edge. */
function writeSpline(w: DxfWriter, seg: Extract<Segment2D, { kind: 'bspline' }>, layer: string, tf: Transform2): void {
  const pts = seg.points.map(tf);
  w.pair(0, 'SPLINE');
  w.handle();
  w.pair(100, 'AcDbEntity');
  w.pair(8, layer);
  w.pair(100, 'AcDbSpline');
  w.pair(70, 8);
  w.pair(71, 3);
  w.pair(74, pts.length);
  w.pair(75, 1);
  for (const p of pts) {
    w.pair(11, p[0]);
    w.pair(21, p[1]);
    w.pair(31, 0);
  }
}

function writePolyline(w: DxfWriter, points: Pt2[], layer: string): void {
  writeLwPolyline(w, points, layer, true);
}

/** An OPEN LWPOLYLINE (no closing segment back to the first vertex). */
function writeOpenPolyline(w: DxfWriter, points: Pt2[], layer: string): void {
  writeLwPolyline(w, points, layer, false);
}

function writeLwPolyline(w: DxfWriter, points: Pt2[], layer: string, closed: boolean): void {
  w.pair(0, 'LWPOLYLINE');
  w.handle();
  w.pair(100, 'AcDbEntity');
  w.pair(8, layer);
  w.pair(100, 'AcDbPolyline');
  w.pair(90, points.length);
  w.pair(70, closed ? 1 : 0);
  for (const [x, y] of points) {
    w.pair(10, x);
    w.pair(20, y);
  }
}

function writeLine(w: DxfWriter, start: Pt2, end: Pt2, layer: string): void {
  w.pair(0, 'LINE');
  w.handle();
  w.pair(100, 'AcDbEntity');
  w.pair(8, layer);
  w.pair(100, 'AcDbLine');
  w.pair(10, start[0]);
  w.pair(20, start[1]);
  w.pair(30, 0);
  w.pair(11, end[0]);
  w.pair(21, end[1]);
  w.pair(31, 0);
}

function writeMText(w: DxfWriter, at: Pt2, text: string, layer: string, height: number): void {
  w.pair(0, 'MTEXT');
  w.handle();
  w.pair(100, 'AcDbEntity');
  w.pair(8, layer);
  w.pair(100, 'AcDbMText');
  w.pair(10, at[0]);
  w.pair(20, at[1]);
  w.pair(30, 0);
  w.pair(40, height);
  w.pair(41, height * 10);
  w.pair(71, 5);
  w.pair(1, text);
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
