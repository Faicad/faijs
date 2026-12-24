/**
 * P0-2 boolean health / solid count / expectSolids.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { asPartName } from '../../src/identity'
import { validateSolid } from '../../src/api/validate-solid'
import type { Shape } from '../../src/shape/types'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}, 120000)
afterAll(() => { __resetEngineRegistriesForTests() })

const ports = (): HostPorts => ({ events: { emit: () => {} } } as HostPorts)
function run(code: string) {
  return new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() }).execute(code)
}
const DISJOINT = `
  let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
  let b = cad.box(10, 10, 10, { pnt: [30, 0, 0] })
`

describe('boolean solid count contract', () => {
  it('disjoint union without expectSolids emits W_BOOLEAN_MULTI_SOLID warning', async () => {
    const r = await run(`${DISJOINT}\nlet p = cad.union(a, b)`)
    expect(r.failedAt).toBeUndefined()
    expect((r.infoEntries ?? []).some((e) => e.code === 'W_BOOLEAN_MULTI_SOLID')).toBe(true)
  })

  it('expectSolids:1 on disjoint union fails with E_BOOLEAN_SOLID_COUNT_MISMATCH + details solids', async () => {
    const r = await run(`${DISJOINT}\nlet p = cad.union(a, b, { expectSolids: 1 })`)
    expect(r.failedAt).toBeDefined()
    expect(r.failedAt!.message).toMatch(/E_BOOLEAN_SOLID_COUNT_MISMATCH/)
    const bool = r.failedAt!.details?.boolean as Record<string, unknown>
    expect(bool.expected).toBe(1)
    expect(bool.actual).toBe(2)
    expect(Array.isArray(bool.solids)).toBe(true)
  })

  it('expectSolids:2 passes disjoint union; expectSolids:"any" disables warning/error', async () => {
    const ok = await run(`${DISJOINT}\nlet p = cad.union(a, b, { expectSolids: 2 })`)
    expect(ok.failedAt).toBeUndefined()
    const any = await run(`${DISJOINT}\nlet p = cad.union(a, b, { expectSolids: 'any' })`)
    expect(any.failedAt).toBeUndefined()
    expect((any.infoEntries ?? []).some((e) => e.code === 'W_BOOLEAN_MULTI_SOLID')).toBe(false)
  })

  it('connected overlapping union is a single solid and passes expectSolids:1', async () => {
    const r = await run(`
      let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
      let b = cad.box(10, 10, 10, { pnt: [5, 0, 0] })
      let p = cad.union(a, b, { expectSolids: 1 })
    `)
    expect(r.failedAt).toBeUndefined()
    const p = r.outputs.get(asPartName('p')) as Shape
    expect(validateSolid(p).solid_count).toBe(1)
  })

  it('subtract/intersect paths honor expectSolids mismatch (boolean-op exit)', async () => {
    const r = await run(`${DISJOINT}\nlet p = cad.subtract(a, b, { expectSolids: 5 })`)
    expect(r.failedAt?.message ?? '').toMatch(/E_BOOLEAN_SOLID_COUNT_MISMATCH/)
  })
})