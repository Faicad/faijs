/**
 * @vitest-environment node
 * WP5 (plan 2026-12-24) — primitive addressing ergonomics (box { from, to }, cylinder { from, to }).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import { cliCheck } from '../../src/node-host/cli'

function checkCode(code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'faijs-wp5-check-'))
  try {
    const file = join(dir, 'case.faijs')
    writeFileSync(file, code)
    return cliCheck(file)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('WP5 6.2: box({ from, to }) and cylinder(radius, { from, to })', () => {
  it('box({ from, to }) produces exact bbox and volume 86', async () => {
    const r = await executeScript(
      'const b = cad.box({ from: [0, -0.1, -10], to: [10, 0.76, 10] })\n',
      { measure: true },
    )
    expect(r.failedAt).toBeUndefined()
    const m = r.measurements?.find((x) => x.name === 'b')
    expect(m).toBeDefined()
    expect(m!.values.volume).toBeCloseTo(10 * 0.86 * 20, 6)
    const bb = m!.values.bbox
    if (bb) {
      expect(bb.min[0]).toBeCloseTo(0, 6)
      expect(bb.max[0]).toBeCloseTo(10, 6)
      expect(bb.min[1]).toBeCloseTo(-0.1, 6)
      expect(bb.max[1]).toBeCloseTo(0.76, 6)
      expect(bb.min[2]).toBeCloseTo(-10, 6)
      expect(bb.max[2]).toBeCloseTo(10, 6)
    }
  })

  it('box({ from, to }) rejects inverted bounds with E_BOX_INVERTED_BOUNDS', async () => {
    const r = await executeScript(
      'const b = cad.box({ from: [0, 0, 0], to: [10, -1, 10] })\n',
      {},
    )
    expect(r.failedAt?.code).toBe('E_BOX_INVERTED_BOUNDS')
    expect(r.failedAt?.message).toContain('inverted bounds on y')
  })

  it('box positional form with pnt is unchanged', async () => {
    const r = await executeScript(
      'const b = cad.box(10, 20, 30, { pnt: [1, 2, 3] })\n',
      { measure: true },
    )
    expect(r.failedAt).toBeUndefined()
    expect(r.measurements?.find((x) => x.name === 'b')?.values.volume).toBeCloseTo(6000, 6)
  })

  it('cylinder(radius, { from, to }) builds an axis-aligned solid with volume pi*r^2*5', async () => {
    const code = `const c = cad.cylinder(2 * MM, { from: [5 * MM, -32.4 * MM, 0], to: [5 * MM, -27.4 * MM, 0] })\n`
    const c = checkCode(code)
    expect(c.ok).toBe(true)
    const r = await executeScript(code, { measure: true })
    expect(r.failedAt).toBeUndefined()
    const m = r.measurements?.find((x) => x.name === 'c')
    expect(m?.values.volume).toBeCloseTo(Math.PI * 4 * 5, 6)
    const bb = m?.values.bbox
    if (bb) {
      expect(bb.min[1]).toBeCloseTo(-32.4, 4)
      expect(bb.max[1]).toBeCloseTo(-27.4, 4)
    }
  })

  it('cylinder positional form with dir is unchanged', async () => {
    const r = await executeScript(
      'const c = cad.cylinder(2, 10, { dir: [0, 1, 0] })\n',
      { measure: true },
    )
    expect(r.failedAt).toBeUndefined()
    expect(r.measurements?.find((x) => x.name === 'c')?.values.volume).toBeCloseTo(Math.PI * 4 * 10, 6)
  })

  it('cylinder rejects coincident from/to endpoints', async () => {
    const r = await executeScript(
      'const c = cad.cylinder(2, { from: [1, 2, 3], to: [1, 2, 3] })\n',
      {},
    )
    expect(r.failedAt?.code).toBe('E_CYLINDER_ZERO_AXIS')
  })
})

describe('WP5 6.1: extrude both:true and check tip for extrude + centered alignTo', () => {
  it('extrude { both: true } centers the extrusion symmetrically', async () => {
    const r = await executeScript(`
const sk = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
  { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
  { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
] }] })
const s = cad.extrude(sk, { length: 20, both: true })
`, { measure: true })
    expect(r.failedAt).toBeUndefined()
    const m = r.measurements?.find((x) => x.name === 's')
    expect(m?.values.volume).toBeCloseTo(2000, 4)
    expect(m?.values.bbox?.min[2]).toBeCloseTo(-10, 4)
    expect(m?.values.bbox?.max[2]).toBeCloseTo(10, 4)
  })

  it('check emits a non-blocking tip when extrude is followed by centered alignTo', () => {
    const c = checkCode(`
const sk = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
  { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
  { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
] }] })
const a = cad.extrude(sk, { length: 5 })
const b = cad.alignTo(a, { z: ['center', 0] })
`)
    expect(c.ok).toBe(true)
    expect(c.errors).toHaveLength(0)
    expect((c.hints ?? []).join('\n')).toContain('both: true')
    expect((c.hints ?? []).join('\n')).toContain("plane 'ZX'")
  })
})