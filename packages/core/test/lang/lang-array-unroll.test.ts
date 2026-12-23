/**
 * @vitest-environment node
 *
 * WP-2/3 — local const array spread and loft(as:'surface').
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import { extractMetadata } from '../../src/lang/metadata-extractor'

describe('WP-2 local const array spread', () => {
  it('folds a local const array of shape variables into positional args', () => {
    const meta = extractMetadata([
      'const a = cad.box(1, 1, 1)',
      'const b = cad.box(1, 1, 1)',
      'const legs = [a, b]',
      'const u = cad.union(a, ...legs, { unify: true })',
    ].join('\n'))
    const union = meta.lines.find((l) => l.callee === 'union')!
    expect(union.positional).toHaveLength(4)
    expect(union.positional[0]).toEqual({ kind: 'var-ref', name: 'a' })
    expect(union.positional[1]).toEqual({ kind: 'var-ref', name: 'a' })
    expect(union.positional[2]).toEqual({ kind: 'var-ref', name: 'b' })
    expect(union.args).toEqual({ unify: true })
  })

  it('executes the same geometry as hand-expanded union', async () => {
    const r = await executeScript(`
      let a = cad.box(10, 10, 10)
      let b = cad.translate(cad.box(10, 10, 10), [10, 0, 0])
      let c = cad.translate(cad.box(10, 10, 10), [0, 10, 0])
      let d = cad.translate(cad.box(10, 10, 10), [0, 0, 10])
      const legs = [b, c, d]
      let u1 = cad.union(a, ...legs, { unify: true })
      let u2 = cad.union(a, b, c, d, { unify: true })
    `, { measure: true })
    expect(r.failedAt).toBeUndefined()
    const v1 = r.measurements?.find((m) => m.name === 'u1')?.values.volume
    const v2 = r.measurements?.find((m) => m.name === 'u2')?.values.volume
    expect(v1).toBeGreaterThan(0)
    expect(v1).toBeCloseTo(v2!, 6)
  }, 90_000)

  it('keeps one-statement-per-line rejection with actionable hint', async () => {
    let err: { code?: string; message?: string } | undefined
    try {
      await executeScript('let a = cad.box(1, 1, 1); let b = cad.box(2, 2, 2)', {})
    } catch (e) {
      err = e as { code?: string; message?: string }
    }
    expect(err?.code).toBe('E_SYNTAX')
    expect(err?.message).toMatch(/one statement per line/)
    expect(err?.message).toMatch(/const array|\.\.\.spread|cad\.pattern/)
  })

  it('rejects dynamic arrays and non-local spreads at compile time with rewrite hint', () => {
    expect(() => extractMetadata('const legs = [cad.box(1, 1, 1)]\nconst u = cad.union(...legs)')).toThrow(/E_VALUE|cannot statically evaluate spread/)
    expect(() => extractMetadata('const u = cad.union(...Math)')).toThrow(/cannot statically evaluate spread/)
    expect(() => extractMetadata('const u = cad.union(...[cad.box(1, 1, 1)])')).toThrow(/cannot statically evaluate spread|cannot statically evaluate ArrayExpression/)
  })

  it('rejects forEach calling cad.* with a rewrite hint', async () => {
    let err: { code?: string; message?: string } | undefined
    try {
      await executeScript(`let a = cad.box(1, 1, 1)
[1, 2].forEach((x) => cad.box(x, 1, 1))`, {})
    } catch (e) {
      err = e as { code?: string; message?: string }
    }
    expect(err?.code).toBe('E_CONTROL_FLOW')
    expect(err?.message).toMatch(/forEach|implicit control flow/)
    expect(err?.message).toMatch(/const array|\.\.\.spread|cad\.pattern/)
  })
})

describe("WP-3 loft as:'surface'", () => {
  it('returns a non-solid skin without seam caps', async () => {
    const r = await executeScript(`
      let bottom = cad.profile({ contours: [{ segments: [
        { kind: 'line', x1: -5, y1: -5, x2: 5, y2: -5 },
        { kind: 'line', x1: 5, y1: -5, x2: 5, y2: 5 },
        { kind: 'line', x1: 5, y1: 5, x2: -5, y2: 5 },
        { kind: 'line', x1: -5, y1: 5, x2: -5, y2: -5 },
      ] }] })
      let upper = cad.translate(cad.profile({ contours: [{ segments: [
        { kind: 'line', x1: -3, y1: -3, x2: 3, y2: -3 },
        { kind: 'line', x1: 3, y1: -3, x2: 3, y2: 3 },
        { kind: 'line', x1: 3, y1: 3, x2: -3, y2: 3 },
        { kind: 'line', x1: -3, y1: 3, x2: -3, y2: -3 },
      ] }] }), [0, 0, 20])
      let skin = cad.loft([bottom, upper], { as: 'surface' })
    `, { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    const s = r.outputs?.get('skin') as { kind?: string } | undefined
    expect(s).toBeDefined()
    expect(s?.kind).not.toBe('solid')
    expect(['face', 'shell'].includes(String(s?.kind))).toBe(true)
  }, 90_000)

  it('default loft remains a solid', async () => {
    const r = await executeScript(`
      let lower = cad.profile({ contours: [{ segments: [
        { kind: 'line', x1: -5, y1: -5, x2: 5, y2: -5 },
        { kind: 'line', x1: 5, y1: -5, x2: 5, y2: 5 },
        { kind: 'line', x1: 5, y1: 5, x2: -5, y2: 5 },
        { kind: 'line', x1: -5, y1: 5, x2: -5, y2: -5 },
      ] }] })
      let upper2 = cad.translate(cad.profile({ contours: [{ segments: [
        { kind: 'line', x1: -3, y1: -3, x2: 3, y2: -3 },
        { kind: 'line', x1: 3, y1: -3, x2: 3, y2: 3 },
        { kind: 'line', x1: 3, y1: 3, x2: -3, y2: 3 },
        { kind: 'line', x1: -3, y1: 3, x2: -3, y2: -3 },
      ] }] }), [0, 0, 20])
      let body = cad.loft([lower, upper2])
    `, { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    expect((r.outputs?.get('body') as { kind?: string } | undefined)?.kind).toBe('solid')
  }, 90_000)
})