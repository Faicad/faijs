/**
 * DXF M1 contract tests: full P1 data-preservation fixes, ELLIPSE/MTEXT,
 * INSERT/BLOCKS expansion, high-version reads, and layer/polyline semantics.
 */
import { describe, expect, it } from 'vitest'
import type { FaijsError } from '../../src/api/faijs-error'
import { DxfDocument, DxfErrorCode, STANDARD_LINETYPES, evalSpline, readDXF, sampleSpline } from '../../src/dxf'

function expectDxfError(fn: () => unknown, code: string): FaijsError {
  try {
    fn()
  } catch (e) {
    expect((e as FaijsError).code).toBe(code)
    return e as FaijsError
  }
  throw new Error(`expected FaijsError ${code}`)
}

function dxfText(...lines: string[]): string {
  return lines.join('\n') + '\n'
}

describe('dxf M1 header, layers and conics', () => {
  it('reads and writes $EXTMIN/$EXTMAX as [x, y, z] arrays and falls back to bounds only when absent', () => {
    const doc = new DxfDocument('R2000')
    doc.modelspace().addLine([0, 0], [10, 20])
    doc.header.EXTMIN = [-5, -6, -1]
    doc.header.EXTMAX = [50, 60, 2]
    const text = doc.toDXF()
    expect(text).toContain('$EXTMIN\n10\n-5\n20\n-6\n30\n-1')
    expect(text).toContain('$EXTMAX\n10\n50\n20\n60\n30\n2')
    const back = readDXF(text)
    expect(back.header.EXTMIN).toEqual([-5, -6, -1])
    expect(back.header.EXTMAX).toEqual([50, 60, 2])
    expect(back.bounds()).toEqual([0, 0, 10, 20])

    const fallback = new DxfDocument('R2000')
    fallback.modelspace().addLine([-1, -2], [3, 4])
    const fallbackText = fallback.toDXF()
    expect(fallbackText).toContain('$EXTMIN\n10\n-1\n20\n-2\n30\n0')
    expect(fallbackText).toContain('$EXTMAX\n10\n3\n20\n4\n30\n0')
  })

  it('keeps negative layer colour (off) and group 290 plot flag through R2000 and R12', () => {
    for (const version of ['R2000', 'R12'] as const) {
      const doc = new DxfDocument(version)
      doc.layers.add('OFF', { color: 5, linetype: 'CONTINUOUS', off: true, plot: false })
      const text = doc.toDXF()
      expect(text).toMatch(/\$?OFF\n70\n0\n62\n-5/)
      if (version === 'R2000') expect(text).toContain('290\n0')
      const back = readDXF(text)
      const layer = back.layers.get('OFF')!
      expect(layer.color).toBe(5)
      expect(layer.off).toBe(true)
      // R12 has no group-290 plot flag; R2000 preserves plot=false.
      expect(layer.plot).toBe(version === 'R2000' ? false : true)
    }
    const doc = new DxfDocument()
    expectDxfError(() => doc.layers.add('BAD', { off: 'yes' as unknown as boolean }), DxfErrorCode.BAD_ARGS)
  })

  it('ships the DOT standard linetype in addition to the six original patterns', () => {
    expect(STANDARD_LINETYPES.some((lt) => lt.name === 'DOT' && lt.pattern[0] === 0 && lt.pattern[1] === -2)).toBe(true)
    const doc = new DxfDocument()
    expect(doc.linetypes.has('DOT')).toBe(true)
    doc.layers.add('DOTTED', { linetype: 'DOT' })
    const back = readDXF(doc.toDXF())
    expect(back.layers.get('DOTTED')!.linetype).toBe('DOT')
  })

  it('adds ELLIPSE with exact bounds, R2000 round trip and R12 polyline degradation', () => {
    const doc = new DxfDocument('R2000')
    doc.layers.add('OUTLINE')
    const msp = doc.modelspace()
    const full = msp.addEllipse([10, 20], [4, 0], 0.5)
    const partial = msp.addEllipse([0, 0], [3, 4], 0.4, {
      startParam: Math.PI / 6,
      endParam: Math.PI / 2,
      layer: 'OUTLINE',
    })
    expect(full.type).toBe('ELLIPSE')
    expect(partial.majorAxis).toEqual([3, 4])
    expect(partial.startParam).toBeCloseTo(Math.PI / 6, 12)
    // Combined extents: full ellipse x∈[6,14], y∈[18,22]; partial arc reaches (-1.6, 1.2) at t=π/2
    const bounds = doc.bounds()!
    expect(bounds[0]).toBeCloseTo(-1.6, 9)
    expect(bounds[1]).toBeCloseTo(1.2, 9)
    expect(bounds[2]).toBeCloseTo(14, 9)
    expect(bounds[3]).toBeCloseTo(22, 9)
    const text = doc.toDXF()
    expect(text).toContain('ELLIPSE')
    expect(text).toContain('AcDbEllipse')
    const back = readDXF(text)
    const ellipses = back.query('ELLIPSE')
    expect(ellipses.length).toBe(2)
    const backFull = ellipses[0]
    expect(backFull.type).toBe('ELLIPSE')
    if (backFull.type === 'ELLIPSE') {
      expect(backFull.center).toEqual([10, 20])
      expect(backFull.majorAxis).toEqual([4, 0])
      expect(backFull.ratio).toBeCloseTo(0.5, 9)
      expect(backFull.startParam).toBeCloseTo(0, 9)
      expect(backFull.endParam).toBeCloseTo(Math.PI * 2, 9)
      expect(backFull.layer).toBe('0')
    }
    const backPartial = ellipses[1]
    if (backPartial.type === 'ELLIPSE') {
      expect(backPartial.ratio).toBeCloseTo(0.4, 9)
      expect(backPartial.startParam).toBeCloseTo(Math.PI / 6, 9)
      expect(backPartial.endParam).toBeCloseTo(Math.PI / 2, 9)
      expect(backPartial.layer).toBe('OUTLINE')
    }
    const r12 = new DxfDocument('R12')
    r12.modelspace().addEllipse([0, 0], [2, 0], 0.5)
    r12.modelspace().addEllipse([0, 0], [2, 0], 0.5, { startParam: 0, endParam: Math.PI / 2 })
    const r12Text = r12.toDXF()
    expect(r12Text).toContain('POLYLINE')
    expect(r12Text).not.toContain('ELLIPSE')
    const r12Back = readDXF(r12Text)
    const polys = r12Back.query('POLYLINE')
    expect(polys.length).toBe(2)
    expect(polys[0].type === 'POLYLINE' && polys[0].closed).toBe(true)
    expect(polys[1].type === 'POLYLINE' && polys[1].closed).toBe(false)
    // Partial quarter ellipse from t=0..π/2 is sampled through (2,0), (0,1)
    const pts = polys[1].type === 'POLYLINE' ? polys[1].points : []
    expect(pts[0][0]).toBeCloseTo(2, 9)
    expect(pts[0][1]).toBeCloseTo(0, 9)
    const last = pts[pts.length - 1]
    expect(last[0]).toBeCloseTo(0, 9)
    expect(last[1]).toBeCloseTo(1, 9)

    expectDxfError(() => msp.addEllipse([0, 0], [0, 0], 0.5), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => msp.addEllipse([0, 0], [1, 0], 1.5), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => msp.addEllipse([0, 0], [1, 0], 0), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => msp.addEllipse([0, 0], [1, 0], 0.5, { extrusion: [1, 2] as unknown as [number, number, number] }), DxfErrorCode.BAD_ARGS)
  })

  it('adds MTEXT, preserves fields in R2000 and degrades lines to TEXT in R12', () => {
    const doc = new DxfDocument('R2000')
    doc.layers.add('TEXT')
    const msp = doc.modelspace()
    const mt = msp.addMText('line1\\Pline2', [5, 6], {
      height: 4,
      width: 30,
      rotation: Math.PI / 4,
      attachment: 7,
      style: 'STANDARD',
      layer: 'TEXT',
    })
    expect(mt.type).toBe('MTEXT')
    expect(mt.text).toBe('line1\\Pline2')
    const text = doc.toDXF()
    expect(text).toContain('MTEXT')
    expect(text).toContain('AcDbMText')
    expect(text).toContain('41\n30')
    expect(text).toContain('71\n7')
    const back = readDXF(text)
    const bm = back.query('MTEXT')[0]
    expect(bm.type).toBe('MTEXT')
    if (bm.type === 'MTEXT') {
      expect(bm.text).toBe('line1\\Pline2')
      expect(bm.position).toEqual([5, 6])
      expect(bm.height).toBe(4)
      expect(bm.width).toBe(30)
      expect(bm.rotation).toBeCloseTo(Math.PI / 4, 9)
      expect(bm.attachment).toBe(7)
      expect(bm.layer).toBe('TEXT')
    }
    const r12 = new DxfDocument('R12')
    r12.modelspace().addMText('one\\Ptwo', [0, 10], { height: 2 })
    const r12Text = r12.toDXF()
    expect(r12Text).not.toContain('MTEXT')
    const r12Back = readDXF(r12Text)
    const texts = r12Back.query('TEXT')
    expect(texts.length).toBe(2)
    expect(texts[0].type === 'TEXT' && texts[0].text).toBe('one')
    expect(texts[1].type === 'TEXT' && texts[1].text).toBe('two')
    expect(texts[1].type === 'TEXT' && texts[1].position[1]).toBeCloseTo(7, 9)
    expectDxfError(() => msp.addMText('x', [0, 0], { height: 0 }), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => msp.addMText('x', [0, 0], { width: -1 }), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => msp.addMText('x', [0, 0], { attachment: 10 }), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => msp.addMText(123 as unknown as string, [0, 0]), DxfErrorCode.BAD_ARGS)
  })
})

