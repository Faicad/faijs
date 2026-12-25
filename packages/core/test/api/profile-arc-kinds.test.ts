/**
 * @vitest-environment node
 *
 * 2.3 — eight named arc segment kinds, legacy `arc` compatibility, structural
 * diagnostics and degenerate-arc rejection.
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'

const CLOSE = `{ kind: 'line', x1: 1, y1: 0, x2: -1, y2: 0 }`
const QUARTER_CLOSE = `{ kind: 'line', x1: 0, y1: 1, x2: 0, y2: 0 },
  { kind: 'line', x1: 0, y1: 0, x2: 1, y2: 0 }`

async function runProfile(segments: string, name = 'f') {
  try {
    return await executeScript(
      `let ${name} = cad.profile({ contours: [{ segments: ${segments} }] })`,
      { measure: true },
    )
  } catch (e) {
    // Static check may reject literal segments before execution; surface it
    // through the same `failedAt` shape the assertions below use.
    return { failedAt: e } as unknown as Awaited<ReturnType<typeof executeScript>>
  }
}

async function areaOf(segments: string): Promise<number> {
  const r = await runProfile(segments)
  expect(r.failedAt).toBeUndefined()
  const area = r.measurements?.find((m) => m.name === 'f')?.values.area
  expect(area).toBeDefined()
  return area!
}

const SEG: Record<string, string> = {
  centerAngleArc: `[
    { kind: 'centerAngleArc', cx: 0, cy: 0, radius: 1, startAngle: 180 * DEGREE, endAngle: 0 * DEGREE, ccw: false },
    ${CLOSE},
  ]`,
  centerSweepArc: `[
    { kind: 'centerSweepArc', cx: 0, cy: 0, radius: 1, startAngle: 180 * DEGREE, sweepAngle: -180 * DEGREE },
    ${CLOSE},
  ]`,
  centerStartEndArc: `[
    { kind: 'centerStartEndArc', cx: 0, cy: 0, x1: -1, y1: 0, x2: 1, y2: 0, direction: 'ccw' },
    ${CLOSE},
  ]`,
  threePointArc: `[
    { kind: 'threePointArc', x1: -1, y1: 0, xm: 0, ym: 1, x2: 1, y2: 0 },
    ${CLOSE},
  ]`,
  radiusArc: `[
    { kind: 'radiusArc', x1: -1, y1: 0, x2: 1, y2: 0, radius: 1, side: 'left', span: 'short' },
    ${CLOSE},
  ]`,
  sagittaArc: `[
    { kind: 'sagittaArc', x1: -1, y1: 0, x2: 1, y2: 0, sagitta: 1 },
    ${CLOSE},
  ]`,
  tangentArc: `[
    { kind: 'tangentArc', x1: -1, y1: 0, tx: 0, ty: -1, x2: 1, y2: 0 },
    ${CLOSE},
  ]`,
  tangentRadiusArc: `[
    { kind: 'tangentRadiusArc', x1: -1, y1: 0, tx: 0, ty: -1, radius: 1, sweepAngle: 180 * DEGREE },
    ${CLOSE},
  ]`,
}

describe('2.3 named arc kinds', () => {
  it.each(Object.keys(SEG))('%s builds the expected closed region', async (kind) => {
    const area = await areaOf(SEG[kind]!)
    expect(area).toBeCloseTo(Math.PI / 2, 5)
  }, 90_000)

  it('threePointArc and centerAngleArc produce the same 90-degree fillet', async () => {
    const three = `[
      { kind: 'threePointArc', x1: 1, y1: 0, xm: Math.SQRT1_2, ym: Math.SQRT1_2, x2: 0, y2: 1 },
      ${QUARTER_CLOSE},
    ]`
    const centered = `[
      { kind: 'centerAngleArc', cx: 0, cy: 0, radius: 1, startAngle: 0 * DEGREE, endAngle: 90 * DEGREE, ccw: true },
      ${QUARTER_CLOSE},
    ]`
    const a = await areaOf(three)
    const b = await areaOf(centered)
    expect(a).toBeCloseTo(Math.PI / 4, 6)
    expect(a).toBeCloseTo(b, 9)
  }, 90_000)

  it('legacy arc is accepted as centerAngleArc and warns once per file', async () => {
    const legacy = `[
      { kind: 'arc', cx: 0, cy: 0, radius: 1, startAngle: 180 * DEGREE, endAngle: 0 * DEGREE, ccw: false, x1: -1, y1: 0, x2: 1, y2: 0 },
      ${CLOSE},
    ]`
    const r = await executeScript(
      `let f = cad.profile({ contours: [{ segments: ${legacy} }] })
       let g = cad.profile({ contours: [{ segments: ${legacy} }] })`,
      { measure: true },
    )
    expect(r.failedAt).toBeUndefined()
    const warnings = (r.diagnosticEntries ?? []).filter((e) => e.code === 'W_PROFILE_SEG_DEPRECATED_ARC')
    expect(warnings).toHaveLength(1)
    expect(await areaOf(legacy)).toBeCloseTo(Math.PI / 2, 5)
  }, 90_000)

  it('legacy arc inconsistent endpoints report E_PROFILE_ARC_INCONSISTENT', async () => {
    const r = await runProfile(`[
      { kind: 'arc', cx: 0, cy: 0, radius: 1, startAngle: 180 * DEGREE, endAngle: 0 * DEGREE, ccw: false, x1: -1, y1: 0, x2: 9, y2: 0 },
      ${CLOSE},
    ]`)
    expect(r.failedAt?.code).toBe('E_PROFILE_ARC_INCONSISTENT')
  }, 60_000)

  it('rejects unsupported field, missing field and unknown kind with dedicated codes', async () => {
    const extra = await runProfile(`[
      { kind: 'centerAngleArc', cx: 0, cy: 0, radius: 1, startAngle: 180 * DEGREE, endAngle: 0 * DEGREE, ccw: false, bogus: 1 },
      ${CLOSE},
    ]`)
    expect(extra.failedAt?.code).toBe('E_PROFILE_SEG_FIELD')
    expect(extra.failedAt?.message).toContain('bogus')

    const missing = await runProfile(`[
      { kind: 'centerAngleArc', cx: 0, cy: 0, startAngle: 180 * DEGREE, endAngle: 0 * DEGREE, ccw: false },
      ${CLOSE},
    ]`)
    expect(missing.failedAt?.code).toBe('E_PROFILE_SEG_FIELD')
    expect(missing.failedAt?.message).toContain('radius')

    const unknown = await runProfile(`[
      { kind: 'mysteryArc', cx: 0, cy: 0 },
      ${CLOSE},
    ]`)
    expect(unknown.failedAt?.code).toBe('E_PROFILE_SEG_UNKNOWN_KIND')
  }, 90_000)

  it.each([
    ['three collinear points', `{ kind: 'threePointArc', x1: -1, y1: 0, xm: 0, ym: 0, x2: 1, y2: 0 }`],
    ['zero radius', `{ kind: 'centerAngleArc', cx: 0, cy: 0, radius: 0, startAngle: 0 * DEGREE, endAngle: 90 * DEGREE, ccw: true }`],
    ['zero sweep', `{ kind: 'centerSweepArc', cx: 0, cy: 0, radius: 1, startAngle: 0 * DEGREE, sweepAngle: 0 * DEGREE }`],
    ['zero tangent', `{ kind: 'tangentArc', x1: -1, y1: 0, tx: 0, ty: 0, x2: 1, y2: 0 }`],
    ['chord longer than diameter', `{ kind: 'radiusArc', x1: -1, y1: 0, x2: 1, y2: 0, radius: 0.5, side: 'left' }`],
    ['zero sagitta', `{ kind: 'sagittaArc', x1: -1, y1: 0, x2: 1, y2: 0, sagitta: 0 }`],
    ['tangent end on tangent line', `{ kind: 'tangentArc', x1: -1, y1: 0, tx: 1, ty: 0, x2: 1, y2: 0 }`],
  ])('degenerate arc (%s) reports E_PROFILE_ARC_DEGENERATE', async (_label, seg) => {
    const r = await runProfile(`[${seg}, ${CLOSE}]`)
    expect(r.failedAt?.code).toBe('E_PROFILE_ARC_DEGENERATE')
  }, 90_000)

  it('centerStartEndArc short/long is ambiguous for a diameter and must use ccw/cw', async () => {
    const r = await runProfile(`[
      { kind: 'centerStartEndArc', cx: 0, cy: 0, x1: -1, y1: 0, x2: 1, y2: 0, direction: 'short' },
      ${CLOSE},
    ]`)
    expect(r.failedAt?.code).toBe('E_PROFILE_ARC_DEGENERATE')
    expect(r.failedAt?.message).toContain('ccw')
  }, 60_000)
})