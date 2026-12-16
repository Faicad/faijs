/**
 * dim-check — 静态量纲校验端到端测试（error 模式）。
 *
 * 验证 `cad.createSketch` 注册 `sketchDimSpec()` 后（默认 error 模式；2026-12-04 起裸数字只警告）：
 * 1. 裸数字**长度**字段 → 通过 + 一条「按 mm 读」警告
 * 2. 带单位字面量 → 无错误、无警告
 * 3. **角度**字段裸数字 → 通过 + 一条「按度读」警告；折叠为 0 的除外
 * 4. 计数/布尔/方向字段 → 无警告（本来就无量纲）
 */
import { describe, it, expect } from 'vitest'
import { extractMetadata, type OpDimMap } from '@faicad/faijs/lang/metadata-extractor'
import { sketchDimSpec } from '../../src/sketch/dim-spec.js'

/** opDims：sketch（error 模式 + spec）+ box（error 模式 + paramDims）。 */
const opDims: OpDimMap = {
  'cad.createSketch': { spec: sketchDimSpec() },
  'cad.box': {
    paramDims: { width: 'length', depth: 'length', height: 'length' },
    slotMap: { keys: ['width', 'depth', 'height'] },
  },
}

/** 提取元数据，返回 { ok, dimWarnings, errorCode }。 */
function check(code: string): { ok: boolean; dimWarnings: string[]; errorCode?: string } {
  try {
    const meta = extractMetadata(code, { opDims })
    return {
      ok: true,
      dimWarnings: (meta.dimWarnings ?? []).map((w) => w.message),
    }
  } catch (err) {
    const code = (err as { code?: string }).code
    return { ok: false, dimWarnings: [], errorCode: code }
  }
}

function sketchCode(body: string): string {
  return `export default async (cad) => {\n  ${body}\n  return { shape: s }\n}`
}

describe('sketch dim-check — error mode (bare numbers)', () => {
  it('rect w/d bare → ok，但有 2 条「按 mm 读」警告', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "rect", w: 100, d: 50 }] })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(1)
    expect(result.dimWarnings[0]).toContain('2 occurrences')
    expect(result.dimWarnings[0]).toContain('read in mm')
  })

  it('rect w/d with units → ok, no errors', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "rect", w: 100 * MM, d: 50 * MM }] })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(0)
  })

  it('circle r bare → ok，但有 1 条「按 mm 读」警告', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "circle", r: 50 }] })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(1)
  })

  it('circle r with unit → ok, no errors', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "circle", r: 50 * MM }] })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(0)
  })

  it('arc cx/cy/r bare + a0/a1 = 0 → ok (length reads as mm; 0 走例外)', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "arc", cx: 0, cy: 0, r: 50, a0: 0, a1: 0 }] })',
    ))
    expect(result.ok).toBe(true)
    // cx/cy 是 0（放行、无警告），a0/a1 是 0（放行）；只有半径 50 缺单位 = 1 条警告
    expect(result.dimWarnings).toHaveLength(1)
    expect(result.dimWarnings[0]).toContain('read in mm')
  })

  // 2026-10-25：旧标题「a0/a1 bare → no error (angle)」站不住——它只断言了首个错误
  // （来自 cx），角度分句从未被验证。这里把角度侧单独钉住：长度字段全带单位，
  // 于是唯一的错误只可能来自 a1。
  it('arc a1 bare (non-zero) → 通过 + 角度缺单位警告', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "arc", cx: 0 * MM, cy: 0 * MM, r: 50 * MM, a0: 0, a1: 1.5 }] })',
    ))
    // 2026-12-04：角度缺单位只警告（a0 = 0 走 0 例外，唯一警告来自 a1）
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(1)
    expect(result.dimWarnings[0]).toContain('(angle slot)')
  })

  it('arc with units → ok', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "arc", cx: 0 * MM, cy: 0 * MM, r: 50 * MM, a0: 0 * DEGREE, a1: 90 * DEGREE }] })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(0)
  })

  it('polygon n bare → 无警告 (count)；r bare → 半径 1 条警告', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "polygon", n: 6, r: 50 }] })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(1)
    expect(result.dimWarnings[0]).toContain('read in mm')
  })

  it('polygon n bare + r with unit → ok', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "polygon", n: 6, r: 50 * MM }] })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(0)
  })

  it('line from/to bare → ok，4 条「按 mm 读」警告', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "line", from: [10, 20], to: [30, 40] }] })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(1)
    expect(result.dimWarnings[0]).toContain('4 occurrences')
  })

  it('line from/to with units → ok', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "line", from: [10 * MM, 20 * MM], to: [30 * MM, 40 * MM] }] })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(0)
  })

  it('close ref bare → no error (string)', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "close", ref: "g1" }] })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(0)
  })
})

describe('sketch dim-check — constraints', () => {
  it('length constraint value bare → ok，1 条「按 mm 读」警告', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "circle", r: 50 * MM }], constraints: [{ kind: "length", of: { tag: "g1" }, value: 100 }] })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(1)
  })

  it('angle constraint value bare → 通过 + 角度缺单位警告', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "circle", r: 50 * MM }], constraints: [{ kind: "angle", a: { tag: "g1" }, b: { tag: "g2" }, value: 1.5 }] })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(1)
    expect(result.dimWarnings[0]).toContain('(angle slot)')
  })

  it('angle constraint value with unit → ok, no errors', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "circle", r: 50 * MM }], constraints: [{ kind: "angle", a: { tag: "g1" }, b: { tag: "g2" }, value: 90 * DEGREE }] })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(0)
  })

  it('length constraint value with unit → ok, no errors', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "circle", r: 50 * MM }], constraints: [{ kind: "length", of: { tag: "g1" }, value: 100 * MM }] })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(0)
  })
})

describe('sketch dim-check — plane', () => {
  it('plane string → ok, no errors', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "circle", r: 50 * MM }], plane: "XZ" })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(0)
  })

  it('plane origin bare → ok，3 条警告；normal bare → 无警告 (direction)', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "circle", r: 50 * MM }], plane: { origin: [10, 20, 30], normal: [0, 1, 0] } })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(1)
    expect(result.dimWarnings[0]).toContain('3 occurrences')
  })

  it('plane origin with units, normal bare → ok', () => {
    const result = check(sketchCode(
      'const s = cad.createSketch({ shapes: [{ kind: "circle", r: 50 * MM }], plane: { origin: [10 * MM, 20 * MM, 30 * MM], normal: [0, 1, 0] } })',
    ))
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(0)
  })
})

describe('sketch dim-check — box bare numbers', () => {
  it('cad.box bare numbers → ok，3 条「按 mm 读」警告', () => {
    const result = check(`export default async (cad) => {
  const b = cad.box(20, 20, 20, { pnt: [0, 0, 0] })
  return { shape: b }
}`)
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(1)
    expect(result.dimWarnings[0]).toContain('3 occurrences')
  })

  it('cad.box with units → ok, no warnings', () => {
    const result = check(`export default async (cad) => {
  const b = cad.box(20 * MM, 20 * MM, 20 * MM, { pnt: [0, 0, 0] })
  return { shape: b }
}`)
    expect(result.ok).toBe(true)
    expect(result.dimWarnings).toHaveLength(0)
  })
})
