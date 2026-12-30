/**
 * P1-5 cad.setUnits + aggregated E_DIM_BARE_NUMBER + quiet-warnings.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime, createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import { asPartName } from '../../src/identity'
import { parseQuietWarnings } from '../../src/node-host/cli'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}, 120000)
afterAll(() => { __resetEngineRegistriesForTests() })

const ports = (): HostPorts => ({ events: { emit: () => {} } } as HostPorts)
function rt() {
  return new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() })
}

describe('cad.setUnits and dimension defaults', () => {
  it('declared length/angle units suppress bare-number warnings for those dimensions', () => {
    const r = rt().check(`cad.setUnits({ length: 'mm', angle: 'degree' })\nlet b = cad.box(10, 20, 30)`)
    expect(r.errors).toEqual([])
    expect(r.warnings).toEqual([])
  })

  it('declared length default makes dimension + bare arithmetic legal and silent (2026-12-30)', async () => {
    const script = `
      cad.setUnits({ length: 'inch' })
      const a = INCH(1)
      const b = a + 1
      let boxB = cad.box(b, 1, 1)
    `
    for (const backend of ['vm', 'interpreter'] as const) {
      const runtimeB = createRuntime(ports(), undefined, { execBackend: backend })
      const cr = runtimeB.check(script)
      expect(cr.errors, backend).toEqual([])
      expect(cr.warnings, backend).toEqual([])
      const r = await runtimeB.execute(script)
      expect(r.failedAt, backend).toBeUndefined()
      const boxB = r.outputs.get(asPartName('boxB')) as Shape
      expect(getBrepApi().getBoundingBox(brepOf(boxB) as never).xmax - 0).toBeCloseTo(50.8, 4)
    }
  })

  it('MM(x)/INCH(x) length constructors evaluate in both backends and match legacy x * UNIT', async () => {
    for (const backend of ['vm', 'interpreter'] as const) {
      const r = await createRuntime(ports(), undefined, { execBackend: backend }).execute(`
        let a = cad.box(MM(10), INCH(1), CM(2))
        const L = MM(10)
        let b = cad.box(L, L, L)
        let c = cad.box(10 * MM, 1 * INCH, 2 * CM)
      `)
      expect(r.failedAt, backend).toBeUndefined()
      const a = r.outputs.get(asPartName('a')) as Shape
      const b = r.outputs.get(asPartName('b')) as Shape
      const c = r.outputs.get(asPartName('c')) as Shape
      const bba = getBrepApi().getBoundingBox(brepOf(a) as never)
      expect(bba.xmax - bba.xmin).toBeCloseTo(10, 4)
      expect(bba.ymax - bba.ymin).toBeCloseTo(25.4, 4)
      expect(bba.zmax - bba.zmin).toBeCloseTo(20, 4)
      const bbb = getBrepApi().getBoundingBox(brepOf(b) as never)
      expect(bbb.xmax - bbb.xmin).toBeCloseTo(10, 4)
      const bbc = getBrepApi().getBoundingBox(brepOf(c) as never)
      expect(bbc.xmax - bbc.xmin).toBeCloseTo(10, 4)
      expect(bbc.ymax - bbc.ymin).toBeCloseTo(25.4, 4)
      expect(bbc.zmax - bbc.zmin).toBeCloseTo(20, 4)
    }
  })

  it("length:'inch' wraps bare numbers to 25.4 mm while explicit MM is unaffected", async () => {
    const r = await rt().execute(`
      cad.setUnits({ length: 'inch' })
      let a = cad.box(1, 1, 1)
      let b = cad.box(10 * MM, 10 * MM, 10 * MM)
    `)
    expect(r.failedAt).toBeUndefined()
    const a = r.outputs.get(asPartName('a')) as Shape
    const b = r.outputs.get(asPartName('b')) as Shape
    expect(getBrepApi().getBoundingBox(brepOf(a) as never).xmax).toBeCloseTo(25.4, 5)
    expect(getBrepApi().getBoundingBox(brepOf(b) as never).xmax).toBeCloseTo(10, 5)
  })

  it('unknown-dimension expressions (params, Math.*) are read in the declared default length unit', async () => {
    const r = await rt().execute(`
      cad.setUnits({ length: 'inch' })
      const w = Math.max(1, 2)
      const d = w * 2
      let a = cad.box(w, d, 5)
    `)
    expect(r.failedAt).toBeUndefined()
    const a = r.outputs.get(asPartName('a')) as Shape
    const bb = getBrepApi().getBoundingBox(brepOf(a) as never)
    expect(bb.xmax - bb.xmin).toBeCloseTo(2 * 25.4, 4)
    expect(bb.ymax - bb.ymin).toBeCloseTo(4 * 25.4, 4)
    expect(bb.zmax - bb.zmin).toBeCloseTo(5 * 25.4, 4)
  })

  it('unknown-dimension angle expressions are wrapped with DEGREE when angle degree is declared', async () => {
    const r = await rt().execute(`
      cad.setUnits({ length: 'mm', angle: 'degree' })
      const a0 = Math.min(90, 90)
      let a = cad.rotate(cad.box(10 * MM, 20 * MM, 30 * MM), a0, { axis: [0,0,1] })
    `)
    expect(r.failedAt).toBeUndefined()
    const a = r.outputs.get(asPartName('a')) as Shape
    const bb = getBrepApi().getBoundingBox(brepOf(a) as never)
    expect(bb.xmax - bb.xmin).toBeCloseTo(20, 3)
    expect(bb.ymax - bb.ymin).toBeCloseTo(10, 3)
  })

  it('M12: Math-derived variables in length slots use the declared inch default', async () => {
    const r = await rt().execute(`
      cad.setUnits({ length: 'inch' })
      const a = Math.sqrt(4)
      const b = 2 * Math.PI
      const boxA = cad.box(a, 1, 1)
      const boxB = cad.box(b, 1, 1)
    `)
    expect(r.failedAt).toBeUndefined()
    const boxA = r.outputs.get(asPartName('boxA')) as Shape
    const boxB = r.outputs.get(asPartName('boxB')) as Shape
    const bbA = getBrepApi().getBoundingBox(brepOf(boxA) as never)
    expect(bbA.xmax - bbA.xmin).toBeCloseTo(50.8, 3)
    expect(bbA.ymax - bbA.ymin).toBeCloseTo(25.4, 3)
    const bbB = getBrepApi().getBoundingBox(brepOf(boxB) as never)
    expect(bbB.xmax - bbB.xmin).toBeCloseTo(2 * Math.PI * 25.4, 2)
  })

  it('explicit MM under setUnits inch is not double-wrapped', async () => {
    const r = await rt().execute(`
      cad.setUnits({ length: 'inch' })
      const x = 2 * MM
      const b = cad.box(x, x, x)
    `)
    expect(r.failedAt).toBeUndefined()
    const b = r.outputs.get(asPartName('b')) as Shape
    const bb = getBrepApi().getBoundingBox(brepOf(b) as never)
    expect(bb.xmax - bb.xmin).toBeCloseTo(2, 5)
    expect(bb.ymax - bb.ymin).toBeCloseTo(2, 5)
    expect(bb.zmax - bb.zmin).toBeCloseTo(2, 5)
  })

  it('M11: profile arc cx/radius and extrude length unknown-dim variables use declared inch default', async () => {
    const r = await rt().execute(`
      cad.setUnits({ length: 'inch' })
      const cx0 = Math.sqrt(1)
      const r0 = Math.max(1, 1)
      const h = Math.sqrt(4)
      const sk = cad.profile({ contours: [{ segments: [
        { kind: 'centerAngleArc', cx: cx0, cy: 0, radius: r0, startAngle: DEGREE(0), endAngle: DEGREE(180), ccw: true },
        { kind: 'centerAngleArc', cx: cx0, cy: 0, radius: r0, startAngle: DEGREE(180), endAngle: DEGREE(360), ccw: true }
      ] }] })
      const p = cad.extrude(sk, { length: h })
    `)
    expect(r.failedAt).toBeUndefined()
    const p = r.outputs.get(asPartName('p')) as Shape
    const bb = getBrepApi().getBoundingBox(brepOf(p) as never)
    expect(bb.xmax - bb.xmin).toBeCloseTo(50.8, 3)
    expect(bb.ymax - bb.ymin).toBeCloseTo(50.8, 3)
    expect(bb.zmax - bb.zmin).toBeCloseTo(50.8, 3)
  })

  it('duplicate / late / non-top-level setUnits and unknown units are rejected', () => {
    const dup = rt().check(`cad.setUnits({ length: 'mm' })\ncad.setUnits({ length: 'mm' })\nlet b = cad.box(10, 10, 10)`)
    expect(dup.errors.some((e) => e.code === 'E_UNITS_POSITION')).toBe(true)
    const late = rt().check(`let b = cad.box(10, 10, 10)\ncad.setUnits({ length: 'mm' })`)
    expect(late.errors.some((e) => e.code === 'E_UNITS_POSITION')).toBe(true)
    const nested = rt().check(`function f() { cad.setUnits({ length: 'mm' }) }\nlet b = cad.box(10, 10, 10)`)
    expect(nested.errors.some((e) => e.code === 'E_UNITS_POSITION')).toBe(true)
    const badUnit = rt().check(`cad.setUnits({ length: 'banana' })`)
    expect(badUnit.errors.some((e) => e.code === 'E_UNITS_INVALID')).toBe(true)
    const badKey = rt().check(`cad.setUnits({ mass: 'kg' })`)
    expect(badKey.errors.some((e) => e.code === 'E_UNITS_INVALID')).toBe(true)
    const badDim = rt().check(`cad.setUnits({ length: 'degree' })`)
    expect(badDim.errors.some((e) => e.code === 'E_UNITS_INVALID')).toBe(true)
  })

  it('multiple bare numbers produce ONE aggregated E_DIM_BARE_NUMBER warning with count/defaults/firstLine', () => {
    const r = rt().check(`let b = cad.box(20, 30, 40)\nlet w = cad.wedge(1 * MM, 2 * MM, 45, 3 * MM)\nlet c = cad.cylinder(5, 6)`)
    const bare = r.warnings.filter((w) => /bare number without a unit/i.test(w))
    expect(bare.length).toBe(1)
    // 3 (box) + 2 (cylinder) = 5 length bare numbers; angle 45 is read as radians silently.
    expect(bare[0]).toContain('5 occurrences')
    expect(bare[0]).toContain('length defaults to mm')
    expect(bare[0]).not.toContain('angle defaults to radian')
    const entries = (r as unknown as { warningEntries?: Array<{ code?: string }> }).warningEntries ?? []
    expect(entries.filter((e) => e.code === 'E_DIM_BARE_NUMBER').length).toBe(1)
  })

  it('angle bare PI under setUnits degree warns once (read in degree); non-PI bare is silent', () => {
    const pi = rt().check(`cad.setUnits({ angle: 'degree' })\nlet w = cad.wedge(30 * MM, 20 * MM, Math.PI / 2, 10 * MM)`)
    expect(pi.errors).toEqual([])
    expect(pi.warnings.length).toBe(1)
    expect(pi.warnings[0]).toContain('angle defaults to degree')
    expect(pi.warnings[0]).toContain('(angle slot) is read in degree')
    expect(pi.warnings[0]).toContain('"Math.PI / 2"')
    expect(pi.warningEntries?.[0]?.code).toBe('E_DIM_BARE_NUMBER')
    const plain = rt().check(`cad.setUnits({ angle: 'degree' })\nlet w = cad.wedge(30 * MM, 20 * MM, 45, 10 * MM)`)
    expect(plain.errors).toEqual([])
    expect(plain.warnings).toEqual([])
  })

  it('parseQuietWarnings parses comma lists and all', () => {
    expect(parseQuietWarnings('E_DIM_BARE_NUMBER,W_LOFT_SECTION_WINDING_MISMATCH')).toEqual([
      'E_DIM_BARE_NUMBER',
      'W_LOFT_SECTION_WINDING_MISMATCH',
    ])
    expect(parseQuietWarnings('all')).toEqual(['all'])
  })
})