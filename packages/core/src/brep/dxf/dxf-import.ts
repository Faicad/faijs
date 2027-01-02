/**
 * Deprecated DXF import compatibility shell.
 *
 * All parsing and contour extraction now delegate to the unified `dxf`
 * namespace (`readDXF` + `dxfDocumentToContours`); this module only keeps the
 * legacy `parseDxfEntities` / `dxfEntitiesToWires` / `importDxf*` signatures,
 * Result error codes and kernel wire assembly until the next release.
 */
import type { BrepEngineApi, BrepHandle, BrepVec3 } from '../engine/primitives'
import { ioError, BrepErrorCode, type BrepError } from '../../result/errors'
import { ok, err, type Result } from '../../result/result'
import type { Curve2dObj } from '../../geometry2d/curve2d'
import { Blueprint } from '../../geometry2d/blueprint'
import { assembleWire } from '../../geometry2d/bridge/lift-on-plane'
import { DxfDocument } from '../../dxf/document'
import { readDXF } from '../../dxf/read'
import { dxfDocumentToContours, type DxfContourResult } from '../../dxf/contours'
import type { DxfEntity as NewDxfEntity } from '../../dxf/types'

// ─── Legacy DXF entity model ───

interface DxfEntity {
  readonly type: string
  readonly layer: string
  /** Group code → value (legacy diagnostic map). */
  readonly data: Map<number, string>
  readonly splineFitPoints?: BrepVec3[]
  readonly splineControlPoints?: BrepVec3[]
}

interface DxfPolylineVertex {
  readonly x: number
  readonly y: number
  readonly bulge: number
}

/** A polyline with its DXF layer and closed flag (group code 70 bit 0). */
export interface DxfPolylineEntity {
  readonly layer: string
  readonly vertices: DxfPolylineVertex[]
  readonly closed: boolean
}

interface DxfParsed {
  readonly lines: DxfEntity[]
  readonly circles: DxfEntity[]
  readonly arcs: DxfEntity[]
  readonly polylines: DxfPolylineVertex[][]
  readonly polylineEntities?: DxfPolylineEntity[]
  readonly ellipses?: DxfEntity[]
  readonly splines?: DxfEntity[]
}

/** Layer selection options for {@link importDxfLayers}. */
export interface DxfImportLayersOptions {
  readonly include?: readonly string[]
  readonly exclude?: readonly string[]
  readonly caseInsensitive?: boolean
}

/** Remember the source DxfDocument for parsed results produced by this shell. */
const parsedDocs = new WeakMap<DxfParsed, DxfDocument>()

function numStr(n: number): string {
  return String(n)
}

function makeEntity(type: string, layer: string, data: Map<number, string>, extra?: Partial<DxfEntity>): DxfEntity {
  return { type, layer, data, ...extra }
}

function toLegacyParsed(doc: DxfDocument): DxfParsed {
  const lines: DxfEntity[] = []
  const circles: DxfEntity[] = []
  const arcs: DxfEntity[] = []
  const ellipses: DxfEntity[] = []
  const splines: DxfEntity[] = []
  const polylineEntities: DxfPolylineEntity[] = []
  for (const e of doc.modelspace().entities as NewDxfEntity[]) {
    const layer = e.layer ?? '0'
    switch (e.type) {
      case 'LINE': {
        const data = new Map<number, string>([
          [10, numStr(e.start[0])], [20, numStr(e.start[1])], [30, '0'],
          [11, numStr(e.end[0])], [21, numStr(e.end[1])], [31, '0'],
        ])
        lines.push(makeEntity('LINE', layer, data))
        break
      }
      case 'CIRCLE': {
        const data = new Map<number, string>([
          [10, numStr(e.center[0])], [20, numStr(e.center[1])], [40, numStr(e.radius)],
        ])
        circles.push(makeEntity('CIRCLE', layer, data))
        break
      }
      case 'ARC': {
        const data = new Map<number, string>([
          [10, numStr(e.center[0])], [20, numStr(e.center[1])], [40, numStr(e.radius)],
          [50, numStr((e.startAngle * 180) / Math.PI)], [51, numStr((e.endAngle * 180) / Math.PI)],
        ])
        arcs.push(makeEntity('ARC', layer, data))
        break
      }
      case 'ELLIPSE': {
        const data = new Map<number, string>([
          [10, numStr(e.center[0])], [20, numStr(e.center[1])],
          [11, numStr(e.majorAxis[0])], [21, numStr(e.majorAxis[1])],
          [40, numStr(e.ratio)], [41, numStr(e.startParam)], [42, numStr(e.endParam)],
        ])
        ellipses.push(makeEntity('ELLIPSE', layer, data))
        break
      }
      case 'SPLINE': {
        const data = new Map<number, string>([
          [70, e.closed ? '1' : '0'], [71, numStr(e.degree)],
        ])
        splines.push(makeEntity('SPLINE', layer, data, {
          splineControlPoints: e.controlPoints.map(([x, y]) => ({ x, y, z: 0 })),
          splineFitPoints: (e.fitPoints ?? []).map(([x, y]) => ({ x, y, z: 0 })),
        }))
        break
      }
      case 'LWPOLYLINE':
      case 'POLYLINE': {
        const vertices: DxfPolylineVertex[] = e.points.map((p) => ({ x: p[0], y: p[1], bulge: p[2] ?? 0 }))
        polylineEntities.push({ layer, vertices, closed: e.closed })
        break
      }
      default:
        break
    }
  }
  return {
    lines,
    circles,
    arcs,
    polylines: polylineEntities.map((p) => p.vertices),
    polylineEntities,
    ellipses,
    splines,
  }
}

