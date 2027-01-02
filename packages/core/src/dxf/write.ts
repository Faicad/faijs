/**
 * dxf — DXF ASCII writer (`doc.toDXF()`).
 *
 * R12 (AC1009) output is the primary, fully supported format: deterministic,
 * handle-free, readable by ezdxf / LibreCAD / AutoCAD. R2000 (AC1015) output
 * is a minimal handle-bearing DXF that adds LWPOLYLINE, SPLINE, lineweight
 * (group 370) and true colour (group 420); R12 output degrades LWPOLYLINE to
 * POLYLINE and samples SPLINEs into POLYLINE vertices. R2000 handles are
 * regenerated deterministically on every write, so the same document always
 * serializes to identical bytes regardless of source handles read from a file.
 *
 * @module
 */
import { radToDeg } from './angles'
import type { DxfDocument } from './document'
import { dxfError, DxfErrorCode } from './errors'
import type { DxfEllipse, DxfEntity, DxfLayer, DxfLinetype, DxfPoint2, DxfPolyVertex, DxfSpline } from './types'

const EOL = '\n'

/**
 * Format a number deterministically without trailing zeros or `-0`.
 * @param v - v
 * @returns string
 */
export function fmtNum(v: number): string {
  if (!Number.isFinite(v)) dxfError(DxfErrorCode.BAD_ARGS, `cannot write non-finite number ${String(v)} to DXF`)
  if (Object.is(v, -0)) return '0'
  const s = v.toFixed(9).replace(/\.?0+$/, '')
  return s === '-0' ? '0' : s
}

function escapeDxfString(s: string): string {
  const cleaned = s.replace(/[\r\n]+/g, ' ')
  let out = ''
  for (const ch of cleaned) {
    const cp = ch.codePointAt(0) as number
    if (cp > 0x7e || cp < 0x20) {
      for (const unit of ch.split('')) {
        const u = unit.charCodeAt(0)
        if (u > 0x7e || u < 0x20) out += `\\U+${u.toString(16).toUpperCase().padStart(4, '0')}`
        else out += unit
      }
    } else {
      out += ch
    }
  }
  return out
}

class DxfOut {
  private readonly buf: string[] = []
  constructor() {}
  pair(code: number, value: string | number): void {
    this.buf.push(String(code), typeof value === 'number' ? fmtNum(value) : value)
  }
  raw(lines: string[]): void {
    this.buf.push(...lines)
  }
  toString(): string {
    return this.buf.join(EOL) + EOL
  }
}

function writeCommon(d: DxfOut, e: DxfEntity): void {
  d.pair(8, e.layer ?? '0')
  if ((e.linetype ?? 'BYLAYER') !== 'BYLAYER') d.pair(6, e.linetype as string)
  if ((e.color ?? 256) !== 256) d.pair(62, e.color as number)
  if (e.invisible) d.pair(60, 1)
}

function writePoint(d: DxfOut, base: number, p: DxfPoint2, z = 0): void {
  d.pair(base, p[0])
  d.pair(base + 10, p[1])
  d.pair(base + 20, z)
}

function ellipsePointAt(e: DxfEllipse, t: number): DxfPoint2 {
  const [cx, cy] = e.center
  const [ax, ay] = e.majorAxis
  const r = e.ratio
  return [cx + ax * Math.cos(t) - ay * r * Math.sin(t), cy + ay * Math.cos(t) + ax * r * Math.sin(t)]
}

function ellipseSweep(e: DxfEllipse): number {
  const raw = e.endParam - e.startParam
  return raw > 1e-12 ? raw : raw + Math.PI * 2
}

function sampleEllipse(e: DxfEllipse): { points: DxfPoint2[]; closed: boolean } {
  const sweep = ellipseSweep(e)
  const full = sweep >= Math.PI * 2 - 1e-12
  const steps = Math.max(2, Math.ceil((Math.abs(sweep) / (Math.PI / 16)) * 2))
  const points: DxfPoint2[] = []
  for (let i = 0; i <= steps; i++) {
    if (full && i === steps) break
    points.push(ellipsePointAt(e, e.startParam + (sweep * i) / steps))
  }
  return { points, closed: full }
}

