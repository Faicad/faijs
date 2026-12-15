/**
 * 角度数值特征兜底（2026-12-06 设计 §13.2 / §13.5 / §13.6）。
 *
 * 全局角度基准是**度**；弧度有两条入口：显式（`* RADIAN` / 含 `Math.PI` 的算式）与
 * **数值特征**（本文件）。三者优先级不可颠倒：显式单位 > `Math.PI` 结构证据 >
 * 数值启发式 > 按度读 + 裸数字警告。
 *
 * 数值命中**必须警告**（`E_RADIAN_INFERRED`）：它是猜测，不是声明；产物与显式
 * `* RADIAN` 逐字一致，警告只影响提示。
 *
 * 只测纯静态面（`extractMetadata` + `applyRadianWraps`），不需要内核。
 * 角度槽位用 `cad.wedge` 的第 3 参（`paramDims.angle = 'angle'`，声明过、真实存在）。
 */
import { describe, it, expect } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { extractMetadata } from '../../src/lang/metadata-extractor'
import { applyRadianWraps } from '../../src/lang/radian-wrap'
import type { ParseError } from '../../src/lang/parse-error'

const PORTS: HostPorts = { events: { emit: (): void => { /* noop */ } } }
const runtime = createRuntime(PORTS, 'mesh')

/** 把实参塞进 wedge 的角度槽（第 3 参）。 */
function wedge(angleArg: string): string {
  return `let w = cad.wedge(30 * MM, 20 * MM, ${angleArg}, 10 * MM)`
}

function metaOf(code: string) {
  const meta = extractMetadata(code, { defaultNs: 'cad', security: 'strict', opDims: runtime.getOpDims() })
  // dimWarnings 在元数据里是可选的（没有警告时缺省）——统一成数组，断言只用这一条口径。
  return { ...meta, dimWarnings: meta.dimWarnings ?? [] }
}

function codes(warnings: ParseError[]): string[] {
  return warnings.map((w) => w.code)
}

describe('数值判据表：小数位特征', () => {
  const RADIAN_ARG = ['1.571', '1.5708', '1.570796', '0.785398', '-1.5708']
  const DEGREE_ARG = ['1.5', '2', '1.57', '0', '6.5']

  for (const arg of RADIAN_ARG) {
    it(`${arg} → 弧度（登记一段 radianWrap + 恰好一条 E_RADIAN_INFERRED）`, () => {
      const code = wedge(arg)
      const meta = metaOf(code)
      expect(meta.radianWraps).toHaveLength(1)
      expect(applyRadianWraps(code, meta.radianWraps)).toContain(`(${arg}) * RADIAN`)
      expect(codes(meta.dimWarnings)).toEqual(['E_RADIAN_INFERRED'])
    })
  }

  for (const arg of DEGREE_ARG) {
    it(`${arg} → 度（不登记 radianWrap；非 0 时只出既有 E_DIM_BARE_NUMBER）`, () => {
      const meta = metaOf(wedge(arg))
      expect(meta.radianWraps).toHaveLength(0)
      if (arg === '0') expect(meta.dimWarnings).toEqual([])
      else expect(codes(meta.dimWarnings)).toEqual(['E_DIM_BARE_NUMBER'])
    })
  }
})

describe('优先级：显式单位 > PI 结构证据 > 数值特征', () => {
  it('1.5708 * DEGREE 不被数值规则覆盖（显式声明必须尊重）', () => {
    const meta = metaOf(wedge('1.5708 * DEGREE'))
    expect(meta.radianWraps).toHaveLength(0)
    expect(meta.dimWarnings).toEqual([])
  })

  it('1.5708 * RADIAN 不被二次换算（already radian）', () => {
    const code = wedge('1.5708 * RADIAN')
    const meta = metaOf(code)
    expect(meta.radianWraps).toHaveLength(0)
    expect(meta.dimWarnings).toEqual([])
    expect(applyRadianWraps(code, meta.radianWraps)).toBe(code)
  })

  it('Math.PI / 180 判弧度（结构证据，不警告）', () => {
    const meta = metaOf(wedge('Math.PI / 180'))
    expect(meta.radianWraps).toHaveLength(1)
    expect(meta.dimWarnings).toEqual([])
  })

  it('45 * Math.PI / 180 判弧度（度转弧度的标准展开，不警告）', () => {
    const meta = metaOf(wedge('45 * Math.PI / 180'))
    expect(meta.radianWraps).toHaveLength(1)
    expect(meta.dimWarnings).toEqual([])
  })
})

describe('发射链：数值命中与显式弧度逐字一致', () => {
  it('裸 1.5708 被改写成 (1.5708) * RADIAN（与显式写法的求值语义一致）', () => {
    const bare = wedge('1.5708')
    const bareMeta = metaOf(bare)
    const bareOut = applyRadianWraps(bare, bareMeta.radianWraps)

    expect(bareOut).toContain('(1.5708) * RADIAN')
    // 与显式写法的差异只有一层括号——求值完全相同（RADIAN 是一次普通乘法）
    expect(bareOut).toBe(wedge('(1.5708) * RADIAN'))
    // 1.5708 是 π/2 的 4 位近似 ⇒ ×(180/π) ≈ 90.0002°（近似误差，不是判据误差）
    expect(1.5708 * (180 / Math.PI)).toBeCloseTo(90, 2)
  })

  it('命中时恰好一条 E_RADIAN_INFERRED，且没有 E_DIM_BARE_NUMBER', () => {
    const meta = metaOf(wedge('1.5708'))
    expect(codes(meta.dimWarnings)).toEqual(['E_RADIAN_INFERRED'])
    expect(meta.dimWarnings[0]!.message).toContain('* RADIAN')
    expect(meta.dimWarnings[0]!.message).toContain('* DEGREE')
  })
})

describe('静态可达边界：变量不猜', () => {
  it('let a = 1.5708 后传 a → 按度读，不登记、警告里给出 * RADIAN 出路', () => {
    const code = ['let a = 1.5708', 'let w = cad.wedge(30 * MM, 20 * MM, a, 10 * MM)'].join('\n')
    const meta = metaOf(code)
    expect(meta.radianWraps).toHaveLength(0)
    const bare = meta.dimWarnings.filter((w) => w.code === 'E_DIM_BARE_NUMBER')
    expect(bare.length).toBeGreaterThan(0)
    expect(bare[0]!.message).toContain('read in degree')
    expect(bare[0]!.message).toContain('* RADIAN')
  })
})

describe('回归：既有角度规则不变', () => {
  it('带单位的写法仍然零警告零改写', () => {
    const meta = metaOf(wedge('45 * DEGREE'))
    expect(meta.radianWraps).toHaveLength(0)
    expect(meta.dimWarnings).toEqual([])
  })

  it('长度槽的数值不受影响（1.5708 在 length 槽按 mm 读）', () => {
    const meta = metaOf('let b = cad.box(1.5708, 10 * MM, 5 * MM, { align: "min" })')
    expect(meta.radianWraps).toHaveLength(0)
    expect(codes(meta.dimWarnings)).toEqual(['E_DIM_BARE_NUMBER'])
  })
})
