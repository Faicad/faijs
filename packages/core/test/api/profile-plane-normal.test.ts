/**
 * @vitest-environment node
 *
 * `planeNormalOf` — profile 构面时登记的法向提示（【缺省方向改造】）
 *
 * 锁三件事：
 * 1. 缺省 XY 的 profile 登记 +Z，`plane:'XZ'` 登记 −Y（FreeCAD 口径，见 PLANES_CONFIG）；
 * 2. 直连 `buildProfileShape({ plane })` 与脚本面 `cad.profile({ plane })` 同口径——
 *    平面既抬升轮廓，也决定下游 extrude 的缺省方向；
 * 3. 变换 op 让提示共变：`translate` 之后法向不变（提示是方向，不是位置点）；
 *    没有提示的形状（box 等）读口返回 undefined，不猜。
 *
 * Run: npx vitest run test/api/profile-plane-normal.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf, planeNormalOf } from '../../src/shape'
import { getShapeKind } from '../../src/shape-kind'
import { buildProfileShape, profile } from '../../src/api/profile'
import type { ProfileLoop } from '../../src/api/profile'
import type { Shape } from '../../src/shape/types'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { asPartName } from '../../src/identity'
import type {} from '../support/modes'

beforeAll(async () => {
  await initOcctWasm()
  await registerOcctBrepEngine()
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function ports(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

async function exec(code: string): Promise<ExecutionResult> {
  return new CadRuntime(ports(), {
    cad: createApiNamespaceWithEditorOps(),
  }).execute(code)
}

/** 10×10 轴对齐正方形（逆时针），2D 坐标。 */
function square(size = 10): ProfileLoop {
  return {
    segments: [
      { kind: 'line', x1: 0, y1: 0, x2: size, y2: 0 },
      { kind: 'line', x1: size, y1: 0, x2: size, y2: size },
      { kind: 'line', x1: size, y1: size, x2: 0, y2: size },
      { kind: 'line', x1: 0, y1: size, x2: 0, y2: 0 },
    ],
  }
}

function output(result: ExecutionResult, name: string): Shape {
  expect(result.failedAt?.message ?? 'no failure').toBe('no failure')
  return result.outputs.get(asPartName(name)) as Shape
}

function bboxOf(shape: Shape) {
  return getBrepApi().getBoundingBox(brepOf(shape) as never)
}