function writePolylineR12(
  d: DxfOut,
  e: DxfEntity,
  points: DxfPolyVertex[],
  closed: boolean,
  elevation = 0,
  threeD = false,
): void {
  d.pair(0, 'POLYLINE')
  d.pair(66, 1)
  d.pair(70, (closed ? 1 : 0) | (threeD ? 8 : 0))
  writeCommon(d, e)
  d.pair(10, 0)
  d.pair(20, 0)
  d.pair(30, elevation)
  for (const p of points) {
    d.pair(0, 'VERTEX')
    d.pair(8, e.layer ?? '0')
    const z = p.length >= 4 && p[3] !== undefined ? p[3] : elevation
    writePoint(d, 10, [p[0], p[1]], z)
    if (p.length >= 3 && p[2] !== undefined && p[2] !== 0) d.pair(42, p[2])
  }
  d.pair(0, 'SEQEND')
  d.pair(8, e.layer ?? '0')
}

function writeTextR12(
  d: DxfOut,
  e: DxfEntity,
  text: string,
  position: DxfPoint2,
  height: number,
  rotation: number,
  style: string,
  halign = 0,
  valign = 0,
): void {
  d.pair(0, 'TEXT')
  writeCommon(d, e)
  writePoint(d, 10, position)
  d.pair(40, height)
  d.pair(1, escapeDxfString(text))
  if (rotation !== 0) d.pair(50, radToDeg(rotation))
  if (style !== 'STANDARD') d.pair(7, style)
  if (halign !== 0 || valign !== 0) {
    d.pair(72, halign)
    d.pair(73, valign)
    writePoint(d, 11, position)
  }
}

function writeEntityR12(d: DxfOut, e: DxfEntity): void {
  switch (e.type) {
    case 'LINE':
      d.pair(0, 'LINE')
      writeCommon(d, e)
      writePoint(d, 10, e.start)
      writePoint(d, 11, e.end)
      break
    case 'CIRCLE':
      d.pair(0, 'CIRCLE')
      writeCommon(d, e)
      writePoint(d, 10, e.center)
      d.pair(40, e.radius)
      break
    case 'ARC':
      d.pair(0, 'ARC')
      writeCommon(d, e)
      writePoint(d, 10, e.center)
      d.pair(40, e.radius)
      d.pair(50, radToDeg(e.startAngle))
      d.pair(51, radToDeg(e.endAngle))
      break
    case 'ELLIPSE': {
      const sampled = sampleEllipse(e)
      writePolylineR12(
        d,
        e,
        sampled.points.map((p) => [p[0], p[1]] as DxfPolyVertex),
        sampled.closed,
      )
      break
    }
    case 'POINT':
      d.pair(0, 'POINT')
      writeCommon(d, e)
      writePoint(d, 10, e.position)
      break
    case 'POLYLINE':
    case 'LWPOLYLINE':
      writePolylineR12(d, e, e.points, e.closed, e.elevation ?? 0, e.threeD === true)
      break
    case 'SPLINE':
      writePolylineR12(
        d,
        e,
        sampleSpline(e).map((p) => [p[0], p[1]] as DxfPolyVertex),
        e.closed === true,
      )
      break
    case 'TEXT':
      writeTextR12(d, e, e.text, e.position, e.height, e.rotation, e.style, e.halign, e.valign)
      break
    case 'MTEXT': {
      const lines = e.text.split('\\P')
      lines.forEach((line, i) => {
        const pos: DxfPoint2 = [e.position[0], e.position[1] - i * e.height * 1.5]
        writeTextR12(d, e, line, pos, e.height, e.rotation, e.style)
      })
      break
    }
  }
}

function validPoint3(v: unknown): v is number[] {
  return Array.isArray(v) && v.length >= 2 && v.every((n, i) => i >= 3 || (typeof n === 'number' && Number.isFinite(n)))
}

function writeExtPoint(d: DxfOut, name: string, point: number[]): void {
  d.pair(9, name)
  d.pair(10, point[0] ?? 0)
  d.pair(20, point[1] ?? 0)
  d.pair(30, point[2] ?? 0)
}

