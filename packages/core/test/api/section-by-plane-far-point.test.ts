/**
 * @vitest-environment node
 *
 * GOTCHA（2026-12-16）：`sectionByPlane` 在**平面点远离几何**时会静默返回空集。
 *
 * 实测：10 mm 盒子平移到 (5000,3000,2000)，平面 `z = 2005`。
 * - 平面点写 `(0,0,2005)`（与几何相距 5005 mm）→ OCCT 返回 **0 条交线**；
 * - 同一平面改写成贴着几何的点 `(5005,3005,2005)` → 4 条交线。
 *
 * 这正是 `cad.sections` 用「包围盒中心在平面上的投影」当代表点的原因，也是 A1 平移
 * 归一化**不够**的原因（归一化只压住浮点精度，局部点仍可能远在 5005 mm 外）。
 * 本测试钉住两件事：① 内核确实有这个行为；② `sectionByPlane` 已经用投影点规避。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { configureBackends } from '../../src/runtime-state'
import { fromBrep, brepOf } from '../../src/shape'
import { solidToShape } from '../../src/brep/brep-ops'
import type { BrepHandle } from '../../src/brep/engine/types'
import { sectionByPlane } from '../../src/api/section-by-plane'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  configureBackends({
    contractVersion: 1,
    config: { brepEngineId: 'occt' },
    kernel: { brep: (await getActiveBrepEngine()).primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: undefined,
    cad: {} as never,
  } as never)
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

describe('sectionByPlane: 平面点远离几何（A1 之外的第二个坑）', () => {
  it('内核层：远点返回 0 条交线，近点返回 4 条（这就是要规避的行为）', () => {
    const kernel = getBrepApi()
    const solid = kernel.translate(kernel.makeBox(10, 10, 10), 5000, 3000, 2000)
    const far = kernel.sectionByPlane(solid, { x: 0, y: 0, z: 2005 }, { x: 0, y: 0, z: 1 })
    const near = kernel.sectionByPlane(solid, { x: 5005, y: 3005, z: 2005 }, { x: 0, y: 0, z: 1 })
    expect(far?.length ?? 0).toBe(0)
    expect(near?.length ?? 0).toBe(4)
  })

  it('op 层：同样的远点写法已经能切出正确截面（内部改用投影点）', async () => {
    const kernel = getBrepApi()
    const solid = kernel.translate(kernel.makeBox(10, 10, 10), 5000, 3000, 2000)
    const shape = fromBrep(solidToShape(kernel, solid), { solid })
    const sec = await sectionByPlane(shape, { point: [0, 0, 2005], normal: [0, 0, 1] })
    // 1D 产物不落显示三角，按拓扑边数断言（与内核层那 4 条交线一致）
    expect(kernel.getSubShapes(brepOf(sec) as BrepHandle, 'edge')).toHaveLength(4)
  })

  it('真正不相交时仍然报错（投影点没有把"漏切"变成"乱切"）', async () => {
    const kernel = getBrepApi()
    const solid = kernel.translate(kernel.makeBox(10, 10, 10), 5000, 3000, 2000)
    const shape = fromBrep(solidToShape(kernel, solid), { solid })
    await expect(sectionByPlane(shape, { point: [0, 0, 3000], normal: [0, 0, 1] })).rejects.toThrow(
      /E_SECTION_BY_PLANE_NO_INTERSECTION/,
    )
  })
})