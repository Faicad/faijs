/**
 * @vitest-environment node
 *
 * dxf namespace: document model, R12/R2000 DXF read/write, builder, and
 * runtime registration as a reserved pure-JS binding.
 */
import { describe, expect, it } from 'vitest'
import {
  DxfBuilder,
  DXF_COLOR_BYBLOCK,
  DXF_COLOR_BYLAYER,
  DXF_LINEWEIGHT_BYBLOCK,
  DXF_LINEWEIGHT_BYLAYER,
  DXF_LINEWEIGHT_DEFAULT,
  DxfDocument,
  DxfErrorCode,
  DxfLayerTable,
  DxfLinetypeTable,
  DxfModelspace,
  STANDARD_LINETYPES,
  beginDrawing,
  createDxfNamespace,
  degToRad,
  dxfError,
  evalSpline,
  fmtNum,
  newDXF,
  normalizeSweep,
  radToDeg,
  readDXF,
  sampleSpline,
  writeDXF,
} from '../../src/dxf/index'
import { FaijsError } from '../../src/api/faijs-error'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'

function makeRuntime() {
  return createRuntime({ events: { emit: () => undefined } } as HostPorts)
}

function expectDxfError(fn: () => unknown, code: string): FaijsError {
  try {
    fn()
  } catch (e) {
    expect(e).toBeInstanceOf(FaijsError)
    expect((e as FaijsError).code).toBe(code)
    return e as FaijsError
  }
  throw new Error(`expected FaijsError ${code}`)
}

function expectBoundsClose(bounds: [number, number, number, number] | null, exp: [number, number, number, number]): void {
  expect(bounds).not.toBeNull()
  const b = bounds as [number, number, number, number]
  for (let i = 0; i < 4; i++) expect(b[i]).toBeCloseTo(exp[i], 9)
}

function buildSampleDoc(): DxfDocument {
  const doc = new DxfDocument('R12')
  doc.header.INSUNITS = 4
  doc.layers.add('visible', { color: 7, linetype: 'CONTINUOUS', lineweight: 50 })
  doc.layers.add('hidden', { color: 8, linetype: 'HIDDEN', lineweight: 25 })
  doc.layers.add('center', { color: 1, linetype: 'CENTER', lineweight: 25 })
  const msp = doc.modelspace()
  // washer: two concentric circles on front view
  msp.addCircle([0, 0], 33, { layer: 'visible' })
  msp.addCircle([0, 0], 7.5, { layer: 'visible' })
  // rectangle side view
  msp.addPolyline([[50, -33], [60, -33], [60, 33], [50, 33]], { layer: 'visible', closed: true })
  // hidden lines inside rectangle
  msp.addLine([50, -7.5], [60, -7.5], { layer: 'hidden', linetype: 'BYLAYER' })
  msp.addLine([50, 7.5], [60, 7.5], { layer: 'hidden', linetype: 'BYLAYER' })
  // centre line
  msp.addLine([45, 0], [65, 0], { layer: 'center', lineweight: 25 })
  // arc
  msp.addArc([0, 0], 20, degToRad(30), degToRad(150), { layer: 'visible' })
  // point
  msp.addPoint([5, 5], { layer: 'visible' })
  // text with diameter sign (Latin-1)
  msp.addText('Ø66', [0, 40], { layer: 'visible', height: 5 })
  return doc
}