/**
 * Parse DXF text into the legacy entity groups (deprecated shell over
 * `dxf.readDXF`).
 * @param text - ASCII DXF text.
 * @returns grouped legacy entities.
 * @deprecated Use `dxf.readDXF(text)` and `dxfDocumentToContours(doc)` instead.
 */
export function parseDxfEntities(text: string): DxfParsed {
  try {
    const doc = readDXF(text)
    const parsed = toLegacyParsed(doc)
    parsedDocs.set(parsed, doc)
    return parsed
  } catch {
    return { lines: [], circles: [], arcs: [], polylines: [] }
  }
}

function num(map: Map<number, string>, code: number, fallback = 0): number {
  const v = Number(map.get(code))
  return Number.isFinite(v) ? v : fallback
}

/** Rebuild a DxfDocument for hand-built legacy parsed literals. */
function documentFromLegacy(parsed: DxfParsed): DxfDocument {
  const doc = new DxfDocument('R2000')
  const ensureLayer = (name: string): void => {
    if (!doc.layers.has(name)) doc.layers.add(name)
  }
  for (const e of parsed.lines) {
    ensureLayer(e.layer)
    doc.modelspace().addLine(
      [num(e.data, 10), num(e.data, 20)],
      [num(e.data, 11), num(e.data, 21)],
      { layer: e.layer },
    )
  }
  for (const e of parsed.circles) {
    ensureLayer(e.layer)
    doc.modelspace().addCircle([num(e.data, 10), num(e.data, 20)], num(e.data, 40), { layer: e.layer })
  }
  for (const e of parsed.arcs) {
    ensureLayer(e.layer)
    doc.modelspace().addArc(
      [num(e.data, 10), num(e.data, 20)],
      num(e.data, 40),
      (num(e.data, 50) * Math.PI) / 180,
      (num(e.data, 51) * Math.PI) / 180,
      { layer: e.layer },
    )
  }
  for (const e of parsed.polylines ?? []) {
    if (e.length < 2) continue
    ensureLayer('0')
    doc.modelspace().addLwPolyline(e.map((v) => [v.x, v.y, v.bulge] as [number, number, number]), { closed: true, layer: '0' })
  }
  for (const pl of parsed.polylineEntities ?? []) {
    if (pl.vertices.length < 2) continue
    ensureLayer(pl.layer)
    doc.modelspace().addLwPolyline(
      pl.vertices.map((v) => [v.x, v.y, v.bulge] as [number, number, number]),
      { closed: pl.closed, layer: pl.layer },
    )
  }
  for (const e of parsed.splines ?? []) {
    ensureLayer(e.layer)
    const fitPoints = (e.splineFitPoints ?? []).map((p) => [p.x, p.y] as [number, number])
    const controlPoints = (e.splineControlPoints ?? []).map((p) => [p.x, p.y] as [number, number])
    try {
      doc.modelspace().addSpline({
        controlPoints,
        ...(controlPoints.length === 0 ? { fitPoints } : {}),
        degree: Math.max(1, Math.round(num(e.data, 71, 3))),
        ...(num(e.data, 70) & 1 ? { closed: true } : {}),
      }, { layer: e.layer })
    } catch {
      // Skip malformed hand-built spline literals.
    }
  }
  for (const e of parsed.ellipses ?? []) {
    ensureLayer(e.layer)
    try {
      doc.modelspace().addEllipse(
        [num(e.data, 10), num(e.data, 20)],
        [num(e.data, 11), num(e.data, 21)],
        num(e.data, 40, 1),
        {
          layer: e.layer,
          startParam: num(e.data, 41, 0),
          endParam: num(e.data, 42, 2 * Math.PI),
        },
      )
    } catch {
      // Skip malformed hand-built ellipse literals.
    }
  }
  return doc
}

