/**
 * dxf — DXF ASCII reader (`dxf.readDXF(text)`).
 *
 * Reads R12 (AC1009) through R2018 (AC1032) ASCII DXF documents into the
 * {@link DxfDocument} model (the model itself is normalized to the R2000
 * output subset). Supported entities: LINE, CIRCLE, ARC, ELLIPSE, POINT,
 * POLYLINE (+VERTEX/SEQEND), LWPOLYLINE, SPLINE, TEXT and MTEXT. INSERT
 * references are expanded using BLOCKS definitions (including nested blocks,
 * MINSERT arrays and non-uniform scaling). Unsupported entities (HATCH,
 * DIMENSION, 3DFACE, ...) are skipped and reported in `doc.warnings` (or raise
 * `E_DXF_UNSUPPORTED_ENTITY` in strict mode).
 *
 * @module
 */
import { DxfDocument, STANDARD_LINETYPES, clampedUniformKnots, degToRad } from './document'
import { dxfError, DxfErrorCode } from './errors'
import type {
  DxfArc,
  DxfAttribs,
  DxfCircle,
  DxfEllipse,
  DxfEntity,
  DxfEntityType,
  DxfLayer,
  DxfLine,
  DxfLwpolyline,
  DxfMText,
  DxfPoint,
  DxfPoint2,
  DxfPolyline,
  DxfPolyVertex,
  DxfReadWarning,
  DxfSourceAcadRelease,
  DxfSpline,
  DxfText,
  ReadDxfOptions,
} from './types'

interface Pair {
  code: number
  value: string
  line: number
}

const SUPPORTED_ENTITIES = new Set<string>([
  'LINE',
  'CIRCLE',
  'ARC',
  'ELLIPSE',
  'POINT',
  'POLYLINE',
  'LWPOLYLINE',
  'SPLINE',
  'TEXT',
  'MTEXT',
])

const ACCEPTED_ACAD_RELEASES: ReadonlySet<string> = new Set<DxfSourceAcadRelease>([
  'AC1009',
  'AC1015',
  'AC1018',
  'AC1021',
  'AC1024',
  'AC1027',
  'AC1032',
])

function toText(input: string | Uint8Array, encoding?: string): string {
  if (typeof input === 'string') return input
  if (input instanceof Uint8Array) {
    try {
      return new TextDecoder(encoding ?? 'utf-8', { fatal: false }).decode(input)
    } catch {
      dxfError(DxfErrorCode.BAD_ARGS, `unsupported text encoding "${String(encoding)}"`, 'Pass the DXF as a JS string or use UTF-8 bytes.')
    }
  }
  dxfError(DxfErrorCode.BAD_ARGS, 'readDXF expects the DXF text as a string or Uint8Array', 'Read the file and pass its text content.')
}

function tokenize(text: string): Pair[] {
  const raw = text.split(/\r\n|\n|\r/)
  const pairs: Pair[] = []
  let i = 0
  while (i < raw.length) {
    const codeLine = raw[i].trim()
    if (codeLine === '') {
      i++
      continue
    }
    const code = Number(codeLine)
    if (!Number.isInteger(code)) {
      dxfError(DxfErrorCode.BAD_SYNTAX, `invalid group code "${codeLine}" at line ${i + 1}`, 'Group code lines must be integers.')
    }
    if (i + 1 >= raw.length) {
      dxfError(DxfErrorCode.BAD_SYNTAX, `group code ${code} at line ${i + 1} has no value line`, 'The DXF text is truncated.')
    }
    pairs.push({ code, value: raw[i + 1], line: i + 2 })
    i += 2
  }
  return pairs
}

function num(p: Pair | undefined, what: string): number {
  if (!p) dxfError(DxfErrorCode.BAD_SYNTAX, `missing ${what}`, 'The DXF entity is incomplete.')
  const v = Number(p.value.trim())
  if (!Number.isFinite(v)) dxfError(DxfErrorCode.BAD_SYNTAX, `invalid number "${p.value}" for ${what} at line ${p.line}`, 'Expected a finite number.')
  return v
}

function optionalNum(p: Pair | undefined): number | undefined {
  if (!p) return undefined
  const v = Number(p.value.trim())
  return Number.isFinite(v) ? v : undefined
}

function warn(doc: DxfDocument, strict: boolean | undefined, w: DxfReadWarning): void {
  if (strict && w.code === DxfErrorCode.UNSUPPORTED_ENTITY) {
    dxfError(w.code as DxfErrorCode, w.message, 'Remove strict mode or drop the unsupported item.', { entityType: w.entityType, handle: w.handle, line: w.line })
  }
  doc.warnings.push(w)
}