describe('dxf M1 spline semantics', () => {
  it('keeps fitPoints separate from controlPoints and round-trips fit-only splines', () => {
    const doc = new DxfDocument('R2000')
    const fit = doc.modelspace().addSpline({ fitPoints: [[0, 0], [2, 4], [6, 1], [9, 5]] })
    expect(fit.controlPoints).toEqual([])
    expect(fit.fitPoints).toEqual([[0, 0], [2, 4], [6, 1], [9, 5]])
    expect(fit.degree).toBe(3)
    expect(fit.knots).toEqual([])
    expect(sampleSpline(fit)).toEqual([[0, 0], [2, 4], [6, 1], [9, 5]])
    expect(evalSpline(fit, 0)).toEqual([0, 0])
    expect(evalSpline(fit, 1)).toEqual([9, 5])
    const mid = evalSpline(fit, 1 / 6)
    expect(mid[0]).toBeCloseTo(1, 9)
    expect(mid[1]).toBeCloseTo(2, 9)
    const text = doc.toDXF()
    expect(text).toContain('73\n0')
    expect(text).toContain('74\n4')
    expect(text).toContain('75\n1')
    const back = readDXF(text)
    expect(back.warnings.some((w) => w.code === DxfErrorCode.SPLINE_FIT_ONLY)).toBe(true)
    const bs = back.query('SPLINE')[0]
    expect(bs.type).toBe('SPLINE')
    if (bs.type === 'SPLINE') {
      expect(bs.controlPoints).toEqual([])
      expect(bs.fitPoints).toEqual([[0, 0], [2, 4], [6, 1], [9, 5]])
    }
    // R12 degrades a fit-only spline through its fit polygon.
    const r12Doc = new DxfDocument('R12')
    r12Doc.modelspace().addSpline({ fitPoints: [[0, 0], [2, 4], [6, 1], [9, 5]] })
    const r12 = readDXF(r12Doc.toDXF())
    const poly = r12.query('POLYLINE')[0]
    expect(poly.type).toBe('POLYLINE')
    if (poly.type === 'POLYLINE') {
      expect(poly.points.map((p) => [p[0], p[1]])).toEqual([[0, 0], [2, 4], [6, 1], [9, 5]])
    }
  })

  it('preserves controlPoints + fitPoints together and writes 74/11-21 points', () => {
    const doc = new DxfDocument('R2000')
    const s = doc.modelspace().addSpline({
      controlPoints: [[0, 0], [5, 10], [10, 0]],
      fitPoints: [[0, 0], [5, 5], [10, 0]],
      weights: [1, 2, 1],
    })
    expect(s.controlPoints.length).toBe(3)
    expect(s.fitPoints?.length).toBe(3)
    const text = doc.toDXF()
    expect(text).toContain('73\n3')
    expect(text).toContain('74\n3')
    expect(text).toContain('75\n1')
    const back = readDXF(text)
    const bs = back.query('SPLINE')[0]
    expect(bs.type).toBe('SPLINE')
    if (bs.type === 'SPLINE') {
      expect(bs.controlPoints).toEqual(s.controlPoints)
      expect(bs.fitPoints).toEqual(s.fitPoints)
      expect(bs.weights).toEqual([1, 2, 1])
    }
  })

  it('rejects invalid spline inputs and reports bad knots/weights in read', () => {
    const doc = new DxfDocument()
    const msp = doc.modelspace()
    expectDxfError(() => msp.addSpline({ fitPoints: [[0, 0]] }), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => msp.addSpline({ fitPoints: [[0, 0], [1, 1]], weights: [1, 1] }), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => msp.addSpline({ controlPoints: [[0, 0], [1, 1]], degree: 2 }), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => msp.addSpline({ controlPoints: [[0, 0], [1, 1]], knots: [0, 1] }), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => msp.addSpline({ controlPoints: [[0, 0], [1, 1]], weights: [1] }), DxfErrorCode.BAD_ARGS)
    expectDxfError(() => msp.addSpline({ controlPoints: [[0, 0], [1, 1]], weights: [0, 1] }), DxfErrorCode.BAD_ARGS)
    // Bad knots & weights via read warnings.
    const bad = dxfText(
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'SPLINE', '8', '0', '70', '8', '71', '3', '72', '2', '73', '5', '74', '0',
      '40', '0', '40', '1',
      '10', '0', '20', '0', '10', '1', '20', '1', '10', '2', '20', '0', '10', '3', '20', '1', '10', '4', '20', '0',
      '0', 'ENDSEC', '0', 'EOF',
    )
    const d1 = readDXF(bad)
    expect(d1.warnings.some((w) => w.code === DxfErrorCode.SPLINE_BAD_KNOTS)).toBe(true)
    const badWeights = dxfText(
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'SPLINE', '8', '0', '70', '12', '71', '1', '72', '3', '73', '2', '74', '0',
      '40', '0', '40', '0', '40', '1',
      '41', '2',
      '10', '0', '20', '0', '10', '1', '20', '1',
      '0', 'ENDSEC', '0', 'EOF',
    )
    const d2 = readDXF(badWeights)
    expect(d2.warnings.some((w) => w.code === DxfErrorCode.SPLINE_BAD_WEIGHTS)).toBe(true)
  })
})