describe('dxf library surface', () => {
  it('exports constructors, constants and helpers', () => {
    expect(DXF_COLOR_BYBLOCK).toBe(0)
    expect(DXF_COLOR_BYLAYER).toBe(256)
    expect(DXF_LINEWEIGHT_BYLAYER).toBe(-1)
    expect(DXF_LINEWEIGHT_BYBLOCK).toBe(-2)
    expect(DXF_LINEWEIGHT_DEFAULT).toBe(-3)
    const doc = newDXF()
    expect(doc).toBeInstanceOf(DxfDocument)
    expect(doc.layers).toBeInstanceOf(DxfLayerTable)
    expect(doc.linetypes).toBeInstanceOf(DxfLinetypeTable)
    expect(doc.modelspace()).toBeInstanceOf(DxfModelspace)
    const b = beginDrawing({ unit: 'mm' })
    expect(b).toBeInstanceOf(DxfBuilder)
    const b2 = new DxfBuilder({ width: 10, height: 20, unit: 'mm', version: 'R2000' })
    expect(b2.width).toBe(10)
    expect(b2.height).toBe(20)
    expect(b2.build().acadRelease).toBe('R2000')
    expect(beginDrawing({ width: 5, height: 6, unit: 'mm', version: 'R12' }).build().acadRelease).toBe('R12')
    expect(b.line([0, 0], [1, 1]).build().query('LINE').length).toBe(1)
    expect(writeDXF(doc)).toContain('EOF')
    expect(fmtNum(1.5)).toBe('1.5')
    expect(fmtNum(-0)).toBe('0')
    expect(fmtNum(0.0000000001)).toBe('0')
    expect(fmtNum(1.25)).toBe('1.25')
    expect(normalizeSweep(0, Math.PI)).toBeCloseTo(Math.PI, 12)
    expect(normalizeSweep(Math.PI, 0)).toBeCloseTo(Math.PI, 12)
    expect(radToDeg(Math.PI / 2)).toBe(90)
    expect(degToRad(90)).toBeCloseTo(Math.PI / 2, 12)
    expect(() => dxfError(DxfErrorCode.BAD_ARGS, 'boom')).toThrow(/E_DXF_BAD_ARGS/)
    expectDxfError(() => fmtNum(Number.POSITIVE_INFINITY), DxfErrorCode.BAD_ARGS)
    const bytes = new TextEncoder().encode('0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n')
    expect(readDXF(bytes, { encoding: 'utf-8' }).modelspace().entities.length).toBe(0)
  })
})

