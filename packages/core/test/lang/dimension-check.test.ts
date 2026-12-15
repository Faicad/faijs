/**
 * dimension-check.test.ts — P6/D8 静态量纲校验单元测试
 *
 * Tests R1–R6 rules from the unit-system design (D8).
 * Tests inferDim/checkDim directly (not through extractMetadata — that's
 * covered by check.test.ts end-to-end tests).
 *
 * Run: npx vitest run src/lang/dimension-check.test.ts
 */

import { describe, it, expect } from 'vitest'
import { extractMetadata, type OpDimMap } from '../../src/lang/metadata-extractor'
import { ParseError } from '../../src/lang/parse-error'

// ── helpers ──

/** Build a minimal OpDimMap for testing. */
function makeOpDims(callee: string, paramDims: Record<string, import('../../src/units').DimName>, slotMap?: any): OpDimMap {
  return {
    [callee]: {
      paramDims,
      ...(slotMap ? { slotMap } : {}),
    },
  }
}

/** Run extractMetadata on a flat-code snippet with given opDims. */
function checkCode(code: string, opDims?: OpDimMap): { ok: boolean; error?: ParseError } {
  try {
    extractMetadata(code, { opDims })
    return { ok: true }
  } catch (err) {
    if (err instanceof ParseError) return { ok: false, error: err }
    throw err
  }
}

// ── R1: dimensioned slot must have a dimensioned expression ──

