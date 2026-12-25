/**
 * @vitest-environment node
 * WP4 (plan 2026-12-24) — profile segment model, check parity, closure, self-intersection.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import { cliCheck } from '../../src/node-host/cli'
import { profileSegToCurve } from '../../src/geometry2d/adapt'

function checkCode(code: string) {
  const dir = mkdtempSync(join(tmpdir(), 'faijs-wp4-check-'))
  try {
    const file = join(dir, 'case.faijs')
    writeFileSync(file, code)
    return cliCheck(file)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function runError(code: string): Promise<Error & { code?: string; line?: number; hint?: string; details?: Record<string, unknown> }> {
  try {
    const res = await executeScript(code, {})
    if (res.failedAt) {
      return Object.assign(new Error(res.failedAt.message), res.failedAt)
    }
  } catch (e) {
    return e as Error & { code?: string; line?: number; hint?: string; details?: Record<string, unknown> }
  }
  throw new Error('expected executeScript to reject')
}

const SQUARE_SEGS = [
  `{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }`,
  `{ kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 }`,
  `{ kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 }`,
  `{ kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 }`,
].join(',\n')

describe('WP4 5.1: segment field diagnostics + check parity + extrude unknown keys', () => {
  it('M1: check reports E_PROFILE_SEG_FIELD with line, missing and unsupported details', () => {
    const r = checkCode(`
const sk = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 0, y2: 30 },
  { kind: 'line', x1: 0, y1: 30, x2: 40, y2: 30 },
  { kind: 'line', x1: 40, y1: 30, x2: 40, y2: 0 },
  { kind: 'centerAngleArc', cx: 20, cy: 0, clockwise: false },
] }] })
`)
    expect(r.ok).toBe(false)
    const err = r.errors.find((e) => e.code === 'E_PROFILE_SEG_FIELD')
    expect(err).toBeDefined()
    expect(err!.line).toBeGreaterThan(0)
    expect(err!.message).toContain('missing required field(s)')
    expect(err!.message).toContain('radius')
    expect(err!.message).toContain('unsupported field(s)')
    expect(err!.message).toContain('clockwise')
    expect(err!.hint).toBeUndefined()
  })

  it('removed segment kind "arc" is rejected by check and run', async () => {
    const code = `
const sk = cad.profile({ contours: [{ segments: [
  { kind: 'arc', cx: 0, cy: 0, radius: 1, startAngle: 0, endAngle: 3.14, ccw: true },
] }] })
`
    const r = checkCode(code)
    expect(r.ok).toBe(false)
    expect(r.errors.some((e) => e.code === 'E_PROFILE_SEG_UNKNOWN_KIND')).toBe(true)
    const err = await runError(code)
    expect((err as { code?: string }).code).toBe('E_PROFILE_SEG_UNKNOWN_KIND')
  })

  it('centerStartEndArc with extra radius reports unsupported field + required list + derived hint', () => {
    const r = checkCode(`
const sk = cad.profile({ contours: [{ segments: [
  { kind: 'centerStartEndArc', cx: 0, cy: 0, radius: 10, x1: 10, y1: 0, x2: 0, y2: 10, direction: 'ccw' },
] }] })
`)
    expect(r.ok).toBe(false)
    const err = r.errors.find((e) => e.code === 'E_PROFILE_SEG_FIELD')
    expect(err).toBeDefined()
    expect(err!.message).toContain('unsupported field(s) for kind "centerStartEndArc": radius')
    expect(err!.message).toContain('cx, cy, x1, y1, x2, y2, direction')
    expect(err!.hint).toContain('radius is derived from the endpoints and center')
  })

  it('M16: extrude { amount: 5 } fails both check and run with did you mean "length" (no ZERO_LENGTH)', async () => {
    const code = `
const sk = cad.profile({ contours: [{ segments: [${SQUARE_SEGS}] }] })
const s = cad.extrude(sk, { amount: 5 })
`
    const c = checkCode(code)
    expect(c.ok).toBe(false)
    const err = c.errors.find((e) => e.code === 'E_ARGS_UNKNOWN_KEY')
    expect(err).toBeDefined()
    expect(err!.message).toContain('amount')
    expect(`${err!.message} ${err!.hint ?? ''}`).toContain('did you mean "length"')

    const re = await runError(code)
    expect(re.code).toBe('E_ARGS_UNKNOWN_KEY')
    expect(re.hint ?? '').toContain('did you mean "length"')
    expect(re.message).not.toContain('ZERO_LENGTH')
    // Runtime defense when the object is assembled dynamically (not seen by check)
    const re2 = await runError(`
const sk = cad.profile({ contours: [{ segments: [${SQUARE_SEGS}] }] })
const opts = { amount: 5 }
const s = cad.extrude(sk, opts)
`)
    expect(re2.code).toBe('E_EXTRUDE_UNKNOWN_OPTION')
    expect(re2.hint ?? '').toContain('did you mean "length"')
  })

  it('extrude offset without upTo warns W_EXTRUDE_ORPHAN_OFFSET', async () => {
    const r = await executeScript(`
let sk = cad.profile({ contours: [{ segments: [${SQUARE_SEGS}] }] })
let s = cad.extrude(sk, { length: 10, offset: 5 })
`, {})
    expect(r.failedAt).toBeUndefined()
    expect(r.diagnosticEntries?.some((e) => e.code === 'W_EXTRUDE_ORPHAN_OFFSET')).toBe(true)
  })
})

describe('WP4 5.2: semicircle repair template + slotSegments', () => {
  it('180-degree short/long error carries a usable threePointArc repair object', () => {
    let caught: (Error & { code?: string; details?: { repair?: Record<string, number | string> } }) | undefined
    try {
      profileSegToCurve({ kind: 'centerStartEndArc', cx: 0, cy: 0, x1: 10, y1: 0, x2: -10, y2: 0, direction: 'short' } as never)
    } catch (e) {
      caught = e as typeof caught
    }
    expect(caught).toBeDefined()
    expect(caught!.code).toBe('E_PROFILE_ARC_DEGENERATE')
    expect(caught!.message).toContain('threePointArc')
    const repair = caught!.details?.repair
    expect(repair).toBeDefined()
    expect(repair!.kind).toBe('threePointArc')
    const xm = repair!.xm as number
    const ym = repair!.ym as number
    expect(Math.hypot(xm - 0, ym - 0)).toBeCloseTo(10, 12)
  })

  it('slotSegments builds a watertight slot with exact area 2*d*r + pi*r^2', async () => {
    const d = 10, r = 4, len = 5
    const r1 = await executeScript(`
const segs = cad.slotSegments(0, 0, ${d}, 0, ${r})
const sk = cad.profile({ contours: [{ segments: segs }] })
const s = cad.extrude(sk, { length: ${len} })
`, { measure: true })
    expect(r1.failedAt).toBeUndefined()
    const vol = r1.measurements?.find((m) => m.name === 's')?.values.volume
    expect(vol).toBeCloseTo((2 * d * r + Math.PI * r * r) * len, 4)

    const r2 = await executeScript(`
const segs = cad.slotSegments(3, 4, 17, -3, 2.5)
const sk = cad.profile({ contours: [{ segments: segs }] })
const s = cad.extrude(sk, { length: 2 })
`, { measure: true })
    expect(r2.failedAt).toBeUndefined()
    const d2 = Math.hypot(14, -7)
    const vol2 = r2.measurements?.find((m) => m.name === 's')?.values.volume
    expect(vol2).toBeCloseTo((2 * d2 * 2.5 + Math.PI * 2.5 * 2.5) * 2, 3)
  })

  it('slotSegments rejects overlapping caps (d <= 2r)', async () => {
    const r = await executeScript(`const segs = cad.slotSegments(0, 0, 4, 0, 2)\nlet s = cad.profile({ contours: [{ segments: segs }] })`, {})
    expect(r.failedAt?.code).toBe('E_VALUE')
    expect(r.failedAt?.message ?? '').toContain('greater than 2r')
  })
})

describe('WP4 5.3: closeMaxGap, arc-arc snap, reversal diagnosis', () => {
  const OPEN6 = `{ segments: [
    { kind: 'line', x1: 0, y1: 10, x2: 10, y2: 10 },
    { kind: 'line', x1: 10, y1: 10, x2: 10, y2: 0 },
    { kind: 'line', x1: 10, y1: 0, x2: 0, y2: 0 },
    { kind: 'line', x1: 0, y1: 0, x2: 0, y2: 4 },
  ] }`

  it('close:true with a 6 mm gap throws E_PROFILE_OPEN naming 6.0 and closeMaxGap', async () => {
    const r = await executeScript(`let p = cad.profile({ contours: [${OPEN6}], close: true })`, {})
    expect(r.failedAt?.code).toBe('E_PROFILE_OPEN')
    expect(r.failedAt?.message ?? '').toContain('6.0')
    expect(r.failedAt?.message ?? '').toContain('closeMaxGap')
  })

  it('close:true with explicit closeMaxGap bridges the gap and extrudes to the trapezoid volume', async () => {
    const r = await executeScript(`
let p = cad.profile({ contours: [${OPEN6}], close: true, closeMaxGap: 10 })
let s = cad.extrude(p, { length: 2 })
`, { measure: true })
    expect(r.failedAt).toBeUndefined()
    // Shape: square 10x10 minus triangle above y=4? closing chord (0,4)->(0,10) aligned with left edge; polygon (0,0)-(10,0)-(10,10)-(0,10) = 100
    expect(r.measurements?.find((m) => m.name === 's')?.values.volume).toBeCloseTo(200, 5)
  })

  it('micro floating gap 1e-12 closes with close:true without auto-closed info noise', async () => {
    const r = await executeScript(`
let p = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
  { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
  { kind: 'line', x1: 0, y1: 10, x2: 1e-12, y2: 0 },
] }], close: true })
let s = cad.extrude(p, { length: 2 })
`, { measure: true })
    expect(r.failedAt).toBeUndefined()
    expect(r.diagnosticEntries?.some((e) => e.code === 'I_PROFILE_AUTO_CLOSED')).not.toBe(true)
    expect(r.measurements?.find((m) => m.name === 's')?.values.volume).toBeCloseTo(200, 4)
  })

  it('arc-arc joint with 2.5e-7 radial gap snaps with snapTolerance:1e-6', async () => {
    const eps = 2.5e-7
    const r = await executeScript(`
let p = cad.profile({ contours: [{ segments: [
  { kind: 'centerAngleArc', cx: 0, cy: 0, radius: 10, startAngle: 0, endAngle: Math.PI, ccw: true },
  { kind: 'centerAngleArc', cx: 0, cy: ${eps}, radius: 10, startAngle: Math.PI, endAngle: 2 * Math.PI, ccw: true },
] }], snapTolerance: 1e-6 })
let s = cad.extrude(p, { length: 5 })
`, { measure: true })
    expect(r.failedAt).toBeUndefined()
    expect(r.diagnosticEntries?.some((e) => e.code === 'I_PROFILE_JOIN_SNAPPED')).toBe(true)
    const vol = r.measurements?.find((m) => m.name === 's')?.values.volume ?? 0
    expect(vol).toBeCloseTo(Math.PI * 100 * 5, 0)
  })

  it('reversed next arc is diagnosed with "next segment appears reversed"', async () => {
    const r = await executeScript(`
let p = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: 'centerAngleArc', cx: 0, cy: 0, radius: 10, startAngle: Math.PI / 2, endAngle: 0, ccw: true },
  { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
] }] })
`, {})
    expect(r.failedAt?.code).toBe('E_PROFILE_OPEN')
    expect(r.failedAt?.message ?? '').toContain('next segment appears reversed')
  })
})

describe('WP4 5.4/5.5: dynamic segments, spread arrays, self-intersection', () => {
  it('M13: butterfly contour is rejected by check and by run with exact segments and point', async () => {
    const code = `
const sk = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 20, y2: 20 },
  { kind: 'line', x1: 20, y1: 20, x2: 0, y2: 20 },
  { kind: 'line', x1: 0, y1: 20, x2: 20, y2: 0 },
  { kind: 'line', x1: 20, y1: 0, x2: 0, y2: 0 },
] }] })
const s = cad.extrude(sk, { length: 5 })
`
    const c = checkCode(code)
    expect(c.ok).toBe(false)
    const err = c.errors.find((e) => e.code === 'E_PROFILE_SELF_INTERSECT')
    expect(err).toBeDefined()
    expect(err!.message).toContain('segment 0')
    expect(err!.message).toContain('segment 2')
    expect(err!.message).toContain('[10, 10]')

    const re = await runError(code)
    expect(re.code).toBe('E_PROFILE_SELF_INTERSECT')
    expect(re.details).toMatchObject({ contourIndex: 0, segA: 0, segB: 2 })
    expect(re.message).toContain('[10, 10]')
  })

  it('a convex contour with a legal 270-degree arc still extrudes', async () => {
    const r = await executeScript(`
const sk = cad.profile({ contours: [{ segments: [
  { kind: 'centerAngleArc', cx: 0, cy: 0, radius: 10, startAngle: 0, endAngle: 3 * Math.PI / 2, ccw: true },
  { kind: 'line', x1: 0, y1: -10, x2: 0, y2: 0 },
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
] }] })
let s = cad.extrude(sk, { length: 2 })
`, { measure: true })
    expect(r.failedAt).toBeUndefined()
    // Three-quarter disc: 3/4 * pi * r^2 * length
    expect(r.measurements?.find((m) => m.name === 's')?.values.volume).toBeCloseTo(0.75 * Math.PI * 100 * 2, 4)
  })

  it('duplicate adjacent edge is reported as duplicate/overlapping segments', async () => {
    const re = await runError(`
let p = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: 'line', x1: 10, y1: 0, x2: 0, y2: 0 },
  { kind: 'line', x1: 0, y1: 0, x2: 0, y2: 10 },
  { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
] }] })
`)
    expect(re.code).toBe('E_PROFILE_SELF_INTERSECT')
    expect(re.message).toContain('duplicate/overlapping segments 0 and 1')
  })

  it('collinear subdivided corner edge is not a self-intersection', async () => {
    // Regression: adjacent collinear segments (common when a scanned contour is
    // split at sample points) used to trip E_PROFILE_SELF_INTERSECT because the
    // float-ill-conditioned line-line solve placed the crossing ~1e-5 past the joint.
    const r = await executeScript(`
const sk = cad.profile({ contours: [{ segments: [
  { kind: 'line', x1: 103.78, y1: 103.805, x2: 103.76, y2: 103.785 },
  { kind: 'line', x1: 103.76, y1: 103.785, x2: 103.74, y2: 103.765 },
  { kind: 'line', x1: 103.74, y1: 103.765, x2: 83.74, y2: 103.765 },
  { kind: 'line', x1: 83.74, y1: 103.765, x2: 83.74, y2: 123.805 },
  { kind: 'line', x1: 83.74, y1: 123.805, x2: 103.78, y2: 103.805 },
] }] })
const s = cad.extrude(sk, { length: 10 })
`, { measure: true })
    expect(r.failedAt).toBeUndefined()
    expect(r.measurements?.find((m) => m.name === 's')?.values.volume).toBeCloseTo(2012.008, 3)
  })

  it('M8: pure-expression .map segments stay supported through check and run', async () => {
    const code = `
const pts = [[0, 0], [10, 0], [10, 10], [0, 10]]
const segs = pts.map((p, i) => ({
  kind: 'line',
  x1: p[0], y1: p[1],
  x2: pts[(i + 1) % 4][0], y2: pts[(i + 1) % 4][1],
}))
const sk = cad.profile({ contours: [{ segments: segs }] })
const s = cad.extrude(sk, { length: 5 })
`
    const c = checkCode(code)
    expect(c.ok).toBe(true)
    const r = await executeScript(code, { measure: true })
    expect(r.failedAt).toBeUndefined()
    expect(r.measurements?.find((m) => m.name === 's')?.values.volume).toBeCloseTo(500, 5)
  })

  it('M9: top-level line() helper generating segment objects stays supported', async () => {
    const code = `
function line(x1, y1, x2, y2) { return { kind: 'line', x1, y1, x2, y2 } }
const segs = [line(0, 0, 10, 0), line(10, 0, 10, 10), line(10, 10, 0, 10), line(0, 10, 0, 0)]
const sk = cad.profile({ contours: [{ segments: segs }] })
const s = cad.extrude(sk, { length: 5 })
`
    const c = checkCode(code)
    expect(c.ok).toBe(true)
    const r = await executeScript(code, { measure: true })
    expect(r.failedAt).toBeUndefined()
    expect(r.measurements?.find((m) => m.name === 's')?.values.volume).toBeCloseTo(500, 5)
  })

  it('.concat() check error carries the line and points to spread, never "cad.concat"', () => {
    const c = checkCode(`const a = [1, 2]
const b = [3, 4]
const all = a.concat(b)
`)
    expect(c.ok).toBe(false)
    const err = c.errors.find((e) => e.stage === 'symbol')
    expect(err).toBeDefined()
    expect(err!.line).toBe(3)
    expect(err!.message).toContain('script does not support array method calls (.concat())')
    expect(err!.message).not.toContain('cad.concat')
    expect(err!.message).toContain('[...a, ...b]')
  })

  it('M14: spread of two const kind:"line" segment arrays works through check and run', async () => {
    const code = `
const bottomSegs = [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
]
const upperSegs = [
  { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
  { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
]
const segs = [...bottomSegs, ...upperSegs]
const sk = cad.profile({ contours: [{ segments: segs }] })
const s = cad.extrude(sk, { length: 5 })
`
    const c = checkCode(code)
    expect(c.ok).toBe(true)
    const r = await executeScript(code, { measure: true })
    expect(r.failedAt).toBeUndefined()
    expect(r.measurements?.find((m) => m.name === 's')?.values.volume).toBeCloseTo(500, 5)
  })

  it('string literal "line"/"arc" kinds are never rewritten to __ctx.* with same-named consts', async () => {
    const code = `
const line = 'line'
const arc = 'arc'
const segs = [
  { kind: line, x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: line, x1: 10, y1: 0, x2: 10, y2: 10 },
  { kind: line, x1: 10, y1: 10, x2: 0, y2: 10 },
  { kind: line, x1: 0, y1: 10, x2: 0, y2: 0 },
]
const sk = cad.profile({ contours: [{ segments: segs }] })
const s = cad.extrude(sk, { length: 5 })
`
    const r = await executeScript(code, { measure: true })
    expect(r.failedAt).toBeUndefined()
    expect(r.measurements?.find((m) => m.name === 's')?.values.volume).toBeCloseTo(500, 5)
  })
})