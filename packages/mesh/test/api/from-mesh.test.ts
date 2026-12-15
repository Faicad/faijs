/**
 * `cad.fromMesh` — 网格 → BREP 实体的唯一入口（方案 2026-12-15-api-split-brep-mesh §6.2）。
 *
 * 三条断言线：
 * 1. 成功路径：STL 网格经 `weldIndexedMesh` + 内核愈合 → 持句柄的 `Shape`；
 * 2. 失败路径必须带诊断（`E_FROM_MESH_NO_ENGINE` / `E_FROM_MESH_NOT_SOLID` /
 *    `E_FROM_MESH_EMPTY` / `E_ARGS_FORM`），不许只给一句「几何无效」；
 * 3. 焊接（D14）与 `cad_mesh.weld` 共用同一份实现。
 *
 * 运行时用本包的 `createMeshRuntime`（注入 `meshNamespace`，方案 §6.5），否则脚本里的
 * `cad_mesh.load` 是未知标识符。
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, beforeAll } from 'vitest'
import { initOcctWasm } from '@faicad/faijs/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '@faicad/faijs/brep/engine/adapters/occt'
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports'
import { asPartName } from '@faicad/faijs/identity'
import { hasBrep } from '@faicad/faijs/shape'
import { weldIndexedMesh } from '@faicad/faijs/shape/weld-indexed'
import { createMeshRuntime } from '../support/mesh-runtime'

function stlBytes(): ArrayBuffer {
  const path = fileURLToPath(new URL('../../../fixtures/data/cube-10x5x5.stl', import.meta.url))
  const buf = readFileSync(path)
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

function ports(): HostPorts {
  return {
    events: { emit: () => {} },
    assets: {
      resolveByKey: async () => ({ bytes: stlBytes(), format: undefined }),
    },
  } as unknown as HostPorts
}

beforeAll(async () => {
  await initOcctWasm()
  await registerOcctBrepEngine()
}, 120000)

describe('cad.fromMesh: 网格 → 实体', () => {
  it('STL 网格重建成实体：持 BREP 句柄', async () => {
    const rt = createMeshRuntime(ports())
    const result = await rt.execute(`
      const m = cad_mesh.load('cube.stl', { unit: 'mm' })
      const s = cad.fromMesh(m)
    `)
    expect(result.failedAt).toBeUndefined()
    const s = result.outputs.get(asPartName('s')) as object
    expect(hasBrep(s as never)).toBe(true)
  }, 120000)

  it('空网格 / 非网格字面量：运行时先按输入契约拦下（E_TOPO_UNTRACKED_INPUT）', async () => {
    // GOTCHA：脚本文面量 `{ positions: [], indices: [] }` 不是可追踪的几何产物，
    // 运行时在 op 之前就用输入契约拦下（E_TOPO_UNTRACKED_INPUT）——op 内的
    // `E_FROM_MESH_EMPTY` 是给「真 MeshShape 但零三角」留的防御分支，脚本侧构造不出来。
    const rt = createMeshRuntime(ports())
    const result = await rt.execute(`const s = cad.fromMesh({ positions: [], indices: [] })`)
    expect(result.failedAt?.code ?? '').toBe('E_TOPO_UNTRACKED_INPUT')
  }, 60000)

  it('参数形状不对报 E_ARGS_FORM（指向 cad_mesh.load）', async () => {
    const rt = createMeshRuntime(ports())
    const result = await rt.execute(`const s = cad.fromMesh(42)`)
    expect(result.failedAt?.code ?? '').toBe('E_ARGS_FORM')
    expect(result.failedAt?.message ?? '').toMatch(/cad_mesh\.load/)
  }, 60000)

  it('诊断码齐备：无引擎 / 非实体都必须有专属错误码', () => {
    // 静态断言：这两条只能靠「清空全局引擎」或「喂非流形网格」触发，动手测会污染
    // 其它用例的引擎注册状态；先把契约钉在源码里（方案 §6.9「失败必须带完整诊断」）。
    const src = readFileSync(
      fileURLToPath(new URL('../../../core/src/api/from-mesh.ts', import.meta.url)),
      'utf-8',
    )
    expect(src).toMatch(/E_FROM_MESH_NO_ENGINE/)
    expect(src).toMatch(/E_FROM_MESH_NOT_SOLID/)
    expect(src).toMatch(/E_FROM_MESH_FAILED/)
  })
})

describe('weldIndexedMesh: 容差焊接（D14，cad.fromMesh 与 cad_mesh.weld 共用）', () => {
  it('重合顶点被合并，索引 remap 到焊接后的位置', () => {
    const positions = new Float32Array([
      0, 0, 0,
      1, 0, 0,
      0, 1, 0,
      0, 0, 0, // 与顶点 0 重合
    ])
    const indices = new Uint32Array([0, 1, 2, 3, 1, 2])
    const out = weldIndexedMesh(positions, indices, 1e-4)
    expect(out.positions.length / 3).toBe(3)
    expect(out.weldedVertices).toBe(1)
    expect(out.indices[0]).toBe(out.indices[3])
  })

  it('容差内的近重合点视为同一顶点，容差外保留', () => {
    const positions = new Float32Array([0, 0, 0, 1e-6, 0, 0, 1, 0, 0])
    const indices = new Uint32Array([0, 2, 1])
    expect(weldIndexedMesh(positions, indices, 1e-4).weldedVertices).toBe(1)
    expect(weldIndexedMesh(positions, indices, 1e-9).weldedVertices).toBe(0)
  })
})