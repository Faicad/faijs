/**
 * @vitest-environment node
 *
 * S4 — 草图链的**四终端**（2026-12-06 设计 §15.7 / sketch-contract §5.6）。
 *
 * 每个终端两条：
 * 1. 几何：终端产物 == 「先 `build()` 再把同一产物交给同名 op」的体积（同一个数）；
 * 2. 契约：`as:'wire'` 的矩阵（面终端拒绝 / `sweep` 只收无孔 wire）。
 *
 * 单位口径：`sk.revolve` 与 `cad.revolve` 均收**弧度**（2026-12-18 默认弧度）。
 * 按度书写时在脚本里用 `DEGREE(x)`。
 */
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import { beginSketch } from '../../src/api/sketch-builder'
import { extrude } from '../../src/api/extrude'
import { revolve } from '../../src/api/revolve'
import { sweep } from '../../src/api/sweep'
import { loft } from '../../src/api/loft'
import { wire } from '../../src/api/wire'
import { near } from './_support/equivalence'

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
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

/** 体积 = 所有实体体积之和（单实体场景下即该实体）。 */
function volumeOf(s: Shape): number {
  const api = getBrepApi()
  const solids = api.getSubShapes(brepOf(s) as never, 'solid' as never) as unknown[]
  return solids.reduce<number>((sum, solid) => sum + Number(api.getVolume(solid as never)), 0)
}

/**
 * 测试视角的 builder 类型：终端在 `SketchBuilder` 上是**可选**属性（宿主可以不注入），
 * 但本文件用的 `beginSketch` 注入了全部四个——把这个事实写成独立结构类型，免得每次
 * 调用都要非空断言。只声明本文件用到的方法。
 */
type TerminatedBuilder = {
  build(): Promise<Shape>
  rect(p?: unknown): TerminatedBuilder
  circle(p?: unknown): TerminatedBuilder
  extrude(p?: unknown): Promise<Shape>
  revolve(angle?: unknown, axis?: unknown): Promise<Shape>
  sweep(spine?: unknown, config?: unknown): Promise<Shape>
  loft(others?: unknown, opts?: unknown): Promise<Shape>
}

function begin(optionsOrPlane?: Parameters<typeof beginSketch>[0]): TerminatedBuilder {
  return beginSketch(optionsOrPlane) as unknown as TerminatedBuilder
}

async function reject(p: Promise<unknown>): Promise<string> {
  try {
    await p
  } catch (e) {
    return (e as Error).message
  }
  throw new Error('expected the call to reject, but it resolved')
}

describe('终端 extrude：与「build() + cad.extrude」同一产物', () => {
  it('sk.extrude(10) 的体积 == sketch → cad.extrude 的体积', async () => {
    const chained = volumeOf(await begin('XY').rect({ w: 60, d: 40 }).extrude(10))
    const face = await begin('XY').rect({ w: 60, d: 40 }).build()
    const manual = volumeOf((await extrude(face as never, { length: 10 } as never)) as Shape)

    expect(near(chained, 60 * 40 * 10)).toBe(true)
    expect(near(chained, manual)).toBe(true)
  })

  it('位置参数即长度：sk.extrude(10) == sk.extrude({ length: 10 })', async () => {
    const positional = volumeOf(await begin('XY').rect({ w: 20, d: 20 }).extrude(10))
    const named = volumeOf(await begin('XY').rect({ w: 20, d: 20 }).extrude({ length: 10 }))
    expect(near(positional, named)).toBe(true)
  })

  it('给出的不是长度 → E_SKETCH_BUILDER_BAD_ARGS（不静默用默认值）', async () => {
    const msg = await reject(begin('XY').rect({ w: 10, d: 10 }).extrude('tall'))
    expect(msg).toContain('E_SKETCH_BUILDER_BAD_ARGS')
  })
})

describe('终端 revolve：收弧度（与 cad.revolve 同一口径）', () => {
  it('sk.revolve(2π) 绕草图局部 X 轴：环形体体积 == cad.revolve(2π, [1,0,0], [0,0,0])', async () => {
    // rect 全在 y>0 一侧（y∈[10,30]），绕局部 X 轴转一圈 → 环形，体积 = A·2π·r̄
    const opts = { w: 10, d: 20, at: [5, 20] } as const
    const chained = volumeOf(await begin('XY').rect(opts).revolve(2 * Math.PI))

    const face = await begin('XY').rect(opts).build()
    const manual = volumeOf(
      (await revolve(face as never, {
        angle: 2 * Math.PI,
        axis: [1, 0, 0],
        at: [0, 0, 0],
      } as never)) as Shape,
    )

    const expected = 10 * 20 * 2 * Math.PI * 20
    expect(near(chained, expected, 1e-6)).toBe(true)
    expect(near(chained, manual)).toBe(true)
  })

  it('显式轴覆盖缺省轴（sk.revolve(2π, [0,1,0]) 与 cad.revolve 的 [0,1,0] 一致）', async () => {
    const opts = { w: 10, d: 20, at: [20, 5] } as const
    const chained = volumeOf(await begin('XY').rect(opts).revolve(2 * Math.PI, [0, 1, 0]))
    const face = await begin('XY').rect(opts).build()
    const manual = volumeOf(
      (await revolve(face as never, { angle: 2 * Math.PI, axis: [0, 1, 0], at: [0, 0, 0] } as never)) as Shape,
    )
    expect(near(chained, manual)).toBe(true)
  })

  it('角度不是数字 → E_SKETCH_BUILDER_BAD_ARGS', async () => {
    const msg = await reject(begin('XY').rect({ w: 10, d: 10 }).revolve('half'))
    expect(msg).toContain('E_SKETCH_BUILDER_BAD_ARGS')
  })
})

