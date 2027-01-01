/**
 * dxf — DXF ASCII reader (`dxf.readDXF(text)`).
 *
 * Reads R12 (AC1009) and R2000 (AC1015) ASCII DXF documents into the
 * {@link DxfDocument} model. Supported entities: LINE, CIRCLE, ARC, POINT,
 * POLYLINE (+VERTEX/SEQEND), LWPOLYLINE, SPLINE, TEXT. Unsupported entities
 * (HATCH, DIMENSION, INSERT, MTEXT, 3DFACE, ...) are skipped and reported in
 * `doc.warnings` (or raise `E_DXF_UNSUPPORTED_ENTITY` in strict mode).
 *
 * @module
 */
import { DxfDocument, STANDARD_LINETYPES, degToRad } from './document'
import { dxfError, DxfErrorCode } from './errors'
import type {
  DxfAttribs,
  DxfEntityType,
  DxfLayer,
  DxfPolyVertex,
  DxfReadWarning,
  ReadDxfOptions,
} from './types'

interface Pair {
  code: number
  value: string
  line: number
}

const SUPPORTED_ENTITIES = new Set<string>(['LINE', 'CIRCLE', 'ARC', 'POINT', 'POLYLINE', 'LWPOLYLINE', 'SPLINE', 'TEXT'])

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