function extractFor(parsed: DxfParsed): DxfContourResult {
  const doc = parsedDocs.get(parsed) ?? documentFromLegacy(parsed)
  return dxfDocumentToContours(doc)
}

function wiresFromLoops(kernel: BrepEngineApi, curves: Curve2dObj[][]): BrepHandle[] {
  const wires: BrepHandle[] = []
  for (const loop of curves) {
    try {
      const bp = new Blueprint(loop)
      wires.push(assembleWire(kernel, 'XY', bp))
    } catch {
      // A malformed loop is skipped (legacy behaviour).
    }
  }
  return wires
}

function importError(msg: string, hint: string): BrepError {
  return ioError(BrepErrorCode.DXF_IMPORT_FAILED, msg, undefined, undefined, hint)
}

function readDoc(text: string): Result<DxfDocument, BrepError> {
  try {
    return ok(readDXF(text))
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return err(importError(`DXF import failed: ${msg}`, 'DXF 解析失败：检查文件是否为合法 ASCII DXF。'))
  }
}

/**
 * Convert legacy parsed DXF entities into kernel wires (deprecated shell).
 * @param kernel - BREP engine contract surface.
 * @param parsed - legacy parsed entity groups.
 * @returns closed wires or `DXF_IMPORT_FAILED`.
 * @deprecated Use `dxfDocumentToContours` + `assembleWire`/`buildProfileShape` instead.
 */
export function dxfEntitiesToWires(kernel: BrepEngineApi, parsed: DxfParsed): Result<BrepHandle[], BrepError> {
  let extraction: DxfContourResult
  try {
    extraction = extractFor(parsed)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return err(importError(`DXF contour extraction failed: ${msg}`, 'DXF 轮廓抽取失败：检查实体类型与闭合性。'))
  }
  if (extraction.loops.length === 0) {
    return err(importError('DXF entities produced no closed wires', 'DXF 中没有解析出闭合 wire：确认 DXF 包含闭合多段线/圆/闭合轮廓实体。'))
  }
  const wires = wiresFromLoops(kernel, extraction.loops.map((l) => l.curves))
  if (wires.length === 0) {
    return err(importError('DXF entities produced no closed wires', 'DXF 中没有解析出闭合 wire：确认 DXF 包含闭合多段线/圆/闭合轮廓实体。'))
  }
  return ok(wires)
}

/**
 * Import DXF text into kernel wires (deprecated shell).
 * @param kernel - BREP engine contract surface.
 * @param text - ASCII DXF text.
 * @param layer - optional layer filter (case-insensitive).
 * @returns wires or `DXF_IMPORT_FAILED`.
 * @deprecated Use `dxf.readDXF` + `dxfDocumentToContours` instead.
 */
export function importDxf(
  kernel: BrepEngineApi,
  text: string,
  layer?: string,
): Result<BrepHandle[], BrepError> {
  const docRes = readDoc(text)
  if (!docRes.ok) return docRes
  let extraction: DxfContourResult
  try {
    extraction = dxfDocumentToContours(docRes.value, layer !== undefined ? { layer } : {})
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return err(importError(`DXF contour extraction failed: ${msg}`, 'DXF 轮廓抽取失败：检查图层筛选与实体闭合性。'))
  }
  if (extraction.loops.length === 0) {
    return err(importError('DXF entities produced no closed wires', 'DXF 中没有解析出闭合 wire：确认 DXF 包含闭合多段线/圆/闭合轮廓实体。'))
  }
  const wires = wiresFromLoops(kernel, extraction.loops.map((l) => l.curves))
  if (wires.length === 0) {
    return err(importError('DXF entities produced no closed wires', 'DXF 中没有解析出闭合 wire：确认 DXF 包含闭合多段线/圆/闭合轮廓实体。'))
  }
  return ok(wires)
}

