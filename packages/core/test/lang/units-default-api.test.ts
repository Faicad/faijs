/**
 * P1-5 cad.setUnits + aggregated E_DIM_BARE_NUMBER + quiet-warnings.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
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
    expect(bare[0]).toContain('6 occurrences')
    expect(bare[0]).toContain('length defaults to mm')
    expect(bare[0]).toContain('angle defaults to radian')
    const entries = (r as unknown as { warningEntries?: Array<{ code?: string }> }).warningEntries ?? []
    expect(entries.filter((e) => e.code === 'E_DIM_BARE_NUMBER').length).toBe(1)
  })

  it('parseQuietWarnings parses comma lists and all', () => {
    expect(parseQuietWarnings('E_DIM_BARE_NUMBER,W_LOFT_SECTION_WINDING_MISMATCH')).toEqual([
      'E_DIM_BARE_NUMBER',
      'W_LOFT_SECTION_WINDING_MISMATCH',
    ])
    expect(parseQuietWarnings('all')).toEqual(['all'])
  })
})