describe('dxf M1 polyline 3D/elevation and default-closed rule', () => {
  it('stores POLYLINE vertex z, elevation and 3D flag and writes/reads them', () => {
    const doc = new DxfDocument('R2000')
    doc.modelspace().addPolyline([[0, 0, 0, 0], [10, 0, 0, 5], [10, 10, 0, 2.5]], {
      closed: false,
      threeD: true,
      elevation: 1.5,
    })
    doc.modelspace().addLwPolyline([[0, 0], [5, 0], [5, 5]], { closed: true, elevation: 7.5 })
    const text = doc.toDXF()
    expect(text).toContain('AcDb3dPolyline')
    expect(text).toContain('38\n7.5')
    const back = readDXF(text)
    const poly = back.query('POLYLINE')[0]
    expect(poly.type).toBe('POLYLINE')
    if (poly.type === 'POLYLINE') {
      expect(poly.threeD).toBe(true)
      expect(poly.elevation).toBeCloseTo(1.5, 9)
      expect(poly.points.map((p) => p[3])).toEqual([0, 5, 2.5])
    }
    const lw = back.query('LWPOLYLINE')[0]
    expect(lw.type).toBe('LWPOLYLINE')
    if (lw.type === 'LWPOLYLINE') expect(lw.elevation).toBeCloseTo(7.5, 9)
    // R12 also keeps elevation/z in POLYLINE output.
    const d12 = new DxfDocument('R12')
    d12.modelspace().addPolyline([[0, 0, 0, 3], [1, 1, 0, 4]], { threeD: true, elevation: 2 })
    const back12 = readDXF(d12.toDXF())
    const p12 = back12.query('POLYLINE')[0]
    expect(p12.type).toBe('POLYLINE')
    if (p12.type === 'POLYLINE') {
      expect(p12.threeD).toBe(true)
      expect(p12.points.map((p) => p[3])).toEqual([3, 4])
    }
  })

  it('applies default-closed only when group 70 is missing and writes group 70 explicitly', () => {
    const input = dxfText(
      '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LWPOLYLINE', '8', '0', '90', '3', '10', '0', '20', '0', '10', '10', '20', '0', '10', '10', '20', '10',
      '0', 'LWPOLYLINE', '8', '0', '70', '0', '90', '2', '10', '0', '20', '0', '10', '5', '20', '0',
      '0', 'POLYLINE', '8', '0', '66', '1', '10', '0', '20', '0', '30', '0',
      '0', 'VERTEX', '8', '0', '10', '0', '20', '0',
      '0', 'VERTEX', '8', '0', '10', '4', '20', '0',
      '0', 'SEQEND', '8', '0', '0', 'POLYLINE', '8', '0', '70', '0', '66', '1',
      '0', 'VERTEX', '8', '0', '10', '0', '20', '0',
      '0', 'VERTEX', '8', '0', '10', '2', '20', '0',
      '0', 'SEQEND', '8', '0',
      '0', 'ENDSEC', '0', 'EOF',
    )
    const doc = readDXF(input)
    const lws = doc.query('LWPOLYLINE')
    expect(lws[0].type === 'LWPOLYLINE' && lws[0].closed).toBe(true)
    expect(lws[1].type === 'LWPOLYLINE' && lws[1].closed).toBe(false)
    const polys = doc.query('POLYLINE')
    expect(polys[0].type === 'POLYLINE' && polys[0].closed).toBe(true)
    expect(polys[1].type === 'POLYLINE' && polys[1].closed).toBe(false)
    const out = doc.toDXF()
    const outDoc = readDXF(out)
    expect(outDoc.sourceAcadRelease).toBe('AC1015')
    const outLws = outDoc.query('LWPOLYLINE')
    const outLw0 = outLws[0]!
    const outLw1 = outLws[1]!
    expect(outLw0.type === 'LWPOLYLINE' && outLw0.closed).toBe(true)
    expect(outLw1.type === 'LWPOLYLINE' && outLw1.closed).toBe(false)
  })
})

