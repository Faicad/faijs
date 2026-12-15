/**
 * @vitest-environment node
 *
 * S2 — 等价性对拍（设计 §9.2 / §15.5）：同一个草图，走 `'as-authored'`
 * （零用户约束）与走 `'solve'`（一条恒真约束）必须给出同一个产物。
 *
 * 每条用例的约束都**按作者几何算好且恒成立**（边长 / 半径 / fixed），所以
 * 求解器只该把几何原样解回来；任何差异都说明求解器在替作者改几何。
 * 比较口径见 `_support/equivalence.ts`。
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import type { Shape } from '../../src/shape/types'
import { sketch } from '../../src/sketch/op'
import { beginSketch } from '../../src/api/sketch-builder'
import type { SketchConstraint } from '../../src/sketch/canonical'
import type { SketchShape } from '../../src/sketch/shapes'
import { assertSketchEquivalent, totalArea } from './_support/equivalence'

beforeAll(async () => {
  await initOcctWasm()
  await registerOcctBrepEngine()
  const brep = (await getActiveBrepEngine()).primitives
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { mode: 'brep' },
    kernel: { brep, csg: undefined, sdf: undefined },
    fonts: undefined, texture: undefined, assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120000)

/**
 * 每条用例用工厂重建 shapes：op 会**就地**把角度换算成弧度（只做一次），
 * 复用同一个数组对象会在第二次调用里被二次换算。
 */
async function compare(
  name: string,
  shapes: () => SketchShape[],
  trigger: SketchConstraint,
): Promise<{ asAuthored: Shape; solved: Shape }> {
  const asAuthored = (await sketch({ plane: 'XY', shapes: shapes() })) as Shape
  const solved = (await sketch({ plane: 'XY', shapes: shapes(), constraints: [trigger] })) as Shape
  assertSketchEquivalent(asAuthored, solved, name)
  // 面积取内核 float64（三角化对个别图元可能是空的，面积才是可靠的"有产物"判据）。
  expect(totalArea(asAuthored)).toBeGreaterThan(0)
  return { asAuthored, solved }
}

describe('语义图元：as-authored ≡ solve（恒真约束）', () => {
  it('rect — horizontal(bottom)', async () => {
    await compare(
      'rect',
      () => [{ kind: 'rect', tag: 'a', w: 60, d: 40 }],
      { kind: 'horizontal', of: { tag: 'a.0' } },
    )
  })

  it('roundedRect — horizontal(bottom line)', async () => {
    await compare(
      'roundedRect',
      () => [{ kind: 'roundedRect', tag: 'a', w: 60, d: 40, r: 4 }],
      { kind: 'horizontal', of: { tag: 'a.0' } },
    )
  })

  it('circle — radius = r', async () => {
    await compare(
      'circle',
      () => [{ kind: 'circle', tag: 'c', r: 10, cx: 5, cy: 5 }],
      { kind: 'radius', of: { tag: 'c.0' }, value: 10 },
    )
  })

  it('ellipse — fixed（canonical 模型对椭圆没有参数级约束，fixed 触发完整 FCStd 往返）', async () => {
    await compare(
      'ellipse',
      () => [{ kind: 'ellipse', tag: 'e', rx: 12, ry: 6 }],
      { kind: 'fixed', of: { tag: 'e' } },
    )
  })

  it('polygon — length(edge 0) = 2r·sin(π/n) = 10', async () => {
    await compare(
      'polygon',
      () => [{ kind: 'polygon', tag: 'a', n: 6, r: 10 }],
      { kind: 'length', of: { tag: 'a.0' }, value: 10 },
    )
  })

  it('slot — horizontal(straight side)', async () => {
    await compare(
      'slot',
      () => [{ kind: 'slot', tag: 'a', w: 20, d: 5 }],
      { kind: 'horizontal', of: { tag: 'a.0' } },
    )
  })

  it('trapezoid — length(bottom) = w', async () => {
    await compare(
      'trapezoid',
      () => [{ kind: 'trapezoid', tag: 'a', w: 60, h: 30, a1: 15 }],
      { kind: 'length', of: { tag: 'a.0' }, value: 60 },
    )
  })

  it('polyline + close — length(first segment) = 60', async () => {    await compare(
      'polyline',
      () => [
        { kind: 'polyline', tag: 'p', pts: [[0, 0], [60, 0], [60, 40], [0, 40]] },
        { kind: 'close' },
      ],
      { kind: 'length', of: { tag: 'p.0' }, value: 60 },
    )
  })

  it('hole 草图（rect + mode:"s" circle）— radius(hole) = r', async () => {
    await compare(
      'hole',
      () => [
        { kind: 'rect', tag: 'a', w: 60, d: 40 },
        { kind: 'circle', tag: 'c', r: 5, cx: 0, cy: 0, mode: 's' },
      ],
      { kind: 'radius', of: { tag: 'c.0' }, value: 5 },
    )
  })

  it('圆角矩形 + 内环孔 → 孔包含校验在两条路径上同样有效', async () => {
    const { asAuthored, solved } = await compare(
      'roundedRect+hole',
      () => [
        { kind: 'roundedRect', tag: 'a', w: 80, d: 50, r: 6 },
        { kind: 'circle', tag: 'c', r: 4, cx: 10, cy: 5, mode: 's' },
      ],
      { kind: 'radius', of: { tag: 'c.0' }, value: 4 },
    )
    // 面积 = 外框 − 圆孔（圆角矩形的圆角只影响外框面积，这里只比两条路径相等）
    expect(asAuthored.positions.length).toBe(solved.positions.length)
  })
})

