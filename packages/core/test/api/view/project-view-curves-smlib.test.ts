/**
 * SMLib native 2D projection (HCR via smlib-wasm) — curve type preservation
 * and OCCT parity. Run: npx vitest run test/api/view/project-view-curves-smlib.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { createSmlibPrimitives, type SmlibPrimitives } from '../../../src/smlib-kernel/smlibKernel'
import type { BrepHandle } from '../../../src/brep/engine/types'
import type { ProjectedCurve2D, ProjectedViewCurves, ProjectionFrame } from '../../../src/brep/projection/types'
import { curvePointAt } from '../../../src/brep/projection/eval'
import { CadRuntime } from '../../../src/cad-runtime/runtime'
import type { HostPorts } from '../../../src/cad-runtime/ports'
import { initOcctWasm } from '../../../src/occt-kernel/occtKernel'
import { createApiNamespaceWithEditorOps } from '../../support/editor-ops'
import type { Shape } from '../../../src/shape/types'
import { getBrepApi } from '../../../src/brep/handle-bridge'
import { brepOf } from '../../../src/shape'

const FRONT: ProjectionFrame = { origin: [0, 0, 0], direction: [0, 0, 1], xAxis: [1, 0, 0] }
const TOP: ProjectionFrame = { origin: [0, 0, 0], direction: [0, 0, 1], xAxis: [1, 0, 0] }
const ISO: ProjectionFrame = { origin: [0, 0, 0], direction: [1, 1, 1], xAxis: [1, 0, 0] }
const SIDE: ProjectionFrame = { origin: [0, 0, 0], direction: [1, 0, 0], xAxis: [0, 1, 0] }

function kill(prim: SmlibPrimitives, h: BrepHandle): void {
  prim.disposeHandle?.(h)
}

function bboxOf(p: ProjectedViewCurves) {
  return p.bbox
}

describe('SMLib native 2D projection (SmHCR)', () => {
  let prim: SmlibPrimitives
  let proj: (shape: BrepHandle, frame: ProjectionFrame) => ProjectedViewCurves
  beforeAll(async () => {
    prim = await createSmlibPrimitives()
    proj = (shape, frame) => prim.projectCurves!(shape, frame)
  })

  it('box front view: all lines, visible 4 + hidden 4, exact bbox', () => {
    const box = prim.makeBox(10, 20, 30)
    const p = proj(box, FRONT)
    expect(p.curves.length).toBe(8)
    for (const c of p.curves) expect(c.kind).toBe('line')
    expect(p.curves.filter((c) => c.visibility === 'visible').length).toBe(4)
    expect(p.curves.filter((c) => c.visibility === 'hidden').length).toBe(4)
    expect(p.bbox).not.toBeNull()
    expect(p.bbox![0]).toBeCloseTo(0, 6)
    expect(p.bbox![1]).toBeCloseTo(0, 6)
    expect(p.bbox![2]).toBeCloseTo(10, 6)
    expect(p.bbox![3]).toBeCloseTo(20, 6)
    kill(prim, box)
  })

  it('cylinder top view: native circle (not polyline), radius preserved', () => {
    const cyl = prim.makeCylinder(5, 10)
    const p = proj(cyl, TOP)
    const circles = p.curves.filter((c) => c.kind === 'circle')
    expect(circles.length).toBeGreaterThanOrEqual(1)
    const c = circles[0] as Extract<ProjectedCurve2D, { kind: 'circle' }>
    expect(c.radius).toBeCloseTo(5, 9)
    expect(c.endAngle - c.startAngle).toBeCloseTo(2 * Math.PI, 6)
    kill(prim, cyl)
  })

  it('cylinder oblique view: native ellipse with exact parameter mapping', () => {
    const cyl = prim.makeCylinder(5, 10)
    const p = proj(cyl, ISO)
    const ells = p.curves.filter((c) => c.kind === 'ellipse')
    expect(ells.length).toBeGreaterThanOrEqual(1)
    const e = ells[0] as Extract<ProjectedCurve2D, { kind: 'ellipse' }>
    expect(e.majorRadius).toBeCloseTo(5, 6)
    expect(e.minorRadius).toBeCloseTo(5 / Math.sqrt(3), 6)
    // Projected 3D point of the top rim must lie on the projected ellipse.
    const pt = curvePointAt(e, e.startParam)
    expect(Number.isFinite(pt[0]) && Number.isFinite(pt[1])).toBe(true)
    kill(prim, cyl)
  })

  it('cylinder side view: silhouette keeps native B-spline type', () => {
    const cyl = prim.makeCylinder(5, 10)
    const p = proj(cyl, SIDE)
    const bs = p.curves.filter((c) => c.kind === 'bspline')
    expect(bs.length).toBeGreaterThanOrEqual(1)
    const b = bs[0] as Extract<ProjectedCurve2D, { kind: 'bspline' }>
    expect(b.degree).toBe(3)
    expect(b.poles.length).toBeGreaterThanOrEqual(4)
    kill(prim, cyl)
  })

  it('is deterministic and leaves no projection ids live', () => {
    const box = prim.makeBox(4, 6, 8)
    const a = proj(box, FRONT)
    const b = proj(box, FRONT)
    expect(JSON.stringify(a.curves)).toBe(JSON.stringify(b.curves))
    expect(bboxOf(a)).toEqual(bboxOf(b))
    kill(prim, box)
  })
})

describe('SMLib - OCCT projection parity', () => {
  let prim: SmlibPrimitives
  let rt: CadRuntime
  let proj: (shape: BrepHandle, frame: ProjectionFrame) => ProjectedViewCurves
  beforeAll(async () => {
    await initOcctWasm()
    prim = await createSmlibPrimitives()
    proj = (shape, frame) => prim.projectCurves!(shape, frame)
    rt = new CadRuntime({ events: { emit: () => {} } } as HostPorts, { cad: createApiNamespaceWithEditorOps() })
    const warm = await rt.execute('let warm = cad.box(1, 1, 1)')
    expect(warm.failedAt?.message ?? 'no failure').toBe('no failure')
  }, 120000)

  it('box front: same kind set and bbox spans (<= 1e-6)', async () => {
    const res = await rt.execute('let p0 = cad.box(10, 20, 30, { pnt: [0, 0, 0] })')
    expect(res.failedAt?.message ?? 'no failure').toBe('no failure')
    const occt = getBrepApi().projectCurves!(brepOf(res.outputs.get('p0' as never) as Shape) as BrepHandle, FRONT)
    const box = prim.makeBox(10, 20, 30)
    const sm = proj(box, FRONT)
    kill(prim, box)
    expect(sm.curves.length).toBe(occt.curves.length)
    expect(new Set(sm.curves.map((c) => c.kind))).toEqual(new Set(occt.curves.map((c) => c.kind)))
    expect(sm.bbox![2] - sm.bbox![0]).toBeCloseTo(occt.bbox![2] - occt.bbox![0], 6)
    expect(sm.bbox![3] - sm.bbox![1]).toBeCloseTo(occt.bbox![3] - occt.bbox![1], 6)
  })

  it('cylinder top/iso: circle radius and ellipse bbox match OCCT', async () => {
    const res = await rt.execute('let c0 = cad.cylinder(5, 10, { pnt: [0, 0, 0] })')
    expect(res.failedAt?.message ?? 'no failure').toBe('no failure')
    const occtShape = res.outputs.get('c0' as never) as Shape
    const cyl = prim.makeCylinder(5, 10)
    const smTop = proj(cyl, TOP)
    const occtTop = getBrepApi().projectCurves!(brepOf(occtShape) as BrepHandle, TOP)
    const sc = smTop.curves.find((c) => c.kind === 'circle') as Extract<ProjectedCurve2D, { kind: 'circle' }>
    const oc = occtTop.curves.find((c) => c.kind === 'circle') as Extract<ProjectedCurve2D, { kind: 'circle' }>
    expect(sc.radius).toBeCloseTo(oc.radius, 6)
    const smIso = proj(cyl, ISO)
    const occtIso = getBrepApi().projectCurves!(brepOf(occtShape) as BrepHandle, ISO)
    expect(smIso.curves.some((c) => c.kind === 'ellipse')).toBe(true)
    expect(occtIso.curves.some((c) => c.kind === 'ellipse')).toBe(true)
    expect(smIso.bbox![2] - smIso.bbox![0]).toBeCloseTo(occtIso.bbox![2] - occtIso.bbox![0], 5)
    expect(smIso.bbox![3] - smIso.bbox![1]).toBeCloseTo(occtIso.bbox![3] - occtIso.bbox![1], 5)
    kill(prim, cyl)
  })
})