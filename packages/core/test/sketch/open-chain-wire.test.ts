/**
 * @vitest-environment node
 *
 * G1：`as:'wire'` 支持开放链（方案 2026-12-14-common-sense-gaps §5.1）。
 *
 * 实测问题：金样例③ `beginSketch('XZ', { as: 'wire' }).moveTo([0,0]).lineTo([100,0])
 * .lineTo([100,60]).build()` 报 `E_SKETCHC_NO_CONTOUR` —— `as:'wire'` 原本的语义是
 * "先把闭合环组成面，再只交它的外环"，开放链连第一个条件都不满足。用户说 `as:'wire'`
 * 就是"我要一根线，不必闭合"（脊柱 / 导轨 / `wireFromEdges` 的输入），于是出现
 * "两个都能产 wire 的入口，一个能吃开放链一个不能"的 surprise。
 *
 * 现在三条规则（都是"不猜"）：
 * 1. 按**作者书写顺序**串边（不排序、不最近邻重排）；
 * 2. 相邻段端点距离 > 1e-6 → `E_SKETCHC_DISJOINT`，文案给断点坐标（不自动补线）；
 * 3. 结果是一根 `wire`（`kind === 'wire'`），可被 `sweep` / `loft` 当脊柱用；
 *    **不自动闭合**——脊柱上多出一段是几何错误，比报错更难查。
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import { getShapeKind } from '../../src/shape-kind'
import type { Shape } from '../../src/shape/types'
import { beginSketch } from '../../src/api/sketch-builder'
import { chainOpenSegments } from '../../src/sketch/contour'

type WireBuilder = {
  moveTo(p?: unknown): WireBuilder
  lineTo(p?: unknown): WireBuilder
  rect(p?: unknown): WireBuilder
  build(): Promise<Shape>
}

const begin = (plane: string, as?: 'face' | 'wire'): WireBuilder =>
  beginSketch({ plane, ...(as !== undefined ? { as } : {}) }) as unknown as WireBuilder

beforeAll(async () => {
  await initOcctWasm()
  await registerOcctBrepEngine()
  const brep = (await getActiveBrepEngine()).primitives
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep, csg: undefined, sdf: undefined },
    fonts: undefined, texture: undefined, assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120_000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

async function rejectionOf(p: Promise<unknown>): Promise<string> {
  try {
    await p
  } catch (e) {
    return (e as Error).message
  }
  throw new Error('expected the call to reject, but it resolved')
}

/** 边数（开放链的"段数"）。 */
function edgeCount(s: Shape): number {
  return (getBrepApi().getSubShapes(brepOf(s) as never, 'edge' as never) as unknown[]).length
}

describe('开放链 + as:"wire"', () => {
  it('金样例③：两段开放链得到 wire，不再 E_SKETCHC_NO_CONTOUR', async () => {
    const spine = await begin('XZ', 'wire')
      .moveTo([0, 0])
      .lineTo([100, 0])
      .lineTo([100, 60])
      .build()
    expect(getShapeKind(spine)).toBe('wire')
    expect(edgeCount(spine)).toBe(2)
  }, 120_000)

  it('断开链 → E_SKETCHC_DISJOINT，文案给断点坐标且不自动补线', async () => {
    const msg = await rejectionOf(
      begin('XZ', 'wire').moveTo([0, 0]).lineTo([100, 0]).moveTo([0, 10]).lineTo([100, 10]).build(),
    )
    expect(msg).toContain('E_SKETCHC_DISJOINT')
    // 上一段终点 (100, 0) 与下一段起点 (0, 10)：两个坐标都要念出来
    expect(msg).toContain('(100, 0)')
    expect(msg).toContain('(0, 10)')
    expect(msg).toMatch(/moveTo/)
  }, 120_000)

  it('闭合链 + as:"wire" 仍走"只交外环"（原语义不回归）', async () => {
    const ring = await begin('XY', 'wire')
      .moveTo([0, 0])
      .lineTo([10, 0])
      .lineTo([10, 10])
      .lineTo([0, 10])
      .lineTo([0, 0])
      .build()
    expect(getShapeKind(ring)).toBe('wire')
    expect(edgeCount(ring)).toBe(4)
  }, 120_000)

  it('默认 as:"face" + 开放链 → E_SKETCHC_NO_CONTOUR，文案指向 as:"wire"', async () => {
    const msg = await rejectionOf(
      begin('XZ').moveTo([0, 0]).lineTo([100, 0]).lineTo([100, 60]).build(),
    )
    expect(msg).toContain('E_SKETCHC_NO_CONTOUR')
    expect(msg).toContain('as:"wire"')
  }, 120_000)

  it('rect（闭合轮廓）+ as:"wire" 依旧是外环（开放链分支不影响闭合路径）', async () => {
    const w = await begin('XY', 'wire').rect({ w: 60, d: 40 }).build()
    expect(getShapeKind(w)).toBe('wire')
    expect(edgeCount(w)).toBe(4)
  }, 120_000)
})

describe('chainOpenSegments：串边规则', () => {
  const line = (x1: number, y1: number, x2: number, y2: number) =>
    ({ kind: 'line', x1, y1, x2, y2 } as const)

  it('按书写顺序串边（不排序）', () => {
    const r = chainOpenSegments([
      line(0, 0, 10, 0),
      line(10, 0, 10, 10),
    ] as never)
    expect(r.segments).toHaveLength(2)
    expect(r.breakAt).toBeUndefined()
    expect((r.segments[0] as { x1: number; y1: number }).x1).toBe(0)
  }, 30_000)

  it('反向书写的段被翻向以接上前一段', () => {
    const r = chainOpenSegments([
      line(0, 0, 10, 0),
      line(10, 10, 10, 0), // 起点在 (10,10)、终点在 (10,0)：正好接上一段终点
    ] as never)
    const second = r.segments[1] as { x1: number; y1: number }
    expect(r.breakAt).toBeUndefined()
    expect(second.x1).toBe(10)
    expect(second.y1).toBe(0)
  }, 30_000)

  it('断开时报第一处断点的两端坐标', () => {
    const r = chainOpenSegments([
      line(0, 0, 10, 0),
      line(20, 0, 30, 0),
    ] as never)
    expect(r.breakAt?.index).toBe(1)
    expect(r.breakAt?.from).toEqual({ x: 10, y: 0 })
    expect(r.breakAt?.to).toEqual({ x: 20, y: 0 })
  }, 30_000)

  it('构造线不参与开放链', () => {
    const r = chainOpenSegments([
      { ...line(0, 0, 10, 0), construction: true },
      line(10, 0, 20, 0),
    ] as never)
    expect(r.segments).toHaveLength(1)
  }, 30_000)
})