describe('终端 sweep：面截面与无孔 wire 截面', () => {
  it('面截面：sk.sweep(spine) == build() 后 cad.sweep(face, spine)', async () => {
    const spine = (await wire([[0, 0, 0], [0, 0, 50]] as never)) as Shape
    const chained = volumeOf(await begin('XY').rect({ w: 8, d: 8 }).sweep(spine))
    const face = await begin('XY').rect({ w: 8, d: 8 }).build()
    const manual = volumeOf((await sweep(face as never, spine as never, undefined as never)) as Shape)

    expect(near(chained, 8 * 8 * 50, 1e-6)).toBe(true)
    expect(near(chained, manual)).toBe(true)
  })

  it('as:"wire" 的无孔草图可以扫掠（wire 就是 sweep 的合法截面）', async () => {
    const spine = (await wire([[0, 0, 0], [0, 0, 40]] as never)) as Shape
    const solid = await begin({ plane: 'XY', as: 'wire' }).rect({ w: 6, d: 6 }).sweep(spine)
    expect(volumeOf(solid)).toBeGreaterThan(0)
  })

  it('as:"wire" + 孔的草图 → E_SKETCH_BUILDER_WIRE_HOLES_DROPPED（wire 只交外环，静默变实心管更糟）', async () => {
    const spine = (await wire([[0, 0, 0], [0, 0, 40]] as never)) as Shape
    const msg = await reject(
      begin({ plane: 'XY', as: 'wire' })
        .rect({ w: 20, d: 20 })
        .circle({ r: 3, at: [0, 0], hole: true })
        .sweep(spine),
    )
    expect(msg).toContain('E_SKETCH_BUILDER_WIRE_HOLES_DROPPED')
  })

  it('不给 spine → E_SKETCH_BUILDER_BAD_ARGS', async () => {
    const msg = await reject(begin('XY').rect({ w: 10, d: 10 }).sweep())
    expect(msg).toContain('E_SKETCH_BUILDER_BAD_ARGS')
  })
})

describe('终端 loft：本草图当首截面，其余 builder 由终端内部 build', () => {
  it('sk.loft(other) == cad.loft([first, second])', async () => {
    const lower = (): TerminatedBuilder => begin('XY').rect({ w: 20, d: 20 })
    const upper = (): TerminatedBuilder =>
      begin({ plane: { origin: [0, 0, 15], normal: [0, 0, 1] } }).rect({ w: 10, d: 10 })

    const chained = volumeOf(await lower().loft(upper()))

    const first = await lower().build()
    const second = await upper().build()
    const manual = volumeOf((await loft([first, second] as never, undefined as never)) as Shape)

    // 棱台体积 = h/3·(A1 + A2 + √(A1·A2)) = 15/3·(400 + 100 + 200)
    expect(near(chained, (15 / 3) * (400 + 100 + 200), 1e-6)).toBe(true)
    expect(near(chained, manual)).toBe(true)
  })

  it('others 可省（单截面 loft 仍交给 cad.loft 决定是否报错）', async () => {
    // 单截面的拒绝由 cad.loft 负责，builder 不重复一遍规则；这里只钉「合法条数不报错」。
    const solid = await begin('XY').rect({ w: 10, d: 10 }).loft()
    expect(solid).toBeDefined()
  })
})

describe('wire 草图的终端矩阵', () => {
  it('as:"wire" → extrude / revolve / loft 全部 E_SKETCH_BUILDER_WIRE_NO_TERMINAL', async () => {
    const mk = (): TerminatedBuilder =>
      begin({ plane: 'XY', as: 'wire' }).rect({ w: 10, d: 10 })

    expect(await reject(mk().extrude(5))).toContain('E_SKETCH_BUILDER_WIRE_NO_TERMINAL')
    expect(await reject(mk().revolve(2 * Math.PI))).toContain('E_SKETCH_BUILDER_WIRE_NO_TERMINAL')
    expect(await reject(mk().loft())).toContain('E_SKETCH_BUILDER_WIRE_NO_TERMINAL')
  })
})

describe('终端同样是终点：出实体后不再接受图元方法', () => {
  it('extrude 之后再 .rect() → E_SKETCH_BUILDER_BUILT', async () => {
    const sk = begin('XY').rect({ w: 10, d: 10 })
    await sk.extrude(5)
    expect(() => sk.rect({ w: 1, d: 1 })).toThrow(/E_SKETCH_BUILDER_BUILT/)
  })
})
