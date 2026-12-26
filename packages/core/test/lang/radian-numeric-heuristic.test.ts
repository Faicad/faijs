/**
 * 2026-12-18: angle slots are radian-native. The former numeric heuristic
 * (isRadianByValue / E_RADIAN_INFERRED / radianWraps) is removed.
 * 2026-12-26: bare numbers (including Math.PI expressions) read as radians
 * are silent; only a bare Math.PI read in a declared non-radian default angle
 * unit (cad.setUnits({ angle: 'degree' })) is reported.
 */
import { describe, it, expect } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { extractMetadata } from '../../src/lang/metadata-extractor'
import type { ParseError } from '../../src/lang/parse-error'

const PORTS: HostPorts = { events: { emit: (): void => { /* noop */ } } }
const runtime = createRuntime(PORTS)

function wedge(angleArg: string): string {
  return `let w = cad.wedge(30 * MM, 20 * MM, ${angleArg}, 10 * MM)`
}

function metaOf(code: string) {
  const meta = extractMetadata(code, { defaultNs: 'cad', security: 'strict', opDims: runtime.getOpDims() })
  return { ...meta, dimWarnings: meta.dimWarnings ?? [], unitWraps: meta.unitWraps ?? [] }
}

function codes(warnings: ParseError[]): string[] {
  return warnings.map((w) => w.code)
}

describe('bare numbers in angle slots are radians, no numeric heuristic', () => {
  // 2026-12-26: 默认弧度下裸数字（含 Math.PI 表达式）按弧度读是精确的，静默无警告。
  for (const arg of ['1.571', '1.5708', '0.785398', '-1.5708', '1.5', '2', '6.5', 'Math.PI / 2']) {
    it(`${arg} → radian read, silent (no warning, no wrap)`, () => {
      const meta = metaOf(wedge(arg))
      expect(codes(meta.dimWarnings)).toEqual([])
      expect(meta.unitWraps).toEqual([])
    })
  }

  it('0 needs no unit and triggers no warning', () => {
    expect(metaOf(wedge('0')).dimWarnings).toEqual([])
  })
})

describe('explicit forms are accepted without warnings or wraps', () => {
  for (const expr of ['1.5708 * DEGREE', 'DEGREE(90)', '1.5708 * RADIAN', 'RADIAN(1.5708)']) {
    it(expr, () => {
      const meta = metaOf(wedge(expr))
      expect(meta.dimWarnings).toEqual([])
      expect(meta.unitWraps).toEqual([])
    })
  }
})

describe('degree default: only bare Math.PI warns when read as the default degree angle', () => {
  const PRE = 'cad.setUnits({ angle: "degree" })\n'

  it('Math.PI / 2 → wrapped * DEGREE and reported (E_DIM_BARE_NUMBER)', () => {
    const src = PRE + wedge('Math.PI / 2')
    const meta = metaOf(src)
    expect(codes(meta.dimWarnings)).toEqual(['E_DIM_BARE_NUMBER'])
    expect(meta.dimWarnings[0].message).toContain('(angle slot) is read in degree')
    expect(meta.dimWarnings[0].message).toContain('"Math.PI / 2"')
    expect(meta.unitWraps.some((w) => w.unit === 'DEGREE' && src.slice(w.start, w.end) === 'Math.PI / 2')).toBe(true)
  })

  it('plain bare numbers are read as degrees silently (wrapped * DEGREE, no warning)', () => {
    const src = PRE + wedge('1.571')
    const meta = metaOf(src)
    expect(meta.dimWarnings).toEqual([])
    expect(meta.unitWraps.some((w) => w.unit === 'DEGREE' && src.slice(w.start, w.end) === '1.571')).toBe(true)
  })

  it('explicit RADIAN(Math.PI / 2) under degree default is silent and not wrapped', () => {
    const src = PRE + wedge('RADIAN(Math.PI / 2)')
    const meta = metaOf(src)
    expect(meta.dimWarnings).toEqual([])
    expect(meta.unitWraps).toEqual([])
  })
})