/**
 * 基元落位语义（FreeCAD `Part` 口径）：`pnt` 是**构造原点**。
 *
 * - box：最小角点 → bbox = `pnt .. pnt + size`
 * - cylinder / cone：底面轴心 → bbox = `pnt - (r, r, 0) .. pnt + (r, r, h)`
 * - sphere：球心 → bbox = `pnt - (r, r, r) .. pnt + (r, r, r)`
 *
 * 钉三件事：
 * 1. **两条链路逐点一致**：brep（OCCT，角点/底面本就在原点）与 mesh（three，几何中心在原点）
 *    各自在构造处一次性换算，最终包围盒必须相同。
 * 2. **旧参数确实没了**：`align` / `centered` 报 `E_ARGS_REMOVED`，`at` / `center` 静默兼容。
 * 3. **要居中/对齐用 `alignTo`**：它按包围盒锚点平移，不新增几何概念。
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { box, cone, cylinder, sphere } from '../../src/api/primitives'
import { alignTo, type AlignPlan } from '../../src/api/align'
import { rejectAlignParams, resolvePnt } from '../../src/anchor'
import type { BoxParams, CylinderParams, Shape, SphereParams } from '../../src/shape/types'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}, 120000)

async function setBackend(mode: 'mesh' | 'brep'): Promise<void> {
  const kernel = (await getActiveBrepEngine()).primitives
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { mode },
    kernel: { brep: kernel, csg: undefined, sdf: undefined },
    fonts: undefined, texture: undefined, assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}

async function mkBox(params: BoxParams): Promise<Shape> {
  return (await box({ ...params } as Record<string, unknown>)) as Shape
}
async function mkCylinder(params: CylinderParams): Promise<Shape> {
  return (await cylinder({ ...params } as Record<string, unknown>)) as Shape
}
async function mkCone(params: CylinderParams): Promise<Shape> {
  return (await cone({ ...params } as Record<string, unknown>)) as Shape
}
async function mkSphere(params: SphereParams): Promise<Shape> {
  return (await sphere({ ...params } as Record<string, unknown>)) as Shape
}

/** 载荷三角化的三轴 bbox（`[minX,minY,minZ,maxX,maxY,maxZ]`）。 */
function bbox6(s: Shape): [number, number, number, number, number, number] {
  const p = s.positions
  const out: [number, number, number, number, number, number] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = p[i + k]!
      if (v < out[k]!) out[k] = v
      if (v > out[k + 3]!) out[k + 3] = v
    }
  }
  return out
}

type Span = [number, number]
interface Case {
  name: string
  make: () => Promise<Shape>
  span: [Span, Span, Span]
  /** 曲面三角化内接带来的偏差；box 用 1e-6。 */
  tol?: number
}

const CASES: Case[] = [
  {
    name: 'box 裸调用：最小角点在原点',
    make: () => mkBox({ width: 10, depth: 10, height: 10 }),
    span: [[0, 10], [0, 10], [0, 10]],
  },
  {
    name: 'box {pnt:[0,0,5]}：最小角点落在 pnt',
    make: () => mkBox({ width: 10, depth: 10, height: 10, pnt: [0, 0, 5] }),
    span: [[0, 10], [0, 10], [5, 15]],
  },
  {
    name: 'box {at}：旧名静默兼容，语义同 pnt',
    make: () => mkBox({ width: 10, depth: 10, height: 10, at: [0, 0, 5] }),
    span: [[0, 10], [0, 10], [5, 15]],
  },
  {
    name: 'cylinder 裸调用：底面轴心在原点',
    make: () => mkCylinder({ radius: 5, height: 10 }),
    span: [[-5, 5], [-5, 5], [0, 10]],
    tol: 0.05,
  },
  {
    name: 'cylinder {pnt:[0,0,20]}：底面轴心落在 pnt',
    make: () => mkCylinder({ radius: 5, height: 10, pnt: [0, 0, 20] }),
    span: [[-5, 5], [-5, 5], [20, 30]],
    tol: 0.05,
  },
  {
    name: 'cone {pnt:[10,0,0]}：底面轴心落在 pnt',
    make: () => mkCone({ radiusBottom: 5, radiusTop: 2, height: 10, pnt: [10, 0, 0] } as never),
    span: [[5, 15], [-5, 5], [0, 10]],
    tol: 0.05,
  },
  {
    name: 'sphere 裸调用：球心在原点',
    make: () => mkSphere({ radius: 5 }),
    span: [[-5, 5], [-5, 5], [-5, 5]],
    tol: 0.05,
  },
  {
    name: 'sphere {center:[0,0,10]}：旧名兼容，球心落在 center',
    make: () => mkSphere({ radius: 5, center: [0, 0, 10] }),
    span: [[-5, 5], [-5, 5], [5, 15]],
    tol: 0.05,
  },
]

