/**
 * 布尔操作数身份去重 & 长布尔链回归（删除 shape-op-key 后的语义保障）。
 *
 * 背景：defineOp.finalize 曾对每个 op 产物无条件累加构造参数字符串 key，
 * 连续布尔链逐层对上一层的 key 再做 JSON.stringify，长度指数膨胀，
 * ~30 层后即抛 RangeError: Invalid string length。
 *
 * 本测试固定覆盖：
 * - 50+ 层连续 subtract/union 链在 __FAIJS_SKIP_BOOL_JOURNAL 开/关下都不崩溃且几何正确；
 * - 布尔入口按需实时 Shape/handle 身份去重的具体语义（见后文用例）。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import { dedupeIdenticalBooleanTools } from '../../src/boolean-operand-dedupe'
import { fromBrep, brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'

const FLAG = '__FAIJS_SKIP_BOOL_JOURNAL'
const originalFlag = (globalThis as Record<string, unknown>)[FLAG]

function setSkipBoolJournal(value: boolean): void {
  ;(globalThis as Record<string, unknown>)[FLAG] = value
}

function cubeMesh(size: number): Shape {
  const s = size / 2
  const positions = new Float32Array([
    -s, -s, -s, s, -s, -s, s, s, -s, -s, s, -s,
    -s, -s, s, s, -s, s, s, s, s, -s, s, s,
  ])
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1,
    1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
  ])
  return { positions, indices }
}

function wrapWithHandle(solid: unknown): Shape {
  return fromBrep(cubeMesh(2), { solid: solid as never })
}

afterEach(() => {
  if (originalFlag === undefined) delete (globalThis as Record<string, unknown>)[FLAG]
  else (globalThis as Record<string, unknown>)[FLAG] = originalFlag
})

const CHAIN_DEPTH = 50

function longChainScript(op: 'subtract' | 'union'): string {
  const lines = [
    'let base = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
    'let tool = cad.box(2, 2, 2, { pnt: [4, 4, 4] })',
    `let single = cad.${op}(base, tool)`,
    'let cur = base',
  ]
  for (let i = 0; i < CHAIN_DEPTH; i++) lines.push(`cur = cad.${op}(cur, tool)`)
  lines.push('let vSingle = cad.volume(single)')
  lines.push('let vChain = cad.volume(cur)')
  return lines.join('\n')
}

describe('长布尔链不因构造参数 key 指数膨胀而崩溃', () => {
  it('flag 开启：50 层 subtract 链不崩溃且体积与单次切割一致', async () => {
    setSkipBoolJournal(true)
    const r = await executeScript(longChainScript('subtract'), { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    expect(r.diagnostics.join('\n')).not.toContain('Invalid string length')
    expect(Number(r.activeValues?.get('vChain'))).toBeCloseTo(
      Number(r.activeValues?.get('vSingle')), 6,
    )
  }, 120_000)

  it('flag 开启：50 层 union 链不崩溃且体积与单次并集一致', async () => {
    setSkipBoolJournal(true)
    const r = await executeScript(longChainScript('union'), { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    expect(r.diagnostics.join('\n')).not.toContain('Invalid string length')
    expect(Number(r.activeValues?.get('vChain'))).toBeCloseTo(
      Number(r.activeValues?.get('vSingle')), 6,
    )
  }, 120_000)

  it('flag 关闭：50 层 subtract 链同样不崩溃且体积一致', async () => {
    setSkipBoolJournal(false)
    const r = await executeScript(longChainScript('subtract'), { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    expect(Number(r.activeValues?.get('vChain'))).toBeCloseTo(
      Number(r.activeValues?.get('vSingle')), 6,
    )
  }, 120_000)
})

describe('dedupeIdenticalBooleanTools：实时 Shape/handle 身份语义', () => {
  it('同一 Shape 对象重复作为工具只保留首次出现，基体不参与去重', () => {
    const base = wrapWithHandle({ id: 'base' })
    const tool = wrapWithHandle({ id: 'tool' })
    const other = wrapWithHandle({ id: 'other' })
    const kept = dedupeIdenticalBooleanTools([base, tool, other, tool, base, other])
    expect(kept).toEqual([base, tool, other, base])
    expect(kept[0]).toBe(base)
  })

  it('不同 Shape 包装器共享同一 handle 对象时视为重复', () => {
    const shared = { id: 'shared' }
    const base = wrapWithHandle({ id: 'base' })
    const wrapA = wrapWithHandle(shared)
    const wrapB = wrapWithHandle(shared)
    expect(brepOf(wrapA)).toBe(shared)
    expect(brepOf(wrapB)).toBe(shared)
    const kept = dedupeIdenticalBooleanTools([base, wrapA, wrapB])
    expect(kept).toEqual([base, wrapA])
  })

  it('独立构造的相同参数 Shape（不同 handle 对象）不误消重', () => {
    const base = wrapWithHandle({ id: 'base' })
    const box1 = wrapWithHandle({ id: 1 })
    const box2 = wrapWithHandle({ id: 2 })
    expect(dedupeIdenticalBooleanTools([base, box1, box2])).toEqual([base, box1, box2])
  })

  it('handle 非对象/缺失时不报错，仅走 Shape 身份路径', () => {
    const base = wrapWithHandle({ id: 'base' })
    const fake1 = wrapWithHandle('fake')
    const fake2 = wrapWithHandle('fake')
    const bare1 = wrapWithHandle(undefined)
    const bare2 = wrapWithHandle(undefined)
    expect(brepOf(fake1)).toBe('fake')
    expect(brepOf(bare1)).toBeUndefined()
    // 非对象 handle 只走 Shape 身份：不同包装器不合并，同一对象重复才合并
    expect(dedupeIdenticalBooleanTools([base, fake1, fake2])).toEqual([base, fake1, fake2])
    expect(dedupeIdenticalBooleanTools([base, bare1, bare2])).toEqual([base, bare1, bare2])
    expect(dedupeIdenticalBooleanTools([base, fake1, fake1])).toEqual([base, fake1])
    expect(dedupeIdenticalBooleanTools([base, fake1, bare1])).toEqual([base, fake1, bare1])
  })

  it('操作数 <= 2 时原样返回（不去重、返回新数组）', () => {
    const base = wrapWithHandle({ id: 'base' })
    const input = [base, base]
    const pair = dedupeIdenticalBooleanTools(input)
    expect(pair).toEqual([base, base])
    expect(pair).not.toBe(input)
    expect(dedupeIdenticalBooleanTools([base])).toEqual([base])
    expect(dedupeIdenticalBooleanTools([])).toEqual([])
  })
})

describe('布尔入口重复工具语义（flag 开启）', () => {
  const cases: Array<{ op: 'subtract' | 'union' | 'intersect'; tool: string }> = [
    { op: 'subtract', tool: 'cad.box(2, 2, 2, { pnt: [4, 4, 4] })' },
    { op: 'union', tool: 'cad.box(2, 2, 2, { pnt: [6, 6, 6] })' },
    { op: 'intersect', tool: 'cad.box(20, 20, 20, { pnt: [-10, -10, -10] })' },
  ]

  for (const { op, tool } of cases) {
    it(`${op}：同一工具对象重复传入，结果与单次调用一致`, async () => {
      setSkipBoolJournal(true)
      const r = await executeScript(`
        let body = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })
        let t = ${tool}
        let single = cad.${op}(body, t)
        let dup = cad.${op}(body, t, t)
        let vSingle = cad.volume(single)
        let vDup = cad.volume(dup)
      `, { includeOutputs: true })
      expect(r.failedAt).toBeUndefined()
      expect(Number(r.activeValues?.get('vDup'))).toBeCloseTo(
        Number(r.activeValues?.get('vSingle')), 6,
      )
    }, 120_000)
  }

  it('独立构造的两个同参数工具不误消重，几何结果与单次一致', async () => {
    setSkipBoolJournal(true)
    const r = await executeScript(`
      let body = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })
      let single = cad.subtract(body, cad.box(2, 2, 2, { pnt: [4, 4, 4] }))
      let dup = cad.subtract(body, cad.box(2, 2, 2, { pnt: [4, 4, 4] }), cad.box(2, 2, 2, { pnt: [4, 4, 4] }))
      let vSingle = cad.volume(single)
      let vDup = cad.volume(dup)
    `, { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    expect(Number(r.activeValues?.get('vDup'))).toBeCloseTo(
      Number(r.activeValues?.get('vSingle')), 6,
    )
  }, 120_000)

  it('flag 关闭：重复工具仍得到正确结果（不进入身份去重分支）', async () => {
    setSkipBoolJournal(false)
    const r = await executeScript(`
      let body = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })
      let t = cad.box(2, 2, 2, { pnt: [4, 4, 4] })
      let single = cad.subtract(body, t)
      let dup = cad.subtract(body, t, t)
      let vSingle = cad.volume(single)
      let vDup = cad.volume(dup)
    `, { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    expect(Number(r.activeValues?.get('vDup'))).toBeCloseTo(
      Number(r.activeValues?.get('vSingle')), 6,
    )
  }, 120_000)
})