describe('dxf document model', () => {
  it('new document carries standard linetypes and layer 0', () => {
    const doc = new DxfDocument()
    expect(doc.dxfversion).toBe('AC1009')
    expect(doc.acadRelease).toBe('R12')
    expect(doc.layers.has('0')).toBe(true)
    expect(doc.layers.list().map((l) => l.name)).toEqual(['0'])
    for (const lt of STANDARD_LINETYPES) expect(doc.linetypes.has(lt.name)).toBe(true)
    expect(doc.linetypes.get('hidden')?.pattern).toEqual([2.5, -1.2])
    expect(doc.linetypes.get('center')?.pattern).toEqual([8, -1.5, 0, -1.5])
  })

  it('validates layers, linetypes and entity arguments with structured codes', () => {
    const doc = new DxfDocument()
    expectDxfError(() => doc.layers.add(''), DxfErrorCode.BAD_LAYER)
    expectDxfError(() => doc.layers.add('a', { linetype: 'NOPE' }), DxfErrorCode.BAD_LINETYPE)
    doc.layers.add('a')
    expectDxfError(() => doc.layers.add('A'), DxfErrorCode.BAD_LAYER)
    expectDxfError(() => doc.layers.remove('0'), DxfErrorCode.BAD_LAYER)
    expect(doc.layers.remove('a')).toBe(true)
    expectDxfError(() => doc.linetypes.add('X', { pattern: [1, 'bad' as unknown as number] }), DxfErrorCode.BAD_ARGS)
    const msp = doc.modelspace()
    expectDxfError(() => msp.addCircle([0, 0], 0), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => msp.addCircle([0, 0], -1), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => msp.addLine([0, 0], [1, Number.NaN]), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => msp.addLine([0, 0], [1, 1], { layer: 'missing' }), DxfErrorCode.BAD_LAYER)
    expectDxfError(() => msp.addLine([0, 0], [1, 1], { linetype: 'MISSING' }), DxfErrorCode.BAD_LINETYPE)
    expectDxfError(() => msp.addLine([0, 0], [1, 1], { color: 300 }), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => msp.addPolyline([[0, 0]]), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => msp.addSpline({ controlPoints: [[0, 0], [1, 1]], knots: [0, 1] }), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => new DxfDocument('R14' as unknown as 'R12'), DxfErrorCode.UNSUPPORTED_VERSION)
  })

  it('query, bounds and toJSON behave deterministically', () => {
    const doc = buildSampleDoc()
    const lines = doc.query('LINE')
    expect(lines.length).toBe(3)
    expect(doc.query({ type: 'CIRCLE' }).length).toBe(2)
    expect(doc.query({ layer: 'hidden' }).length).toBe(2)
    expect(doc.query('LINE[layer=="center"]').length).toBe(1)
    expect(doc.query('*[linetype=="BYLAYER"]').length).toBe(doc.modelspace().entities.length)
    expect(doc.query('CIRCLE[layer=="visible"]').length).toBe(2)
    expectDxfError(() => doc.query('LINE[bad predicate'), DxfErrorCode.BAD_ARGS)
    const bounds = doc.bounds()
    expect(bounds).not.toBeNull()
    const [minX, minY, maxX, maxY] = bounds as [number, number, number, number]
    // circle radius 33 at origin; arc radius 20
    expect(minX).toBeCloseTo(-33, 6)
    expect(minY).toBeCloseTo(-33, 6)
    expect(maxX).toBeGreaterThanOrEqual(65)
    expect(maxY).toBeGreaterThanOrEqual(40)
    const snap = doc.toJSON()
    expect(snap.schema).toBe('faijs/dxf-document/1')
    expect(snap.entities.length).toBe(doc.modelspace().entities.length)
    // snapshot is a deep copy
    snap.entities.length = 0
    expect(doc.modelspace().entities.length).toBeGreaterThan(0)
    expect(new DxfDocument().bounds()).toBeNull()
  })

  it('bounds() includes bulge arc extrema, including closing segments', () => {
    // GOTCHA: DXF bulge = tan(sweep/4), positive = CCW from a to b. From
    // (0,0) to (4,0) with bulge 0.5 the arc dips below the chord to y = -1
    // (center (2, 1.5), radius 2.5), NOT above it.
    const below = new DxfDocument()
    below.modelspace().addPolyline([[0, 0, 0.5], [4, 0]])
    expectBoundsClose(below.bounds(), [0, -1, 4, 0])
    const belowLw = new DxfDocument()
    belowLw.modelspace().addLwPolyline([[0, 0, 0.5], [4, 0]])
    expectBoundsClose(belowLw.bounds(), [0, -1, 4, 0])
    // Negative bulge sweeps clockwise and bulges above the chord to y = +1.
    const above = new DxfDocument()
    above.modelspace().addPolyline([[0, 0, -0.5], [4, 0]])
    expectBoundsClose(above.bounds(), [0, 0, 4, 1])
    // Closing segment uses the LAST vertex bulge: (0,4)->(0,0) bulge 0.5
    // bulges left to x = -1 (center (1.5, 2), radius 2.5).
    const closing = new DxfDocument()
    closing.modelspace().addPolyline([[0, 0], [4, 0], [4, 4], [0, 4, 0.5]], { closed: true })
    expectBoundsClose(closing.bounds(), [-1, 0, 4, 4])
    // The written $EXTMIN/$EXTMAX reflect the bulge-aware bounds.
    expect(closing.toDXF()).toContain('$EXTMIN\n10\n-1\n20\n0')
  })

  it('bullet diameter text and spline math round trip in memory', () => {
    const doc = new DxfDocument()
    const sp = doc.modelspace().addSpline([[0, 0], [5, 10], [10, 0]])
    expect(sp.degree).toBe(2)
    expect(sp.knots).toEqual([0, 0, 0, 1, 1, 1])
    const mid = evalSpline(sp, 0.5)
    expect(mid[0]).toBeCloseTo(5, 6)
    expect(mid[1]).toBeCloseTo(5, 6)
    const sampled = sampleSpline(sp, 4)
    expect(sampled.length).toBe(5)
    expect(sampled[0][0]).toBeCloseTo(0, 6)
    expect(sampled[sampled.length - 1][0]).toBeCloseTo(10, 6)
    const rt = doc.modelspace().addSpline({ controlPoints: [[0, 0], [2, 2], [4, 0]], weights: [1, 2, 1] })
    expect(rt.weights).toEqual([1, 2, 1])
  })
})

