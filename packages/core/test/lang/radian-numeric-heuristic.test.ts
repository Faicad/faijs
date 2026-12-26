/**
 * 2026-12-18: angle slots are radian-native. The former numeric heuristic
 * (isRadianByValue / E_RADIAN_INFERRED / radianWraps) is removed.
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
  return { ...meta, dimWarnings: meta.dimWarnings ?? [] }
}

function codes(warnings: ParseError[]): string[] {
  return warnings.map((w) => w.code)
}

describe('bare numbers in angle slots are radians, no numeric heuristic', () => {
  // `Math.PI / 2` is a bare expression too: read as radians and reported by the same warning.
  for (const arg of ['1.571', '1.5708', '0.785398', '-1.5708', '1.5', '2', '6.5', 'Math.PI / 2']) {
    it(`${arg} → bare-number style warning only; no radianWrap`, () => {
      const meta = metaOf(wedge(arg))
      expect(codes(meta.dimWarnings)).toEqual(['E_DIM_BARE_NUMBER'])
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
    })
  }
})