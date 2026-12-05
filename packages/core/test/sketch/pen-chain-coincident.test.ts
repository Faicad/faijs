/**
 * pen-chain-coincident — 画笔链隐式重合（A3，S2-1 / S2-2，2026-12-05）。
 *
 * 今日行为（改动前实测）：四条 `line` 组成 60×40，只加 `horizontal` 与 `length`，
 * 求解后 `dof=14`，四角漂移，构面死在 `E_SKETCHC_NO_CONTOUR`。
 * 改动后：`expandShapes` 给端点**本来重合**的相邻画笔段补 `coincident`，轮廓不再散架。
 *
 * 两条不变量：
 * - 只补坐标已相等的对（故意留缺口的两段不会被合上）；
 * - 作者自己写了同一对时判 `redundant`（几何照出），不是冲突。
 *
 * Run: npx vitest run test/sketch/pen-chain-coincident.test.ts --maxWorkers=1
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { expandShapes, type SketchShape } from '../../src/sketch/shapes.js'
import { solveSketch } from '../../src/sketch/solve.js'
import { createNodePlanegcsSolver } from '../../src/sketch/node.js'
import type { SketchSolver } from '../../src/sketch/solver.js'
import type { SketchConstraint } from '../../src/sketch/canonical.js'

let solver: SketchSolver

beforeAll(async () => {
  solver = await createNodePlanegcsSolver()
}, 120_000)

afterAll(() => {
  // planegcs wasm 只在本次测试里用；显式释放，避免污染同包其它文件。
  ;(solver as unknown as { dispose?: () => void }).dispose?.()
})

/** 60×40 的四条边，逆时针：底 → 右 → 顶 → 左。 */
function rectLines(): SketchShape[] {
  return [
    { kind: 'line', tag: 'bottom', from: [-30, -20], to: [30, -20] },
    { kind: 'line', tag: 'right', from: [30, -20], to: [30, 20] },
    { kind: 'line', tag: 'top', from: [30, 20], to: [-30, 20] },
    { kind: 'line', tag: 'left', from: [-30, 20], to: [-30, -20] },
  ]
}

/** 作者自己写的四条角重合（与隐式补的那四条同义）。 */
function handWritten(): SketchConstraint[] {
  return [
    { kind: 'coincident', a: { tag: 'bottom', at: 'end' }, b: { tag: 'right', at: 'start' } },
    { kind: 'coincident', a: { tag: 'right', at: 'end' }, b: { tag: 'top', at: 'start' } },
    { kind: 'coincident', a: { tag: 'top', at: 'end' }, b: { tag: 'left', at: 'start' } },
    { kind: 'coincident', a: { tag: 'left', at: 'end' }, b: { tag: 'bottom', at: 'start' } },
  ]
}

/** 只加「底边水平 + 底边长度」——改动前这就是必然散架的那组约束。 */
const WEAK: SketchConstraint[] = [
  { kind: 'horizontal', of: { tag: 'bottom' } },
  { kind: 'length', of: { tag: 'bottom' }, value: 60 },
]

describe('S2 画笔链隐式重合（A3）', () => {
  it('S2-1 四条 line + 仅 horizontal/length：补出 4 条 coincident，求解后闭合', async () => {
    const e = expandShapes(rectLines())
    const implicit = e.constraints.filter((c) => c.kind === 'coincident')
    expect(implicit).toHaveLength(4)
    // 每一条都指向相邻两段的 end/start
    expect(implicit[0]).toEqual({
      kind: 'coincident',
      a: { tag: 'bottom', at: 'end' },
      b: { tag: 'right', at: 'start' },
    })

    const outcome = await solveSketch(e.geoms, [...e.constraints, ...WEAK], { solver })
    expect(outcome.status).not.toBe('conflicting')
    // 四角不再漂移：四个角点回来（3 个自由度的整体平移仍在，形状必须保持 60×40）
    const lines = outcome.geoms.filter((g) => g.kind === 'line')
    expect(lines).toHaveLength(4)
    const xs = lines.flatMap((g) => (g.kind === 'line' ? [g.x1, g.x2] : []))
    const ys = lines.flatMap((g) => (g.kind === 'line' ? [g.y1, g.y2] : []))
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(60, 6)
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(40, 6)
  }, 120_000)

  it('S2-2 作者手写同一组 coincident：判 redundant，几何与 S2-1 逐字相等', async () => {
    const e = expandShapes(rectLines())
    const withHand = await solveSketch(e.geoms, [...e.constraints, ...handWritten(), ...WEAK], { solver })
    const implicitOnly = await solveSketch(e.geoms, [...e.constraints, ...WEAK], { solver })

    expect(withHand.status).toBe('redundant')
    expect(withHand.geoms).toEqual(implicitOnly.geoms)
  }, 120_000)

  it('端点没有重合的两段不会被硬接（故意留缺口）', () => {
    const e = expandShapes([
      { kind: 'line', tag: 'a', from: [0, 0], to: [10, 0] },
      { kind: 'line', tag: 'b', from: [20, 0], to: [30, 0] },
    ])
    expect(e.constraints).toEqual([])
  })

  it('polyline 的内部段同样被钉住（相邻段共享同一个点）', () => {
    const e = expandShapes([
      { kind: 'polyline', tag: 'p', pts: [[0, 0], [10, 0], [10, 10]] },
    ])
    expect(e.constraints).toHaveLength(1)
    expect(e.constraints[0]).toEqual({
      kind: 'coincident',
      a: { tag: 'p.0', at: 'end' },
      b: { tag: 'p.1', at: 'start' },
    })
  })

  it('罐头形状不会被误补（rect 自带 4 条重合，不能再多一条）', () => {
    const e = expandShapes([{ kind: 'rect', tag: 'r', w: 60, d: 40 }])
    expect(e.constraints.filter((c) => c.kind === 'coincident')).toHaveLength(4)
  })
})
