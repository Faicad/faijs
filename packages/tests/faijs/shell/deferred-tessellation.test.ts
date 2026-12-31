/**
 * deferred-tessellation.test — 'defer' 模式延迟三角化（方案 2026-10-21-weapp-tessellation-defer-plan §2）
 *
 * 核心收益：BREP op 产出**不**急切三角化；结果收尾只对**终端**物化，中间产物永不
 * 物化（face.faijs 全量执行 meshShape 次数 ~30 → 13）。
 *
 * 断言矩阵：
 * 1. defer 模式下 `kernel.meshShape` 次数 == 终端数（中间链产物 0 次）——同时验证
 *    拓扑构建命中 meshShapeCache（若走 buildSolidTopologyRuntime 兜底会多调 meshShape）。
 * 2. defer 几何产出与 eager 模式**几何等价**（同一组三角形；SMLib 对变换产物延迟
 *    三角化时顶点/三角形枚举顺序与 eager 不同，不能按数组字节序直接比对）。
 * 3. defer 拓扑与 eager 同源（source:'brep'，面行区间来自同一份 mesh）。
 * 4. topoMode 'off'：隐藏终端不物化；getCachedOutput 按需物化且幂等。
 * 5. topoMode 'brep'：全部 shape（含中间产物）物化（拓扑为全部 shape 构建）。
 */
import { describe, it, expect, beforeAll, vi } from 'vitest'
import { registerSmlibBrepEngine } from '@faicad/faijs/brep/engine/adapters/smlib'
import { createNodePorts } from '@faicad/faijs/node'
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime'
import { getActiveBrepEngine } from '@faicad/faijs/brep/engine/registry'
import type { BrepEngineApi } from '@faicad/faijs/brep/engine/primitives'
import type { Shape } from '@faicad/faijs/shape/types'

beforeAll(async () => {
  // 与 weapp 一致：smlib 是端侧专属 BREP 引擎（cross-kernel 测试同款生产装配）。
  await registerSmlibBrepEngine()
}, 120000)

/** 链式脚本：result 是可见终端，head/eye 由独立 keepHidden 声明保留为隐藏终端。
 *  （布尔 2026-10-22 起消费输入，源不再自动保留——隐藏终端改由脚本声明。）
 *
 *  ⚠️ 2026-12-18：scale 从 head 挪到 eye。smlib 的 `kernel.boundingBox` 对
 *  **经 scale 变换过的实体**报小（球 r=10 缩 (0.9,1,1.15) 后报 z=±10.6926，实际
 *  ±11.5），于是 `subtract(head, eye)` 的结果包围盒（±11.5，正确）被后置检查判成
 *  「超出基体包围盒」。这是 smlib（deprecated 引擎）的包围盒缺陷，与延迟物化
 *  无关；本文件要测的是 defer 语义，故让基体保持未变换（未变换实体的包围盒正确），
 *  仍保留 5 条语句 + 3 个终端的结构。缺陷本身记在
 *  docs/analysis/2026-12-18-occt-smlib-api-classification.md 的「已知缺陷」一节。 */
const CHAIN_CODE = `let head = cad.sphere({ radius: 10 * MM, segments: 64 })
let eye = cad.sphere({ radius: 2 * MM, segments: 32 })
eye = cad.translate(eye, { offset: [0, 0, 5 * MM] })
eye = cad.scale(eye, { factor: [0.9, 1.0, 1.15] })
let result = cad.subtract(head, eye)
head.keepHidden()
eye.keepHidden()`

async function countMeshShape(
  code: string,
  rtOpts: Record<string, unknown>,
  execOpts?: Record<string, unknown>,
): Promise<number> {
  const engine = await getActiveBrepEngine()
  const kernel = engine.primitives as BrepEngineApi
  const spy = vi.spyOn(kernel, 'meshShape')
  try {
    const rt = createRuntime(createNodePorts(), undefined, rtOpts)
    const res = await rt.execute(code, execOpts as never)
    expect(res.failedAt, `执行失败: ${JSON.stringify(res.failedAt)}`).toBeUndefined()
    return spy.mock.calls.length
  } finally {
    spy.mockRestore()
  }
}

/** 一次执行，返回 { 结果, meshShape 次数, rt }。 */
async function runOnce(code: string, rtOpts: Record<string, unknown>, execOpts?: Record<string, unknown>) {
  const engine = await getActiveBrepEngine()
  const kernel = engine.primitives as BrepEngineApi
  const spy = vi.spyOn(kernel, 'meshShape')
  try {
    const rt = createRuntime(createNodePorts(), undefined, rtOpts)
    const res = await rt.execute(code, execOpts as never)
    expect(res.failedAt, `执行失败: ${JSON.stringify(res.failedAt)}`).toBeUndefined()
    return { res, count: spy.mock.calls.length, rt }
  } finally {
    spy.mockRestore()
  }
}

function positionsOf(shape: Shape | undefined): Float32Array | null {
  return shape && shape.positions instanceof Float32Array ? shape.positions : null
}

/** 去重后的顶点坐标集合（忽略顶点/索引枚举顺序与面缝重复顶点计数的差异）。 */
function canonicalVertexKeys(shape: Shape): string[] {
  const pos = shape.positions
  const keys = new Set<string>()
  for (let i = 0; i < pos.length; i += 3) {
    keys.add(`${pos[i]},${pos[i + 1]},${pos[i + 2]}`)
  }
  return [...keys].sort()
}