function writeHeader(d: DxfOut, doc: DxfDocument, handleSeed: number): void {
  d.pair(0, 'SECTION')
  d.pair(2, 'HEADER')
  d.pair(9, '$ACADVER')
  d.pair(1, doc.dxfversion)
  if (doc.acadRelease === 'R2000') {
    d.pair(9, '$HANDSEED')
    d.pair(5, handleSeed.toString(16).toUpperCase())
  }
  d.pair(9, '$INSUNITS')
  d.pair(70, doc.header.INSUNITS ?? 4)
  d.pair(9, '$LTSCALE')
  d.pair(40, doc.header.LTSCALE ?? 1)
  d.pair(9, '$MEASUREMENT')
  d.pair(70, doc.header.MEASUREMENT ?? 1)
  const bounds = doc.bounds()
  const headerMin = doc.header.EXTMIN
  const headerMax = doc.header.EXTMAX
  const minPoint: number[] | null = validPoint3(headerMin)
    ? [headerMin[0], headerMin[1], headerMin[2] ?? 0]
    : bounds
      ? [bounds[0], bounds[1], 0]
      : null
  const maxPoint: number[] | null = validPoint3(headerMax)
    ? [headerMax[0], headerMax[1], headerMax[2] ?? 0]
    : bounds
      ? [bounds[2], bounds[3], 0]
      : null
  if (minPoint) writeExtPoint(d, '$EXTMIN', minPoint)
  if (maxPoint) writeExtPoint(d, '$EXTMAX', maxPoint)
  d.pair(0, 'ENDSEC')
}

function writeLtypeR12(d: DxfOut, lt: DxfLinetype): void {
  d.pair(0, 'LTYPE')
  d.pair(2, lt.name)
  d.pair(70, 0)
  d.pair(3, escapeDxfString(lt.description))
  d.pair(72, 65)
  d.pair(73, lt.pattern.length)
  d.pair(40, lt.pattern.reduce((s, v) => s + Math.abs(v), 0))
  for (const v of lt.pattern) d.pair(49, v)
}

function writeLayerR12(d: DxfOut, layer: DxfLayer): void {
  d.pair(0, 'LAYER')
  d.pair(2, layer.name)
  d.pair(70, layer.flags)
  d.pair(62, layer.off ? -layer.color : layer.color)
  d.pair(6, layer.linetype)
}

function writeTablesR12(d: DxfOut, doc: DxfDocument): void {
  d.pair(0, 'SECTION')
  d.pair(2, 'TABLES')
  const ltypes = doc.linetypes.list()
  d.pair(0, 'TABLE')
  d.pair(2, 'LTYPE')
  d.pair(70, ltypes.length)
  for (const lt of ltypes) writeLtypeR12(d, lt)
  d.pair(0, 'ENDTAB')
  const layers = doc.layers.list()
  d.pair(0, 'TABLE')
  d.pair(2, 'LAYER')
  d.pair(70, layers.length)
  for (const l of layers) writeLayerR12(d, l)
  d.pair(0, 'ENDTAB')
  d.pair(0, 'TABLE')
  d.pair(2, 'STYLE')
  d.pair(70, 1)
  d.pair(0, 'STYLE')
  d.pair(2, 'STANDARD')
  d.pair(70, 0)
  d.pair(40, 0)
  d.pair(41, 1)
  d.pair(50, 0)
  d.pair(71, 0)
  d.pair(42, 2.5)
  d.pair(3, 'txt')
  d.pair(4, '')
  d.pair(0, 'ENDTAB')
  d.pair(0, 'ENDSEC')
}

function hasValidSplineControlData(e: DxfSpline): boolean {
  return e.controlPoints.length >= 2 && e.knots.length === e.controlPoints.length + e.degree + 1
}

/**
 * Evaluate a (rational) B-spline at parameter `t` using de Boor's algorithm.
 * @param e - e
 * @param t - t
 * @returns DxfPoint2
 */