function decodeDxfText(s: string): string {
  return s.replace(/\\U\+([0-9A-Fa-f]{4})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
}

function readHeaderVar(pairs: Pair[], name: string): string | undefined {
  for (let i = 0; i + 1 < pairs.length; i++) {
    if (pairs[i].code === 9 && pairs[i].value.trim() === name) {
      for (let j = i + 1; j < pairs.length && pairs[j].code !== 9; j++) {
        if (pairs[j].code === 1 || pairs[j].code === 3 || pairs[j].code === 5) return pairs[j].value.trim()
      }
      return undefined
    }
  }
  return undefined
}

function readHeader(doc: DxfDocument, pairs: Pair[], start: number, end: number): void {
  let i = start
  while (i < end) {
    if (pairs[i].code !== 9) {
      i++
      continue
    }
    const rawName = pairs[i].value.trim()
    const name = rawName.startsWith('$') ? rawName.slice(1) : rawName
    i++
    const values: Pair[] = []
    while (i < end && pairs[i].code !== 9) {
      values.push(pairs[i])
      i++
    }
    if (!name || values.length === 0) continue
    // Point/vector head variables (10/20/30, 11/21/31, ...) become number arrays.
    let point: number[] | null = null
    for (let base = 10; base <= 18 && !point; base++) {
      const xp = values.find((p) => p.code === base)
      const yp = values.find((p) => p.code === base + 10)
      if (xp && yp) {
        const x = optionalNum(xp)
        const y = optionalNum(yp)
        if (x !== undefined && y !== undefined) {
          const zp = values.find((p) => p.code === base + 20)
          point = [x, y, optionalNum(zp) ?? 0]
        }
      }
    }
    if (point) {
      doc.header[name] = point
      continue
    }
    const nums: number[] = []
    let str: string | undefined
    for (const p of values) {
      const c = p.code
      if ((c >= 10 && c <= 59) || (c >= 60 && c <= 79) || (c >= 90 && c <= 99) || (c >= 170 && c <= 179)) {
        const v = optionalNum(p)
        if (v !== undefined) nums.push(v)
      } else if (c === 1 || c === 3 || c === 5) {
        if (str === undefined) str = p.value
      }
    }
    if (nums.length > 1) doc.header[name] = nums
    else if (nums.length === 1) doc.header[name] = nums[0]
    else if (str !== undefined) doc.header[name] = str
  }
}

function ensureLinetype(doc: DxfDocument, name: string, warnings: boolean, strict?: boolean): string {
  const upper = name.toUpperCase()
  if (upper === 'BYLAYER' || upper === 'BYBLOCK' || doc.linetypes.has(upper)) return upper
  const std = STANDARD_LINETYPES.find((lt) => lt.name === upper)
  if (std) {
    doc.linetypes.add(std.name, { description: std.description, pattern: std.pattern })
    if (warnings) warn(doc, strict, { code: DxfErrorCode.UNSUPPORTED_GROUP, message: `linetype "${name}" was referenced but not defined; using standard pattern` })
  } else {
    doc.linetypes.add(upper, { description: '', pattern: [] })
    if (warnings) warn(doc, strict, { code: DxfErrorCode.UNSUPPORTED_GROUP, message: `linetype "${name}" was referenced but not defined; treated as continuous` })
  }
  return upper
}

function ensureLayer(doc: DxfDocument, name: string, strict?: boolean): void {
  if (doc.layers.has(name)) return
  ensureLinetype(doc, 'CONTINUOUS', false, strict)
  doc.layers.add(name, { color: 7, linetype: 'CONTINUOUS', lineweight: -3 })
  warn(doc, strict, { code: DxfErrorCode.UNSUPPORTED_GROUP, message: `layer "${name}" was referenced but not defined; added a default layer` })
}

function readTables(doc: DxfDocument, pairs: Pair[], start: number, end: number, strict?: boolean): void {
  let i = start
  while (i < end) {
    const p = pairs[i]
    if (p.code === 0 && p.value.trim().toUpperCase() === 'TABLE') {
      const namePair = pairs[i + 1]
      const tableName = namePair && namePair.code === 2 ? namePair.value.trim().toUpperCase() : ''
      i += 2
      // skip table header until first record (next 0)
      while (i < end && !(pairs[i].code === 0 && pairs[i].value.trim() !== '')) i++
      if (tableName === 'LTYPE') {
        while (i < end && !(pairs[i].code === 0 && pairs[i].value.trim().toUpperCase() === 'ENDTAB')) {
          if (!(pairs[i].code === 0 && pairs[i].value.trim().toUpperCase() === 'LTYPE')) {
            i++
            continue
          }
          i++
          let name = ''
          let desc = ''
          const pattern: number[] = []
          while (i < end && pairs[i].code !== 0) {
            const q = pairs[i]
            if (q.code === 2) name = q.value.trim().toUpperCase()
            else if (q.code === 3) desc = q.value
            else if (q.code === 49) {
              const v = optionalNum(q)
              if (v !== undefined) pattern.push(v)
            }
            i++
          }
          if (name && !doc.linetypes.has(name)) doc.linetypes.add(name, { description: desc, pattern })
          else if (name) doc.linetypes._replace({ name, description: desc, pattern })
        }
      } else if (tableName === 'LAYER') {
        while (i < end && !(pairs[i].code === 0 && pairs[i].value.trim().toUpperCase() === 'ENDTAB')) {
          if (!(pairs[i].code === 0 && pairs[i].value.trim().toUpperCase() === 'LAYER')) {
            i++
            continue
          }
          i++
          let name = ''
          let flags = 0
          let color = 7
          let off = false
          let linetype = 'CONTINUOUS'
          let lineweight = -3
          let plot = true
          let trueColor: number | undefined
          while (i < end && pairs[i].code !== 0) {
            const q = pairs[i]
            if (q.code === 2) name = q.value.trim()
            else if (q.code === 70) flags = optionalNum(q) ?? 0
            else if (q.code === 62) {
              const rawColor = optionalNum(q) ?? 7
              off = rawColor < 0
              color = Math.abs(rawColor)
            } else if (q.code === 290) plot = (optionalNum(q) ?? 1) !== 0
            else if (q.code === 6) linetype = q.value.trim()
            else if (q.code === 370) lineweight = optionalNum(q) ?? -3
            else if (q.code === 420) trueColor = optionalNum(q)
            i++
          }
          if (name) {
            const lt = ensureLinetype(doc, linetype, true, strict)
            const rec: DxfLayer = {
              name,
              color,
              ...(trueColor !== undefined ? { trueColor } : {}),
              linetype: lt,
              lineweight,
              plot,
              off,
              flags,
            }
            doc.layers._replace(rec)
          }
        }
      } else {
        // skip unsupported table
        while (i < end && !(pairs[i].code === 0 && pairs[i].value.trim().toUpperCase() === 'ENDTAB')) i++
      }
      if (i < end) i++ // ENDTAB
      continue
    }
    i++
  }
}

interface RawEntity {
  type: string
  startLine: number
  pairs: Pair[]
  vertices?: RawEntity[]
}

/** Read one entity starting at `pairs[i].value === type`; advances i past its pairs. */
function collectEntity(pairs: Pair[], i: number, end: number): { raw: RawEntity; next: number } {
  const type = pairs[i].value.trim().toUpperCase()
  const startLine = pairs[i].line
  const body: Pair[] = []
  i++
  while (i < end && !(pairs[i].code === 0)) {
    body.push(pairs[i])
    i++
  }
  const raw: RawEntity = { type, startLine, pairs: body }
  if (type === 'POLYLINE') {
    const verts: RawEntity[] = []
    while (i < end && pairs[i].code === 0) {
      const t = pairs[i].value.trim().toUpperCase()
      if (t === 'VERTEX') {
        const r = collectEntity(pairs, i, end)
        verts.push(r.raw)
        i = r.next
      } else if (t === 'SEQEND') {
        const r = collectEntity(pairs, i, end)
        i = r.next
        break
      } else {
        break
      }
    }
    raw.vertices = verts
  }
  return { raw, next: i }
}

function attrOf(raw: RawEntity, code: number): Pair | undefined {
  return raw.pairs.find((p) => p.code === code)
}

function handleOf(raw: RawEntity): string | undefined {
  const p = attrOf(raw, 5)
  return p ? p.value.trim() : undefined
}

function commonAttribs(doc: DxfDocument, raw: RawEntity, strict?: boolean): DxfAttribs {
  const layerPair = attrOf(raw, 8)
  const layer = layerPair ? layerPair.value.trim() : '0'
  ensureLayer(doc, layer, strict)
  const ltPair = attrOf(raw, 6)
  const linetype = ltPair ? ensureLinetype(doc, ltPair.value.trim(), true, strict) : 'BYLAYER'
  const colorPair = attrOf(raw, 62)
  const color = colorPair ? Math.abs(optionalNum(colorPair) ?? 256) : 256
  const lwPair = attrOf(raw, 370)
  const lineweight = lwPair ? optionalNum(lwPair) ?? -1 : -1
  const tcPair = attrOf(raw, 420)
  const trueColor = tcPair ? optionalNum(tcPair) : undefined
  const ltsPair = attrOf(raw, 48)
  const lineTypeScale = ltsPair ? optionalNum(ltsPair) : undefined
  const invPair = attrOf(raw, 60)
  const invisible = invPair ? (optionalNum(invPair) ?? 0) !== 0 : undefined
  return {
    layer,
    linetype,
    color,
    lineweight,
    ...(trueColor !== undefined ? { trueColor } : {}),
    ...(lineTypeScale !== undefined ? { lineTypeScale } : {}),
    ...(invisible !== undefined ? { invisible } : {}),
  }
}

function firstPoint(raw: RawEntity, code: number): DxfPoint2 {
  const x = num(attrOf(raw, code), `${raw.type} group ${code}`)
  const y = num(attrOf(raw, code + 10), `${raw.type} group ${code + 10}`)
  return [x, y]
}

function repeatedPoints(raw: RawEntity, base: number): DxfPoint2[] {
  const out: DxfPoint2[] = []
  let cur: DxfPoint2 | null = null
  for (const p of raw.pairs) {
    if (p.code === base) {
      if (cur) out.push(cur)
      cur = [num(p, `${raw.type} group ${base}`), 0]
    } else if (p.code === base + 10 && cur) {
      cur[1] = num(p, `${raw.type} group ${base + 10}`)
    }
  }
  if (cur) out.push(cur)
  return out
}

interface OcsInfo {
  present: boolean
  nonDefault: boolean
  extrusion: [number, number, number]
}

function ocsInfo(raw: RawEntity): OcsInfo {
  const xp = attrOf(raw, 210)
  const yp = attrOf(raw, 220)
  const zp = attrOf(raw, 230)
  const present = Boolean(xp || yp || zp)
  const x = optionalNum(xp) ?? 0
  const y = optionalNum(yp) ?? 0
  const z = optionalNum(zp) ?? 1
  const nonDefault = Math.abs(x) > 1e-9 || Math.abs(y) > 1e-9 || Math.abs(z - 1) > 1e-9
  return { present, nonDefault, extrusion: [x, y, z] }
}

function readEntityWarning(doc: DxfDocument, strict: boolean | undefined, raw: RawEntity, code: string, message: string, blockName?: string): void {
  const handle = handleOf(raw)
  warn(doc, strict, {
    code,
    message: blockName ? `${message} (in block "${blockName}")` : message,
    entityType: raw.type,
    ...(handle ? { handle } : {}),
    line: raw.startLine,
  })
}

function parseRawEntity(doc: DxfDocument, raw: RawEntity, strict?: boolean, blockName?: string): DxfEntity | undefined {
  if (raw.type === 'SEQEND' || raw.type === 'VERTEX') return undefined
  if (raw.type === 'ATTRIB' || raw.type === 'ATTDEF') {
    if (blockName) readEntityWarning(doc, strict, raw, DxfErrorCode.UNSUPPORTED_ENTITY, `unsupported DXF entity ${raw.type} skipped`, blockName)
    return undefined
  }
  if (!SUPPORTED_ENTITIES.has(raw.type)) {
    readEntityWarning(doc, strict, raw, DxfErrorCode.UNSUPPORTED_ENTITY, `unsupported DXF entity ${raw.type} skipped`, blockName)
    return undefined
  }
  const ocs = ocsInfo(raw)
  if (raw.type !== 'ELLIPSE' && ocs.nonDefault) {
    readEntityWarning(doc, strict, raw, DxfErrorCode.UNSUPPORTED_OCS, `non-default OCS extrusion (210/220/230) is not supported; ${raw.type} skipped`, blockName)
    return undefined
  }
  const attribs = commonAttribs(doc, raw, strict)
  const handle = handleOf(raw)
  const finish = <T extends { handle?: string }>(e: T): T => {
    if (handle) e.handle = handle
    return e
  }
  switch (raw.type as DxfEntityType) {
    case 'LINE':
      return finish<DxfLine>({ type: 'LINE', ...attribs, start: firstPoint(raw, 10), end: firstPoint(raw, 11) })
    case 'CIRCLE':
      return finish<DxfCircle>({ type: 'CIRCLE', ...attribs, center: firstPoint(raw, 10), radius: num(attrOf(raw, 40), 'CIRCLE radius') })
    case 'ARC':
      return finish<DxfArc>({
        type: 'ARC',
        ...attribs,
        center: firstPoint(raw, 10),
        radius: num(attrOf(raw, 40), 'ARC radius'),
        startAngle: degToRad(num(attrOf(raw, 50), 'ARC start angle')),
        endAngle: degToRad(num(attrOf(raw, 51), 'ARC end angle')),
      })
    case 'ELLIPSE': {
      const center = firstPoint(raw, 10)
      const majorAxis = firstPoint(raw, 11)
      const ratio = num(attrOf(raw, 40), 'ELLIPSE ratio')
      if (!(ratio > 0 && ratio <= 1) || Math.hypot(majorAxis[0], majorAxis[1]) <= 0) {
        readEntityWarning(doc, strict, raw, DxfErrorCode.BAD_SYNTAX, 'invalid ELLIPSE major axis / ratio; entity skipped', blockName)
        return undefined
      }
      const startParam = optionalNum(attrOf(raw, 41)) ?? 0
      const endParam = optionalNum(attrOf(raw, 42)) ?? Math.PI * 2
      if (ocs.nonDefault) {
        readEntityWarning(doc, strict, raw, DxfErrorCode.UNSUPPORTED_OCS, 'ELLIPSE with non-default extrusion kept in XY plane; extrusion preserved for diagnostics', blockName)
      }
      return finish<DxfEllipse>({
        type: 'ELLIPSE',
        ...attribs,
        center,
        majorAxis,
        ratio,
        startParam,
        endParam,
        ...(ocs.nonDefault ? { extrusion: ocs.extrusion } : {}),
      })
    }
    case 'POINT':
      return finish<DxfPoint>({ type: 'POINT', ...attribs, position: firstPoint(raw, 10) })
    case 'LWPOLYLINE': {
      const points: DxfPolyVertex[] = []
      let cur: DxfPolyVertex | null = null
      for (const p of raw.pairs) {
        if (p.code === 10) {
          if (cur) points.push(cur)
          cur = [num(p, 'LWPOLYLINE vertex x'), 0]
        } else if (p.code === 20 && cur) {
          cur[1] = num(p, 'LWPOLYLINE vertex y')
        } else if (p.code === 42 && cur) {
          const b = optionalNum(p)
          if (b !== undefined && b !== 0) cur[2] = b
        }
      }
      if (cur) points.push(cur)
      const flagPair = attrOf(raw, 70)
      const flags = optionalNum(flagPair) ?? 0
      // Missing group 70 means closed (legacy default); explicit 70 bit 0 = 0 means open.
      const closed = flagPair === undefined ? true : (flags & 1) !== 0
      const elev = optionalNum(attrOf(raw, 38))
      const elevation = elev !== undefined && elev !== 0 ? elev : undefined
      return finish<DxfLwpolyline>({
        type: 'LWPOLYLINE',
        ...attribs,
        points,
        closed,
        ...(elevation !== undefined ? { elevation } : {}),
      })
    }
    case 'POLYLINE': {
      const flagPair = attrOf(raw, 70)
      const flags = optionalNum(flagPair) ?? 0
      const closed = flagPair === undefined ? true : (flags & 1) !== 0
      const threeD = (flags & 8) !== 0
      const headElev = optionalNum(attrOf(raw, 30))
      const elevation = headElev !== undefined && headElev !== 0 ? headElev : undefined
      const points: DxfPolyVertex[] = []
      for (const v of raw.vertices ?? []) {
        const x = num(attrOf(v, 10), 'VERTEX x')
        const y = num(attrOf(v, 20), 'VERTEX y')
        const z = optionalNum(attrOf(v, 30))
        const b = optionalNum(attrOf(v, 42))
        const useZ = threeD || (z !== undefined && z !== 0)
        if (useZ) points.push([x, y, b ?? 0, z ?? 0])
        else if (b !== undefined && b !== 0) points.push([x, y, b])
        else points.push([x, y])
      }
      return finish<DxfPolyline>({
        type: 'POLYLINE',
        ...attribs,
        points,
        closed,
        ...(elevation !== undefined ? { elevation } : {}),
        ...(threeD ? { threeD: true } : {}),
      })
    }
    case 'SPLINE': {
      const ctrl = repeatedPoints(raw, 10)
      const fit = repeatedPoints(raw, 11)
      const knots: number[] = []
      const weights: number[] = []
      for (const p of raw.pairs) {
        if (p.code === 40) {
          const v = optionalNum(p)
          if (v !== undefined) knots.push(v)
        } else if (p.code === 41) {
          const v = optionalNum(p)
          if (v !== undefined) weights.push(v)
        }
      }
      const rawDegree = optionalNum(attrOf(raw, 71))
      const flags = optionalNum(attrOf(raw, 70)) ?? 0
      const closed = (flags & 1) !== 0
      if (ctrl.length >= 2) {
        let degree = rawDegree ?? Math.min(3, ctrl.length - 1)
        if (!Number.isInteger(degree) || degree < 1 || degree >= ctrl.length) {
          readEntityWarning(doc, strict, raw, DxfErrorCode.SPLINE_BAD_KNOTS, `SPLINE degree ${String(degree)} is invalid; clamped to ${Math.min(3, ctrl.length - 1)}`, blockName)
          degree = Math.min(3, ctrl.length - 1)
        }
        const expected = ctrl.length + degree + 1
        let useKnots = knots
        if (knots.length !== expected) {
          readEntityWarning(
            doc,
            strict,
            raw,
            DxfErrorCode.SPLINE_BAD_KNOTS,
            `SPLINE knots length ${knots.length} does not match controlPoints.length + degree + 1 (${expected}); regenerated clamped uniform knots`,
            blockName,
          )
          useKnots = clampedUniformKnots(ctrl.length, degree)
        }
        let useWeights: number[] | undefined
        if (weights.length > 0) {
          if (weights.length === ctrl.length && weights.every((w) => w > 0)) useWeights = weights
          else {
            readEntityWarning(
              doc,
              strict,
              raw,
              DxfErrorCode.SPLINE_BAD_WEIGHTS,
              `SPLINE weights length ${weights.length} does not match controlPoints.length (${ctrl.length}) or contains non-positive values; weights dropped`,
              blockName,
            )
          }
        }
        const useFit = fit.length >= 2 ? fit : undefined
        if (fit.length === 1) {
          readEntityWarning(doc, strict, raw, DxfErrorCode.UNSUPPORTED_GROUP, 'SPLINE has only one fit point; fitPoints ignored', blockName)
        }
        return finish<DxfSpline>({
          type: 'SPLINE',
          ...attribs,
          controlPoints: ctrl,
          degree,
          knots: useKnots,
          ...(useWeights ? { weights: useWeights } : {}),
          ...(useFit ? { fitPoints: useFit } : {}),
          ...(closed ? { closed: true } : {}),
        })
      }
      if (fit.length >= 2) {
        let degree = rawDegree ?? 3
        if (!Number.isInteger(degree) || degree < 1) {
          readEntityWarning(doc, strict, raw, DxfErrorCode.SPLINE_BAD_KNOTS, `fit-only SPLINE degree ${String(degree)} is invalid; using 3`, blockName)
          degree = 3
        }
        readEntityWarning(doc, strict, raw, DxfErrorCode.SPLINE_FIT_ONLY, 'SPLINE has fit points only; stored with controlPoints=[] (fit-polygon sampling)', blockName)
        return finish<DxfSpline>({
          type: 'SPLINE',
          ...attribs,
          controlPoints: [],
          degree,
          knots: [],
          fitPoints: fit,
          ...(closed ? { closed: true } : {}),
        })
      }
      readEntityWarning(doc, strict, raw, DxfErrorCode.UNSUPPORTED_ENTITY, `SPLINE has no usable control points or fit points; entity skipped`, blockName)
      return undefined
    }
    case 'TEXT': {
      const text = decodeDxfText(attrOf(raw, 1)?.value ?? '')
      const halign = optionalNum(attrOf(raw, 72)) ?? 0
      const valign = optionalNum(attrOf(raw, 73)) ?? 0
      const p2 = attrOf(raw, 11)
      const pos: DxfPoint2 = (halign !== 0 || valign !== 0) && p2 ? firstPoint(raw, 11) : firstPoint(raw, 10)
      return finish<DxfText>({
        type: 'TEXT',
        ...attribs,
        text,
        position: pos,
        height: optionalNum(attrOf(raw, 40)) ?? 3.5,
        rotation: degToRad(optionalNum(attrOf(raw, 50)) ?? 0),
        style: attrOf(raw, 7)?.value.trim() ?? 'STANDARD',
        halign,
        valign,
      })
    }
    case 'MTEXT': {
      const chunk3 = raw.pairs.filter((p) => p.code === 3).map((p) => p.value).join('')
      const tail = attrOf(raw, 1)?.value ?? ''
      const text = decodeDxfText(chunk3 + tail)
      const height = optionalNum(attrOf(raw, 40)) ?? 3.5
      const width = optionalNum(attrOf(raw, 41)) ?? 0
      const rotation = degToRad(optionalNum(attrOf(raw, 50)) ?? 0)
      const attachment = optionalNum(attrOf(raw, 71)) ?? 1
      if (!(height > 0) || width < 0 || !Number.isInteger(attachment) || attachment < 1 || attachment > 9) {
        readEntityWarning(doc, strict, raw, DxfErrorCode.BAD_SYNTAX, 'invalid MTEXT height/width/attachment; entity skipped', blockName)
        return undefined
      }
      return finish<DxfMText>({
        type: 'MTEXT',
        ...attribs,
        text,
        position: firstPoint(raw, 10),
        height,
        width,
        rotation,
        attachment,
        style: attrOf(raw, 7)?.value.trim() ?? 'STANDARD',
      })
    }
  }
  return undefined
}

// ---------------------------------------------------------------------------
// INSERT / BLOCKS expansion and affine transforms
// ---------------------------------------------------------------------------

interface BlockDef {
  name: string
  basePoint: DxfPoint2
  members: RawEntity[]
  line: number
}

interface Affine {
  m00: number
  m01: number
  m02: number
  m10: number
  m11: number
  m12: number
}

const IDENTITY_AFFINE: Affine = { m00: 1, m01: 0, m02: 0, m10: 0, m11: 1, m12: 0 }

function applyAffinePoint(m: Affine, p: DxfPoint2): DxfPoint2 {
  return [m.m00 * p[0] + m.m01 * p[1] + m.m02, m.m10 * p[0] + m.m11 * p[1] + m.m12]
}

function composeAffine(outer: Affine, inner: Affine): Affine {
  return {
    m00: outer.m00 * inner.m00 + outer.m01 * inner.m10,
    m01: outer.m00 * inner.m01 + outer.m01 * inner.m11,
    m02: outer.m00 * inner.m02 + outer.m01 * inner.m12 + outer.m02,
    m10: outer.m10 * inner.m00 + outer.m11 * inner.m10,
    m11: outer.m10 * inner.m01 + outer.m11 * inner.m11,
    m12: outer.m10 * inner.m02 + outer.m11 * inner.m12 + outer.m12,
  }
}

function mod2pi(a: number): number {
  const twoPi = Math.PI * 2
  return ((a % twoPi) + twoPi) % twoPi
}

function isLayoutBlockName(name: string): boolean {
  const u = name.toUpperCase()
  return u.startsWith('*MODEL_SPACE') || u.startsWith('*PAPER_SPACE')
}

function readBlocks(pairs: Pair[], start: number, end: number): Map<string, BlockDef> {
  const blocks = new Map<string, BlockDef>()
  let i = start
  let current: BlockDef | null = null
  while (i < end) {
    if (pairs[i].code !== 0) {
      i++
      continue
    }
    const { raw, next } = collectEntity(pairs, i, end)
    if (raw.type === 'BLOCK') {
      const name = attrOf(raw, 2)?.value.trim() ?? ''
      const x = optionalNum(attrOf(raw, 10)) ?? 0
      const y = optionalNum(attrOf(raw, 20)) ?? 0
      current = name ? { name, basePoint: [x, y], members: [], line: raw.startLine } : null
    } else if (raw.type === 'ENDBLK') {
      if (current) {
        blocks.set(current.name.toUpperCase(), current)
        current = null
      }
    } else if (current) {
      current.members.push(raw)
    }
    i = next
  }
  if (current) blocks.set(current.name.toUpperCase(), current)
  return blocks
}

function insertBlockName(raw: RawEntity): string | undefined {
  if (raw.type !== 'INSERT') return undefined
  return attrOf(raw, 2)?.value.trim()
}

function collectRawEntities(pairs: Pair[], start: number, end: number): RawEntity[] {
  const out: RawEntity[] = []
  let i = start
  while (i < end) {
    if (pairs[i].code !== 0) {
      i++
      continue
    }
    const { raw, next } = collectEntity(pairs, i, end)
    out.push(raw)
    i = next
  }
  return out
}

interface InsertParams {
  blockName: string
  insert: DxfPoint2
  sx: number
  sy: number
  rotation: number
  cols: number
  rows: number
  colSpacing: number
  rowSpacing: number
  handle?: string
}

function parseInsertParams(raw: RawEntity): InsertParams {
  const blockName = attrOf(raw, 2)?.value.trim() ?? ''
  const insert: DxfPoint2 = [optionalNum(attrOf(raw, 10)) ?? 0, optionalNum(attrOf(raw, 20)) ?? 0]
  const sx = optionalNum(attrOf(raw, 41)) ?? 1
  const sy = optionalNum(attrOf(raw, 42)) ?? 1
  const rotation = degToRad(optionalNum(attrOf(raw, 50)) ?? 0)
  let cols = Math.trunc(optionalNum(attrOf(raw, 70)) ?? 1)
  let rows = Math.trunc(optionalNum(attrOf(raw, 71)) ?? 1)
  if (cols < 1) cols = 1
  if (rows < 1) rows = 1
  const colSpacing = optionalNum(attrOf(raw, 44)) ?? 0
  const rowSpacing = optionalNum(attrOf(raw, 45)) ?? 0
  return { blockName, insert, sx, sy, rotation, cols, rows, colSpacing, rowSpacing, ...(handleOf(raw) ? { handle: handleOf(raw) } : {}) }
}

interface InsertContext {
  doc: DxfDocument
  strict?: boolean
  blocks: Map<string, BlockDef>
}

interface ConicInput {
  center: DxfPoint2
  majorAxis: DxfPoint2
  ratio: number
  startParam: number
  endParam: number
}

interface ConicOutput {
  center: DxfPoint2
  majorAxis: DxfPoint2
  ratio: number
  startParam: number
  sweep: number
  full: boolean
}

function transformConic(input: ConicInput, m: Affine): ConicOutput | null {
  const [mx, my] = input.majorAxis
  const nx = -my * input.ratio
  const ny = mx * input.ratio
  const applyVec = (vx: number, vy: number): DxfPoint2 => [m.m00 * vx + m.m01 * vy, m.m10 * vx + m.m11 * vy]
  const M2 = applyVec(mx, my)
  const N2 = applyVec(nx, ny)
  const center2 = applyAffinePoint(m, input.center)
  const gxx = M2[0] * M2[0] + N2[0] * N2[0]
  const gxy = M2[0] * M2[1] + N2[0] * N2[1]
  const gyy = M2[1] * M2[1] + N2[1] * N2[1]
  const tr = (gxx + gyy) / 2
  const disc = Math.sqrt(Math.max(0, ((gxx - gyy) * (gxx - gyy)) / 4 + gxy * gxy))
  const l1 = tr + disc
  const l2 = Math.max(0, tr - disc)
  if (l1 <= 1e-24 || l2 <= 1e-24) return null
  const a = Math.sqrt(l1)
  const b = Math.sqrt(l2)
  let ex: number
  let ey: number
  if (Math.abs(gxy) > 1e-12) {
    ex = gxy
    ey = l1 - gxx
    const len = Math.hypot(ex, ey)
    if (len <= 1e-24) {
      ex = l1 - gyy
      ey = gxy
      const len2 = Math.hypot(ex, ey)
      ex /= len2
      ey /= len2
    } else {
      ex /= len
      ey /= len
    }
  } else if (gxx >= gyy) {
    ex = 1
    ey = 0
  } else {
    ex = 0
    ey = 1
  }
  if (ex < -1e-12 || (Math.abs(ex) <= 1e-12 && ey < 0)) {
    ex = -ex
    ey = -ey
  }
  const Mnew: DxfPoint2 = [ex * a, ey * a]
  const Nnew: DxfPoint2 = [-ey * b, ex * b]
  const rawSweep = input.endParam - input.startParam
  const sweep = rawSweep > 1e-12 ? rawSweep : rawSweep + Math.PI * 2
  const full = sweep >= Math.PI * 2 - 1e-9
  if (full) {
    return { center: center2, majorAxis: Mnew, ratio: b / a, startParam: 0, sweep: Math.PI * 2, full: true }
  }
  const pointAt = (t: number): DxfPoint2 => {
    const lx = input.center[0] + mx * Math.cos(t) + nx * Math.sin(t)
    const ly = input.center[1] + my * Math.cos(t) + ny * Math.sin(t)
    return applyAffinePoint(m, [lx, ly])
  }
  const phiOf = (p: DxfPoint2): number => {
    const dx = p[0] - center2[0]
    const dy = p[1] - center2[1]
    const c = (dx * Mnew[0] + dy * Mnew[1]) / (a * a)
    const s = (dx * Nnew[0] + dy * Nnew[1]) / (b * b)
    return Math.atan2(s, c)
  }
  const phiS = phiOf(pointAt(input.startParam))
  const phiE = phiOf(pointAt(input.endParam))
  const det = m.m00 * m.m11 - m.m01 * m.m10
  const positive = (delta: number): number => {
    let d = delta % (Math.PI * 2)
    if (d <= 1e-12) d += Math.PI * 2
    return d
  }
  if (det >= 0) {
    return { center: center2, majorAxis: Mnew, ratio: b / a, startParam: mod2pi(phiS), sweep: positive(phiE - phiS), full: false }
  }
  return { center: center2, majorAxis: Mnew, ratio: b / a, startParam: mod2pi(phiE), sweep: positive(phiS - phiE), full: false }
}

function attribsOf(e: DxfEntity): DxfAttribs {
  return {
    layer: e.layer,
    linetype: e.linetype,
    color: e.color,
    lineweight: e.lineweight,
    ...(e.trueColor !== undefined ? { trueColor: e.trueColor } : {}),
    ...(e.lineTypeScale !== undefined ? { lineTypeScale: e.lineTypeScale } : {}),
    ...(e.invisible !== undefined ? { invisible: e.invisible } : {}),
  }
}

function copyHandle<T extends DxfEntity>(target: T, source: DxfEntity): T {
  if (source.handle) target.handle = source.handle
  return target
}

function arcConicInput(arc: DxfArc): ConicInput {
  let sweep = arc.endAngle - arc.startAngle
  if (sweep <= 1e-12) sweep += Math.PI * 2
  return {
    center: arc.center,
    majorAxis: [arc.radius, 0],
    ratio: 1,
    startParam: arc.startAngle,
    endParam: arc.startAngle + sweep,
  }
}

function circleConicInput(c: DxfCircle): ConicInput {
  return { center: c.center, majorAxis: [c.radius, 0], ratio: 1, startParam: 0, endParam: Math.PI * 2 }
}

function ellipseConicInput(e: DxfEllipse): ConicInput {
  return { center: e.center, majorAxis: e.majorAxis, ratio: e.ratio, startParam: e.startParam, endParam: e.endParam }
}

function conicToEntity(src: DxfEntity, out: ConicOutput, role: 'CIRCLE' | 'ARC' | 'ELLIPSE' | 'ARC_OR_ELLIPSE'): DxfEntity {
  const attribs = attribsOf(src)
  const ratioIsOne = out.ratio >= 1 - 1e-9
  if (role === 'CIRCLE') {
    if (ratioIsOne) {
      const a = Math.hypot(out.majorAxis[0], out.majorAxis[1])
      return copyHandle<DxfCircle>({ type: 'CIRCLE', ...attribs, center: out.center, radius: a }, src)
    }
    return copyHandle<DxfEllipse>(
      { type: 'ELLIPSE', ...attribs, center: out.center, majorAxis: out.majorAxis, ratio: out.ratio, startParam: 0, endParam: Math.PI * 2 },
      src,
    )
  }
  if (role === 'ARC' || role === 'ARC_OR_ELLIPSE') {
    if (ratioIsOne) {
      if (out.full) {
        const a = Math.hypot(out.majorAxis[0], out.majorAxis[1])
        return copyHandle<DxfCircle>({ type: 'CIRCLE', ...attribs, center: out.center, radius: a }, src)
      }
      const a = Math.hypot(out.majorAxis[0], out.majorAxis[1])
      const alpha = Math.atan2(out.majorAxis[1], out.majorAxis[0])
      const startAngle = mod2pi(alpha + out.startParam)
      const endAngle = mod2pi(startAngle + out.sweep)
      return copyHandle<DxfArc>({ type: 'ARC', ...attribs, center: out.center, radius: a, startAngle, endAngle }, src)
    }
    return copyHandle<DxfEllipse>(
      {
        type: 'ELLIPSE',
        ...attribs,
        center: out.center,
        majorAxis: out.majorAxis,
        ratio: out.ratio,
        startParam: out.full ? 0 : out.startParam,
        endParam: out.full ? Math.PI * 2 : mod2pi(out.startParam + out.sweep),
      },
      src,
    )
  }
  return copyHandle<DxfEllipse>(
    {
      type: 'ELLIPSE',
      ...attribs,
      center: out.center,
      majorAxis: out.majorAxis,
      ratio: out.ratio,
      startParam: out.full ? 0 : out.startParam,
      endParam: out.full ? Math.PI * 2 : mod2pi(out.startParam + out.sweep),
    },
    src,
  )
}

function isSimilarity(m: Affine): boolean {
  const c0x = m.m00
  const c0y = m.m10
  const c1x = m.m01
  const c1y = m.m11
  const l0 = c0x * c0x + c0y * c0y
  const l1 = c1x * c1x + c1y * c1y
  const dot = c0x * c1x + c0y * c1y
  const scale = Math.max(l0, l1, 1)
  return Math.abs(dot) <= 1e-9 * scale && Math.abs(l0 - l1) <= 1e-9 * scale && l0 > 1e-24
}

interface BulgeArc {
  center: DxfPoint2
  majorAxis: DxfPoint2
  ratio: number
  startParam: number
  endParam: number
}

function bulgeArcPrimitive(a: DxfPoint2, b: DxfPoint2, bulge: number): BulgeArc | null {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const chord = Math.hypot(dx, dy)
  if (chord <= 0 || bulge === 0) return null
  const theta = 4 * Math.atan(bulge)
  const centerAngle = Math.atan2(dy, dx) + Math.PI / 2 - 2 * Math.atan(bulge)
  const signedR = (chord * (1 + bulge * bulge)) / (4 * bulge)
  const cx = a[0] + signedR * Math.cos(centerAngle)
  const cy = a[1] + signedR * Math.sin(centerAngle)
  const radius = Math.abs(signedR)
  const aStart = Math.atan2(a[1] - cy, a[0] - cx)
  if (theta > 0) return { center: [cx, cy], majorAxis: [radius, 0], ratio: 1, startParam: aStart, endParam: aStart + theta }
  return { center: [cx, cy], majorAxis: [radius, 0], ratio: 1, startParam: aStart + theta, endParam: aStart }
}

function transformEntity(doc: DxfDocument, e: DxfEntity, m: Affine, strict?: boolean, ctx?: { blockName?: string }): DxfEntity[] | null {
  const fail = (msg: string): null => {
    warn(doc, strict, {
      code: DxfErrorCode.UNSUPPORTED_GROUP,
      message: `${msg}${ctx?.blockName ? ` (in block "${ctx.blockName}")` : ''}`,
      entityType: e.type,
      ...(e.handle ? { handle: e.handle } : {}),
    })
    return null
  }
  switch (e.type) {
    case 'LINE':
      return [
        copyHandle<DxfLine>(
          { type: 'LINE', ...attribsOf(e), start: applyAffinePoint(m, e.start), end: applyAffinePoint(m, e.end) },
          e,
        ),
      ]
    case 'POINT':
      return [copyHandle<DxfPoint>({ type: 'POINT', ...attribsOf(e), position: applyAffinePoint(m, e.position) }, e)]
    case 'CIRCLE': {
      const out = transformConic(circleConicInput(e), m)
      if (!out) return fail('CIRCLE degenerated under INSERT transform; entity skipped')
      return [conicToEntity(e, { ...out, full: true }, 'CIRCLE')]
    }
    case 'ARC': {
      const out = transformConic(arcConicInput(e), m)
      if (!out) return fail('ARC degenerated under INSERT transform; entity skipped')
      return [conicToEntity(e, out, 'ARC_OR_ELLIPSE')]
    }
    case 'ELLIPSE': {
      const out = transformConic(ellipseConicInput(e), m)
      if (!out) return fail('ELLIPSE degenerated under INSERT transform; entity skipped')
      return [conicToEntity(e, out, 'ELLIPSE')]
    }
    case 'POLYLINE':
    case 'LWPOLYLINE': {
      const src = e
      const det = m.m00 * m.m11 - m.m01 * m.m10
      const sim = isSimilarity(m)
      if (sim) {
        const pts: DxfPolyVertex[] = src.points.map((p) => {
          const q = applyAffinePoint(m, [p[0], p[1]])
          const bulge = p.length >= 3 && p[2] !== undefined ? (det < 0 ? -(p[2] ?? 0) : p[2]) : undefined
          if (p.length >= 4 && p[3] !== undefined) return [q[0], q[1], bulge ?? 0, p[3]]
          if (bulge !== undefined && bulge !== 0) return [q[0], q[1], bulge]
          return [q[0], q[1]]
        })
        const base = {
          ...attribsOf(src),
          points: pts,
          closed: src.closed,
          ...(src.elevation !== undefined ? { elevation: src.elevation } : {}),
          ...(src.threeD === true ? { threeD: true } : {}),
        }
        if (src.type === 'LWPOLYLINE') return [copyHandle<DxfLwpolyline>({ type: 'LWPOLYLINE', ...base }, src)]
        return [copyHandle<DxfPolyline>({ type: 'POLYLINE', ...base }, src)]
      }
      if (src.points.some((p) => p.length >= 3 && p[2] !== undefined && p[2] !== 0)) {
        // Non-uniform scale turns bulge arcs into elliptical arcs: explode exact primitives.
        const out: DxfEntity[] = []
        const n = src.points.length
        const segCount = src.closed ? n : n - 1
        const attrs = attribsOf(src)
        for (let i = 0; i < segCount; i++) {
          const a = src.points[i]
          const b = src.points[(i + 1) % n]
          const pa = applyAffinePoint(m, [a[0], a[1]])
          const pb = applyAffinePoint(m, [b[0], b[1]])
          const bulge = a.length >= 3 && a[2] !== undefined ? a[2] : 0
          if (bulge === 0) {
            if (Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) > 1e-12) {
              out.push({ type: 'LINE', ...attrs, start: pa, end: pb })
            }
            continue
          }
          const arc = bulgeArcPrimitive([a[0], a[1]], [b[0], b[1]], bulge)
          if (!arc) continue
          const co = transformConic(arc, m)
          if (!co) continue
          const temp = { type: 'ARC' as const, ...attrs, center: [0, 0] as DxfPoint2, radius: 1, startAngle: 0, endAngle: 1 }
          out.push(conicToEntity(temp, co, 'ARC_OR_ELLIPSE'))
        }
        return out
      }
      const pts: DxfPolyVertex[] = src.points.map((p) => {
        const q = applyAffinePoint(m, [p[0], p[1]])
        if (p.length >= 4 && p[3] !== undefined) return [q[0], q[1], 0, p[3]]
        return [q[0], q[1]]
      })
      const base = {
        ...attribsOf(src),
        points: pts,
        closed: src.closed,
        ...(src.elevation !== undefined ? { elevation: src.elevation } : {}),
        ...(src.threeD === true ? { threeD: true } : {}),
      }
      if (src.type === 'LWPOLYLINE') return [copyHandle<DxfLwpolyline>({ type: 'LWPOLYLINE', ...base }, src)]
      return [copyHandle<DxfPolyline>({ type: 'POLYLINE', ...base }, src)]
    }
    case 'SPLINE': {
      const ctrl = e.controlPoints.map((p) => applyAffinePoint(m, p))
      const fit = e.fitPoints?.map((p) => applyAffinePoint(m, p))
      return [
        copyHandle<DxfSpline>(
          {
            type: 'SPLINE',
            ...attribsOf(e),
            controlPoints: ctrl,
            degree: e.degree,
            knots: [...e.knots],
            ...(e.weights ? { weights: [...e.weights] } : {}),
            ...(fit ? { fitPoints: fit } : {}),
            ...(e.closed ? { closed: true } : {}),
          },
          e,
        ),
      ]
    }
    case 'TEXT':
    case 'MTEXT': {
      const det = m.m00 * m.m11 - m.m01 * m.m10
      const s = Math.sqrt(Math.abs(det))
      if (!(s > 1e-12)) return fail(`${e.type} degenerated under INSERT transform; entity skipped`)
      const pos = applyAffinePoint(m, e.position)
      const cos = Math.cos(e.rotation)
      const sin = Math.sin(e.rotation)
      const dirX = m.m00 * cos + m.m01 * sin
      const dirY = m.m10 * cos + m.m11 * sin
      const rotation = Math.atan2(dirY, dirX)
      const height = e.height * s
      if (e.type === 'TEXT') {
        return [
          copyHandle<DxfText>(
            {
              type: 'TEXT',
              ...attribsOf(e),
              text: e.text,
              position: pos,
              height,
              rotation,
              style: e.style,
              halign: e.halign,
              valign: e.valign,
            },
            e,
          ),
        ]
      }
      const xScale = Math.hypot(m.m00, m.m10)
      return [
        copyHandle<DxfMText>(
          {
            type: 'MTEXT',
            ...attribsOf(e),
            text: e.text,
            position: pos,
            height,
            width: e.width * (xScale > 0 ? xScale : s),
            rotation,
            attachment: e.attachment,
            style: e.style,
          },
          e,
        ),
      ]
    }
  }
  return null
}