describe('DXF R12 write', () => {
  it('writes sections, tables, entities and degrees', () => {
    const doc = buildSampleDoc()
    const dxf = doc.toDXF()
    expect(dxf).toBe(doc.toDXF())
    expect(dxf.endsWith('\n')).toBe(true)
    const lines = dxf.split('\n')
    const pairs: Array<[number, string]> = []
    for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([Number(lines[i]), lines[i + 1]])
    expect(pairs[0]).toEqual([0, 'SECTION'])
    expect(pairs[1]).toEqual([2, 'HEADER'])
    const header = dxf.slice(0, dxf.indexOf('ENDSEC'))
    expect(header).toContain('$ACADVER\n1\nAC1009')
    expect(header).toContain('$INSUNITS\n70\n4')
    expect(header).toContain('$EXTMIN')
    expect(dxf).toContain('TABLE\n2\nLTYPE')
    expect(dxf).toContain('TABLE\n2\nLAYER')
    expect(dxf).toContain('TABLE\n2\nSTYLE')
    // layer records
    expect(dxf).toMatch(/0\nLAYER\n2\nvisible\n70\n0\n62\n7\n6\nCONTINUOUS/)
    expect(dxf).toMatch(/0\nLAYER\n2\nhidden\n70\n0\n62\n8\n6\nHIDDEN/)
    // hidden linetype pattern groups 49
    expect(dxf).toMatch(/0\nLTYPE\n2\nHIDDEN\n70\n0\n3\nHidden __ __ __ __\n72\n65\n73\n2\n40\n3.7\n49\n2.5\n49\n-1.2/)
    // entity types present
    for (const t of ['LINE', 'CIRCLE', 'ARC', 'POINT', 'POLYLINE', 'VERTEX', 'SEQEND', 'TEXT']) {
      expect(dxf).toContain(`0\n${t}\n`)
    }
    // arc angles in degrees: 30 / 150
    expect(dxf).toContain('50\n30\n51\n150')
    // polyline closed flag and bulge omission
    expect(dxf).toMatch(/0\nPOLYLINE\n66\n1\n70\n1\n8\nvisible/)
    // text diameter sign + height + alignment
    expect(dxf).toContain('1\n\\U+00D866')
    expect(dxf).toContain('40\n5')
    // no handles / no lineweight in R12
    expect(dxf).not.toContain('\n370\n')
    expect(dxf).not.toContain('\n420\n')
    expect(dxf.trimEnd().endsWith('EOF')).toBe(true)
  })

  it('degrades LWPOLYLINE and SPLINE to POLYLINE in R12 output', () => {
    const doc = new DxfDocument('R12')
    doc.modelspace().addLwPolyline([[0, 0], [10, 0], [10, 10]], { closed: true })
    const sp = doc.modelspace().addSpline([[0, 0], [5, 10], [10, 0]])
    const dxf = doc.toDXF()
    expect(dxf).not.toContain('0\nLWPOLYLINE\n')
    expect(dxf).not.toContain('0\nSPLINE\n')
    const vertexCount = (dxf.match(/\n0\nVERTEX\n/g) ?? []).length
    expect(vertexCount).toBe(3 + sampleSpline(sp, 12).length)
    // bulge written when given
    const doc2 = new DxfDocument()
    doc2.modelspace().addPolyline([[0, 0, 0.5], [10, 0]], { closed: false })
    expect(doc2.toDXF()).toContain('42\n0.5')
  })

  it('escapes characters above Latin-1 as \\U+XXXX', () => {
    const doc = new DxfDocument()
    doc.modelspace().addText('直径66', [0, 0])
    const dxf = doc.toDXF()
    expect(dxf).toContain('1\n\\U+76F4\\U+5F8466')
    const back = readDXF(dxf)
    expect(back.query('TEXT')[0]).toMatchObject({ text: '直径66' })
  })
})

