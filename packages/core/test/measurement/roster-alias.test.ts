/**
 * 测量名册的「变量全集」口径（方案 2026-12-14 F6）。
 *
 * 病根：名册只遍历 `terminals`，而 `let alias = b` 不产生新终端（同一 Shape 身份）。
 * 于是 `cad.volume(alias)` 正常、名册里却**没有 alias** —— 对「导入的参考件与自建件
 * 同脚本比对」这种用法是直接误导。现在候选集 = `outputs`（几何变量全集）：
 * 别名在册，已消费的中间件默认不进（`includeConsumed` 打开时进，并打 `/C<行号>`）。
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import { formatMeasurementRoster, measureTerminals } from '../../src/measurement/measure-roster'

/** 跑脚本 → 把执行结果切片喂给名册（与 CLI 的调用形态一致）。 */
async function rosterOf(
  code: string,
  opts?: { includeConsumed?: boolean },
): Promise<{ names: string[]; line: string; consumedAt: ReadonlyMap<string, number> }> {
  const r = await executeScript(code, { includeOutputs: true })
  expect(r.failedAt).toBeUndefined()
  const roster = measureTerminals({
    terminals: r.terminals,
    outputs: r.outputs as ReadonlyMap<string, { positions?: Float32Array } | undefined>,
    brepSolids: r.brepSolids as never,
    ...(r.consumedAt ? { consumedAt: r.consumedAt } : {}),
    ...(opts?.includeConsumed ? { includeConsumed: true } : {}),
  })
  return {
    names: roster.map((m) => m.name),
    line: formatMeasurementRoster(roster),
    consumedAt: r.consumedAt ?? new Map(),
  }
}

describe('measureTerminals：别名变量在册（F6）', () => {
  it('`let alias = b` + 只读用法 → alias 出现在名册里', async () => {
    const { names } = await rosterOf(`
      let b = cad.box(10 * MM, 10 * MM, 10 * MM, { pnt: [0, 0, 0] })
      let alias = b
      let v = cad.volume(alias)
    `)
    // 过去只有 ['b']，alias 静默消失
    expect(names).toContain('alias')
  }, 120_000)

  it('根变量 b 与别名 alias 同时占据名册（同一几何两条记录，名字不同）', async () => {
    const { names, line } = await rosterOf(`
      let b = cad.box(10 * MM, 10 * MM, 10 * MM, { pnt: [0, 0, 0] })
      let alias = b
      let v = cad.volume(alias)
    `)
    expect(names).toEqual(expect.arrayContaining(['b', 'alias']))
    expect(line).toContain('b 10×10×10')
    expect(line).toContain('alias 10×10×10')
  }, 120_000)
})

describe('measureTerminals：已消费中间件的显式标记（F6）', () => {
  const CODE = `
    let base = cad.box(10 * MM, 10 * MM, 10 * MM, { pnt: [0, 0, 0] })
    let holed = cad.cut(base, cad.cylinder(2 * MM, 20 * MM, { pnt: [5 * MM - 2 * 1 * MM + 2 * MM, 5 * MM - 2 * 1 * MM + 2 * MM, -5 * MM] }))
  `

  it('默认不列已消费的中间件（否则每个 cut/fuse 都挤进摘要）', async () => {
    const { names } = await rosterOf(CODE)
    expect(names).not.toContain('base')
    expect(names).toContain('holed')
  }, 120_000)

  it('includeConsumed: true → 在册并带 consumedAt 与 `/C<行号>`', async () => {
    const plain = await rosterOf(CODE)
    const full = await rosterOf(CODE, { includeConsumed: true })
    expect(full.names).toContain('base')
    const lineOfBase = plain.consumedAt.get('base')
    expect(lineOfBase).toBe(3)
    // 已消费的件 BREP 句柄已释放 → 只剩 mesh 口径，但 /C 仍要打（它不是 brep 专属）
    expect(full.line).toContain(`base 10×10×10`)
    expect(full.line).toContain(`/C${lineOfBase}`)
    // holed 未被消费 → 不打 /C
    expect(full.line).not.toMatch(/holed[^,]*\/C/)
  }, 120_000)
})

describe('measureTerminals：隐藏变量与既有口径不变', () => {
  it('`keepHidden()` 的变量不进名册', async () => {
    const { names } = await rosterOf(`
      let vis = cad.box(10 * MM, 10 * MM, 10 * MM, { pnt: [0, 0, 0] })
      let hid = cad.box(3 * MM, 3 * MM, 3 * MM, { pnt: [0, 0, 0] })
      hid.keepHidden()
      let both = cad.union(vis, hid)
    `)
    expect(names).not.toContain('hid')
  }, 120_000)

  it('空名册给 `(none)`（格式契约不变）', () => {
    expect(formatMeasurementRoster([])).toBe('(none)')
  })
})
