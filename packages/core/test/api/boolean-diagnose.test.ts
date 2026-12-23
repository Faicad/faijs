/**
 * @vitest-environment node
 * I-07: in-memory Boolean diagnosis (no STEP roundtrip, inputs remain usable).
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { createRuntime, registerOcctBrepEngine } from '../../src/index'
import { createNodePorts } from '../../src/node'
import { booleanDiagnose } from '../../src/api/boolean-diagnose'
import type { Shape } from '../../src/shape/types'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

async function boxes(): Promise<{ a: Shape; b: Shape; c: Shape }> {
  const rt = createRuntime(createNodePorts())
  const res = await rt.execute([
    "import * as cad from '@faicad/faijs'",
    'let a = cad.box(10, 10, 10)',
    'let b = cad.translate(a, [2, 0, 0])',
    'let c = cad.box(10, 10, 10)',
  ].join('\n'))
  expect(res.failedAt).toBeUndefined()
  const get = (name: string) => res.outputs.get(name as never) as Shape
  return { a: get('a'), b: get('b'), c: get('c') }
}

describe('I-07 booleanDiagnose', () => {
  it('offset boxes: nonzero residuals, residualBbox present, inputs remain usable', async () => {
    const { a, b } = await boxes()
    const d = booleanDiagnose(a, b)
    expect(d.volumeA).toBeCloseTo(1000, 6)
    expect(d.withinTolerance).toBe(false)
    expect(d.aMinusB.volume).toBeGreaterThan(0)
    expect(d.bMinusA.volume).toBeGreaterThan(0)
    expect(d.aMinusB.residualBbox).toBeTruthy()
    expect(d.sourceTolerance.a.max_vertex).not.toBeNull()
    // Inputs are not consumed: a second diagnosis yields the same numbers.
    const d2 = booleanDiagnose(a, b)
    expect(d2.aMinusB.volume).toBeCloseTo(d.aMinusB.volume, 9)
    expect(booleanDiagnose(a, a).withinTolerance).toBe(true)
    expect(booleanDiagnose(a, a).grade).toBe('OK')
  }, 120000)

  it('uses shared tolerance / sliver options and reports sourceTolerance', async () => {
    const { a, c } = await boxes()
    const same = booleanDiagnose(a, c, { booleanVolumeTolerance: 1e-3 })
    expect(same.grade).toBe('OK')
    expect(same.sourceTolerance.a.max_edge).not.toBeNull()
    expect(same.sourceTolerance.b.outlier_vertices).toBe(0)
  }, 120000)
})