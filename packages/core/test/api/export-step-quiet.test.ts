/**
 * P1-9 exportStep quiet default / quiet:false compatibility.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { createEditorRuntime } from '../support/editor-ops'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { __resetEngineRegistriesForTests } from '../../src/brep/engine/registry'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { asPartName } from '../../src/identity'
import type { Shape } from '../../src/shape/types'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}, 120000)
afterAll(() => { __resetEngineRegistriesForTests() })

const ports = (): HostPorts => ({
  events: { emit: () => {} },
  hostEnv: 'node',
  host: 'node',
  assets: {
    resolveByKey: async () => ({ bytes: new ArrayBuffer(0) }),
    resolveFile: async () => new ArrayBuffer(0),
    resolveUrl: async () => ({ bytes: new ArrayBuffer(0) }),
  },
} as unknown as HostPorts)
function run(code: string) {
  return createEditorRuntime(ports(), 'brep').execute(code)
}

describe('exportStep quiet', () => {
  it('default quiet suppresses OCCT transfer banner and still returns STEP text', async () => {
    const logged: string[] = []
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...a) => { logged.push(a.map(String).join(' ')) })
    const errSpy = vi.spyOn(console, 'error').mockImplementation((...a) => { logged.push(a.map(String).join(' ')) })
    try {
      const r = await run(`
        let p = cad.box(10, 10, 10)
        let text = cad.exportStep(p)
      `)
      expect(r.failedAt).toBeUndefined()
      const text = r.activeValues?.get(asPartName('text')) as string | undefined
      expect(typeof text).toBe('string')
      expect(text).toContain('ISO-10303-21')
      expect(logged.join('\n')).not.toContain('Statistics on Transfer')
    } finally {
      logSpy.mockRestore()
      errSpy.mockRestore()
    }
  })

  it('quiet:false is accepted and produces byte-identical STEP text', async () => {
    const r = await run(`
      let p = cad.box(10, 10, 10)
      let a = cad.exportStep(p)
      let b = cad.exportStep(p, { quiet: false })
    `)
    expect(r.failedAt).toBeUndefined()
    const a = r.activeValues?.get(asPartName('a')) as string
    const b = r.activeValues?.get(asPartName('b')) as string
    // OCCT stamps FILE_NAME with the wall-clock second; two consecutive
    // exports may cross a second boundary, so normalize only the timestamp
    // and compare everything else byte-for-byte.
    const withoutTimestamp = (text: string) =>
      text.replace(/(FILE_NAME\('[^']*',')\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(')/, '$1<timestamp>$2')
    expect(a).toContain('ISO-10303-21')
    expect(b).toContain('ISO-10303-21')
    expect(withoutTimestamp(a)).toBe(withoutTimestamp(b))
    const s = r.outputs.get(asPartName('p')) as Shape
    expect(s).toBeDefined()
  }, 20000)
})