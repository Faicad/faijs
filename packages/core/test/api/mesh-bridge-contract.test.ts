/**
 * @vitest-environment node
 *
 * core 侧的网格↔BREP 契约（方案 2026-12-15-api-split-brep-mesh §6.2 / D14 / §6.5）。
 *
 * 分工是这样的：网格 op 的端到端用例跟着实现搬去了 `packages/mesh`，但下面这三样
 * **归 core**，用例必须留在这里，否则「core 自己的契约只有别的包在测」：
 * - `cad.fromMesh`（跨界边之一，`cad` 面的入参契约）；
 * - `weldIndexedMesh`（D14：`cad.fromMesh` 与 `cad_mesh.weld` 共用同一份焊接）；
 * - `mesh-op-bridge`（§6.5：网格 op 元数据与 ctx 协议，宿主注入 `meshNamespace` 靠它）。
 *
 * 成功路径要内核 + STL fixture，放在 `packages/mesh/test/api/from-mesh.test.ts`；这里只钉
 * core 单方面就能验证的部分，不依赖网格包。
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { dualOpMetaOf } from '../../src/define-op'
import { hasBrep } from '../../src/shape'
import { weldIndexedMesh } from '../../src/shape/weld-indexed'
import {
  MESH_OP_META,
  meshOp,
  hasMeshOp,
  getMeshOpCtx,
  setMeshOpCtxProvider,
  defaultTessellate,
} from '../../src/cad-runtime/mesh-op-bridge'
import { fromMesh, type FromMeshOptions } from '../../src/api/from-mesh'

function ports(): HostPorts {
  return { events: { emit: () => {} } } as unknown as HostPorts
}

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

describe('cad.fromMesh: 入参契约（不依赖网格包）', () => {
  it('非网格入参 → E_ARGS_FORM，提示指向 cad_mesh.load', async () => {
    const rt = createRuntime(ports())
    const result = await rt.execute(`const s = cad.fromMesh(42)`)
    expect(result.failedAt?.code).toBe('E_ARGS_FORM')
    expect(result.failedAt?.message).toMatch(/cad_mesh\.load/)
  }, 60000)

  it('op 元数据：只有 BREP 引擎，登记名 imported:<i>', () => {
    const meta = dualOpMetaOf(fromMesh)
    expect(meta?.kind).toBe('dual-op')
    expect(meta?.name).toBe('fromMesh')
    expect(meta?.engines).toEqual(['occt', 'brepkit'])
    expect(meta?.naming?.kind).toBe('construct')
  })

  it('options 类型面：unit / tol / heal 三项', () => {
    const opts: FromMeshOptions = { unit: 'mm', tol: 1e-4, heal: false }
    expect(Object.keys(opts).sort()).toEqual(['heal', 'tol', 'unit'])
  })

  it('TS 调用面：手搓立方体网格 → 持 BREP 句柄的实体（不经过网格包）', async () => {
    // 8 顶点 / 12 三角形的 10 mm 立方体：足够让内核 importStl + 愈合出闭合实体。
    const p = [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 10, 10, 0, 10, 10, 10, 10, 0, 10, 10]
    const i = [
      0, 2, 1, 0, 3, 2, // -Z
      4, 5, 6, 4, 6, 7, // +Z
      0, 1, 5, 0, 5, 4, // -Y
      1, 2, 6, 1, 6, 5, // +X
      2, 3, 7, 2, 7, 6, // +Y
      3, 0, 4, 3, 4, 7, // -X
    ]
    const shape = await fromMesh(
      { positions: Float32Array.from(p), indices: Uint32Array.from(i), unit: 'mm' },
      { tol: 1e-5 },
    )
    expect(hasBrep(shape)).toBe(true)
  }, 120000)
})

describe('defaultTessellate: 缺省网格 ctx 的密度契约', () => {
  it('按 { tol, angular } 重新三角化副本，原 Shape 的三角不被改写', async () => {
    const rt = createRuntime(ports())
    const r = await rt.execute(`const s = cad.box(20 * MM, 20 * MM, 20 * MM)\nreturn { shape: s }`)
    const src = [...r.outputs.values()][0] as unknown as { positions: ArrayLike<number>; indices: ArrayLike<number> }
    expect(src).toBeDefined()
    const beforePos = Array.from(src.positions)
    const copy = defaultTessellate(src as never, { tol: 0.1, angular: 0.2 })
    expect(copy).not.toBe(src)
    expect(copy.positions.length).toBeGreaterThan(0)
    expect(copy.indices.length % 3).toBe(0)
    // 副本是新的三角缓冲；原 Shape 的载荷一个数都不变
    expect(Array.from(src.positions)).toEqual(beforePos)
  }, 120000)
})

describe('weldIndexedMesh: 容差焊接（D14 单点实现）', () => {
  it('重合顶点合并，索引 remap 到焊接后的位置', () => {
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0])
    const indices = new Uint32Array([0, 1, 2, 3, 1, 2])
    const out = weldIndexedMesh(positions, indices, 1e-4)
    expect(out.positions.length / 3).toBe(3)
    expect(out.weldedVertices).toBe(1)
    expect(out.indices[0]).toBe(out.indices[3])
  })

  it('容差内合并、容差外保留', () => {
    const positions = new Float32Array([0, 0, 0, 1e-6, 0, 0, 1, 0, 0])
    const indices = new Uint32Array([0, 2, 1])
    expect(weldIndexedMesh(positions, indices, 1e-4).weldedVertices).toBe(1)
    expect(weldIndexedMesh(positions, indices, 1e-9).weldedVertices).toBe(0)
  })
})

describe('mesh-op-bridge: 网格 op 协议（core 侧只有协议，没有实现）', () => {
  it('hasMeshOp 只认挂了 MESH_OP_META 的函数：cad 面 → false，网格命名空间 → true', () => {
    // cad 面的 op 是 defineOp 包裹的 dual-op（标记挂在 DUAL_OP_META 上），不是网格 op
    expect(hasMeshOp({ fromMesh } as unknown as Record<string, unknown>)).toBe(false)
    const fakeMeshNs = { load: meshOp('load', async () => 'mesh'), bbox: meshOp('bbox', () => 0) }
    expect(hasMeshOp(fakeMeshNs)).toBe(true)
    // 裸函数（没打标记）不算网格 op
    expect(hasMeshOp({ plain: () => 0 })).toBe(false)
  })

  it('meshOp 只打标记，不改函数行为、不带实现体', () => {
    const fn = meshOp('probe', (x: number) => x * 2)
    expect(fn(21)).toBe(42)
    expect((fn as unknown as Record<symbol, { name: string }>)[MESH_OP_META].name).toBe('probe')
    expect(typeof MESH_OP_META).toBe('symbol')
  })

  it('ctx 由宿主注入：未注入退化为缺省 tessellate，注入后读得到', () => {
    const prev = getMeshOpCtx()
    // 没注入 provider 时也一定有可用 ctx（缺省 tessellate），网格 op 不必判空
    expect(typeof getMeshOpCtx().tessellate).toBe('function')

    const injected = { tessellate: defaultTessellate }
    setMeshOpCtxProvider(() => injected)
    expect(getMeshOpCtx()).toBe(injected)
    // 还原，避免污染同进程其它用例
    setMeshOpCtxProvider(() => prev)
  })
})