describe('笔链（builder）：as-authored ≡ solve', () => {
  function pen(asWire = false) {
    return beginSketch('XY', { as: asWire ? 'wire' : 'face' })
  }

  it('直线四边的笔链 — length(g0) = 40', async () => {
    const a = (await pen().moveTo(0, 0).lineTo(40, 0).lineTo(40, 20).lineTo(0, 20).close().build()) as Shape
    const b = (await pen()
      .moveTo(0, 0).lineTo(40, 0).lineTo(40, 20).lineTo(0, 20)
      .constraint({ kind: 'length', of: { tag: 'g0' }, value: 40 })
      .close().build()) as Shape
    assertSketchEquivalent(a, b, 'pen-chain')
  })

  it('含 arcTo 的笔链 — length(g0) = 40', async () => {
    const a = (await pen()
      .moveTo(0, 0).lineTo(40, 0).arcTo(10, 40, 20).lineTo(0, 20).close().build()) as Shape
    const b = (await pen()
      .moveTo(0, 0).lineTo(40, 0).arcTo(10, 40, 20).lineTo(0, 20)
      .constraint({ kind: 'length', of: { tag: 'g0' }, value: 40 })
      .close().build()) as Shape
    assertSketchEquivalent(a, b, 'pen-chain-arc')
  })

  it("as:'wire' 闭合笔链 — 外环 wire 走同一条抽取路径", async () => {
    const a = (await pen(true).moveTo(0, 0).lineTo(80, 0).lineTo(80, 40).close().build()) as Shape
    const b = (await pen(true)
      .moveTo(0, 0).lineTo(80, 0).lineTo(80, 40)
      .constraint({ kind: 'length', of: { tag: 'g0' }, value: 80 })
      .close().build()) as Shape
    // `as:'wire'` 的产物是 curve（不是 face）——这条只钉「两次都交出 wire」，
    // 几何等价已由上面的 assertSketchEquivalent 覆盖过面形态。
    const wireKind = (s: Shape): unknown => (s as unknown as { kind?: unknown }).kind
    expect(wireKind(a)).toMatch(/^(wire|edge|curve)$/)
    expect(wireKind(b)).toMatch(/^(wire|edge|curve)$/)
  })
})
