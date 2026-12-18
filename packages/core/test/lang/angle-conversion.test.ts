/**
 * 显式角度换算函数 `toDegrees` / `toRadians`（2026-12-18 默认弧度版）。
 *
 * - 角度基准/脚本面角度槽已统一为**弧度**（与 JS Math / OCCT 一致）；
 * - `toRadians(deg)` 产物是弧度，可直接进角度槽；
 * - `toDegrees(rad)` 产物是**度**，只用于显示/输出，入角度槽会被静态层拒绝；
 * - `DEGREE(x)` / `RADIAN(x)` 是新的调用语法，旧 `x * DEGREE` 经 valueOf 兼容。
 */
import { describe, it, expect } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { extractMetadata } from '../../src/lang/metadata-extractor'
import type { ParseError } from '../../src/lang/parse-error'
import { toDegrees, toRadians } from '../../src/units'

const PORTS: HostPorts = { events: { emit: (): void => { /* noop */ } } }
const runtime = createRuntime(PORTS)

/** 角度槽：wedge 的第 3 参（`paramDims.angle = 'angle'`）。 */
function wedge(angleArg: string): string {
  return `let w = cad.wedge(30 * MM, 20 * MM, ${angleArg}, 10 * MM)`
}

function metaOf(code: string) {
  const meta = extractMetadata(code, { defaultNs: 'cad', security: 'strict', opDims: runtime.getOpDims() })
  return { ...meta, dimWarnings: meta.dimWarnings ?? [] }
}

/** 期望抛 ParseError：返回 { code, message, line }。 */
function errOf(code: string): { code: string; message: string; line: number } {
  try {
    extractMetadata(code, { defaultNs: 'cad', security: 'strict', opDims: runtime.getOpDims() })
  } catch (e) {
    const err = e as ParseError
    return { code: err.code ?? '', message: err.message, line: err.line }
  }
  throw new Error(`expected a ParseError, but "${code}" passed`)
}

// ── 1. 数值：方向与往返 ──────────────────────────────────────────────────────

describe('数值换算：toDegrees 入参弧度 / toRadians 入参度', () => {
  it('toDegrees：弧度 → 度', () => {
    expect(toDegrees(Math.PI)).toBeCloseTo(180, 12)
    expect(toDegrees(Math.PI / 2)).toBeCloseTo(90, 12)
    expect(toDegrees(Math.PI / 4)).toBeCloseTo(45, 12)
    expect(toDegrees(0)).toBe(0)
    expect(toDegrees(-Math.PI)).toBeCloseTo(-180, 12)
  })

  it('toRadians：度 → 弧度', () => {
    expect(toRadians(180)).toBeCloseTo(Math.PI, 12)
    expect(toRadians(90)).toBeCloseTo(Math.PI / 2, 12)
    expect(toRadians(45)).toBeCloseTo(Math.PI / 4, 12)
    expect(toRadians(0)).toBe(0)
    expect(toRadians(-180)).toBeCloseTo(-Math.PI, 12)
  })

  it('往返一致：toDegrees(toRadians(x)) ≈ x', () => {
    for (const x of [0, 1, 37.5, 90, 179.999, -45, 360]) {
      expect(toDegrees(toRadians(x))).toBeCloseTo(x, 10)
    }
  })
})

// ── 2. 静态类型：谁能进角度槽 ────────────────────────────────────────────────

describe('静态类型：angle slots take radians', () => {
  it('`angle: toDegrees(...)` → E_DIM_MISMATCH，提示去掉 toDegrees / 用 * DEGREE', () => {
    const err = errOf(wedge('toDegrees(Math.PI)'))
    expect(err.code).toBe('E_DIM_MISMATCH')
    expect(err.message).toContain('DEGREE number')
    expect(err.message).toContain('RADIANS')
    expect(err.message).toContain('drop `toDegrees(...)`')
    expect(err.line).toBe(1)
  })

  it('经变量中转的 toDegrees 结果同样被拒', () => {
    const code = 'const d = toDegrees(Math.PI)\nlet w = cad.wedge(30 * MM, 20 * MM, d, 10 * MM)'
    const err = errOf(code)
    expect(err.code).toBe('E_DIM_MISMATCH')
    expect(err.message).toContain('DEGREE number')
  })

  it('`angle: toRadians(90)` 放行且不报警告（弧度数值正是角度槽要的）', () => {
    const meta = metaOf(wedge('toRadians(90)'))
    expect(meta.dimWarnings).toEqual([])
  })

  it('嵌套/复合形态同样放行：`toRadians(90) * 2`、`DEGREE(30) + DEGREE(15)`', () => {
    expect(() => extractMetadata(wedge('toRadians(90) * 2'), { defaultNs: 'cad', security: 'strict', opDims: runtime.getOpDims() })).not.toThrow()
    expect(() => extractMetadata(wedge('DEGREE(30) + DEGREE(15)'), { defaultNs: 'cad', security: 'strict', opDims: runtime.getOpDims() })).not.toThrow()
  })

  it('`const r = toRadians(90)` 单独声明不报错（喂 Math.sin 的正规用法）', () => {
    expect(() => extractMetadata('const r = toRadians(90)')).not.toThrow()
  })

  it('长度槽收到 toDegrees(...) → E_DIM_MISMATCH', () => {
    const err = errOf('let b = cad.box(toDegrees(1), 1, 1)')
    expect(err.code).toBe('E_DIM_MISMATCH')
    expect(err.message).toContain('cannot fill a length slot')
  })

  it('长度槽收到 toRadians(...) / DEGREE(...) → E_DIM_MISMATCH', () => {
    const rad = errOf('let b = cad.box(toRadians(1), 1, 1)')
    expect(rad.code).toBe('E_DIM_MISMATCH')
    expect(rad.message).toContain('expected length, got angle')
    const deg = errOf('let b = cad.box(DEGREE(1), 1, 1)')
    expect(deg.code).toBe('E_DIM_MISMATCH')
  })
})

// ── 3. 脚本面可用性：两个后端都拿得到同一个函数 ──────────────────────────────

describe('脚本面全局注册', () => {
  it('runtime 构造后 globalThis 上有 toDegrees / toRadians / DEGREE / RADIAN', () => {
    const g = globalThis as Record<string, unknown>
    expect(typeof g.toDegrees).toBe('function')
    expect(typeof g.toRadians).toBe('function')
    expect(typeof g.DEGREE).toBe('function')
    expect(typeof g.RADIAN).toBe('function')
    expect((g.toDegrees as (n: number) => number)(Math.PI)).toBeCloseTo(180, 12)
    expect((g.toRadians as (n: number) => number)(90)).toBeCloseTo(Math.PI / 2, 12)
    expect((g.DEGREE as (n: number) => number)(59)).toBeCloseTo((59 * Math.PI) / 180, 15)
    expect((g.RADIAN as (n: number) => number)(2.5)).toBe(2.5)
  })

  it('安全门禁放行（S4）：脚本里直接调用不被判成自由标识符', () => {
    expect(() => extractMetadata(wedge('DEGREE(59)'))).not.toThrow()
    expect(() => extractMetadata(wedge('toRadians(90)'))).not.toThrow()
  })
})