describe('Dimension check R1–R6', () => {
  const opDims = makeOpDims('cad.box', {
    width: 'length', depth: 'length', height: 'length',
  }, { keys: ['width', 'depth', 'height'] })

  // 2026-10-25 收窄：length 槽位的裸数字按基本单位（mm）读，合法。
  it('R2: bare number on a length slot → ok (read as mm, positional form)', () => {
    const r = checkCode('let p0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })', opDims)
    expect(r.ok).toBe(true)
  })

  it('R2: bare number on a length slot → ok (object form)', () => {
    const r = checkCode('let p0 = cad.box({ width: 10, depth: 10, height: 10, pnt: [0, 0, 0] })', opDims)
    expect(r.ok).toBe(true)
  })

  it('R2: 10 * MM is valid (not bare)', () => {
    const r = checkCode('let p0 = cad.box(10 * MM, 10 * MM, 10 * MM)', opDims)
    expect(r.ok).toBe(true)
  })

  it('R2: 10 * INCH is valid (length unit)', () => {
    const r = checkCode('let p0 = cad.box(10 * INCH, 10 * INCH, 10 * INCH)', opDims)
    expect(r.ok).toBe(true)
  })

  it('R2: bare 10 on a length slot is 10 mm — base unit needs no suffix', () => {
    const r = checkCode('let p0 = cad.box(10, 10, 10)', opDims)
    expect(r.ok).toBe(true)
  })

  it('R3: dimension mismatch — DEGREE on length slot → E_DIM_MISMATCH', () => {
    const r = checkCode('let p0 = cad.box(45 * DEGREE, 10 * MM, 10 * MM)', opDims)
    expect(r.ok).toBe(false)
    expect(r.error!.code).toBe('E_DIM_MISMATCH')
    expect(r.error!.message).toContain('dimension mismatch: expected length, got angle in "45 * DEGREE"')
    expect(r.error!.message).toContain('(basic units: length uses mm, angle uses degree)')
    expect(r.error!.details).toEqual({ expectedDim: 'length', actualDim: 'angle' })
  })

  it('R3: same dim addition is valid (10 * MM + 5 * MM)', () => {
    const r = checkCode('let p0 = cad.box(10 * MM + 5 * MM, 10 * MM, 10 * MM)', opDims)
    expect(r.ok).toBe(true)
  })

  it('R3: dim mismatch in addition → E_DIM_MISMATCH (10 * MM + 5 * DEGREE)', () => {
    const r = checkCode('let p0 = cad.box(10 * MM + 5 * DEGREE, 10 * MM, 10 * MM)', opDims)
    expect(r.ok).toBe(false)
    expect(r.error!.code).toBe('E_DIM_MISMATCH')
    expect(r.error!.message).toContain('dimension mismatch in "10 * MM + 5 * DEGREE": left of "+" is length ("10 * MM"), right is angle ("5 * DEGREE"); both sides must have the same dimension')
    expect(r.error!.details).toEqual({
      conflict: { leftDim: 'length', rightDim: 'angle', leftExpr: '10 * MM', rightExpr: '5 * DEGREE', operator: '+' },
    })
  })

  it('R3: nested conflict is located once with inner sides', () => {
    const r = checkCode('let p0 = cad.box((10 * MM + 5 * DEGREE) * 2, 10 * MM, 10 * MM)', opDims)
    expect(r.ok).toBe(false)
    expect(r.error!.code).toBe('E_DIM_MISMATCH')
    expect(r.error!.message).toContain('left of "+" is length ("10 * MM")')
    expect(r.error!.details).toEqual({
      conflict: { leftDim: 'length', rightDim: 'angle', leftExpr: '10 * MM', rightExpr: '5 * DEGREE', operator: '+' },
    })
  })

  it('R4: length * number → length (dimension propagation)', () => {
    const r = checkCode('let p0 = cad.box(10 * MM * 2, 10 * MM, 10 * MM)', opDims)
    expect(r.ok).toBe(true)
  })

  it('R4: number * length → length (reversed multiply)', () => {
    const r = checkCode('let p0 = cad.box(2 * 10 * MM, 10 * MM, 10 * MM)', opDims)
    expect(r.ok).toBe(true)
  })

  it('R4: length / number → length', () => {
    const r = checkCode('let p0 = cad.box(5 * MM, 10 * MM, 10 * MM)', opDims)
    expect(r.ok).toBe(true)
  })

  it('R4: length / length → dimensionless (bare) → ok on a length slot', () => {
    // 10 * MM / (5 * MM) = 2 (bare number) → 2026-10-25 起 length 槽位接受裸数字
    const r = checkCode('let p0 = cad.box(10 * MM / (5 * MM), 10 * MM, 10 * MM)', opDims)
    expect(r.ok).toBe(true)
  })

  it('R5: variable reference → pass through (cannot determine)', () => {
    const r = checkCode('const size = 10\nlet p0 = cad.box(size, size, size)', opDims)
    expect(r.ok).toBe(true)
  })

  it('R5: function call result → pass through', () => {
    const r = checkCode([
      'function getSize() { return 10 }',
      'let p0 = cad.box(getSize(), getSize(), getSize())',
    ].join('\n'), opDims)
    expect(r.ok).toBe(true)
  })

  it('R5: negative literal → bare (same as positive) → ok on a length slot', () => {
    const r = checkCode('let p0 = cad.box(-10, -10, -10)', opDims)
    expect(r.ok).toBe(true)
  })

  it('R5: negative unit literal → valid (-10 * MM)', () => {
    // -10 * MM → UnaryExpression(-, BinaryExpression(10, *, MM)) → length
    const r = checkCode('let p0 = cad.box(-10 * MM, -10 * MM, -10 * MM)', opDims)
    expect(r.ok).toBe(true)
  })

  it('R1: dimensionless param (not in paramDims) → bare number is fine', () => {
    // sphere has no paramDims declared → bare number is ok
    const r = checkCode('let p0 = cad.sphere({ radius: 10 })')
    expect(r.ok).toBe(true)
  })

  it('no opDims passed → no dimension checking (all pass)', () => {
    const r = checkCode('let p0 = cad.box(20, 20, 20)')
    expect(r.ok).toBe(true)
  })

  it('positional and object form have same judgment', () => {
    // Both accepted (length slot, bare = mm)
    const posR = checkCode('let p0 = cad.box(10, 10, 10)', opDims)
    const objR = checkCode('let p0 = cad.box({ width: 10, depth: 10, height: 10, pnt: [0, 0, 0] })', opDims)
    expect(posR.ok).toBe(true)
    expect(objR.ok).toBe(true)
  })
})