describe('DXF read', () => {
  it('round-trips the sample R12 document', () => {
    const doc = buildSampleDoc()
    const dxf = doc.toDXF()
    const back = readDXF(dxf)
    expect(back.warnings).toEqual([])
    expect(back.acadRelease).toBe('R12')
    expect(back.header.INSUNITS).toBe(4)
    expect(back.layers.list().map((l) => l.name)).toEqual(['0', 'visible', 'hidden', 'center'])
    expect(back.layers.get('hidden')).toMatchObject({ color: 8, linetype: 'HIDDEN', lineweight: -3 })
    // R12 cannot carry lineweight: back to default -3
    expect(back.linetypes.get('CENTER')?.pattern).toEqual([8, -1.5, 0, -1.5])
    const ents = back.modelspace().entities
    expect(ents.length).toBe(doc.modelspace().entities.length)
    const circles = back.query('CIRCLE')
    expect(circles.length).toBe(2)
    expect(circles[0]).toMatchObject({ center: [0, 0], radius: 33, layer: 'visible' })
    const arcs = back.query('ARC')
    expect(arcs[0]).toMatchObject({ radius: 20 })
    expect((arcs[0] as { startAngle: number }).startAngle).toBeCloseTo(Math.PI / 6, 9)
    expect((arcs[0] as { endAngle: number }).endAngle).toBeCloseTo((5 * Math.PI) / 6, 9)
    const polys = back.query('POLYLINE')
    expect(polys.length).toBe(1)
    expect(polys[0]).toMatchObject({ closed: true, layer: 'visible' })
    expect((polys[0] as { points: number[][] }).points.length).toBe(4)
    const texts = back.query('TEXT')
    expect(texts[0]).toMatchObject({ text: 'Ø66', height: 5, layer: 'visible' })
    expect(back.query('POINT').length).toBe(1)
    // re-writing the parsed doc is stable
    expect(back.toDXF()).toBe(dxf)
  })

  it('reads R2000 LWPOLYLINE, SPLINE, lineweight, trueColor and handles', () => {
    const doc = new DxfDocument('R2000')
    doc.layers.add('vis', { color: 7, trueColor: 0x00ff00, linetype: 'CONTINUOUS', lineweight: 50 })
    doc.layers.add('hid', { color: 8, linetype: 'HIDDEN', lineweight: 25 })
    const msp = doc.modelspace()
    msp.addLwPolyline([[0, 0], [10, 0, 0.5], [10, 10]], { layer: 'vis', closed: true, lineweight: 35 })
    msp.addSpline({ controlPoints: [[0, 0], [5, 10], [10, 0]], degree: 2 }, { layer: 'vis', trueColor: 0xff0000 })
    msp.addCircle([20, 20], 5, { layer: 'hid' })
    const dxf = doc.toDXF()
    expect(dxf).toBe(doc.toDXF())
    expect(dxf).toContain('$ACADVER\n1\nAC1015')
    expect(dxf).toContain('$HANDSEED')
    expect(dxf).toContain('0\nLWPOLYLINE\n')
    expect(dxf).toContain('100\nAcDbPolyline')
    expect(dxf).toContain('0\nSPLINE\n')
    expect(dxf).toContain('100\nAcDbSpline')
    expect(dxf).toContain('370\n35')
    expect(dxf).toContain('420\n16711680')
    expect(dxf).toContain('0\nBLOCK_RECORD\n')
    expect(dxf).toContain('2\nOBJECTS\n')

    const back = readDXF(dxf)
    expect(back.warnings).toEqual([])
    expect(back.acadRelease).toBe('R2000')
    expect(back.layers.get('vis')).toMatchObject({ color: 7, trueColor: 0x00ff00, lineweight: 50, linetype: 'CONTINUOUS' })
    expect(back.layers.get('hid')).toMatchObject({ lineweight: 25, linetype: 'HIDDEN' })
    const lw = back.query('LWPOLYLINE')[0] as { points: number[][]; closed: boolean; lineweight: number; layer: string }
    expect(lw.closed).toBe(true)
    expect(lw.lineweight).toBe(35)
    expect(lw.layer).toBe('vis')
    expect(lw.points).toEqual([[0, 0], [10, 0, 0.5], [10, 10]])
    const sp = back.query('SPLINE')[0] as { controlPoints: number[][]; degree: number; knots: number[]; trueColor?: number }
    expect(sp.degree).toBe(2)
    expect(sp.controlPoints).toEqual([[0, 0], [5, 10], [10, 0]])
    expect(sp.knots).toEqual([0, 0, 0, 1, 1, 1])
    expect(sp.trueColor).toBe(0xff0000)
    expect(back.query('CIRCLE')[0]).toMatchObject({ layer: 'hid', radius: 5 })
  })

  it('regenerates R2000 handles on write (no collisions with source handles, valid $HANDSEED)', () => {
    const fixture = [
      '0', 'SECTION', '2', 'HEADER',
      '9', '$ACADVER', '1', 'AC1015',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LINE', '5', '5000', '8', '0', '10', '0', '20', '0', '11', '1', '21', '1',
      '0', 'CIRCLE', '5', '5001', '8', '0', '10', '0', '20', '0', '40', '2',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n')
    const doc = readDXF(fixture)
    expect(doc.query('LINE')[0]).toMatchObject({ handle: '5000' })
    expect(doc.query('CIRCLE')[0]).toMatchObject({ handle: '5001' })
    doc.modelspace().addLine([0, 0], [2, 2])
    const dxf = doc.toDXF()
    expect(dxf).toBe(doc.toDXF())
    const lines = dxf.split('\n')
    const pairs: Array<[number, string]> = []
    for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([Number(lines[i]), lines[i + 1]])
    const handles: string[] = []
    let handseed = ''
    for (let i = 0; i < pairs.length; i++) {
      const [code, value] = pairs[i]
      if (code === 9 && value === '$HANDSEED' && pairs[i + 1]?.[0] === 5) {
        handseed = pairs[i + 1][1]
      } else if (code === 5 && !(i > 0 && pairs[i - 1][0] === 9)) {
        handles.push(value)
      }
    }
    expect(handles.length).toBeGreaterThan(0)
    expect(new Set(handles).size).toBe(handles.length)
    expect(handles).not.toContain('5000')
    expect(handles).not.toContain('5001')
    const maxHandle = Math.max(...handles.map((h) => Number.parseInt(h, 16)))
    expect(Number.parseInt(handseed, 16)).toBeGreaterThan(maxHandle)
    const back = readDXF(dxf)
    expect(back.query('LINE').length).toBe(2)
    expect(back.query('CIRCLE').length).toBe(1)
    expect(back.modelspace().entities.map((e) => e.handle)).not.toContain('5000')
    expect(back.modelspace().entities.map((e) => e.handle)).not.toContain('5001')
    expect(new Set(back.modelspace().entities.map((e) => e.handle)).size).toBe(3)
  })

  it('tolerates CRLF, comments and blank lines; reports warnings and strict mode', () => {
    const fixture = [
      '999', 'comment line',
      '0', 'SECTION', '2', 'HEADER',
      '9', '$ACADVER', '1', 'AC1015',
      '9', '$INSUNITS', '70', '4',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '5', '21', '5',
      '0', 'HATCH', '8', '0', '2', 'SOLID',
      '0', 'CIRCLE', '8', 'undefinedlayer', '10', '1', '20', '2', '40', '3',
      '0', 'ENDSEC', '0', 'EOF', '',
    ].join('\r\n')
    const doc = readDXF(fixture)
    expect(doc.query('LINE').length).toBe(1)
    expect(doc.query('CIRCLE').length).toBe(1)
    expect(doc.query('HATCH').length).toBe(0)
    expect(doc.layers.has('undefinedlayer')).toBe(true)
    expect(doc.warnings.some((w) => w.code === DxfErrorCode.UNSUPPORTED_ENTITY && w.entityType === 'HATCH')).toBe(true)
    expect(doc.warnings.some((w) => w.message.includes('undefinedlayer'))).toBe(true)
    const err = expectDxfError(() => readDXF(fixture, { strict: true }), DxfErrorCode.UNSUPPORTED_ENTITY)
    expect(err.message).toContain('HATCH')
  })

  it('reports syntax and version errors with line numbers', () => {
    expectDxfError(() => readDXF('not-a-dxf'), DxfErrorCode.BAD_SYNTAX)
    expectDxfError(() => readDXF('0\nSECTION\n2\n'), DxfErrorCode.BAD_SYNTAX)
    const badVer = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1021', '0', 'ENDSEC', '0', 'EOF'].join('\n')
    expectDxfError(() => readDXF(badVer), DxfErrorCode.UNSUPPORTED_VERSION)
    try {
      readDXF('0\nSECTION\n2\nENTITIES\n0\nLINE\n10\nabc\n20\n0\n0\nENDSEC\n0\nEOF')
      throw new Error('expected failure')
    } catch (e) {
      expect((e as FaijsError).code).toBe(DxfErrorCode.BAD_SYNTAX)
      expect((e as FaijsError).message).toMatch(/line 8/)
    }
    const noSection = ['0', 'LINE', '10', '0'].join('\n')
    expectDxfError(() => readDXF(noSection), DxfErrorCode.BAD_SYNTAX)
    // bytes input (UTF-8) + Latin-1 diameter sign
    const txt = new DxfDocument().modelspace()
    void txt
    const d = new DxfDocument()
    d.modelspace().addText('Ø66', [0, 0])
    const back = readDXF(new TextEncoder().encode(d.toDXF()))
    expect(back.query('TEXT')[0]).toMatchObject({ text: 'Ø66' })
    expectDxfError(() => readDXF(42 as unknown as string), DxfErrorCode.BAD_ARGS)
  })

  it('reads POLYLINE with bulge and TEXT alignment, missing linetype warning', () => {
    const fixture = [
      '0', 'SECTION', '2', 'TABLES',
      '0', 'TABLE', '2', 'LTYPE', '70', '0', '0', 'ENDTAB',
      '0', 'TABLE', '2', 'LAYER', '70', '1',
      '0', 'LAYER', '2', '0', '70', '0', '62', '7', '6', 'DASHED',
      '0', 'ENDTAB', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'POLYLINE', '8', '0', '66', '1', '70', '1',
      '0', 'VERTEX', '8', '0', '10', '0', '20', '0', '42', '1',
      '0', 'VERTEX', '8', '0', '10', '10', '20', '0',
      '0', 'SEQEND', '8', '0',
      '0', 'TEXT', '8', '0', '10', '0', '20', '0', '40', '4', '1', 'A', '72', '1', '11', '5', '21', '6',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n')
    const doc = readDXF(fixture)
    // DASHED referenced by layer but not defined -> standard pattern restored with warning
    expect(doc.linetypes.get('DASHED')?.pattern).toEqual([4, -2])
    expect(doc.warnings.some((w) => w.message.includes('DASHED'))).toBe(true)
    const poly = doc.query('POLYLINE')[0] as { points: number[][]; closed: boolean }
    expect(poly.closed).toBe(true)
    expect(poly.points).toEqual([[0, 0, 1], [10, 0]])
    const text = doc.query('TEXT')[0] as { position: number[]; halign: number }
    expect(text.position).toEqual([5, 6])
    expect(text.halign).toBe(1)
  })
})

describe('dxf.begin builder', () => {
  it('chains layer/entity calls and builds the same document model', () => {
    const doc = createDxfNamespace().begin({ width: 210, height: 297, unit: 'mm' }) as ReturnType<typeof import('../../src/dxf/index').beginDrawing>
    expect(doc.width).toBe(210)
    expect(doc.height).toBe(297)
    doc
      .layer('visible', { color: 7, lineweight: 50 })
      .line([0, 0], [100, 0])
      .circle([0, 0], 33)
      .arc([0, 0], 20, 0, Math.PI / 2)
      .point([1, 1])
      .polyline([[0, 0], [10, 0], [10, 5]], { closed: true })
      .lwpolyline([[0, 0], [5, 5]])
      .spline([[0, 0], [5, 5], [10, 0]])
      .text('Ø66', [0, 40], { height: 5 })
      .layer('hidden', { linetype: 'HID', pattern: [3, -1.5], color: 8 })
      .line([0, -10], [100, -10])
      .layer('visible')
    const built = doc.build()
    const ents = built.query('*')
    expect(ents.length).toBe(9)
    expect(ents[0]).toMatchObject({ type: 'LINE', layer: 'visible', lineweight: -1 })
    expect(ents[1]).toMatchObject({ type: 'CIRCLE', layer: 'visible' })
    expect(ents[5]).toMatchObject({ type: 'LWPOLYLINE', layer: 'visible' })
    expect(ents[8]).toMatchObject({ type: 'LINE', layer: 'hidden', linetype: 'BYLAYER' })
    expect(built.layers.get('hidden')?.linetype).toBe('HID')
    expect(built.linetypes.get('HID')?.pattern).toEqual([3, -1.5])
    // explicitly passed layer overrides the current layer
    const doc2 = createDxfNamespace().begin({ unit: 'mm' }) as ReturnType<typeof import('../../src/dxf/index').beginDrawing>
    doc2.layer('a').line([0, 0], [1, 0], { layer: '0' })
    expect(doc2.build().query('*')[0]).toMatchObject({ layer: '0' })
  })

  it('updates an existing layer and rejects invalid builder input', () => {
    const b = createDxfNamespace().begin({ unit: 'in', version: 'R2000' }) as ReturnType<typeof import('../../src/dxf/index').beginDrawing>
    b.layer('x', { color: 1, linetype: 'CONTINUOUS' }).layer('x', { color: 3, lineweight: 25 })
    const doc = b.build()
    expect(doc.acadRelease).toBe('R2000')
    expect(doc.layers.get('x')).toMatchObject({ color: 3, lineweight: 25 })
    expect(doc.header.INSUNITS).toBe(1)
    expectDxfError(() => (createDxfNamespace().begin({ unit: 'mm', version: 'R14' as 'R12' })), DxfErrorCode.UNSUPPORTED_VERSION)
    expectDxfError(() => (createDxfNamespace().begin({ unit: 'mm' }) as ReturnType<typeof import('../../src/dxf/index').beginDrawing>).layer('y', { linetype: 'NOPE' }), DxfErrorCode.BAD_LINETYPE)
  })

  it('defines or updates linetypes from layer pattern under linetype/layer name', () => {
    const b = beginDrawing({ unit: 'mm' })
    // pattern without linetype: linetype name falls back to the layer name
    b.layer('slot', { pattern: [6, -1, 0, -1] })
    expect(b.document.layers.get('slot')?.linetype).toBe('SLOT')
    expect(b.document.linetypes.get('SLOT')?.pattern).toEqual([6, -1, 0, -1])
    // pattern with linetype on a new linetype
    b.layer('hidden2', { linetype: 'MYHID', pattern: [3, -1.5], color: 8 })
    expect(b.document.layers.get('hidden2')?.linetype).toBe('MYHID')
    expect(b.document.linetypes.get('MYHID')?.pattern).toEqual([3, -1.5])
    // pattern updates an existing standard linetype instead of being ignored
    b.layer('hidden3', { linetype: 'HIDDEN', pattern: [2, -0.8] })
    expect(b.document.layers.get('hidden3')?.linetype).toBe('HIDDEN')
    expect(b.document.linetypes.get('HIDDEN')?.pattern).toEqual([2, -0.8])
    // updating an existing layer still applies pattern changes
    b.layer('slot', { pattern: [4, -2] })
    expect(b.document.linetypes.get('SLOT')?.pattern).toEqual([4, -2])
    expect(b.document.layers.get('slot')?.linetype).toBe('SLOT')
    // invalid pattern values are rejected
    expectDxfError(() => beginDrawing({ unit: 'mm' }).layer('bad', { pattern: [Number.NaN] }), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => beginDrawing({ unit: 'mm' }).layer('bad', { pattern: 'x' as unknown as number[] }), DxfErrorCode.BAD_LINETYPE)
  })
})

describe('dxf namespace in the faijs runtime', () => {
  it('exposes new/readDXF/begin and runs a drawing script', async () => {
    const ns = createDxfNamespace() as unknown as Record<string, unknown>
    expect(typeof ns.new).toBe('function')
    expect(typeof ns.readDXF).toBe('function')
    expect(typeof ns.begin).toBe('function')
    const rt = makeRuntime()
    const code = `// apiVersion: 1
export default async (cad) => {
  const doc = dxf.begin({ width: 100, height: 100, unit: 'mm' })
    .layer('visible', { color: 7 })
    .circle([0, 0], 33)
    .line([-40, 0], [40, 0], { layer: 'visible' })
    .build()
  const text = doc.toDXF()
  const back = dxf.readDXF(text)
  return { n: back.query('CIRCLE').length }
}`
    const out = await rt.execute(code)
    expect(out.failedAt).toBeUndefined()
  })

  it('is a reserved binding and cannot be overridden by the host', () => {
    expect(() => makeRuntime().registerLib('dxf', {})).toThrow(/E_CAD_RESERVED/)
    expect(() => createRuntime({ events: { emit: () => undefined } } as HostPorts, { dxf: {} })).toThrow(/E_CAD_RESERVED/)
  })
})