describe('cad.profile 登记平面法向提示', () => {
  it('缺省 XY：法向 +Z，产物是 face', async () => {
    const result = await exec(`
      const part0 = cad.profile({ contours: ${JSON.stringify([square()])} })
    `)
    const f = output(result, 'part0')
    expect(getShapeKind(f)).toBe('face')
    expect(planeNormalOf(f)).toEqual([0, 0, 1])
  })

  it("plane: 'XZ'：法向 −Y（FreeCAD 口径），轮廓落在 XZ 平面内", async () => {
    const result = await exec(`
      const part0 = cad.profile({ contours: ${JSON.stringify([square()])}, plane: 'XZ' })
    `)
    const f = output(result, 'part0')
    expect(planeNormalOf(f)).toEqual([0, -1, 0])
    // XZ 平面：y 恒为 0，x/z 撑开 10。
    const bb = bboxOf(f)
    expect(bb.ymax - bb.ymin).toBeCloseTo(0, 6)
    expect(bb.xmax - bb.xmin).toBeCloseTo(10, 6)
    expect(bb.zmax - bb.zmin).toBeCloseTo(10, 6)
  })

  it('提示喂给 extrude 缺省方向：plane XZ 的 profile 直接 extrude 沿 −Y 加厚', async () => {
    const result = await exec(`
      const part0 = cad.profile({ contours: ${JSON.stringify([square()])}, plane: 'XZ' })
      const part1 = cad.extrude(part0, 5)
    `)
    const solid = output(result, 'part1')
    const bb = bboxOf(solid)
    // 缺省方向来自 profile 登记的法向（−Y），不是 +Z。
    expect(bb.ymin).toBeCloseTo(-5, 6)
    expect(bb.ymax).toBeCloseTo(0, 6)
    expect(bb.zmax - bb.zmin).toBeCloseTo(10, 6)
  })

  it('translate 让提示共变：法向不变（方向提示与位置无关）', async () => {
    const result = await exec(`
      const part0 = cad.profile({ contours: ${JSON.stringify([square()])}, plane: 'XZ' })
      const part1 = cad.translate(part0, { offset: [100, 0, 0] })
    `)
    const moved = output(result, 'part1')
    expect(planeNormalOf(moved)).toEqual([0, -1, 0])
    expect(bboxOf(moved).xmin).toBeCloseTo(100, 6)
  })

  it('scale 让提示共变：等比方向不变，三轴按 S⁻ᵀ 归一化', async () => {
    const plane = '{ origin: [0, 0, 0], normal: [0, 1, 1], xAxis: [1, 0, 0] }'
    const uniformResult = await exec(`
      const part0 = cad.profile({ contours: ${JSON.stringify([square()])}, plane: ${plane} })
      const part1 = cad.scale(part0, 2)
    `)
    const uniform = planeNormalOf(output(uniformResult, 'part1'))!
    expect(uniform[0]).toBeCloseTo(0, 9)
    expect(uniform[1]).toBeCloseTo(Math.SQRT1_2, 9)
    expect(uniform[2]).toBeCloseTo(Math.SQRT1_2, 9)

    const perAxisResult = await exec(`
      const part0 = cad.profile({ contours: ${JSON.stringify([square()])}, plane: ${plane} })
      const part1 = cad.scale(part0, [2, 1, 2])
    `)
    const perAxis = planeNormalOf(output(perAxisResult, 'part1'))!
    expect(perAxis[0]).toBeCloseTo(0, 9)
    expect(perAxis[1]).toBeCloseTo(1 / Math.sqrt(1.25), 9)
    expect(perAxis[2]).toBeCloseTo(0.5 / Math.sqrt(1.25), 9)
  })

  it('place 让提示共变：平移不变、四元数旋转共变（平台替代 transform）', async () => {
    const movedResult = await exec(`
      const part0 = cad.profile({ contours: ${JSON.stringify([square()])}, plane: 'XZ' })
      const part1 = cad.place(part0, { position: [100, 0, 0] })
    `)
    expect(planeNormalOf(output(movedResult, 'part1'))).toEqual([0, -1, 0])

    // 绕 Z 轴 +90°：XZ 平面法向 (0,-1,0) → (1,0,0)
    const rotatedResult = await exec(`
      const part0 = cad.profile({ contours: ${JSON.stringify([square()])}, plane: 'XZ' })
      const part1 = cad.place(part0, { rotation: [0, 0, Math.sin(Math.PI/4), Math.cos(Math.PI/4)] })
    `)
    const hint = planeNormalOf(output(rotatedResult, 'part1'))!
    expect(hint[0]).toBeCloseTo(1, 9)
    expect(hint[1]).toBeCloseTo(0, 9)
    expect(hint[2]).toBeCloseTo(0, 9)
  })

  it('没有登记提示的形状读口返回 undefined（box 不是按已知平面构的面）', async () => {
    const result = await exec(`const part0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] })`)
    expect(planeNormalOf(output(result, 'part0'))).toBeUndefined()
  })
})

describe('buildProfileShape 的 plane 参数（直连路径，与脚本面同口径）', () => {
  it('显式坐标系 { origin, normal, xAxis }：轮廓按该平面抬升并登记法向', () => {
    const face = buildProfileShape({
      contours: [square(4)],
      plane: { origin: [0, 0, 10], normal: [0, 1, 0], xAxis: [1, 0, 0] },
    })
    expect(getShapeKind(face)).toBe('face')
    expect(planeNormalOf(face)).toEqual([0, 1, 0])
    const bb = bboxOf(face)
    // 轮廓在 z=10 的平面上（法向 +Y 的平面 = XZ 面，这里 origin 抬高）
    expect(bb.ymax - bb.ymin).toBeCloseTo(0, 6)
    expect(bb.zmin).toBeCloseTo(6, 6)
    expect(bb.zmax).toBeCloseTo(10, 6)
  })

  it('as: wire 的链不登记法向提示（线没有可利用的缺省方向）', () => {
    const w = buildProfileShape({ contours: [square(6)], as: 'wire' })
    expect(getShapeKind(w)).toBe('wire')
    expect(planeNormalOf(w)).toBeUndefined()
  })

  it('直连 op `profile({ plane })` 与 buildProfileShape 同结论（L2 覆盖）', async () => {
    // 直连 op 走 dispatch，backends 由前面用例的 CadRuntime 装配好；这里只补
    // 「plane 参数在 TS 调用点被真正用上」这条覆盖。
    const face = await profile({ contours: [square(6)], plane: 'YZ' })
    expect(getShapeKind(face)).toBe('face')
    expect(planeNormalOf(face)).toEqual([1, 0, 0])
    const bb = bboxOf(face)
    // YZ 平面：x 恒为 0，y/z 撑开 6。
    expect(bb.xmax - bb.xmin).toBeCloseTo(0, 6)
    expect(bb.ymax - bb.ymin).toBeCloseTo(6, 6)
  })
})