export function evalSpline(e: DxfSpline, t: number): DxfPoint2 {
  if (!hasValidSplineControlData(e)) {
    if (e.fitPoints && e.fitPoints.length >= 2) {
      const pts = e.fitPoints
      const clamped = Math.min(1, Math.max(0, t))
      const pos = clamped * (pts.length - 1)
      const i = Math.min(pts.length - 2, Math.floor(pos))
      const f = pos - i
      return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f]
    }
    dxfError(DxfErrorCode.BAD_ARGS, 'SPLINE has neither valid control points/knots nor fit points', 'Provide controlPoints + consistent knots, or at least two fitPoints.')
  }
  const p = e.degree
  const n = e.controlPoints.length
  const knots = e.knots
  let k = p
  // find knot span
  for (let i = p; i < n; i++) {
    if (t >= knots[i] && t <= knots[i + 1]) {
      k = i
      if (t === knots[i + 1] && i + 1 < n) k = i + 1
    }
  }
  if (k > n - 1) k = n - 1
  const d: Array<[number, number, number]> = []
  for (let j = 0; j <= p; j++) {
    const idx = j + k - p
    const w = e.weights ? e.weights[idx] ?? 1 : 1
    d.push([e.controlPoints[idx][0] * w, e.controlPoints[idx][1] * w, w])
  }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = j + k - p
      const den = knots[i + p - r + 1] - knots[i]
      const alpha = den === 0 ? 0 : (t - knots[i]) / den
      d[j] = [
        (1 - alpha) * d[j - 1][0] + alpha * d[j][0],
        (1 - alpha) * d[j - 1][1] + alpha * d[j][1],
        (1 - alpha) * d[j - 1][2] + alpha * d[j][2],
      ]
    }
  }
  const w = d[p][2] || 1
  return [d[p][0] / w, d[p][1] / w]
}

/**
 * Sample a spline into a polyline (used when degrading SPLINE to R12 POLYLINE).
 * @param e - e
 * @param perSpan - perSpan
 * @returns DxfPoint2[]
 */
export function sampleSpline(e: DxfSpline, perSpan = 12): DxfPoint2[] {
  if (!hasValidSplineControlData(e)) {
    if (e.fitPoints && e.fitPoints.length >= 2) return e.fitPoints.map((p) => [p[0], p[1]] as DxfPoint2)
    dxfError(DxfErrorCode.BAD_ARGS, 'SPLINE has neither valid control points/knots nor fit points', 'Provide controlPoints + consistent knots, or at least two fitPoints.')
  }
  const knots = e.knots
  const p = e.degree
  const n = e.controlPoints.length
  const t0 = knots[p]
  const t1 = knots[n]
  const spans = Math.max(1, n - p)
  const count = Math.max(2, spans * perSpan)
  const pts: DxfPoint2[] = []
  for (let i = 0; i <= count; i++) {
    const t = t0 + ((t1 - t0) * i) / count
    pts.push(evalSpline(e, t))
  }
  return pts
}

/**
 * Write R12 ASCII DXF.
 * @param doc - doc
 * @returns string
 */
function writeR12(doc: DxfDocument): string {
  const d = new DxfOut()
  writeHeader(d, doc, 0)
  writeTablesR12(d, doc)
  d.pair(0, 'SECTION')
  d.pair(2, 'ENTITIES')
  for (const e of doc.modelspace().entities) writeEntityR12(d, e)
  d.pair(0, 'ENDSEC')
  d.pair(0, 'EOF')
  return d.toString()
}

// ---------------------------------------------------------------------------
// R2000 (AC1015) minimal handle-bearing DXF
// ---------------------------------------------------------------------------

class Handles {
  private next = 0x100
  take(): string {
    const h = this.next.toString(16).toUpperCase()
    this.next++
    return h
  }
  peek(): string {
    return this.next.toString(16).toUpperCase()
  }
}

function writeLtypeR2000(d: DxfOut, lt: DxfLinetype, h: Handles, owner: string): void {
  d.pair(0, 'LTYPE')
  d.pair(5, h.take())
  d.pair(330, owner)
  d.pair(100, 'AcDbSymbolTableRecord')
  d.pair(100, 'AcDbLinetypeTableRecord')
  d.pair(2, lt.name)
  d.pair(70, 0)
  d.pair(3, escapeDxfString(lt.description))
  d.pair(72, 65)
  d.pair(73, lt.pattern.length)
  d.pair(40, lt.pattern.reduce((s, v) => s + Math.abs(v), 0))
  for (const v of lt.pattern) d.pair(49, v)
}