function expectSpan(shape: Shape, span: [Span, Span, Span], tol: number): void {
  const b = bbox6(shape)
  for (let axis = 0; axis < 3; axis++) {
    expect(b[axis]!).toBeGreaterThanOrEqual(span[axis]![0] - tol)
    expect(b[axis]!).toBeLessThanOrEqual(span[axis]![0] + tol)
    expect(b[axis + 3]!).toBeGreaterThanOrEqual(span[axis]![1] - tol)
    expect(b[axis + 3]!).toBeLessThanOrEqual(span[axis]![1] + tol)
  }
}

describe.each(['brep', 'mesh'] as const)('pnt 语义（%s 路径）', (mode) => {
  for (const c of CASES) {
    it(c.name, async () => {
      await setBackend(mode)
      const shape = await c.make()
      expectSpan(shape, c.span, c.tol ?? 1e-6)
    })
  }
})

describe('已删除的锚点参数：报 E_ARGS_REMOVED', () => {
  it('box 收到 align 直接拒绝，并指向 alignTo', async () => {
    await expect(box({ width: 10, depth: 10, height: 10, align: 'center' } as never)).rejects.toThrow(/E_ARGS_REMOVED/)
  })

  it('cylinder 收到 centered 直接拒绝', async () => {
    await expect(cylinder({ radius: 5, height: 10, centered: true } as never)).rejects.toThrow(/E_ARGS_REMOVED/)
  })
})

describe('anchor.ts 的两个裁决函数（唯一落位入口）', () => {
  it('resolvePnt：都不给 → 原点；只给 pnt → pnt；只给旧名 → 旧名；同值双写 → 接受', () => {
    expect(resolvePnt({ op: 'box' })).toEqual([0, 0, 0])
    expect(resolvePnt({ op: 'box', pnt: [1, 2, 3] })).toEqual([1, 2, 3])
    expect(resolvePnt({ op: 'box', legacy: [4, 5, 6], legacyName: 'at' })).toEqual([4, 5, 6])
    expect(resolvePnt({ op: 'sphere', legacy: [7, 8, 9], legacyName: 'center' })).toEqual([7, 8, 9])
    expect(resolvePnt({ op: 'box', pnt: [1, 2, 3], legacy: [1, 2, 3], legacyName: 'at' })).toEqual([1, 2, 3])
  })

  it('resolvePnt：pnt 与旧名异值 → E_ARGS_DUP', () => {
    expect(() =>
      resolvePnt({ op: 'box', pnt: [1, 2, 3], legacy: [9, 9, 9], legacyName: 'at' }),
    ).toThrow(/E_ARGS_DUP/)
  })

  it('rejectAlignParams：认得 align / centered，其它键放行', () => {
    expect(() => rejectAlignParams('box', { align: 'center' })).toThrow(/E_ARGS_REMOVED/)
    expect(() => rejectAlignParams('box', { centered: true })).toThrow(/E_ARGS_REMOVED/)
    expect(() => rejectAlignParams('box', { pnt: [0, 0, 0], segments: 8 })).not.toThrow()
  })
})

describe('alignTo：包围盒锚点落到目标（多轴一次算）', () => {
  it('center-all @ 原点：box 变成 [-5,5]³', async () => {
    await setBackend('brep')
    const b = (await mkBox({ width: 10, depth: 10, height: 10 })) as Shape
    const plan: AlignPlan = { x: ['center', 0], y: ['center', 0], z: ['center', 0] }
    const moved = (await alignTo(b, plan)) as Shape
    expectSpan(moved, [[-5, 5], [-5, 5], [-5, 5]], 1e-6)
  })

  it('只给一轴时其余轴不动；输入形状不被改写', async () => {
    await setBackend('brep')
    const b = (await mkBox({ width: 10, depth: 10, height: 10 })) as Shape
    const moved = (await alignTo(b, { x: ['max', 100] } as never)) as Shape
    expectSpan(moved, [[90, 100], [0, 10], [0, 10]], 1e-6)
    expectSpan(b, [[0, 10], [0, 10], [0, 10]], 1e-6)
  })
})