/**
 * 长度单位调用语法（2026-12-30）：`MM(x)` / `INCH(x)` / … 与 setUnits 默认单位。
 */
import { describe, it, expect } from 'vitest'
import { extractMetadata, type OpDimMap } from '../../src/lang/metadata-extractor'
import { ParseError } from '../../src/lang/parse-error'
import { applyUnitWraps } from '../../src/lang/unit-wrap'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'

function check(
  code: string,
  opDims?: OpDimMap,
): { ok: boolean; code?: string; line?: number; message?: string; warnings: string[]; meta?: ReturnType<typeof extractMetadata> } {
  try {
    const meta = extractMetadata(code, { opDims })
    return { ok: true, warnings: (meta.dimWarnings ?? []).map((w) => w.message), meta }
  } catch (err) {
    if (!(err instanceof ParseError)) throw err
    return { ok: false, code: err.code, line: err.line, message: err.message, warnings: [] }
  }
}

const opDims: OpDimMap = {
  'cad.box': {
    paramDims: { width: 'length', depth: 'length', height: 'length' },
    slotMap: { keys: ['width', 'depth', 'height'] },
  },
  'cad.rot': {
    paramDims: { angles: 'angle', angle: 'angle' },
  },
}

describe('长度单位调用语法：静态量纲与兼容', () => {
  it('MM(10) / INCH(1) 是显式长度，不触发裸数字警告', () => {
    const r = check('let b = cad.box(MM(10), INCH(1), CM(2))', opDims)
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([])
  })

  it('裸数字与显式长度混写时只警告裸数字', () => {
    const r = check('let b = cad.box(MM(10), INCH(1), 20)', opDims)
    expect(r.ok).toBe(true)
    expect(r.warnings.length).toBe(1)
    expect(r.warnings[0]).toContain('1 occurrence')
    expect(r.warnings[0]).toContain('MM(20)')
  })

  it('MM(10) + MM(5) 合法；MM(10) / MM 是合法比值', () => {
    expect(check('const a = MM(10) + MM(5)').ok).toBe(true)
    expect(check('const a = MM(10) / MM(1)').ok).toBe(true)
  })

  it('单位构造器入参必须无量纲：MM(10 * MM) / MM(DEGREE(30)) → E_DIM_MISMATCH', () => {
    const a = check('const x = MM(10 * MM)')
    expect(a.ok).toBe(false)
    expect(a.code).toBe('E_DIM_MISMATCH')
    expect(a.message).toContain('MM(x) expects a dimensionless number')
    const b = check('const x = INCH(DEGREE(30))')
    expect(b.ok).toBe(false)
    expect(b.code).toBe('E_DIM_MISMATCH')
  })

  it('const 声明记住 MM(10) 的长度量纲，进角度槽被拦', () => {
    const r = check('const p0 = 0\nconst a = MM(10)\nlet q = cad.rot(p0, { angle: a })', opDims)
    expect(r.ok).toBe(false)
    expect(r.code).toBe('E_DIM_MISMATCH')
  })

  it('旧写法 10 * MM 继续合法且不产生警告', () => {
    const r = check('let b = cad.box(10 * MM, 2 * INCH, 3 * CM)', opDims)
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([])
  })

  it('箭头纯数据映射允许 MM(x)：x => MM(x)', () => {
    const r = check('const a = [1, 2].map(x => MM(x))')
    expect(r.ok).toBe(true)
  })
})

describe('cad.setUnits 与已声明长度的裸数字', () => {
  it('setUnits({ length: "mm" }) 下 length + bare 合法且静默', () => {
    const r = check('cad.setUnits({ length: "mm" })\nconst a = MM(10)\nconst b = a + 5')
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([])
  })

  it('setUnits({ length: "inch" }) 下 length + bare 按 inch 读并包 INCH(...)', () => {
    const code = 'cad.setUnits({ length: "inch" })\nconst a = MM(10)\nconst b = a + 5'
    const r = check(code)
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([])
    const wraps = r.meta?.unitWraps ?? []
    expect(wraps.some((w) => w.unit === 'INCH' && code.slice(w.start, w.end) === '5')).toBe(true)
    const rewritten = applyUnitWraps(code, wraps)
    expect(rewritten).toContain('a + INCH(5)')
  })

  it('未声明 length 时 length + bare 仍报 E_DIM_MISMATCH', () => {
    const r = check('const a = MM(10)\nconst b = a + 5')
    expect(r.ok).toBe(false)
    expect(r.code).toBe('E_DIM_MISMATCH')
  })

  it('setUnits({ length: "inch" }) 槽位裸数字改写为 INCH(...) 调用形式', () => {
    const code = 'cad.setUnits({ length: "inch" })\nlet b = cad.box(1, 2, 3)'
    const r = check(code, opDims)
    expect(r.ok).toBe(true)
    const rewritten = applyUnitWraps(code, r.meta?.unitWraps ?? [])
    expect(rewritten).toContain('cad.box(INCH(1), INCH(2), INCH(3))')
  })

  it('长度声明下含 Math.PI 的长度表达式静默（长度没有 PI 特例）', () => {
    const r = check('cad.setUnits({ length: "mm" })\nconst a = MM(10)\nconst b = a + Math.PI')
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([])
  })

  it('角度 degree 声明下裸 Math.PI 仍按既有特例告警', () => {
    const runtime = createRuntime({ events: { emit: () => {} } } as HostPorts)
    const r = runtime.check('cad.setUnits({ angle: "degree" })\nlet w = cad.wedge(30 * MM, 20 * MM, Math.PI, 10 * MM)')
    expect(r.errors).toEqual([])
    expect(r.warnings.length).toBe(1)
    expect(r.warnings[0]).toContain('Math.PI')
  })
})