/**
 * Import DXF text layer by layer (deprecated shell).
 * @param kernel - BREP engine contract surface.
 * @param text - ASCII DXF text.
 * @param opts - layer selection options.
 * @returns one wire group per selected layer, or a legacy Result error.
 * @deprecated Use `dxfDocumentToContours(doc, { include, exclude })` instead.
 */
export function importDxfLayers(
  kernel: BrepEngineApi,
  text: string,
  opts?: DxfImportLayersOptions,
): Result<Array<{ layer: string; wires: BrepHandle[] }>, BrepError> {
  const include = opts?.include ?? []
  const exclude = opts?.exclude ?? []
  if (include.length > 0 && exclude.length > 0) {
    return err(ioError(
      BrepErrorCode.VALIDATION_FAILED,
      'DXF import: specify either include or exclude, not both',
      undefined,
      undefined,
      'DXF 图层筛选不能同时传 include 与 exclude：只保留其中一个条件。',
    ))
  }
  const ci = opts?.caseInsensitive !== false
  const norm = (s: string): string => (ci ? s.toLowerCase() : s)
  const includeSet = new Set(include.map(norm))
  const excludeSet = new Set(exclude.map(norm))
  const docRes = readDoc(text)
  if (!docRes.ok) return docRes
  let extraction: DxfContourResult
  try {
    extraction = dxfDocumentToContours(docRes.value)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return err(importError(`DXF contour extraction failed: ${msg}`, 'DXF 轮廓抽取失败：检查实体类型与闭合性。'))
  }
  const selected = extraction.byLayer.filter((entry) => {
    const key = norm(entry.layer)
    return include.length > 0 ? includeSet.has(key) : !excludeSet.has(key)
  })
  if (selected.length === 0) {
    return err(importError('DXF import: no DXF layers selected', 'DXF 图层筛选结果为空：检查 include/exclude 与文件里的图层名。'))
  }
  const groups: Array<{ layer: string; wires: BrepHandle[] }> = []
  for (const entry of selected) {
    if (entry.loops.length === 0) continue
    const wires = wiresFromLoops(kernel, entry.loops.map((l) => l.curves))
    if (wires.length > 0) groups.push({ layer: entry.layer, wires })
  }
  if (groups.length === 0) {
    return err(importError('DXF entities produced no closed wires', 'DXF 所选图层没有闭合轮廓：确认实体是闭合多段线、圆或闭合样条。'))
  }
  return ok(groups)
}

/**
 * Import DXF text into outer/hole wire groups (deprecated shell).
 * @param kernel - BREP engine contract surface.
 * @param text - ASCII DXF text.
 * @param layer - optional layer filter.
 * @returns grouped profiles or `DXF_IMPORT_FAILED`.
 * @deprecated Use `dxfDocumentToContours` groups instead.
 */
export function importDxfProfiles(
  kernel: BrepEngineApi,
  text: string,
  layer?: string,
): Result<{ outer: BrepHandle; holes: BrepHandle[] }[], BrepError> {
  const docRes = readDoc(text)
  if (!docRes.ok) return docRes
  let extraction: DxfContourResult
  try {
    extraction = dxfDocumentToContours(docRes.value, layer !== undefined ? { layer } : {})
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return err(importError(`DXF contour extraction failed: ${msg}`, 'DXF 轮廓抽取失败：检查图层筛选与实体闭合性。'))
  }
  const profiles: Array<{ outer: BrepHandle; holes: BrepHandle[] }> = []
  for (const group of extraction.groups) {
    try {
      const outerBp = new Blueprint(group.outer.curves)
      const outer = assembleWire(kernel, 'XY', outerBp)
      const holes = group.holes.map((h) => assembleWire(kernel, 'XY', new Blueprint(h.curves)))
      profiles.push({ outer, holes })
    } catch {
      // Skip malformed profile (legacy behaviour).
    }
  }
  if (profiles.length === 0) {
    return err(importError('DXF wires classified into no profiles', 'DXF 的闭合线无法分类成内外轮廓：检查轮廓是否自交或嵌套关系不明确。'))
  }
  return ok(profiles)
}
