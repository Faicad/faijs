/**
 * 量纲口径（2026-12-18 默认弧度版）：
 * 1. **裸数字全部警告**——任何量纲槽位缺单位都只警告，不阻断 `check()` / `execute()`；
 * 2. **角度槽默认弧度**——`Math.PI / 2` 等 PI 表达式直接是弧度，不再需要 `* RADIAN` 改写；
 *    `DEGREE(x)` / `x * DEGREE` 显式表示度。
 */
import { describe, it, expect } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { extractMetadata } from '../../src/lang/metadata-extractor'

const PORTS: HostPorts = { events: { emit: (): void => { /* noop */ } } }
const runtime = createRuntime(PORTS)

describe('裸数字：全部警告、不阻断', () => {
  it('length 槽位裸数字 → 聚合单条 warning，errors 为空，文案按 mm 读', () => {
    const r = runtime.check('let b = cad.box(20, 30, 40)')
    expect(r.errors).toEqual([])
    expect(r.warnings.length).toBe(1)
    expect(r.warnings[0]).toContain('3 occurrences')
    expect(r.warnings[0]).toContain('length defaults to mm')
    expect(r.warningEntries?.[0]?.code).toBe('E_DIM_BARE_NUMBER')
  })

  it('angle 槽位裸数字 → 同样只是警告，文案按 radian 读', () => {
    const r = runtime.check('let w = cad.wedge(30 * MM, 20 * MM, 45, 10 * MM)')
    expect(r.errors).toEqual([])
    expect(r.warnings.length).toBe(1)
    expect(r.warnings.join('\n')).toContain('angle defaults to radian')
  })

  it('带单位的写法不产生任何警告（DEGREE / RADIAN）', () => {
    for (const expr of ['DEGREE(45)', '45 * DEGREE', 'RADIAN(0.5)']) {
      const r = runtime.check(`let w = cad.wedge(30 * MM, 20 * MM, ${expr}, 10 * MM)`)
      expect(r.errors, expr).toEqual([])
      expect(r.warnings, expr).toEqual([])
    }
  })

  it('0 例外仍然生效（0 不要求单位）', () => {
    const r = runtime.check('let b = cad.box(20 * MM, 20 * MM, 20 * MM, { pnt: [-10 * MM, -10 * MM, 0] })')
    expect(r.errors).toEqual([])
    expect(r.warnings).toEqual([])
  })
})

describe('PI 常量：按弧度解释（默认基准即弧度），裸数字 PI 当角度同样告警', () => {
  const CODE = [
    'let b = cad.box(20 * MM, 10 * MM, 5 * MM)',
    'let r = cad.rotate(b, Math.PI / 2, { axis: [0,0,1] })',
  ].join('\n')

  it('角度槽里的 Math.PI 算式：errors 为空，聚合 E_DIM_BARE_NUMBER 警告，不登记 unitWrap', () => {
    const r = runtime.check(CODE)
    expect(r.errors).toEqual([])
    expect(r.warnings.length).toBe(1)
    expect(r.warnings[0]).toContain('(angle slot) is read in radian')
    expect(r.warnings[0]).toContain('"Math.PI / 2"')
    expect(r.warningEntries?.[0]?.code).toBe('E_DIM_BARE_NUMBER')
    const meta = extractMetadata(CODE, { defaultNs: 'cad', security: 'strict', opDims: runtime.getOpDims() })
    expect(meta.unitWraps ?? []).toEqual([])
  })

  it('长度槽里的 Math.PI 不受影响（不乘任何角度单位）', () => {
    const code = 'let b = cad.box(2 * Math.PI * MM, 10 * MM, 5 * MM)'
    const meta = extractMetadata(code, { defaultNs: 'cad', security: 'strict', opDims: runtime.getOpDims() })
    expect(meta.unitWraps ?? []).toEqual([])
  })
})