function readHeader(doc: DxfDocument, pairs: Pair[], start: number, end: number): void {
  let curName: string | null = null
  let curValue: Pair | null = null
  const flush = (): void => {
    if (!curName || !curValue) return
    const c = curValue.code
    if (c >= 10 && c <= 59) {
      const v = optionalNum(curValue)
      if (v !== undefined) doc.header[curName] = v
    } else if (c >= 60 && c <= 79) {
      const v = optionalNum(curValue)
      if (v !== undefined) doc.header[curName] = v
    } else if (c >= 90 && c <= 99 || c >= 170 && c <= 179) {
      const v = optionalNum(curValue)
      if (v !== undefined) doc.header[curName] = v
    } else if (c === 1 || c === 3 || c === 5) {
      doc.header[curName] = curValue.value
    }
  }
  for (let i = start; i < end; i++) {
    const p = pairs[i]
    if (p.code === 9) {
      flush()
      curName = p.value.trim()
      curValue = null
    } else if (curName && !curValue) {
      curValue = p
    }
  }
  flush()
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
          let linetype = 'CONTINUOUS'
          let lineweight = -3
          let trueColor: number | undefined
          while (i < end && pairs[i].code !== 0) {
            const q = pairs[i]
            if (q.code === 2) name = q.value.trim()
            else if (q.code === 70) flags = optionalNum(q) ?? 0
            else if (q.code === 62) color = Math.abs(optionalNum(q) ?? 7)
            else if (q.code === 6) linetype = q.value.trim()
            else if (q.code === 370) lineweight = optionalNum(q) ?? -3
            else if (q.code === 420) trueColor = optionalNum(q)
            i++
          }
          if (name) {
            const lt = ensureLinetype(doc, linetype, true, strict)
            const rec: DxfLayer = { name, color, ...(trueColor !== undefined ? { trueColor } : {}), linetype: lt, lineweight, plot: true, flags }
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
  return { raw: { type, startLine, pairs: body }, next: i }
}

/** Split an entity's pairs by repeated group code (helper for LWPOLYLINE vertices). */
function attrOf(raw: RawEntity, code: number): Pair | undefined {
  return raw.pairs.find((p) => p.code === code)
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

function firstPoint(raw: RawEntity, code: number): [number, number] {
  const x = num(attrOf(raw, code), `${raw.type} group ${code}`)
  const y = num(attrOf(raw, code + 10), `${raw.type} group ${code + 10}`)
  return [x, y]
}

function readEntity(doc: DxfDocument, pairs: Pair[], i: number, end: number, strict?: boolean): number {
  const { raw, next } = collectEntity(pairs, i, end)
  const handlePair = attrOf(raw, 5)
  const handle = handlePair ? handlePair.value.trim() : undefined
  const msp = doc.modelspace()
  if (raw.type === 'SEQEND' || raw.type === 'VERTEX' || raw.type === 'ATTRIB' || raw.type === 'ATTDEF') return next
  if (!SUPPORTED_ENTITIES.has(raw.type)) {
    warn(doc, strict, {
      code: DxfErrorCode.UNSUPPORTED_ENTITY,
      message: `unsupported DXF entity ${raw.type} skipped${handle ? ` (handle ${handle})` : ''}`,
      entityType: raw.type,
      ...(handle ? { handle } : {}),
      line: raw.startLine,
    })
    return next
  }
  const attribs = commonAttribs(doc, raw, strict)
  const finish = <T extends { handle?: string }>(e: T): T => {
    if (handle) e.handle = handle
    return e
  }
  switch (raw.type as DxfEntityType) {
    case 'LINE':
      finish(msp.addLine(firstPoint(raw, 10), firstPoint(raw, 11), attribs))
      break
    case 'CIRCLE':
      finish(msp.addCircle(firstPoint(raw, 10), num(attrOf(raw, 40), 'CIRCLE radius'), attribs))
      break
    case 'ARC':
      finish(
        msp.addArc(
          firstPoint(raw, 10),
          num(attrOf(raw, 40), 'ARC radius'),
          degToRad(num(attrOf(raw, 50), 'ARC start angle')),
          degToRad(num(attrOf(raw, 51), 'ARC end angle')),
          attribs,
        ),
      )
      break
    case 'POINT':
      finish(msp.addPoint(firstPoint(raw, 10), attribs))
      break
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
      const flags = optionalNum(attrOf(raw, 70)) ?? 0
      finish(msp.addLwPolyline(points, { ...attribs, closed: (flags & 1) !== 0 }))
      break
    }
    case 'POLYLINE': {
      const flags = optionalNum(attrOf(raw, 70)) ?? 0
      const points: DxfPolyVertex[] = []
      let j = next
      while (j < end) {
        if (!(pairs[j].code === 0)) {
          j++
          continue
        }
        const t = pairs[j].value.trim().toUpperCase()
        if (t === 'SEQEND') {
          j++
          while (j < end && pairs[j].code !== 0) j++
          break
        }
        if (t === 'VERTEX') {
          j++
          const vp: Pair[] = []
          while (j < end && pairs[j].code !== 0) {
            vp.push(pairs[j])
            j++
          }
          const x = optionalNum(vp.find((p) => p.code === 10))
          const y = optionalNum(vp.find((p) => p.code === 20))
          const b = optionalNum(vp.find((p) => p.code === 42))
          if (x !== undefined && y !== undefined) points.push(b !== undefined && b !== 0 ? [x, y, b] : [x, y])
          continue
        }
        break
      }
      if (points.length >= 2) finish(msp.addPolyline(points, { ...attribs, closed: (flags & 1) !== 0 }))
      else warn(doc, strict, { code: DxfErrorCode.UNSUPPORTED_ENTITY, message: 'POLYLINE with fewer than 2 vertices skipped', entityType: 'POLYLINE', ...(handle ? { handle } : {}), line: raw.startLine })
      return j
    }
    case 'SPLINE': {
      const ctrl: Array<[number, number]> = []
      const fit: Array<[number, number]> = []
      let cx: number | undefined
      let fx: number | undefined
      const knots: number[] = []
      const weights: number[] = []
      for (const p of raw.pairs) {
        if (p.code === 10) cx = optionalNum(p)
        else if (p.code === 20 && cx !== undefined) {
          ctrl.push([cx, optionalNum(p) ?? 0])
          cx = undefined
        } else if (p.code === 11) fx = optionalNum(p)
        else if (p.code === 21 && fx !== undefined) {
          fit.push([fx, optionalNum(p) ?? 0])
          fx = undefined
        } else if (p.code === 40) {
          const v = optionalNum(p)
          if (v !== undefined) knots.push(v)
        } else if (p.code === 41) {
          const v = optionalNum(p)
          if (v !== undefined) weights.push(v)
        }
      }
      const rawDegree = optionalNum(attrOf(raw, 71))
      let useCtrl = ctrl
      let degree = rawDegree
      if (ctrl.length < 2 && fit.length >= 2) {
        // Fit-point-only spline (common in ezdxf output): no control points
        // were written, so approximate with the fit points as control points.
        useCtrl = fit
        degree = Math.min(3, fit.length - 1)
        warn(doc, strict, {
          code: DxfErrorCode.UNSUPPORTED_GROUP,
          message: 'SPLINE with fit points only (no control points) approximated by using fit points as control points',
          entityType: 'SPLINE',
          ...(handle ? { handle } : {}),
          line: raw.startLine,
        })
      }
      if (degree === undefined || degree >= useCtrl.length) degree = Math.min(3, useCtrl.length - 1)
      finish(
        msp.addSpline(
          {
            controlPoints: useCtrl,
            ...(fit.length > 0 && ctrl.length >= 2 ? { fitPoints: fit } : {}),
            ...(degree !== undefined ? { degree } : {}),
            ...(knots.length === useCtrl.length + degree + 1 ? { knots } : {}),
            ...(weights.length === useCtrl.length ? { weights } : {}),
          },
          attribs,
        ),
      )
      break
    }
    case 'TEXT': {
      const text = decodeDxfText(attrOf(raw, 1)?.value ?? '')
      const halign = optionalNum(attrOf(raw, 72)) ?? 0
      const valign = optionalNum(attrOf(raw, 73)) ?? 0
      const p2 = attrOf(raw, 11)
      const pos: [number, number] = (halign !== 0 || valign !== 0) && p2 ? firstPoint(raw, 11) : firstPoint(raw, 10)
      finish(
        msp.addText(text, pos, {
          ...attribs,
          height: optionalNum(attrOf(raw, 40)) ?? 3.5,
          rotation: degToRad(optionalNum(attrOf(raw, 50)) ?? 0),
          style: attrOf(raw, 7)?.value.trim() ?? 'STANDARD',
          halign,
          valign,
        }),
      )
      break
    }
  }
  return next
}

/**
 * Parse DXF ASCII text into a {@link DxfDocument}.
 *
 * @param input - DXF text (string) or encoded bytes.
 * @param options - `strict` throws on unsupported entities, `encoding` decodes byte input.
 * @returns the parsed document; skipped items are listed in `doc.warnings`.
 */
export function readDXF(input: string | Uint8Array, options: ReadDxfOptions = {}): DxfDocument {
  const text = toText(input, options.encoding)
  const pairs = tokenize(text)
  if (pairs.length === 0) dxfError(DxfErrorCode.BAD_SYNTAX, 'empty DXF input', 'Pass the content of a DXF file.')
  // Pre-scan $ACADVER so the document is created with the right version.
  let acadver = ''
  for (let i = 0; i + 1 < pairs.length; i++) {
    if (pairs[i].code === 9 && pairs[i].value.trim() === '$ACADVER') {
      for (let j = i + 1; j < Math.min(i + 6, pairs.length); j++) {
        if (pairs[j].code === 1) {
          acadver = pairs[j].value.trim()
          break
        }
      }
      break
    }
  }
  let version: 'R12' | 'R2000'
  if (acadver === 'AC1009' || acadver === '') version = 'R12'
  else if (acadver === 'AC1015') version = 'R2000'
  else dxfError(DxfErrorCode.UNSUPPORTED_VERSION, `unsupported DXF version "${acadver}"`, 'Only R12 (AC1009) and R2000 (AC1015) are supported.')

  const doc = new DxfDocument(version)
  doc.layers._clear()
  doc.linetypes._clear()
  const strict = options.strict

  let i = 0
  const n = pairs.length
  let sawEntities = false
  while (i < n) {
    const p = pairs[i]
    if (p.code === 0 && p.value.trim().toUpperCase() === 'SECTION') {
      const namePair = pairs[i + 1]
      if (!namePair || namePair.code !== 2) dxfError(DxfErrorCode.BAD_SYNTAX, `SECTION at line ${p.line} has no name (group 2)`, 'The DXF structure is damaged.')
      const section = namePair.value.trim().toUpperCase()
      // find matching ENDSEC
      let end = i + 2
      while (end < n && !(pairs[end].code === 0 && pairs[end].value.trim().toUpperCase() === 'ENDSEC')) end++
      if (end >= n) dxfError(DxfErrorCode.BAD_SYNTAX, `SECTION ${section} opened at line ${p.line} has no ENDSEC`, 'The DXF text is truncated.')
      if (section === 'HEADER') {
        readHeader(doc, pairs, i + 2, end)
      } else if (section === 'TABLES') {
        readTables(doc, pairs, i + 2, end, strict)
      } else if (section === 'ENTITIES') {
        sawEntities = true
        let j = i + 2
        while (j < end) {
          if (pairs[j].code === 0) j = readEntity(doc, pairs, j, end, strict)
          else j++
        }
      }
      i = end + 1
      continue
    }
    i++
  }
  if (!sawEntities && acadver === '') {
    dxfError(DxfErrorCode.BAD_SYNTAX, 'no SECTION found in DXF input', 'Pass a complete DXF ASCII document.')
  }
  ensureLinetype(doc, 'CONTINUOUS', false, strict)
  ensureLayer(doc, '0', strict)
  return doc
}
