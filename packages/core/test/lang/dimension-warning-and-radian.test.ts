/**
 * 量纲口径（2026-12-04 用户裁定）：
 * 1. **裸数字全部警告**——任何量纲槽位缺单位都只警告，不阻断 `check()` / `execute()`；
 * 2. **带 PI 的常量识别为弧度**——角度槽里 `Math.PI` 系算式按弧度解释，发射前包 `* RADIAN`。
 *
 * 只测纯静态面（`runtime.check` + `extractMetadata`）与文本改写（`applyRadianWraps`），
 * 不需要内核初始化；端到端的几何正确性由 F3 的实跑（rotate_euler π vs 90° 包围盒一致）覆盖。
 */
import { describe, it, expect } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { extractMetadata } from '../../src/lang/metadata-extractor'
import { applyRadianWraps } from '../../src/lang/radian-wrap'

const PORTS: HostPorts = { events: { emit: (): void => { /* noop */ } } }
const runtime = createRuntime(PORTS, 'mesh')

describe('裸数字：全部警告、不阻断', () => {
  it('length 槽位裸数字 → warnings，errors 为空，文案按 mm 读', () => {
    const r = runtime.check('let b = cad.box(20, 30, 40, { align: "min" })')
    expect(r.errors).toEqual([])
    expect(r.warnings.length).toBe(3)
    expect(r.warnings[0]).toContain('read in mm')
    expect(r.warnings[0]).toContain('(length slot)')
  })

  it('angle 槽位裸数字 → 同样只是警告（不再是 E_DIM_BARE_NUMBER 错误）', () => {
    const r = runtime.check('let w = cad.wedge(30 * MM, 20 * MM, 45, 10 * MM)')
    expect(r.errors).toEqual([])
    expect(r.warnings.join('\n')).toContain('read in degree')
  })

  it('带单位的写法不产生任何警告', () => {
    const r = runtime.check('let w = cad.wedge(30 * MM, 20 * MM, 45 * DEGREE, 10 * MM)')
    expect(r.errors).toEqual([])
    expect(r.warnings).toEqual([])
  })

  it('0 例外仍然生效（0 不要求单位）', () => {
    const r = runtime.check('let b = cad.box(20 * MM, 20 * MM, 20 * MM, { at: [0, 0, 0] })')
    expect(r.errors).toEqual([])
    expect(r.warnings).toEqual([])
  })
})

describe('PI 常量：按弧度解释', () => {
  const CODE = [
    'let b = cad.box(20 * MM, 10 * MM, 5 * MM, { align: "min" })',
    'let r = cad.rotate_euler(b, { angles: [0, 0, Math.PI / 2] })',
  ].join('\n')

  it('角度槽里的 Math.PI 算式不报警告（视为已带单位）', () => {
    const r = runtime.check(CODE)
    expect(r.errors).toEqual([])
    expect(r.warnings).toEqual([])
  })

  it('登记的是元素区间（不是整个数组），改写成 `(...) * RADIAN`', () => {
    const runtime2 = createRuntime(PORTS, 'mesh')
    const meta = extractMetadata(CODE, {
      defaultNs: 'cad',
      security: 'strict',
      opDims: runtime2.getOpDims(),
    })
    const wraps = meta.radianWraps ?? []
    expect(wraps.length).toBeGreaterThan(0)
    for (const w of wraps) expect(CODE.slice(w.start, w.end)).toBe('Math.PI / 2')
    const rewritten = applyRadianWraps(CODE, wraps)
    expect(rewritten).toContain('[0, 0, (Math.PI / 2) * RADIAN]')
    // 行号不变（不插换行）
    expect(rewritten.split('\n').length).toBe(CODE.split('\n').length)
  })

  it('已带 RADIAN 的写法不再包一层', () => {
    const code = 'let b = cad.box(20 * MM, 10 * MM, 5 * MM, { align: "min" })\nlet r = cad.rotate_euler(b, { angles: [0, 0, Math.PI / 2 * RADIAN] })'
    const runtime3 = createRuntime(PORTS, 'mesh')
    const meta = extractMetadata(code, { defaultNs: 'cad', security: 'strict', opDims: runtime3.getOpDims() })
    expect(meta.radianWraps ?? []).toEqual([])
  })

  it('长度槽里的 Math.PI 不受影响（不得乘 RADIAN）', () => {
    const code = 'let b = cad.box(2 * Math.PI * MM, 10 * MM, 5 * MM, { align: "min" })'
    const runtime4 = createRuntime(PORTS, 'mesh')
    const meta = extractMetadata(code, { defaultNs: 'cad', security: 'strict', opDims: runtime4.getOpDims() })
    expect(meta.radianWraps ?? []).toEqual([])
    expect(applyRadianWraps(code, meta.radianWraps)).toBe(code)
  })

  it('重复区间去重（同一实参被两条判据各记一次也只包一层）', () => {
    const out = applyRadianWraps('x: Math.PI', [{ start: 3, end: 11 }, { start: 3, end: 11 }])
    expect(out).toBe('x: (Math.PI) * RADIAN')
  })
})