function writeLayerR2000(d: DxfOut, layer: DxfLayer, h: Handles, owner: string): void {
  d.pair(0, 'LAYER')
  d.pair(5, h.take())
  d.pair(330, owner)
  d.pair(100, 'AcDbSymbolTableRecord')
  d.pair(100, 'AcDbLayerTableRecord')
  d.pair(2, layer.name)
  d.pair(70, layer.flags)
  d.pair(62, layer.off ? -layer.color : layer.color)
  d.pair(290, layer.plot ? 1 : 0)
  if (layer.trueColor !== undefined) d.pair(420, layer.trueColor)
  d.pair(6, layer.linetype)
  d.pair(370, layer.lineweight)
}

function writeTablesR2000(d: DxfOut, doc: DxfDocument, h: Handles): { mspBlockRecord: string; paperBlockRecord: string } {
  d.pair(0, 'SECTION')
  d.pair(2, 'TABLES')
  const tables: Array<{ name: string; count: number }> = [
    { name: 'LTYPE', count: doc.linetypes.list().length },
    { name: 'LAYER', count: doc.layers.list().length },
    { name: 'STYLE', count: 1 },
    { name: 'BLOCK_RECORD', count: 2 },
  ]
  let mspBlockRecord = ''
  let paperBlockRecord = ''
  for (const t of tables) {
    const tableHandle = h.take()
    d.pair(0, 'TABLE')
    d.pair(2, t.name)
    d.pair(5, tableHandle)
    d.pair(330, '0')
    d.pair(100, 'AcDbSymbolTable')
    d.pair(70, t.count)
    if (t.name === 'LTYPE') {
      for (const lt of doc.linetypes.list()) writeLtypeR2000(d, lt, h, tableHandle)
    } else if (t.name === 'LAYER') {
      for (const l of doc.layers.list()) writeLayerR2000(d, l, h, tableHandle)
    } else if (t.name === 'STYLE') {
      d.pair(0, 'STYLE')
      d.pair(5, h.take())
      d.pair(330, tableHandle)
      d.pair(100, 'AcDbSymbolTableRecord')
      d.pair(100, 'AcDbTextStyleTableRecord')
      d.pair(2, 'STANDARD')
      d.pair(70, 0)
      d.pair(40, 0)
      d.pair(41, 1)
      d.pair(50, 0)
      d.pair(71, 0)
      d.pair(42, 2.5)
      d.pair(3, 'txt')
      d.pair(4, '')
    } else if (t.name === 'BLOCK_RECORD') {
      mspBlockRecord = h.take()
      d.pair(0, 'BLOCK_RECORD')
      d.pair(5, mspBlockRecord)
      d.pair(330, tableHandle)
      d.pair(100, 'AcDbSymbolTableRecord')
      d.pair(100, 'AcDbBlockTableRecord')
      d.pair(2, '*Model_Space')
      paperBlockRecord = h.take()
      d.pair(0, 'BLOCK_RECORD')
      d.pair(5, paperBlockRecord)
      d.pair(330, tableHandle)
      d.pair(100, 'AcDbSymbolTableRecord')
      d.pair(100, 'AcDbBlockTableRecord')
      d.pair(2, '*Paper_Space')
    }
    d.pair(0, 'ENDTAB')
  }
  d.pair(0, 'ENDSEC')
  return { mspBlockRecord, paperBlockRecord }
}

function writeBlocksR2000(d: DxfOut, h: Handles, mspBlockRecord: string, paperBlockRecord: string): void {
  d.pair(0, 'SECTION')
  d.pair(2, 'BLOCKS')
  for (const [name, rec] of [['*Model_Space', mspBlockRecord], ['*Paper_Space', paperBlockRecord]] as Array<[string, string]>) {
    d.pair(0, 'BLOCK')
    d.pair(5, h.take())
    d.pair(330, rec)
    d.pair(100, 'AcDbEntity')
    d.pair(8, '0')
    d.pair(100, 'AcDbBlockBegin')
    d.pair(2, name)
    d.pair(70, 0)
    d.pair(10, 0)
    d.pair(20, 0)
    d.pair(30, 0)
    d.pair(3, name)
    d.pair(1, '')
    d.pair(0, 'ENDBLK')
    d.pair(5, h.take())
    d.pair(330, rec)
    d.pair(100, 'AcDbEntity')
    d.pair(8, '0')
    d.pair(100, 'AcDbBlockEnd')
  }
  d.pair(0, 'ENDSEC')
}