/** 三角网格表面积与包围盒对角差（用于校验三角剖分翻转/重排后的几何等价）。 */
function meshMetrics(shape: Shape): { area: number; volume: number; min: [number, number, number]; max: [number, number, number] } {
  const pos = shape.positions
  const idx = shape.indices
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < pos.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], pos[i + k])
      max[k] = Math.max(max[k], pos[i + k])
    }
  }
  let area = 0
  let volume = 0
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2]
    const bx = pos[b], by = pos[b + 1], bz = pos[b + 2]
    const cx = pos[c], cy = pos[c + 1], cz = pos[c + 2]
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    area += 0.5 * Math.hypot(nx, ny, nz)
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6
  }
  return { area, volume: Math.abs(volume), min, max }
}

describe('defer 模式：中间产物不三角化、终端各一次', () => {
  it('eager: 5 次 meshShape（sphere×2 + scale + translate + subtract）', async () => {
    const n = await countMeshShape(CHAIN_CODE, { tessellationTiming: 'eager' })
    expect(n).toBe(5)
  })

  it('defer: 3 次 meshShape == 终端数（中间链产物 0 次；拓扑命中缓存不兜底）', async () => {
    const n = await countMeshShape(CHAIN_CODE, { tessellationTiming: 'defer' })
    expect(n).toBe(3)
  })
})

describe('defer 几何与 eager 几何等价（物化参数 == eager 参数）', () => {
  it('head/eye/result 三个终端顶点集合/表面积/体积/包围盒一致', async () => {
    const eager = await runOnce(CHAIN_CODE, { tessellationTiming: 'eager' })
    const defer = await runOnce(CHAIN_CODE, { tessellationTiming: 'defer' })
    for (const name of ['head', 'eye', 'result'] as const) {
      const es = eager.res.outputs.get(name as never) as Shape
      const ds = defer.res.outputs.get(name as never) as Shape
      const e = positionsOf(es)
      const d = positionsOf(ds)
      expect(e, `${name} eager positions 缺失`).not.toBeNull()
      expect(d, `${name} defer positions 缺失（应已物化）`).not.toBeNull()
      expect(ds.indices.length, `${name} 三角形数量一致`).toBe(es.indices.length)
      expect(canonicalVertexKeys(ds), `${name} 顶点坐标集合一致`).toEqual(canonicalVertexKeys(es))
      const em = meshMetrics(es)
      const dm = meshMetrics(ds)
      expect(Math.abs(dm.area - em.area) / Math.max(1, em.area), `${name} 表面积一致`).toBeLessThan(1e-5)
      expect(Math.abs(dm.volume - em.volume) / Math.max(1, em.volume), `${name} 体积一致`).toBeLessThan(1e-5)
      for (let k = 0; k < 3; k++) {
        expect(Math.abs(dm.min[k] - em.min[k]), `${name} min[${k}]`).toBeLessThan(1e-4)
        expect(Math.abs(dm.max[k] - em.max[k]), `${name} max[${k}]`).toBeLessThan(1e-4)
      }
    }
  })

  it('defer 拓扑与 eager 同源（3 个终端全部 source=brep）', async () => {
    const eager = await runOnce(CHAIN_CODE, { tessellationTiming: 'eager' })
    const defer = await runOnce(CHAIN_CODE, { tessellationTiming: 'defer' })
    expect(defer.res.terminals.map((t) => t.id).sort()).toEqual(['eye', 'head', 'result'])
    const eagerParts = [...(eager.res.topology?.keys() ?? [])].sort()
    const deferParts = [...(defer.res.topology?.keys() ?? [])].sort()
    expect(deferParts).toEqual(eagerParts)
    for (const name of deferParts) {
      expect(defer.res.topology?.get(name)?.source).toBe('brep')
    }
  })
})

describe('topoMode off：隐藏终端不物化；getCachedOutput 按需物化且幂等', () => {
  it('隐藏终端 mesh 留空 → getCachedOutput 物化一次', async () => {
    const engine = await getActiveBrepEngine()
    const kernel = engine.primitives as BrepEngineApi
    const spy = vi.spyOn(kernel, 'meshShape')
    try {
      const rt = createRuntime(createNodePorts(), undefined, { tessellationTiming: 'defer' })
      const res = await rt.execute(CHAIN_CODE, { topology: 'off' } as never)
      expect(res.failedAt, `执行失败: ${JSON.stringify(res.failedAt)}`).toBeUndefined()
      // 可见终端 result 物化 1 次；隐藏 head/eye 不物化
      expect(spy.mock.calls.length).toBe(1)
      const headOut = res.outputs.get('head' as never) as Shape
      expect(headOut.positions.length).toBe(0)

      const got = rt.getCachedOutput('head' as never) as Shape
      expect(got.positions.length).toBeGreaterThan(0)
      expect(spy.mock.calls.length).toBe(2)
      // 幂等：二次读取不再 meshShape
      rt.getCachedOutput('head' as never)
      expect(spy.mock.calls.length).toBe(2)
    } finally {
      spy.mockRestore()
    }
  })
})

describe('topoMode brep：全部 ctx shape（含隐藏终端/非终端）物化（拓扑为全部 shape 构建）', () => {
  it('sphere + scale + box 三个命名 shape：3 次 meshShape（隐藏终端不跳过，无兜底三角化）', async () => {
    const code = `let a = cad.sphere({ radius: 5 * MM, segments: 32 })
let b = cad.scale(a, { factor: [1, 1.2, 1] })
let c = cad.box(10 * MM, 20 * MM, 30 * MM, { pnt: [0, 0, 0] })`
    // 与 'off'（只物化可见终端）对比：'brep' 物化全部 ctx shape——此处 a/b/c 全在 ctx，
    // 3 次；若走隐藏跳过/兜底会少于 3 或引入额外调用。
    const n = await countMeshShape(code, { tessellationTiming: 'defer' }, { topology: 'brep' })
    expect(n).toBe(3)
  })
})
