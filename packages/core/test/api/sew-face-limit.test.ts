/**
 * @vitest-environment node
 *
 * P2-6 sew face-count guard: inputs above 10,000 faces must fail fast inside
 * the op boundary with machine-readable E_MESH_STITCH_LIMIT instead of entering
 * the native sewing path that can hang unboundedly on pathological meshes.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import { createNodePorts } from '../../src/node'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { SEW_FACE_LIMIT } from '../../src/api/feature-repair'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120_000)

function overLimitCode(op: 'sew' | 'sewAndSolidify'): string {
  // A box has 6 faces; 1,667 references > 10,000 faces while keeping the script tiny.
  const refs = Array(Math.ceil((SEW_FACE_LIMIT + 1) / 6)).fill('part0').join(', ')
  return [
    'let part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
    `let over = cad.${op}([${refs}])`,
  ].join('\n')
}

describe('P2-6 sew face-count guard (E_MESH_STITCH_LIMIT)', () => {
  it('cad.sew over 10,000 faces fails fast with E_MESH_STITCH_LIMIT', async () => {
    const rt = createRuntime(createNodePorts())
    const res = await rt.execute(overLimitCode('sew'))
    expect(res.failedAt).toBeDefined()
    expect(res.failedAt?.message).toMatch(/E_MESH_STITCH_LIMIT/)
    expect(res.failedAt?.message).toContain(String(SEW_FACE_LIMIT))
  }, 60_000)

  it('cad.sewAndSolidify over 10,000 faces fails fast with E_MESH_STITCH_LIMIT', async () => {
    const rt = createRuntime(createNodePorts())
    const res = await rt.execute(overLimitCode('sewAndSolidify'))
    expect(res.failedAt).toBeDefined()
    expect(res.failedAt?.message).toMatch(/E_MESH_STITCH_LIMIT/)
    expect(res.failedAt?.message).toContain(String(SEW_FACE_LIMIT))
  }, 60_000)
})