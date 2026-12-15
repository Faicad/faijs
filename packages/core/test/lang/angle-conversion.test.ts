/**
 * 显式角度换算函数 `toDegrees` / `toRadians`（2026-12-14）。
 *
 * 方向是写死的契约，不是约定：
 * - `toDegrees(x)` 的 **x 必须是弧度**（`Math.atan2` / `Math.asin` / `Math.PI` 家族）；
 * - `toRadians(x)` 的 **x 必须是度**（faijs 角度槽的基单位）。
 *
 * 为什么要有这两个函数：脚本面角度基单位是度，弧度↔度换算若写成 `x / RADIAN`
 * 会被算子规则 D 拒绝（除数是带量纲的值，得到的是 1/angle，不是换算）。
 * 函数把「入参是什么单位」写在脸上，静态层据此给类型，不依赖任何数值启发式。
 *
 * 覆盖三类：
 * 1. 数值：两个方向 + 往返；
 * 2. 静态类型：`toDegrees(...)` 可进角度槽、`toRadians(...)` 进角度槽必须报错；
 * 3. 与启发式的关系：显式换算让 π 改写与数值猜测**让位**（否则会二次换算）。
 */
import { describe, it, expect } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { extractMetadata } from '../../src/lang/metadata-extractor'
import { applyRadianWraps } from '../../src/lang/radian-wrap'
import type { ParseError } from '../../src/lang/parse-error'
import { toDegrees, toRadians } from '../../src/units'

const PORTS: HostPorts = { events: { emit: (): void => { /* noop */ } } }
const runtime = createRuntime(PORTS, 'mesh')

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

  it('与既有单位常量是同一套换算：toDegrees(1) === RADIAN 的值', () => {
    // RADIAN = 1 弧度折算成多少度；两者必须逐位一致，否则脚本面会出两套口径。
    expect(toDegrees(1)).toBe(180 / Math.PI)
    expect(toRadians(1) * (180 / Math.PI)).toBeCloseTo(1, 12)
  })
})

// ── 2. 静态类型：谁能进角度槽 ────────────────────────────────────────────────

describe('静态类型：toDegrees 是角度，toRadians 是弧度数值', () => {
  it('`angle: toDegrees(Math.PI)` 放行，且不登记 radianWrap、不报警告', () => {
    const code = wedge('toDegrees(Math.PI)')
    const meta = metaOf(code)
    // π 启发式必须让位：否则会再包一层 `* RADIAN`，把 180 放大成 10313。
    expect(meta.radianWraps).toHaveLength(0)
    expect(applyRadianWraps(code, meta.radianWraps)).toBe(code)
    expect(meta.dimWarnings).toEqual([])
  })

  it('`angle: toDegrees(1.5708)` 放行，且不被数值启发式再折一次', () => {
    const code = wedge('toDegrees(1.5708)')
    const meta = metaOf(code)
    expect(meta.radianWraps).toHaveLength(0)
    expect(meta.dimWarnings).toEqual([])
  })

  it('`angle: toRadians(90)` → E_DIM_MISMATCH，文案提示删掉 toRadians', () => {
    const err = errOf(wedge('toRadians(90)'))
    expect(err.code).toBe('E_DIM_MISMATCH')
    expect(err.message).toContain('toRadians(90)')
    expect(err.message).toContain('RADIAN number')
    expect(err.message).toContain('drop the `toRadians(...)` call')
    // 只给一条出路：删掉 toRadians。绝不能再建议套 toDegrees（它的入参是弧度，
    // 套上去方向反了，会再折一次）。
    expect(err.message).not.toContain('toDegrees')
    expect(err.line).toBe(1)
  })

  it('嵌套/复合形态同样拦：`toRadians(90) * 2`', () => {
    const err = errOf(wedge('toRadians(90) * 2'))
    expect(err.code).toBe('E_DIM_MISMATCH')
    expect(err.message).toContain('RADIAN number')
  })

  it('`const r = toRadians(90)` 单独声明**不报错**（这是喂 Math.sin 的正规用法）', () => {
    expect(() => extractMetadata('const r = toRadians(90)')).not.toThrow()
  })

  it('长度槽收到 toDegrees(...) → E_DIM_MISMATCH（角度不能填长度）', () => {
    const err = errOf('let b = cad.box(toDegrees(1), 1, 1, { align: "min" })')
    expect(err.code).toBe('E_DIM_MISMATCH')
    expect(err.message).toContain('expected length, got angle')
  })

  it('长度槽收到 toRadians(...) → E_DIM_MISMATCH（弧度数值也填不了长度）', () => {
    const err = errOf('let b = cad.box(toRadians(1), 1, 1, { align: "min" })')
    expect(err.code).toBe('E_DIM_MISMATCH')
    expect(err.message).toContain('cannot fill a length slot')
  })
})

// ── 3. 脚本面可用性：两个后端都拿得到同一个函数 ──────────────────────────────

describe('脚本面全局注册', () => {
  it('runtime 构造后 globalThis 上有 toDegrees / toRadians，行为与 units.ts 一致', () => {
    const g = globalThis as Record<string, unknown>
    expect(typeof g.toDegrees).toBe('function')
    expect(typeof g.toRadians).toBe('function')
    expect((g.toDegrees as (n: number) => number)(Math.PI)).toBeCloseTo(180, 12)
    expect((g.toRadians as (n: number) => number)(90)).toBeCloseTo(Math.PI / 2, 12)
  })

  it('安全门禁放行（S4）：脚本里直接调用不被判成自由标识符', () => {
    // 走的是 isSafeGlobalIdent；未被放行时这里会抛 SEC_FREE_IDENT / E_REFERENCE。
    expect(() => extractMetadata(wedge('toDegrees(Math.PI)'))).not.toThrow()
  })
})