/**
 * P0 恢复阶梯驱动单测（stub 体检失败，真实 OCCT 造简单盒体）：
 * - 全阶梯顺序与 attempts 记录进入错误 details；
 * - 显式 glue/fuzzy 时 R4 自动容差被跳过。
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('../../src/api/internal/boolean-guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/api/internal/boolean-guard')>()
  const failReport = () => ({
    ok: false,
    reasons: ['forced guard failure'],
    resultVolume: 100,
    inputVolumes: [100, 100],
    valid: true,
    solidCount: 1,
    solids: [],
  })
  return { ...actual, guardBooleanReport: vi.fn(failReport) }
})

import { executeScript } from '../../src/node-host/execute-script'

function attemptsOf(failedAt: { details?: Record<string, unknown> } | undefined): Array<{ method: string; outcome: string; message?: string }> {
  return (failedAt?.details?.attempts ?? []) as Array<{ method: string; outcome: string; message?: string }>
}

describe('boolean 恢复阶梯 attempts（P0）', () => {
  it('union 全败：按固定顺序记录 primary → explode → unify → grouped → fuzzy，并带进 details.attempts', async () => {
    const out = await executeScript([
      'let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
      'let b = cad.box(10, 10, 10, { pnt: [5, 0, 0] })',
      'let u = cad.union(a, b)',
    ].join('\n'), { includeOutputs: true })
    expect(out.failedAt?.code ?? out.failedAt?.message ?? '').toMatch(/E_BOOLEAN_SUSPECT/)
    const attempts = attemptsOf(out.failedAt)
    expect(attempts.map((a) => a.method)).toEqual([
      'primary', 'explode-solids', 'unify-inputs', 'grouped-boolean', 'fuzzy-fuse',
    ])
    expect(attempts[0]?.outcome).toBe('guard-failed')
    expect(attempts[1]?.outcome).toBe('skipped')
    expect(attempts[2]?.outcome).toBe('guard-failed')
    expect(attempts[3]?.outcome).toBe('guard-failed')
    expect(attempts[4]?.outcome).toBe('guard-failed')
  }, 120_000)

  it('显式 glue 时 R4 自动 fuzzy 级记 skipped（不覆盖调用方容差）', async () => {
    const out = await executeScript([
      'let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })',
      'let b = cad.box(10, 10, 10, { pnt: [5, 0, 0] })',
      'let u = cad.boolean([a], [b], "fuse", { glue: 2 })',
    ].join('\n'), { includeOutputs: true })
    expect(out.failedAt).toBeDefined()
    const attempts = attemptsOf(out.failedAt)
    const fuzzy = attempts.find((a) => a.method === 'fuzzy-fuse')
    expect(fuzzy?.outcome).toBe('skipped')
    expect(fuzzy?.message ?? '').toMatch(/explicit fuzzyValue\/glue/)
  }, 120_000)
})