function insertLocalAffine(basePoint: DxfPoint2, sx: number, sy: number, rotation: number, insertion: DxfPoint2): Affine {
  const c = Math.cos(rotation)
  const s = Math.sin(rotation)
  const m00 = c * sx
  const m01 = -s * sy
  const m10 = s * sx
  const m11 = c * sy
  return {
    m00,
    m01,
    m02: insertion[0] - m00 * basePoint[0] - m01 * basePoint[1],
    m10,
    m11,
    m12: insertion[1] - m10 * basePoint[0] - m11 * basePoint[1],
  }
}

function expandInsert(raw: RawEntity, outer: Affine, stack: string[], depth: number, ctx: InsertContext): void {
  const handle = handleOf(raw)
  const warnInsert = (code: string, message: string): void => {
    warn(ctx.doc, ctx.strict, {
      code,
      message,
      entityType: 'INSERT',
      ...(handle ? { handle } : {}),
      line: raw.startLine,
    })
  }
  const ocs = ocsInfo(raw)
  if (ocs.nonDefault) {
    warnInsert(DxfErrorCode.UNSUPPORTED_OCS, 'INSERT with non-default OCS extrusion (210/220/230) skipped')
    return
  }
  const p = parseInsertParams(raw)
  if (!p.blockName) {
    warnInsert(DxfErrorCode.INSERT_MISSING_BLOCK, 'INSERT has no block name (group 2); skipped')
    return
  }
  const key = p.blockName.toUpperCase()
  if (stack.includes(key)) {
    warnInsert(DxfErrorCode.INSERT_CYCLE, `INSERT cycle detected for block "${p.blockName}"; branch skipped`)
    return
  }
  if (depth >= 8) {
    warnInsert(DxfErrorCode.INSERT_DEPTH, `INSERT nesting depth limit (8) exceeded at block "${p.blockName}"; branch skipped`)
    return
  }
  const block = ctx.blocks.get(key)
  if (!block) {
    warnInsert(DxfErrorCode.INSERT_MISSING_BLOCK, `INSERT references missing block definition "${p.blockName}"; skipped`)
    return
  }
  if (Math.abs(p.sx) <= 1e-12 || Math.abs(p.sy) <= 1e-12) {
    warnInsert(DxfErrorCode.UNSUPPORTED_GROUP, `INSERT block "${p.blockName}" has zero X/Y scale; skipped`)
    return
  }
  if (block.members.length === 0) {
    warnInsert(DxfErrorCode.INSERT_UNSUPPORTED_MEMBER, `INSERT block "${p.blockName}" is empty; expands to no entities`)
    return
  }
  const cos = Math.cos(p.rotation)
  const sin = Math.sin(p.rotation)
  const seen = new Set<string>()
  let placements = 0
  const before = ctx.doc.modelspace().entities.length
  for (let row = 0; row < p.rows; row++) {
    for (let col = 0; col < p.cols; col++) {
      const localX = col * p.colSpacing
      const localY = row * p.rowSpacing
      // MINSERT: array offsets are rotated with the INSERT but NOT scaled.
      const ox = cos * localX - sin * localY
      const oy = sin * localX + cos * localY
      const offsetKey = `${ox.toFixed(9)},${oy.toFixed(9)}`
      if (seen.has(offsetKey)) continue
      seen.add(offsetKey)
      placements++
      const cellInsert: DxfPoint2 = [p.insert[0] + ox, p.insert[1] + oy]
      const local = insertLocalAffine(block.basePoint, p.sx, p.sy, p.rotation, cellInsert)
      const combined = composeAffine(outer, local)
      for (const member of block.members) {
        if (member.type === 'SEQEND' || member.type === 'VERTEX') continue
        if (member.type === 'INSERT') {
          expandInsert(member, combined, [...stack, key], depth + 1, ctx)
          continue
        }
        const ent = parseRawEntity(ctx.doc, member, ctx.strict, key)
        if (!ent) continue
        const transformed = transformEntity(ctx.doc, ent, combined, ctx.strict, { blockName: key })
        if (!transformed) continue
        for (const t of transformed) ctx.doc.modelspace().entities.push(t)
      }
    }
  }
  const emitted = ctx.doc.modelspace().entities.length - before
  warn(ctx.doc, ctx.strict, {
    code: DxfErrorCode.INSERT_EXPANDED,
    message: `INSERT block "${p.blockName}" expanded to ${placements} placement(s), ${emitted} entit(ies)`,
    entityType: 'INSERT',
    ...(handle ? { handle } : {}),
    line: raw.startLine,
  })
}

