/**
 * Curve precision contract for ellipse / B-spline sketch faces (P2-4 B4).
 *
 * - No interior crossing: exact analytic `ellipse` / `bspline` edges survive.
 * - Reversed traversal (line first, curve authored forward): the curve must
 *   really reverse (ellipse: ascending interval + `reversed`; spline:
 *   poles/weights/knots/multiplicities mirrored), never build the complement
 *   arc or open the profile.
 * - Interior crossing: documented polygon-arrangement contract (64 chords for
 *   conics, 6 samples per span for B-splines) and total area equals the
 *   64-gon bound.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '@faicad/faijs/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '@faicad/faijs/brep/engine/registry'
import { getBrepApi } from '@faicad/faijs/brep/handle-bridge'
import { configureBackends, CONTRACT_VERSION } from '@faicad/faijs/runtime-state'
import { brepOf } from '@faicad/faijs/shape'
import { shapeFromGeoms } from '../../src/sketch/faces.js'
import { extractContours, reverseProfileSeg, type ContourSeg } from '../../src/sketch/contour.js'
import { extractArrangementContours } from '../../src/sketch/arrangement.js'
import { toFreeCadGeoms } from '../../src/sketch/project.js'
import type { SketchGeom } from '../../src/sketch/canonical.js'

beforeAll(async () => {
  await initOcctWasm()
  await registerOcctBrepEngine()
  const brep = (await getActiveBrepEngine()).primitives
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: {},
    kernel: { brep, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: undefined,
    cad: undefined,
  } as never)
}, 120000)

function faceStats(geoms: SketchGeom[], as: 'face' | 'wire' = 'face') {
  const shape = shapeFromGeoms(geoms, as, 'XY')
  const api = getBrepApi()
  const handle = brepOf(shape) as never
  const faces = api.getSubShapes(handle, 'face' as never) as never[]
  let area = 0
  for (const f of faces) area += api.getSurfaceArea(f)
  const edges = api.getSubShapes(handle, 'edge' as never) as never[]
  const curveTypes = new Set(edges.map((e) => String(api.curveType(e)).toLowerCase()))
  return { faces, area, curveTypes }
}

const ellipsePoint = (cx: number, cy: number, rx: number, ry: number, angle: number, t: number): [number, number] => {
  const ca = Math.cos(angle)
  const sa = Math.sin(angle)
  const px = rx * Math.cos(t)
  const py = ry * Math.sin(t)
  return [cx + px * ca - py * sa, cy + px * sa + py * ca]
}

const splineArch = (rational = false): SketchGeom => ({
  kind: 'bspline',
  poles: [{ x: 0, y: 0 }, { x: 0, y: 40 }, { x: 40, y: 40 }, { x: 40, y: 0 }],
  knots: [0, 0, 0, 0, 1, 1, 1, 1],
  degree: 3,
  ...(rational ? { weights: [1, 0.7, 0.7, 1] } : {}),
})

describe('curve precision contract (P2-4 B4)', () => {
  it('1. non-crossing full ellipse: exact ellipse edge and analytic area', () => {
    const geoms: SketchGeom[] = [{ kind: 'ellipse', cx: 5, cy: -3, rx: 20, ry: 10, angle: 0.4 }]
    expect(extractArrangementContours(toFreeCadGeoms(geoms))).toBeUndefined()
    const s = faceStats(geoms)
    expect(s.faces.length).toBe(1)
    expect(s.curveTypes.has('ellipse')).toBe(true)
    expect(Math.abs(s.area - Math.PI * 20 * 10)).toBeLessThan(1e-6)
  })

  it('2. asymmetric ellipse arc + chord, forward and reversed, both give the analytic minor-segment area', () => {
    const cx = 0, cy = 0, rx = 20, ry = 10, angle = 0.5, a0 = 0.3, a1 = 2.2
    const p0 = ellipsePoint(cx, cy, rx, ry, angle, a0)
    const p1 = ellipsePoint(cx, cy, rx, ry, angle, a1)
    const line: SketchGeom = { kind: 'line', x1: p0[0], y1: p0[1], x2: p1[0], y2: p1[1] }
    const arc: SketchGeom = { kind: 'ellipse', cx, cy, rx, ry, angle, a0, a1 }
    const expected = 0.5 * rx * ry * ((a1 - a0) - Math.sin(a1 - a0))
    // forward: ellipse first then chord p1→p0
    const chordBack: SketchGeom = { kind: 'line', x1: p1[0], y1: p1[1], x2: p0[0], y2: p0[1] }
    for (const [label, geoms] of [
      ['forward', [arc, chordBack] as SketchGeom[]],
      ['reversed', [line, arc] as SketchGeom[]],
    ] as const) {
      expect(extractArrangementContours(toFreeCadGeoms(geoms)), label).toBeUndefined()
      const s = faceStats(geoms)
      expect(s.faces.length, label).toBe(1)
      expect(s.curveTypes.has('ellipse'), label).toBe(true)
      expect(s.curveTypes.has('line'), label).toBe(true)
      expect(Math.abs(Math.abs(s.area) - expected), label).toBeLessThan(1e-6)
    }
  })

  it('3. cubic B-spline arch (+ rational), forward and reversed, same area and bspline edge', () => {
    for (const rational of [false, true]) {
      const curve = splineArch(rational)
      const back: SketchGeom = { kind: 'line', x1: 40, y1: 0, x2: 0, y2: 0 }
      const chord: SketchGeom = { kind: 'line', x1: 0, y1: 0, x2: 40, y2: 0 }
      const a = faceStats([curve, back])
      const b = faceStats([chord, curve])
      expect(a.faces.length, `rational=${rational}`).toBe(1)
      expect(b.faces.length, `rational=${rational}`).toBe(1)
      expect(a.curveTypes.has('bspline'), `rational=${rational} fwd`).toBe(true)
      expect(b.curveTypes.has('bspline'), `rational=${rational} rev`).toBe(true)
      expect(Math.abs(Math.abs(a.area) - Math.abs(b.area)), `rational=${rational}`).toBeLessThan(1e-4)
      expect(Math.abs(a.area)).toBeGreaterThan(500)
    }
  })

  it('4. reverseProfileSeg is a true involution and mirrors curve data', () => {
    const contour = extractContours(toFreeCadGeoms([
      { kind: 'line', x1: 0, y1: 0, x2: 40, y2: 0 },
      splineArch(true),
    ]) as never[])
    const spline = contour[0]!.segments.find((s): s is Extract<ContourSeg, { kind: 'spline' }> => s.kind === 'spline')!
    const rev = reverseProfileSeg(spline)
    if (rev.kind !== 'spline') throw new Error('expected spline')
    const expectedPoles: number[] = []
    for (let i = spline.poles.length - 2; i >= 0; i -= 2) expectedPoles.push(spline.poles[i]!, spline.poles[i + 1]!)
    expect(rev.poles).toEqual(expectedPoles)
    expect(rev.knots).toEqual([...spline.knots].reverse().map((k) => spline.knots[0]! + spline.knots[spline.knots.length - 1]! - k))
    expect(rev.multiplicities).toEqual([...spline.multiplicities].reverse())
    expect(rev.weights).toEqual([...spline.weights!].reverse())
    expect(reverseProfileSeg(rev)).toEqual(spline)

    const ell: ContourSeg = {
      kind: 'ellipse', cx: 0, cy: 0, majorRadius: 20, minorRadius: 10, angleXU: 0.5,
      startAngle: 0.3, endAngle: 2.2, x1: 1, y1: 2, x2: 3, y2: 4,
    }
    const e1 = reverseProfileSeg(ell)
    if (e1.kind !== 'ellipse') throw new Error('expected ellipse')
    expect(e1.startAngle).toBe(0.3)
    expect(e1.endAngle).toBe(2.2)
    expect(e1.reversed).toBe(true)
    expect(reverseProfileSeg(e1)).toEqual(ell)
  })

  it('5. crossing contract: no-cross stays exact; crossing goes through 64-chord polygon arrangement', () => {
    const ellipseOnly: SketchGeom[] = [{ kind: 'ellipse', cx: 0, cy: 0, rx: 20, ry: 10 }]
    expect(extractArrangementContours(toFreeCadGeoms(ellipseOnly))).toBeUndefined()
    const splines: SketchGeom[] = [splineArch(), { kind: 'line', x1: 0, y1: 0, x2: 40, y2: 0 }]
    expect(extractArrangementContours(toFreeCadGeoms(splines))).toBeUndefined()

    // Vertical chord x=0 crossing the ellipse interior at (0, ±10).
    const crossing: SketchGeom[] = [
      { kind: 'ellipse', cx: 0, cy: 0, rx: 20, ry: 10 },
      { kind: 'line', x1: 0, y1: -12, x2: 0, y2: 12 },
    ]
    const arr = extractArrangementContours(toFreeCadGeoms(crossing))
    expect(arr).toBeDefined()
    expect(arr!.length).toBe(2)
    for (const c of arr!) for (const s of c.segments) expect(s.kind).toBe('line')
    const s = faceStats(crossing)
    expect(s.faces.length).toBe(2)
    expect(s.curveTypes.has('ellipse')).toBe(false)
    expect(s.curveTypes.has('line')).toBe(true)
    const polygon64 = 0.5 * 64 * 20 * 10 * Math.sin((2 * Math.PI) / 64)
    expect(Math.abs(s.area - polygon64)).toBeLessThan(1e-3)
  })
})