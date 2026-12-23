/**
 * @vitest-environment node
 * I-11: comparison result/report records engine version and effective options.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import pkg from '../../package.json'
import { compareStepBuffers } from '../../src/step/step-compare'
import { formatCompareReport } from '../../src/step/step-compare-report'
import { registerOcctBrepEngine, createRuntime } from '../../src/index'
import { createNodePorts } from '../../src/node'
import { getBackends } from '../../src/runtime-state'
import { brepOf } from '../../src/shape'
import { asPartName } from '../../src/identity'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

async function boxBytes(): Promise<Uint8Array> {
  const rt = createRuntime(createNodePorts())
  const res = await rt.execute("import * as cad from '@faicad/faijs'\nlet b = cad.box(10, 10, 10)")
  expect(res.failedAt).toBeUndefined()
  const solid = brepOf(res.outputs.get(asPartName('b')) as never)
  const kernel = getBackends().kernel.brep as { exportStep: (h: unknown) => string }
  return new TextEncoder().encode(kernel.exportStep(solid))
}

describe('I-11 compare report metadata', () => {
  it('reports package version and effective compare options', async () => {
    const data = await boxBytes()
    const r = await compareStepBuffers({ data }, { data })
    expect(r.engineVersion).toBe(pkg.version)
    expect(r.compareOptions).toBeDefined()
    expect(r.compareOptions!.booleanSliverFactor).toBe(1e-4)
    expect(r.compareOptions!.volumeRelativeTolerance).toBe(1e-4)
    expect(r.compareOptions!.booleanMode).toBe('paired')
    expect(r.compareOptions!.pairingStrategy).toBe('fingerprint')
    const report = formatCompareReport(r)
    expect(report).toContain(`Engine: @faicad/faijs ${pkg.version}`)
    expect(report).toContain('booleanSliverFactor=0.0001')
    expect(report).toContain('pairingStrategy=fingerprint')
  }, 120000)
})