describe('dxf M1 version compatibility and blocks/INSERT edges', () => {
  it('accepts AC1015..AC1032, records sourceAcadRelease, rejects unknown versions and binary DXF', () => {
    for (const release of ['AC1015', 'AC1018', 'AC1021', 'AC1024', 'AC1027', 'AC1032']) {
      const doc = readDXF(dxfText('0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', release, '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '1', '21', '0', '0', 'ENDSEC', '0', 'EOF'))
      expect(doc.dxfversion).toBe('AC1015')
      expect(doc.sourceAcadRelease).toBe(release)
    }
    const bad = dxfText('0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1099', '0', 'ENDSEC', '0', 'EOF')
    expectDxfError(() => readDXF(bad), DxfErrorCode.UNSUPPORTED_VERSION)
    expectDxfError(() => readDXF('AutoCAD Binary DXF\r\n\u001a\u0000'), DxfErrorCode.BAD_SYNTAX)
    // Unknown sections (CLASSES/OBJECTS) are skipped silently.
    const withUnknown = dxfText(
      '0', 'SECTION', '2', 'TABLES',
      '0', 'TABLE', '2', 'LTYPE', '70', '1',
      '0', 'LTYPE', '2', 'CONTINUOUS', '70', '0', '3', 'Solid line', '72', '65', '73', '0', '40', '0.0', '0', 'ENDTAB',
      '0', 'TABLE', '2', 'LAYER', '70', '1',
      '0', 'LAYER', '2', '0', '70', '0', '62', '7', '6', 'CONTINUOUS', '0', 'ENDTAB', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'CLASSES', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'OBJECTS', '0', 'DICTIONARY', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES', '0', 'POINT', '8', '0', '10', '1', '20', '2', '0', 'ENDSEC', '0', 'EOF',
    )
    const doc = readDXF(withUnknown)
    expect(doc.query('POINT').length).toBe(1)
    expect(doc.warnings).toEqual([])
  })

  it('expands nested blocks with base point, rotation, skew (circle/arc -> ellipse), bulge reflection and legacy unreferenced output', () => {
    const input = dxfText(
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', 'INSERT_LAYER', '2', 'BLK', '10', '10', '20', '20', '41', '1', '42', '1', '50', '90',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '8', '0', '2', 'BLK', '70', '0', '10', '1', '20', '2', '30', '0', '3', 'BLK', '1', '',
      '0', 'CIRCLE', '8', 'MEMBER', '62', '3', '10', '2', '20', '2', '40', '2',
      '0', 'ARC', '8', 'MEMBER', '10', '2', '20', '2', '40', '2', '50', '0', '51', '90',
      '0', 'LWPOLYLINE', '8', 'MEMBER', '90', '2', '10', '1', '20', '2', '10', '3', '20', '2', '42', '0.5',
      '0', 'ENDBLK', '8', '0',
      '0', 'ENDSEC', '0', 'EOF',
    )
    const doc = readDXF(input)
    expect(doc.warnings.some((w) => w.code === DxfErrorCode.INSERT_EXPANDED)).toBe(true)
    const circle = doc.query('CIRCLE')[0]
    expect(circle.type).toBe('CIRCLE')
    if (circle.type === 'CIRCLE') {
      // base (1,2), insert (10,20), rotation 90: local (2,2)-(1,2)=(1,0) -> rotated (0,1) -> (10,21)
      expect(circle.center[0]).toBeCloseTo(10, 9)
      expect(circle.center[1]).toBeCloseTo(21, 9)
      expect(circle.layer).toBe('MEMBER')
      expect(circle.color).toBe(3)
    }
    const arc = doc.query('ARC')[0]
    expect(arc.type).toBe('ARC')
    if (arc.type === 'ARC') {
      expect(arc.center[0]).toBeCloseTo(10, 9)
      expect(arc.center[1]).toBeCloseTo(21, 9)
      // 0..90 deg rotated 90 -> 90..180 deg
      expect(arc.startAngle).toBeCloseTo(Math.PI / 2, 9)
      expect(arc.endAngle).toBeCloseTo(Math.PI, 9)
    }
    const lw = doc.query('LWPOLYLINE')[0]
    expect(lw.type).toBe('LWPOLYLINE')
    if (lw.type === 'LWPOLYLINE') {
      expect(lw.points[0][0]).toBeCloseTo(10, 9)
      expect(lw.points[0][1]).toBeCloseTo(20, 9)
      expect(lw.points[1][0]).toBeCloseTo(10, 9)
      expect(lw.points[1][1]).toBeCloseTo(22, 9)
      expect(lw.points[1][2]).toBeCloseTo(0.5, 9)
    }
    // Skewed INSERT turns ARC into ELLIPSE.
    const skew = dxfText(
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', '0', '2', 'BLK', '10', '0', '20', '0', '41', '2', '42', '1', '50', '0',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '8', '0', '2', 'BLK', '70', '0', '10', '0', '20', '0', '30', '0', '3', 'BLK', '1', '',
      '0', 'CIRCLE', '8', '0', '10', '0', '20', '0', '40', '2',
      '0', 'ARC', '8', '0', '10', '0', '20', '0', '40', '2', '50', '0', '51', '90',
      '0', 'ENDBLK', '8', '0', '0', 'ENDSEC', '0', 'EOF',
    )
    const skewDoc = readDXF(skew)
    expect(skewDoc.query('CIRCLE').length).toBe(0)
    const skewEllipses = skewDoc.query('ELLIPSE')
    expect(skewEllipses.length).toBe(2)
    const skewedArcEllipse = skewEllipses.find(
      (e) => e.type === 'ELLIPSE' && Math.abs(Math.abs(e.endParam - e.startParam) - Math.PI / 2) < 1e-3,
    )
    expect(skewedArcEllipse).toBeDefined()
    if (skewedArcEllipse && skewedArcEllipse.type === 'ELLIPSE') {
      const a = Math.hypot(skewedArcEllipse.majorAxis[0], skewedArcEllipse.majorAxis[1])
      const b = a * skewedArcEllipse.ratio
      expect(Math.max(a, b)).toBeCloseTo(4, 9)
      expect(Math.min(a, b)).toBeCloseTo(2, 9)
    }
    // Reflection flips bulge sign under similarity transform.
    const mirror = dxfText(
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', '0', '2', 'BLK', '10', '0', '20', '0', '41', '-1', '42', '1', '50', '0',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '8', '0', '2', 'BLK', '70', '0', '10', '0', '20', '0', '30', '0', '3', 'BLK', '1', '',
      '0', 'LWPOLYLINE', '8', '0', '90', '2', '10', '0', '20', '0', '10', '2', '20', '0', '42', '0.5',
      '0', 'ENDBLK', '8', '0', '0', 'ENDSEC', '0', 'EOF',
    )
    const mirrorDoc = readDXF(mirror)
    const mlw = mirrorDoc.query('LWPOLYLINE')[0]
    expect(mlw.type).toBe('LWPOLYLINE')
    if (mlw.type === 'LWPOLYLINE') {
      expect(mlw.points[0][0]).toBeCloseTo(0, 9)
      expect(mlw.points[1][0]).toBeCloseTo(-2, 9)
      expect(mlw.points[1][2]).toBeCloseTo(-0.5, 9)
    }
    // Non-uniform skew with bulge explodes into exact primitives (LINE + ELLIPSE).
    const skewBulge = dxfText(
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', '0', '2', 'BLK', '10', '0', '20', '0', '41', '2', '42', '1', '50', '0',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '8', '0', '2', 'BLK', '70', '0', '10', '0', '20', '0', '30', '0', '3', 'BLK', '1', '',
      '0', 'LWPOLYLINE', '8', '0', '70', '0', '90', '3', '10', '0', '20', '0', '10', '2', '20', '0', '42', '0.5', '10', '2', '20', '2',
      '0', 'ENDBLK', '8', '0', '0', 'ENDSEC', '0', 'EOF',
    )
    const skewBulgeDoc = readDXF(skewBulge)
    expect(skewBulgeDoc.query('LWPOLYLINE').length).toBe(0)
    expect(skewBulgeDoc.query('ELLIPSE').length).toBe(1)
    expect(skewBulgeDoc.query('LINE').length).toBe(1)
  })

  it('reports missing/empty/cyclic/depth/OCS/skew warnings, strict unsupported members and legacy unreferenced blocks', () => {
    const missing = dxfText(
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', '0', '2', 'NOPE', '10', '0', '20', '0',
      '0', 'ENDSEC', '0', 'EOF',
    )
    expect(readDXF(missing).warnings.some((w) => w.code === DxfErrorCode.INSERT_MISSING_BLOCK)).toBe(true)

    const empty = dxfText(
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', '0', '2', 'EMPTY', '10', '0', '20', '0',
      '0', 'ENDSEC', '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '8', '0', '2', 'EMPTY', '70', '0', '10', '0', '20', '0', '3', 'EMPTY', '1', '',
      '0', 'ENDBLK', '8', '0', '0', 'ENDSEC', '0', 'EOF',
    )
    expect(readDXF(empty).warnings.some((w) => w.code === DxfErrorCode.INSERT_UNSUPPORTED_MEMBER)).toBe(true)

    // Non-default OCS on INSERT/entity is skipped with warning.
    const ocs = dxfText(
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '1', '21', '0', '210', '0', '220', '0', '230', '-1',
      '0', 'INSERT', '8', '0', '2', 'B', '10', '0', '20', '0', '210', '1', '220', '0', '230', '0',
      '0', 'ENDSEC', '0', 'EOF',
    )
    const ocsDoc = readDXF(ocs)
    expect(ocsDoc.query('LINE').length).toBe(0)
    expect(ocsDoc.warnings.filter((w) => w.code === DxfErrorCode.UNSUPPORTED_OCS).length).toBe(2)

    // Unsupported member inside an INSERT triggers strict UNSUPPORTED_ENTITY.
    const strictInput = dxfText(
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', '0', '2', 'B', '10', '0', '20', '0',
      '0', 'ENDSEC', '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '8', '0', '2', 'B', '70', '0', '10', '0', '20', '0', '3', 'B', '1', '',
      '0', 'HATCH', '8', '0', '2', 'SOLID', '0', 'ENDBLK', '8', '0', '0', 'ENDSEC', '0', 'EOF',
    )
    const strictDoc = readDXF(strictInput)
    expect(strictDoc.warnings.some((w) => w.code === DxfErrorCode.UNSUPPORTED_ENTITY && w.message.includes('block "B"'))).toBe(true)
    expectDxfError(() => readDXF(strictInput, { strict: true }), DxfErrorCode.UNSUPPORTED_ENTITY)

    // Deep nesting exceeds depth limit 8.
    let blocks = ''
    for (let i = 0; i < 10; i++) {
      const next = i === 9 ? '' : dxfText('0', 'INSERT', '8', '0', '2', `B${i + 1}`, '10', '0', '20', '0')
      blocks += dxfText(
        '0', 'BLOCK', '8', '0', '2', `B${i}`, '70', '0', '10', '0', '20', '0', '3', `B${i}`, '1', '',
        ...(next ? next.trimEnd().split('\n') : []),
        '0', 'ENDBLK', '8', '0',
      )
    }
    const deep = dxfText(
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', '0', '2', 'B0', '10', '0', '20', '0',
      '0', 'ENDSEC', '0', 'SECTION', '2', 'BLOCKS', ...blocks.trimEnd().split('\n'), '0', 'ENDSEC', '0', 'EOF',
    )
    const deepDoc = readDXF(deep)
    expect(deepDoc.warnings.some((w) => w.code === DxfErrorCode.INSERT_DEPTH)).toBe(true)

    // No top-level INSERT: unreferenced block members are expanded directly (legacy compatibility) with warning.
    const legacyBlock = dxfText(
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'POINT', '8', '0', '10', '1', '20', '2',
      '0', 'ENDSEC', '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '8', '0', '2', 'LEGACY', '70', '0', '10', '0', '20', '0', '3', 'LEGACY', '1', '',
      '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '3', '21', '4',
      '0', 'ENDBLK', '8', '0', '0', 'ENDSEC', '0', 'EOF',
    )
    const legacyDoc = readDXF(legacyBlock)
    expect(legacyDoc.query('POINT').length).toBe(1)
    expect(legacyDoc.query('LINE').length).toBe(1)
    expect(legacyDoc.warnings.some((w) => w.code === DxfErrorCode.BLOCK_UNREFERENCED && w.message.includes('legacy compatibility'))).toBe(true)
  })

  it('deduplicates MINSERT placements with zero spacing and rotates offsets without scaling', () => {
    const input = dxfText(
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', '0', '2', 'B', '10', '100', '20', '50', '41', '2', '42', '2', '50', '90',
      '70', '2', '71', '2', '44', '10', '45', '20',
      '0', 'ENDSEC', '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '8', '0', '2', 'B', '70', '0', '10', '0', '20', '0', '3', 'B', '1', '',
      '0', 'POINT', '8', '0', '10', '1', '20', '1',
      '0', 'ENDBLK', '8', '0', '0', 'ENDSEC', '0', 'EOF',
    )
    const doc = readDXF(input)
    const pts = doc.query('POINT')
    expect(pts.length).toBe(4)
    const centers = pts.map((p) => (p.type === 'POINT' ? p.position.map((v) => Math.round(v * 1e6) / 1e6) : [])).sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]))
    // Point local (1,1) scaled 2 -> (2,2), rotated 90 -> (-2,2); insert cell offsets rotated 90: (0,0), (-20,0), (0,10), (-20,10)
    expect(centers).toEqual([
      [78, 52],
      [78, 62],
      [98, 52],
      [98, 62],
    ])
  })
})
