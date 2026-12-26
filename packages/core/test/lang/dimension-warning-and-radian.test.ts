/**
 * 量纲口径（2026-12-26 修正版）：
 * 1. **量纲槽位缺单位**——length 等量纲裸数字不阻断，只给聚合 E_DIM_BARE_NUMBER 警告；
 * 2. **角度默认弧度**——弧度无量纲（1 rad = 1）。角度的裸数字（含 `Math.PI` 表达式）按弧度读时
 *    精确无歧义，**静默无警告、不包单位**；
 * 3. **只有裸 `Math.PI` 被当成非弧度默认角度（`cad.setUnits({ angle: 'degree' })`）时才警告**：
 *    此时裸值按声明的默认单位（度）读并包 `* DEGREE`，但 PI 几乎总是弧度、很可能是笔误。
 */
import { describe, it, expect } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { extractMetadata } from '../../src/lang/metadata-extractor'

const PORTS: HostPorts = { events: { emit: (): void => { /* noop */ } } }
const runtime = createRuntime(PORTS)

describe('裸数字：length 缺单位警告、不阻断；角度按弧度读静默', () => {
  it('length 槽位裸数字 → 聚合单条 warning，errors 为空，文案按 mm 读', () => {
    const r = runtime.check('let b = cad.box(20, 30, 40)')
    expect(r.errors).toEqual([])
    expect(r.warnings.length).toBe(1)
    expect(r.warnings[0]).toContain('3 occurrences')
    expect(r.warnings[0]).toContain('length defaults to mm')
    expect(r.warnings[0]).not.toContain('angle defaults to radian')
    expect(r.warningEntries?.[0]?.code).toBe('E_DIM_BARE_NUMBER')
  })

  it('angle 槽位裸数字（45）→ 按弧度读，errors 为空且无警告', () => {
    const r = runtime.check('let w = cad.wedge(30 * MM, 20 * MM, 45, 10 * MM)')
    expect(r.errors).toEqual([])
    expect(r.warnings).toEqual([])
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

describe('PI 常量：默认弧度下静默；只有被当成非弧度默认角度（degree）时才告警', () => {
  const CODE = [
    'let b = cad.box(20 * MM, 10 * MM, 5 * MM)',
    'let r = cad.rotate(b, Math.PI / 2, { axis: [0,0,1] })',
  ].join('\n')
  const DEGREE_CODE = ['cad.setUnits({ angle: "degree" })', ...CODE.split('\n')].join('\n')

  it('默认弧度：角度槽里的 Math.PI 算式 errors 为空、无警告、不登记 unitWrap', () => {
    const r = runtime.check(CODE)
    expect(r.errors).toEqual([])
    expect(r.warnings).toEqual([])
    const meta = extractMetadata(CODE, { defaultNs: 'cad', security: 'strict', opDims: runtime.getOpDims() })
    expect(meta.unitWraps ?? []).toEqual([])
    expect(meta.dimWarnings ?? []).toEqual([])
  })

  it('cad.setUnits({ angle: "degree" })：Math.PI 算式按默认角度（度）读并包 * DEGREE，同时告警 E_DIM_BARE_NUMBER', () => {
    const r = runtime.check(DEGREE_CODE)
    expect(r.errors).toEqual([])
    expect(r.warnings.length).toBe(1)
    expect(r.warnings[0]).toContain('angle defaults to degree')
    expect(r.warnings[0]).toContain('(angle slot) is read in degree')
    expect(r.warnings[0]).toContain('"Math.PI / 2"')
    expect(r.warnings[0]).toContain('RADIAN(Math.PI)')
    expect(r.warningEntries?.[0]?.code).toBe('E_DIM_BARE_NUMBER')
    const meta = extractMetadata(DEGREE_CODE, { defaultNs: 'cad', security: 'strict', opDims: runtime.getOpDims() })
    const wraps = meta.unitWraps ?? []
    expect(wraps.some((w) => w.unit === 'DEGREE' && DEGREE_CODE.slice(w.start, w.end) === 'Math.PI / 2')).toBe(true)
  })

  it('cad.setUnits({ angle: "degree" }) 下非 PI 裸数字（45）按度读无警告、包 * DEGREE', () => {
    const code = 'cad.setUnits({ angle: "degree" })\nlet w = cad.wedge(30 * MM, 20 * MM, 45, 10 * MM)'
    const r = runtime.check(code)
    expect(r.errors).toEqual([])
    expect(r.warnings).toEqual([])
    const meta = extractMetadata(code, { defaultNs: 'cad', security: 'strict', opDims: runtime.getOpDims() })
    const wraps = meta.unitWraps ?? []
    expect(wraps.some((w) => w.unit === 'DEGREE' && code.slice(w.start, w.end) === '45')).toBe(true)
  })

  it('长度槽里的 Math.PI 不受影响（不乘任何角度单位）', () => {
    const code = 'let b = cad.box(2 * Math.PI * MM, 10 * MM, 5 * MM)'
    const meta = extractMetadata(code, { defaultNs: 'cad', security: 'strict', opDims: runtime.getOpDims() })
    expect(meta.unitWraps ?? []).toEqual([])
    expect(meta.dimWarnings ?? []).toEqual([])
  })
})