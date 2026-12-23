/**
 * @vitest-environment node
 * I-06: multi-solid fingerprint pairing (same-COM solids, order swap, strategies).
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { compareStepBuffers } from '../../src/step/step-compare'
import { registerOcctBrepEngine, createRuntime } from '../../src/index'
import { createNodePorts } from '../../src/node'
import { getBackends } from '../../src/runtime-state'
import { brepOf } from '../../src/shape'
import { asPartName } from '../../src/identity'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

async function stepBytes(script: string, varName: string): Promise<Uint8Array> {
  const runtime = createRuntime(createNodePorts())
  const res = await runtime.execute(script)
  expect(res.failedAt).toBeUndefined()
  const solid = brepOf(res.outputs.get(asPartName(varName)) as never)
  const kernel = getBackends().kernel.brep as { exportStep: (h: unknown) => string }
  return new TextEncoder().encode(kernel.exportStep(solid))
}

const makeOrder = (order: string) => [
  "import * as cad from '@faicad/faijs'",
  'let s10 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
  'let s12 = cad.box(12, 12, 12, { pnt: [-6, -6, -6] })',
  'let s14 = cad.box(14, 14, 14, { pnt: [-7, -7, -7] })',
  `let asm = cad.compound({ members: [${order}] })`,
].join('\n')

describe('I-06 multi-solid fingerprint pairing', () => {
  it('same-COM coaxial solids pair correctly after member order swap', async () => {
    const a = await stepBytes(makeOrder('s10, s12, s14'), 'asm')
    const b = await stepBytes(makeOrder('s14, s10, s12'), 'asm')
    const r = await compareStepBuffers({ data: a }, { data: b }, { booleanMode: 'whole' })
    expect(r.pairingStrategy).toBe('fingerprint')
    expect(r.equivalent).toBe(true)
    expect(r.solidDetails).toHaveLength(3)
    for (const d of r.solidDetails!) {
      expect(d.matched).toBe(true)
      expect(d.pairingStrategy).toBe('fingerprint')
      expect(typeof d.pairingCost).toBe('number')
    }
    // Each A member pairs with the B member of identical volume, not by index.
    for (const d of r.solidDetails!) {
      expect(d.volumeB).toBeCloseTo(d.volumeA, 6)
    }
  }, 300000)

  it("pairingStrategy 'com' labels legacy greedy; 'index' pairs by array position", async () => {
    const a = await stepBytes(makeOrder('s10, s12, s14'), 'asm')
    const b = await stepBytes(makeOrder('s14, s10, s12'), 'asm')
    const com = await compareStepBuffers({ data: a }, { data: b }, { pairingStrategy: 'com', booleanMode: 'whole' })
    expect(com.pairingStrategy).toBe('com')
    expect(com.solidDetails).toHaveLength(3); for (const d of com.solidDetails!) expect(d.pairingStrategy).toBe('com')
    const idx = await compareStepBuffers({ data: a }, { data: b }, { pairingStrategy: 'index', booleanMode: 'whole' })
    expect(idx.pairingStrategy).toBe('index')
    expect(idx.solidDetails!.some((d) => d.status === 'volume')).toBe(true)
  }, 300000)

  it('multi-member canonicalRigidGroups keep A-anchor first-index invariant after member swap', async () => {
    const scriptA = [
      "import * as cad from '@faicad/faijs'",
      'let m1 = cad.cylinder(2, 6)',
      'let m2 = cad.cylinder(2, 6)',
      'let asm = cad.compound({ members: [m1, m2] })',
    ].join('\n')
    const scriptB = [
      "import * as cad from '@faicad/faijs'",
      'let m1 = cad.cylinder(2, 6)',
      'let m2 = cad.cylinder(2, 6)',
      'let asm0 = cad.compound({ members: [m2, m1] })',
      'let asm = asm0',
    ].join('\n')
    const a = await stepBytes(scriptA, 'asm')
    const b = await stepBytes(scriptB, 'asm')
    const r = await compareStepBuffers({ data: a }, { data: b }, {
      poseMode: 'canonical-pose',
      canonicalFreeAxis: { x: 0, y: 0, z: 1 },
      canonicalPivot: { x: 0, y: 0, z: 0 },
      canonicalRigidGroups: [[0, 1]],
    })
    expect(r.pairingStrategy).toBe('fingerprint')
    expect(r.details.some((d) => d.includes('rigid-group pairing strategy=fingerprint'))).toBe(true)
    expect(r.equivalent).toBe(true)
  }, 300000)
})