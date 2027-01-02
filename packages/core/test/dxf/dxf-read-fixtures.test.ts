/**
 * DXF reader tests against committed ezdxf-generated fixtures (no Python at test time).
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DxfErrorCode, readDXF } from '../../src/dxf'

const FIXTURE_DIR = fileURLToPath(new URL('../../../fixtures/data/dxf/', import.meta.url))

function readFixture(name: string, encoding?: string) {
  const buf = readFileSync(FIXTURE_DIR + name)
  if (encoding) return readDXF(new Uint8Array(buf), { encoding })
  return readDXF(buf.toString('utf8'))
}

describe('dxf read fixtures', () => {
  it('reads the R2000 basic fixture with header extents, layers, ellipses, mtext and rational splines', () => {
    const doc = readFixture('basic-r2000.dxf', 'windows-1252')
    expect(doc.dxfversion).toBe('AC1015')
    expect(doc.sourceAcadRelease).toBe('AC1015')
    expect(doc.warnings).toEqual([])
    expect(doc.header.EXTMIN).toEqual([-12, -34, 0])
    expect(doc.header.EXTMAX).toEqual([120, 240, 5])
    const dot = doc.layers.get('DOT')
    expect(dot).toBeUndefined()
    expect(doc.linetypes.has('DOT')).toBe(true)
    expect(doc.linetypes.get('DOT')!.pattern).toContain(-2)
    const off = doc.layers.get('OFFLAYER')!
    expect(off.color).toBe(7)
    expect(off.off).toBe(true)
    expect(off.plot).toBe(false)

    expect(doc.query('LINE').length).toBe(1)
    expect(doc.query('CIRCLE').length).toBe(1)
    expect(doc.query('ARC').length).toBe(1)
    expect(doc.query('LWPOLYLINE').length).toBe(2)
    const lw = doc.query('LWPOLYLINE')[0]
    expect(lw.type).toBe('LWPOLYLINE')
    if (lw.type === 'LWPOLYLINE') expect(lw.closed).toBe(true)
    expect(doc.query('ELLIPSE').length).toBe(2)
    const ellipses = doc.query('ELLIPSE')
    const full = ellipses[0]
    const partial = ellipses[1]
    expect(full.type).toBe('ELLIPSE')
    if (full.type === 'ELLIPSE') {
      expect(full.center).toEqual([30, 10])
      expect(full.majorAxis).toEqual([6, 0])
      expect(full.ratio).toBeCloseTo(0.5, 9)
      expect(full.startParam).toBeCloseTo(0, 9)
      expect(full.endParam).toBeCloseTo(Math.PI * 2, 9)
    }
    expect(partial.type).toBe('ELLIPSE')
    if (partial.type === 'ELLIPSE') {
      expect(partial.center).toEqual([50, 10])
      expect(partial.majorAxis).toEqual([4, 3])
      expect(partial.ratio).toBeCloseTo(0.4, 9)
      expect(partial.startParam).toBeCloseTo(0.25, 9)
      expect(partial.endParam).toBeCloseTo(2.0, 9)
    }
    const mtext = doc.query('MTEXT')[0]
    expect(mtext.type).toBe('MTEXT')
    if (mtext.type === 'MTEXT') {
      expect(mtext.text).toContain('∠90° U/D')
      expect(mtext.text).toContain('\\Psecond line')
      expect(mtext.position).toEqual([15, 20])
      expect(mtext.height).toBeCloseTo(3, 9)
      expect(mtext.width).toBeCloseTo(25, 9)
      expect(mtext.attachment).toBe(1)
    }
    const spline = doc.query('SPLINE')[0]
    expect(spline.type).toBe('SPLINE')
    if (spline.type === 'SPLINE') {
      expect(spline.degree).toBe(3)
      expect(spline.controlPoints.length).toBe(5)
      expect(spline.knots).toEqual([0, 0, 0, 0, 0.5, 1, 1, 1, 1])
      expect(spline.weights).toEqual([1, 2, 1, 0.5, 1])
    }
    const text = doc.query('TEXT')[0]
    expect(text.type).toBe('TEXT')
    if (text.type === 'TEXT') expect(text.text).toBe('Ø66')
  })

  it('reads every supported higher ACAD release and records the source release', () => {
    const files: Array<[string, string]> = [
      ['version-ac1015.dxf', 'AC1015'],
      ['version-ac1018.dxf', 'AC1018'],
      ['version-ac1021.dxf', 'AC1021'],
      ['version-ac1024.dxf', 'AC1024'],
      ['version-ac1027.dxf', 'AC1027'],
      ['version-ac1032.dxf', 'AC1032'],
    ]
    for (const [file, release] of files) {
      const doc = readFixture(file, release >= 'AC1021' ? 'utf-8' : 'windows-1252')
      expect(doc.dxfversion).toBe('AC1015')
      expect(doc.acadRelease).toBe('R2000')
      expect(doc.sourceAcadRelease).toBe(release)
      expect(doc.query('LINE').length).toBe(1)
      expect(doc.query('CIRCLE').length).toBe(1)
      expect(doc.query('LWPOLYLINE').length).toBe(1)
      expect(doc.query('ELLIPSE').length).toBe(1)
      expect(doc.query('SPLINE').length).toBe(1)
      const text = doc.query('TEXT')[0]
      expect(text.type).toBe('TEXT')
      if (text.type === 'TEXT') expect(text.text).toContain('Ø66')
    }
  })

  it('expands blocks: uniform, non-uniform (circle/arc -> ellipse), nested, MINSERT and unreferenced block warnings', () => {
    const doc = readFixture('blocks-insert.dxf')
    expect(doc.warnings.some((w) => w.code === DxfErrorCode.INSERT_EXPANDED)).toBe(true)
    const unref = doc.warnings.filter((w) => w.code === DxfErrorCode.BLOCK_UNREFERENCED)
    expect(unref.length).toBe(1)
    expect(unref[0].message).toContain('UNUSED')

    // UNIT has LINE, CIRCLE, ARC, ELLIPSE, LWPOLYLINE => 5 entities per placement.
    // placements: UNIT once, UNIT once (skewed), NEST (line + nested UNIT = 6 entities),
    // DOTUNIT MINSERT 2x3 = 6 circles => total entities 5 + 5 + 6 + 6 = 22.
    expect(doc.modelspace().entities.length).toBe(22)
    const circles = doc.query('CIRCLE')
    // Uniform UNIT circle + nested UNIT circle + 6 MINSERT dots = 8 circles; skewed UNIT circle -> ELLIPSE
    expect(circles.length).toBe(8)
    const ellipses = doc.query('ELLIPSE')
    // UNIT original ellipse in uniform copy + NEST nested copy + skewed UNIT circle + skewed UNIT arc + skewed UNIT ellipse = 5
    expect(ellipses.length).toBe(5)
    const skewedCircle = ellipses.find((e) => {
      if (e.type !== 'ELLIPSE') return false
      // center of skewed UNIT at (30,5), circle centered at block origin
      return Math.hypot(e.center[0] - 30, e.center[1] - 5) < 1e-9
    })
    expect(skewedCircle).toBeDefined()
    if (skewedCircle && skewedCircle.type === 'ELLIPSE') {
      // scale (2,1) rotate 30: semicircle/radius 2 -> ellipse with major semiaxis 4, minor 2
      const a = Math.hypot(skewedCircle.majorAxis[0], skewedCircle.majorAxis[1])
      expect(a).toBeCloseTo(4, 9)
      expect(a * skewedCircle.ratio).toBeCloseTo(2, 9)
    }
    // MINSERT positions rotated 90 deg: offsets (-row*10, col*5) from (70,5), dedup none.
    const dotCenters = circles
      .filter((c) => c.type === 'CIRCLE' && c.radius < 1)
      .map((c) => {
        if (c.type !== 'CIRCLE') return [NaN, NaN]
        return [Math.round(c.center[0] * 1e6) / 1e6, Math.round(c.center[1] * 1e6) / 1e6]
      })
      .sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]))
    expect(dotCenters).toEqual([
      [60, 5],
      [60, 10],
      [60, 15],
      [70, 5],
      [70, 10],
      [70, 15],
    ])
    // Block member's own colour (3) preserved; INSERT layer (HOLES) not inherited.
    const lw = doc.query('LWPOLYLINE').find((e) => e.type === 'LWPOLYLINE' && e.color === 3)
    expect(lw).toBeDefined()
    if (lw) expect(lw.layer).toBe('OUTLINE')
  })

  it('surfaces spline warnings for bad knots/weights and preserves fit-only points', () => {
    const good = readFixture('spline.dxf')
    expect(good.query('SPLINE').length).toBe(2)
    expect(good.warnings.some((w) => w.code === DxfErrorCode.SPLINE_FIT_ONLY)).toBe(true)
    const fit = good.query('SPLINE')[1]
    expect(fit.type).toBe('SPLINE')
    if (fit.type === 'SPLINE') {
      expect(fit.controlPoints).toEqual([])
      expect(fit.fitPoints).toEqual([[0, 0], [2, 4], [6, 1], [9, 5]])
    }

    const badKnots = readFixture('spline-bad-knots.dxf')
    expect(badKnots.warnings.some((w) => w.code === DxfErrorCode.SPLINE_BAD_KNOTS)).toBe(true)
    const s = badKnots.query('SPLINE')[0]
    expect(s.type).toBe('SPLINE')
    if (s.type === 'SPLINE') expect(s.knots.length).toBe(s.controlPoints.length + s.degree + 1)

    const badWeights = readFixture('spline-bad-weights.dxf')
    expect(badWeights.warnings.some((w) => w.code === DxfErrorCode.SPLINE_BAD_WEIGHTS)).toBe(true)
    const r = badWeights.query('SPLINE')[0]
    expect(r.type).toBe('SPLINE')
    if (r.type === 'SPLINE') expect(r.weights).toBeUndefined()
  })

  it('preserves 3D POLYLINE vertex Z and LWPOLYLINE elevation', () => {
    const doc = readFixture('polyline3d.dxf')
    const poly = doc.query('POLYLINE')[0]
    expect(poly.type).toBe('POLYLINE')
    if (poly.type === 'POLYLINE') {
      expect(poly.threeD).toBe(true)
      expect(poly.points.length).toBe(3)
      expect(poly.points.map((p) => p[3])).toEqual([0, 5, 2.5])
    }
    const lw = doc.query('LWPOLYLINE')[0]
    expect(lw.type).toBe('LWPOLYLINE')
    if (lw.type === 'LWPOLYLINE') expect(lw.elevation).toBeCloseTo(12.5, 9)
  })

  it('reports missing block references, block cycles and legacy default-closed flags', () => {
    const missing = readFixture('insert-missing-block.dxf')
    expect(missing.warnings.some((w) => w.code === DxfErrorCode.INSERT_MISSING_BLOCK)).toBe(true)
    expect(missing.modelspace().entities.length).toBe(0)

    const cycle = readFixture('insert-cycle.dxf')
    expect(cycle.warnings.some((w) => w.code === DxfErrorCode.INSERT_CYCLE)).toBe(true)
    expect(cycle.warnings.some((w) => w.code === DxfErrorCode.BLOCK_UNREFERENCED)).toBe(true)
    expect(cycle.query('LINE').length).toBe(2)

    const legacy = readFixture('legacy-default-closed.dxf')
    const lws = legacy.query('LWPOLYLINE')
    expect(lws.length).toBe(2)
    const first = lws[0]
    const second = lws[1]
    if (first.type === 'LWPOLYLINE') expect(first.closed).toBe(true)
    if (second.type === 'LWPOLYLINE') expect(second.closed).toBe(false)
    const poly = legacy.query('POLYLINE')[0]
    expect(poly.type).toBe('POLYLINE')
    if (poly.type === 'POLYLINE') expect(poly.closed).toBe(true)
  })
})
