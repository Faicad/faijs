/**
 * @vitest-environment node
 *
 * D3 regression: planar (zero-thickness) shapes must report volume 0 — the
 * OCCT mesh-integral path returned a non-zero pseudo volume (~333.33 for a
 * 10×10 profile after translation). See docs/plans/2026-12-19-core-bugfix-trace-recording-plan.md D3.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { registerOcctBrepEngine } from '../src/brep/engine/adapters/occt'
import { executeScript } from '../src/node-host/execute-script'
import { volume } from '../src/api/measurement'
import type { Shape } from '../src/shape/types'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

const PROFILE = [
  'const p = cad.profile({',
  "  plane: 'XY',",
  '  contours: [ { segments: [',
  "    { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },",
  "    { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },",
  "    { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },",
  "    { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },",
  '  ] } ],',
  '})',
].join('\n')

describe('plane shape volume (D3 regression)', () => {
  it('profile and translated profile report volume 0 while bbox stays valid', async () => {
    const r = await executeScript(`${PROFILE}\nconst t = cad.translate(p, { offset: [5, 0, 0] })`, {
      measure: { spec: ['volume', 'bbox'] },
    })
    expect(r.failedAt?.message).toBeUndefined()
    const p = r.measurements?.find((m) => m.name === 'p')
    const t = r.measurements?.find((m) => m.name === 't')
    expect(p?.values?.volume).toBe(0)
    expect(t?.values?.volume).toBe(0)
    expect(t?.values?.bbox?.min?.[0]).toBeCloseTo(5, 5)
    expect(t?.values?.bbox?.max?.[0]).toBeCloseTo(15, 5)
  }, 120000)

  it('api volume(profile) returns 0; solid volumes are unchanged', async () => {
    const r = await executeScript(`${PROFILE}\nconst b = cad.box(10, 10, 10)`, { includeOutputs: true })
    expect(r.failedAt?.message).toBeUndefined()
    const p = r.outputs?.get('p') as Shape | undefined
    const b = r.outputs?.get('b') as Shape | undefined
    expect(p).toBeDefined()
    expect(b).toBeDefined()
    expect(await volume(p!)).toBe(0)
    expect(await volume(b!)).toBeCloseTo(1000, 3)
  }, 120000)
})