function collectTopRaw(pairs: Pair[], start: number, end: number): RawEntity[] {
  return collectRawEntities(pairs, start, end)
}

function computeReachableBlocks(topRaws: RawEntity[], blocks: Map<string, BlockDef>): Set<string> {
  const reachable = new Set<string>()
  const queue: string[] = []
  for (const raw of topRaws) {
    const name = insertBlockName(raw)
    if (name) queue.push(name.toUpperCase())
  }
  while (queue.length > 0) {
    const name = queue.shift() as string
    if (reachable.has(name)) continue
    reachable.add(name)
    const block = blocks.get(name)
    if (!block) continue
    for (const member of block.members) {
      const nested = insertBlockName(member)
      if (nested && !reachable.has(nested.toUpperCase())) queue.push(nested.toUpperCase())
    }
  }
  return reachable
}

/**
 * Parse DXF ASCII text into a {@link DxfDocument}.
 *
 * @param input - DXF text (string) or encoded bytes.
 * @param options - `strict` throws on unsupported entities, `encoding` decodes byte input.
 * @returns the parsed document; skipped items and insert expansion notes are listed in `doc.warnings`.
 */
export function readDXF(input: string | Uint8Array, options: ReadDxfOptions = {}): DxfDocument {
  const text = toText(input, options.encoding)
  if (/^AutoCAD Binary DXF/.test(text)) {
    dxfError(DxfErrorCode.BAD_SYNTAX, 'binary DXF input is not supported', 'Export the drawing as ASCII DXF and read it again.')
  }
  const pairs = tokenize(text)
  if (pairs.length === 0) dxfError(DxfErrorCode.BAD_SYNTAX, 'empty DXF input', 'Pass the content of a DXF file.')

  // Locate sections in one pass.
  const sections = new Map<string, { start: number; end: number }>()
  let i = 0
  const n = pairs.length
  while (i < n) {
    const p = pairs[i]
    if (p.code === 0 && p.value.trim().toUpperCase() === 'EOF') break
    if (p.code === 0 && p.value.trim().toUpperCase() === 'SECTION') {
      const namePair = pairs[i + 1]
      if (!namePair || namePair.code !== 2) dxfError(DxfErrorCode.BAD_SYNTAX, `SECTION at line ${p.line} has no name (group 2)`, 'The DXF structure is damaged.')
      const section = namePair.value.trim().toUpperCase()
      let end = i + 2
      while (end < n && !(pairs[end].code === 0 && pairs[end].value.trim().toUpperCase() === 'ENDSEC')) end++
      if (end >= n) dxfError(DxfErrorCode.BAD_SYNTAX, `SECTION ${section} opened at line ${p.line} has no ENDSEC`, 'The DXF text is truncated.')
      if (!sections.has(section)) sections.set(section, { start: i + 2, end })
      i = end + 1
      continue
    }
    i++
  }

  if (sections.size === 0) dxfError(DxfErrorCode.BAD_SYNTAX, 'no SECTION found in DXF input', 'Pass a complete DXF ASCII document.')

  const headerRange = sections.get('HEADER')
  const acadver = headerRange ? (readHeaderVar(pairs.slice(headerRange.start, headerRange.end), '$ACADVER') ?? '') : ''
  let version: 'R12' | 'R2000'
  if (acadver === 'AC1009' || acadver === '') version = 'R12'
  else if (ACCEPTED_ACAD_RELEASES.has(acadver) && acadver !== 'AC1009') version = 'R2000'
  else {
    dxfError(
      DxfErrorCode.UNSUPPORTED_VERSION,
      `unsupported DXF version "${acadver}"`,
      'Supported read releases are AC1009 (R12), AC1015 (R2000) and AC1018/AC1021/AC1024/AC1027/AC1032 (higher releases are normalized to the R2000 subset).',
    )
  }

  const doc = new DxfDocument(version)
  if (acadver && ACCEPTED_ACAD_RELEASES.has(acadver)) doc._setSourceAcadRelease(acadver as DxfSourceAcadRelease)
  doc.layers._clear()
  doc.linetypes._clear()
  const strict = options.strict

  if (headerRange) readHeader(doc, pairs, headerRange.start, headerRange.end)
  const tablesRange = sections.get('TABLES')
  if (tablesRange) readTables(doc, pairs, tablesRange.start, tablesRange.end, strict)
  const blocksRange = sections.get('BLOCKS')
  const blocks = blocksRange ? readBlocks(pairs, blocksRange.start, blocksRange.end) : new Map<string, BlockDef>()

  const entitiesRange = sections.get('ENTITIES')
  if (entitiesRange || blocks.size > 0) {
    const topRaws = entitiesRange ? collectTopRaw(pairs, entitiesRange.start, entitiesRange.end) : []
    const hasTopInsert = topRaws.some((r) => r.type === 'INSERT')
    const ctx: InsertContext = { doc, strict, blocks }
    if (hasTopInsert) {
      for (const raw of topRaws) {
        if (raw.type === 'INSERT') {
          expandInsert(raw, IDENTITY_AFFINE, [], 0, ctx)
          continue
        }
        if (raw.type === 'SEQEND' || raw.type === 'VERTEX') continue
        const ent = parseRawEntity(doc, raw, strict)
        if (ent) doc.modelspace().entities.push(ent)
      }
      const reachable = computeReachableBlocks(topRaws, blocks)
      for (const [key, block] of blocks) {
        if (isLayoutBlockName(block.name) || reachable.has(key)) continue
        warn(doc, strict, {
          code: DxfErrorCode.BLOCK_UNREFERENCED,
          message: `block "${block.name}" is not referenced by any INSERT; definition skipped`,
          entityType: 'BLOCK',
          line: block.line,
        })
      }
    } else {
      for (const raw of topRaws) {
        if (raw.type === 'SEQEND' || raw.type === 'VERTEX') continue
        if (raw.type === 'INSERT') {
          expandInsert(raw, IDENTITY_AFFINE, [], 0, ctx)
          continue
        }
        const ent = parseRawEntity(doc, raw, strict)
        if (ent) doc.modelspace().entities.push(ent)
      }
      for (const block of blocks.values()) {
        if (isLayoutBlockName(block.name)) continue
        warn(doc, strict, {
          code: DxfErrorCode.BLOCK_UNREFERENCED,
          message: `block "${block.name}" is not referenced by any INSERT; expanding members directly (legacy compatibility)`,
          entityType: 'BLOCK',
          line: block.line,
        })
        const key = block.name.toUpperCase()
        for (const member of block.members) {
          if (member.type === 'SEQEND' || member.type === 'VERTEX') continue
          if (member.type === 'INSERT') {
            expandInsert(member, IDENTITY_AFFINE, [key], 1, ctx)
            continue
          }
          const ent = parseRawEntity(doc, member, strict, key)
          if (ent) doc.modelspace().entities.push(ent)
        }
      }
    }
  }

  ensureLinetype(doc, 'CONTINUOUS', false, strict)
  ensureLayer(doc, '0', strict)
  return doc
}