function writeEntityR2000(d: DxfOut, e: DxfEntity, h: Handles, owner: string): void {
  // Handles are always regenerated in deterministic write order; the source
  // `e.handle` read from a file is informational only and never reused.
  d.pair(0, e.type)
  d.pair(5, h.take())
  d.pair(330, owner)
  d.pair(100, 'AcDbEntity')
  writeCommon(d, e)
  if (e.trueColor !== undefined) d.pair(420, e.trueColor)
  if (e.lineweight !== undefined && e.lineweight !== -1) d.pair(370, e.lineweight)
  switch (e.type) {
    case 'LINE':
      d.pair(100, 'AcDbLine')
      writePoint(d, 10, e.start)
      writePoint(d, 11, e.end)
      break
    case 'CIRCLE':
      d.pair(100, 'AcDbCircle')
      writePoint(d, 10, e.center)
      d.pair(40, e.radius)
      break
    case 'ARC':
      d.pair(100, 'AcDbCircle')
      writePoint(d, 10, e.center)
      d.pair(40, e.radius)
      d.pair(100, 'AcDbArc')
      d.pair(50, radToDeg(e.startAngle))
      d.pair(51, radToDeg(e.endAngle))
      break
    case 'ELLIPSE':
      d.pair(100, 'AcDbEllipse')
      writePoint(d, 10, e.center)
      writePoint(d, 11, e.majorAxis)
      d.pair(210, e.extrusion?.[0] ?? 0)
      d.pair(220, e.extrusion?.[1] ?? 0)
      d.pair(230, e.extrusion?.[2] ?? 1)
      d.pair(40, e.ratio)
      d.pair(41, e.startParam)
      d.pair(42, e.endParam)
      break
    case 'POINT':
      d.pair(100, 'AcDbPoint')
      writePoint(d, 10, e.position)
      break
    case 'LWPOLYLINE': {
      d.pair(100, 'AcDbPolyline')
      d.pair(90, e.points.length)
      d.pair(70, e.closed ? 1 : 0)
      const zFromVerts = e.points.find((p) => p.length >= 4 && p[3] !== undefined)?.[3]
      const elevation = e.elevation ?? zFromVerts ?? 0
      if (elevation !== 0 || e.threeD === true) d.pair(38, elevation)
      for (const p of e.points) {
        d.pair(10, p[0])
        d.pair(20, p[1])
        if (p.length >= 3 && p[2] !== undefined && p[2] !== 0) d.pair(42, p[2])
      }
      break
    }
    case 'POLYLINE': {
      const threeD = e.threeD === true
      d.pair(100, threeD ? 'AcDb3dPolyline' : 'AcDb2dPolyline')
      d.pair(66, 1)
      d.pair(70, (e.closed ? 1 : 0) | (threeD ? 8 : 0))
      writePoint(d, 10, [0, 0], e.elevation ?? 0)
      for (const p of e.points) {
        d.pair(0, 'VERTEX')
        d.pair(5, h.take())
        d.pair(330, owner)
        d.pair(100, 'AcDbEntity')
        d.pair(8, e.layer ?? '0')
        d.pair(100, 'AcDbVertex')
        d.pair(100, threeD ? 'AcDb3dPolylineVertex' : 'AcDb2dVertex')
        const z = p.length >= 4 && p[3] !== undefined ? p[3] : e.elevation ?? 0
        writePoint(d, 10, [p[0], p[1]], z)
        if (p.length >= 3 && p[2] !== undefined && p[2] !== 0) d.pair(42, p[2])
      }
      d.pair(0, 'SEQEND')
      d.pair(5, h.take())
      d.pair(330, owner)
      d.pair(100, 'AcDbEntity')
      d.pair(8, e.layer ?? '0')
      break
    }
    case 'SPLINE': {
      d.pair(100, 'AcDbSpline')
      d.pair(210, 0)
      d.pair(220, 0)
      d.pair(230, 1)
      const hasCtrl = hasValidSplineControlData(e)
      const fit = e.fitPoints && e.fitPoints.length >= 2 ? e.fitPoints : undefined
      if (!hasCtrl && !fit) {
        dxfError(DxfErrorCode.BAD_ARGS, 'SPLINE has neither valid control points/knots nor fit points', 'Provide controlPoints + consistent knots, or at least two fitPoints.')
      }
      const flags = 8 | (e.closed === true ? 1 : 0)
      d.pair(70, flags)
      d.pair(71, e.degree)
      if (hasCtrl) {
        d.pair(72, e.knots.length)
        d.pair(73, e.controlPoints.length)
        d.pair(74, fit ? fit.length : 0)
        d.pair(42, 1e-10)
        d.pair(43, 1e-10)
        for (const k of e.knots) d.pair(40, k)
        if (e.weights) for (const w of e.weights) d.pair(41, w)
        for (const p of e.controlPoints) writePoint(d, 10, p)
        if (fit) {
          d.pair(75, 1)
          d.pair(44, 1e-10)
          for (const p of fit) writePoint(d, 11, p)
        }
      } else {
        d.pair(72, 0)
        d.pair(73, 0)
        d.pair(74, fit ? fit.length : 0)
        d.pair(75, 1)
        d.pair(42, 1e-10)
        d.pair(43, 1e-10)
        d.pair(44, 1e-10)
        for (const p of fit ?? []) writePoint(d, 11, p)
      }
      break
    }
    case 'TEXT':
      d.pair(100, 'AcDbText')
      writePoint(d, 10, e.position)
      d.pair(40, e.height)
      d.pair(1, escapeDxfString(e.text))
      if (e.rotation !== 0) d.pair(50, radToDeg(e.rotation))
      if (e.style !== 'STANDARD') d.pair(7, e.style)
      if (e.halign !== 0) d.pair(72, e.halign)
      if (e.halign !== 0 || e.valign !== 0) writePoint(d, 11, e.position)
      d.pair(100, 'AcDbText')
      if (e.valign !== 0) d.pair(73, e.valign)
      break
    case 'MTEXT':
      d.pair(100, 'AcDbMText')
      writePoint(d, 10, e.position)
      d.pair(40, e.height)
      d.pair(41, e.width)
      d.pair(71, e.attachment)
      if (e.rotation !== 0) d.pair(50, radToDeg(e.rotation))
      d.pair(1, escapeDxfString(e.text))
      if (e.style !== 'STANDARD') d.pair(7, e.style)
      break
  }
}

