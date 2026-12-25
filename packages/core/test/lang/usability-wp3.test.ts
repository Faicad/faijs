/**
 * WP3 end-to-end: Math.* dimension inference in real execution, plus local
 * `top` constant shadowing the browser-global alias through the real pipeline.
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

describe('WP3 end-to-end', () => {
  it('M4: a*Math.sin(0.5) then ratio = (b+a)/a executes to the right length', async () => {
    const r = await rt().execute(`
      const a = 10 * MM
      const b = a * Math.sin(0.5)
      const ratio = (b + a) / a
      const box1 = cad.box(ratio * 10 * MM, 5 * MM, 5 * MM)
    `)
    expect(r.failedAt).toBeUndefined()
    const box = r.outputs.get(asPartName('box1')) as Shape
    const bb = getBrepApi().getBoundingBox(brepOf(box) as never)
    expect(bb.xmax - bb.xmin).toBeCloseTo((Math.sin(0.5) + 1) * 10, 3)
    expect(bb.ymax - bb.ymin).toBeCloseTo(5, 3)
  })

  it('const top = 10 * MM runs as a local constant', async () => {
    const r = await rt().execute(`const top = 10 * MM\nconst b = cad.box(top, 2 * MM, 3 * MM)`)
    expect(r.failedAt).toBeUndefined()
    const b = r.outputs.get(asPartName('b')) as Shape
    const bb = getBrepApi().getBoundingBox(brepOf(b) as never)
    expect(bb.xmax - bb.xmin).toBeCloseTo(10, 3)
  })
})