/**
 * Serialize a document to DXF ASCII text.
 *
 * Exported for library users; scripts call `doc.toDXF()`.
 * @param doc - doc
 * @returns string
 */
export function writeDXF(doc: DxfDocument): string {
  if (doc.dxfversion === 'AC1009') return writeR12(doc)
  return writeR2000(doc)
}

/**
 * @param doc - doc
 * @returns string
 * @internal full R2000 writer (kept separate to precompute $HANDSEED).
 */
function writeR2000(doc: DxfDocument): string {
  const h = new Handles()
  const body = new DxfOut()
  const { mspBlockRecord, paperBlockRecord } = writeTablesR2000(body, doc, h)
  writeBlocksR2000(body, h, mspBlockRecord, paperBlockRecord)
  body.pair(0, 'SECTION')
  body.pair(2, 'ENTITIES')
  for (const e of doc.modelspace().entities) writeEntityR2000(body, e, h, mspBlockRecord)
  body.pair(0, 'ENDSEC')
  const dictRoot = h.take()
  const dictGroup = h.take()
  body.pair(0, 'SECTION')
  body.pair(2, 'OBJECTS')
  body.pair(0, 'DICTIONARY')
  body.pair(5, dictRoot)
  body.pair(330, '0')
  body.pair(100, 'AcDbDictionary')
  body.pair(281, 1)
  body.pair(3, 'ACAD_GROUP')
  body.pair(350, dictGroup)
  body.pair(0, 'DICTIONARY')
  body.pair(5, dictGroup)
  body.pair(330, dictRoot)
  body.pair(100, 'AcDbDictionary')
  body.pair(281, 1)
  body.pair(0, 'ENDSEC')
  body.pair(0, 'EOF')
  const head = new DxfOut()
  writeHeader(head, doc, parseInt(h.peek(), 16))
  const classes = new DxfOut()
  classes.pair(0, 'SECTION')
  classes.pair(2, 'CLASSES')
  classes.pair(0, 'ENDSEC')
  return head.toString() + classes.toString() + body.toString()
}
