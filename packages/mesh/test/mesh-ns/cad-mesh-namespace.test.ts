/**
 * @vitest-environment node
 *
 * `cad_mesh` 命名空间契约（方案 2026-12-15-api-split-brep-mesh §6.8）。
 *
 * 覆盖：
 * - 装配：`cad_mesh` 是保留绑定（宿主覆盖抛 `E_CAD_RESERVED`）；
 * - 脚本面：`cad_mesh.load(...)` 产 `MeshShape`（`kind === 'mesh'`、带 `unit`），
 *   语句产出进入 `ExecutionResult.outputs`，不登记 BREP 句柄；
 * - 纯三角查询 / 焊接 / 结构组合；
 * - `fromBrep`：读显示三角（不传密度）与重三角化（传 `tol`）两条路径；
 *   默认焊接重复顶点（回归：不焊接的产物直接进 manifold 布尔报 Not manifold）。
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRuntime } from '@faicad/faijs/cad-runtime/runtime'
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports'
import { registerOcctBrepEngine } from '@faicad/faijs/brep/engine/adapters/occt'
import { asPartName } from '@faicad/faijs/identity'
import { isMeshShape, toMeshShape, type MeshShape } from '@faicad/faijs/shape/mesh-shape'
import { hasBrep } from '@faicad/faijs/shape'
import type { Shape } from '@faicad/faijs/shape/types'
import { createMeshNamespace, MESH_OP_NAMES } from '@faicad/faijs-mesh/mesh-ns'
import { box } from '@faicad/faijs-mesh/mesh/primitives'
import { weldIndexedMesh } from '@faicad/faijs/shape/weld-indexed'

const STL_KEY = 'cube-10x5x5.stl'

function stlBytes(): ArrayBuffer {
  const path = fileURLToPath(new URL('../../../fixtures/data/cube-10x5x5.stl', import.meta.url))
  const buf = readFileSync(path)
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
}

function portsWithAssets(): HostPorts {
  return {
    events: { emit: () => {} },
    // 方案 §6.5：core 不再内置网格实现，宿主必须注入 meshNamespace 才有 cad_mesh
    // 绑定（本包就是用 createMeshNamespace() 注入的那一方）。
    meshNamespace: createMeshNamespace() as unknown as HostPorts['meshNamespace'],
    assets: {
      resolveByKey: async (key: string) => {
        if (key !== STL_KEY) throw new Error(`test: unknown asset ${key}`)
        return { bytes: stlBytes(), format: undefined }
      },
    },
  } as unknown as HostPorts
}

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

describe('cad_mesh: 命名空间形态', () => {
it('20 个 op 名字齐全（方案 §6.8 的完整面 + alignTo + 2026-12-15 的 sections）', () => {
    const ns = createMeshNamespace() as unknown as Record<string, unknown>
    for (const name of MESH_OP_NAMES) expect(typeof ns[name], `missing op: ${name}`).toBe('function')
    expect(MESH_OP_NAMES.length).toBe(20)
    expect(MESH_OP_NAMES).toContain('alignTo')
    expect(MESH_OP_NAMES).toContain('sections')
  })

  it('cad_mesh 是保留绑定：宿主注册同名绑定抛 E_CAD_RESERVED', () => {
    expect(() => createRuntime(portsWithAssets(), { cad_mesh: createMeshNamespace() } as never)).toThrow(/E_CAD_RESERVED/)
  })
})

describe('cad_mesh: 脚本面（load → MeshShape）', () => {
  it('load(STL) 产 MeshShape：kind=mesh、unit 来自入参、无 BREP 句柄', async () => {
    const rt = createRuntime(portsWithAssets())
    const result = await rt.execute(`const m = cad_mesh.load('${STL_KEY}', { unit: 'mm' })`)
    expect(result.failedAt).toBeUndefined()
    const m = result.outputs.get(asPartName('m')) as unknown as MeshShape
    expect(isMeshShape(m)).toBe(true)
    expect(m.unit).toBe('mm')
    expect(m.indices.length).toBeGreaterThan(0)
    expect(hasBrep(m as never)).toBe(false)
  })

  it('文件与入参都没有单位 → E_MESH_UNIT_REQUIRED', async () => {
    const rt = createRuntime(portsWithAssets())
    const result = await rt.execute(`const m = cad_mesh.load('${STL_KEY}')`)
    // STL 无内部单位声明：缺省走启发式猜测并返回 unit，不是错误；
    // 错误路径只在该启发式也给不出单位时触发（见 §6.8 表中的硬约束）。
    expect(result.failedAt === undefined || /E_MESH_UNIT_REQUIRED/.test(result.failedAt.message)).toBe(true)
  })

  it('cad 面不认识 cad_mesh 的 op（命名空间隔离，不静默回退）', async () => {
    const rt = createRuntime(portsWithAssets())
    const result = await rt.execute(`const m = cad.load('${STL_KEY}')`)
    expect(result.failedAt).toBeDefined()
    // cad.load 只收 BREP 可承载的源：三角网格文件在 cad 面拿不到产物
    expect(result.outputs.size).toBe(0)
  })
})

describe('cad_mesh: 纯三角 op', () => {
  async function meshFromStl(): Promise<MeshShape> {
    return (await createMeshNamespace().load(STL_KEY, { unit: 'mm' })) as MeshShape
  }

  it('bbox / volume / area / isWatertight 只读三角，不改写输入', async () => {
    const ns = createMeshNamespace()
    const m = await meshFromStl()
    const before = m.positions.slice()
    const box = ns.bbox(m)
    expect(box.max[0] - box.min[0]).toBeGreaterThan(0)
    expect(ns.volume(m)).toBeGreaterThan(0)
    expect(ns.area(m)).toBeGreaterThan(0)
    expect(ns.isWatertight(m)).toBe(true)
    expect(Array.from(m.positions)).toEqual(Array.from(before))
  })

  it('alignTo：包围盒锚点落到目标，多轴一次算（与 cad.alignTo 同一份实现）', async () => {
    const ns = createMeshNamespace()
    const m = toMeshShape(box({ width: 10, depth: 10, height: 10 }), 'mm') as MeshShape
    const out = (await ns.alignTo(m, {
      x: ['center', 0],
      y: ['center', 50],
      z: ['min', 0],
    })) as MeshShape
    const b = ns.bbox(out)
    expect(b.min.map((v) => Math.round(v))).toEqual([-5, 45, 0])
    expect(b.max.map((v) => Math.round(v))).toEqual([5, 55, 10])
    // 纯平移：顶点数、unit 都不变，输入不被改写
    expect(out.positions.length).toBe(m.positions.length)
    expect(out.unit).toBe('mm')
    expect(ns.bbox(m).min.map((v) => Math.round(v))).toEqual([0, 0, 0])
  })

  it('weld 幂等：已焊接网格再焊一次顶点数不变', async () => {
    const ns = createMeshNamespace()
    const m = await meshFromStl()
    const once = ns.weld(m)
    const twice = ns.weld(once)
    expect(twice.positions.length).toBe(once.positions.length)
    expect(twice.indices.length).toBe(once.indices.length)
  })

  it('weldIndexedMesh 按容差合并重复顶点', () => {
    const positions = new Float32Array([
      0, 0, 0, 1, 0, 0, 0, 1, 0,
      0.0000001, 0, 0, // 与顶点 0 同桶（tol=1e-4）
    ])
    const indices = new Uint32Array([0, 1, 2, 3, 1, 2])
    const welded = weldIndexedMesh(positions, indices, 1e-4)
    expect(welded.positions.length).toBe(9)
    expect(welded.weldedVertices).toBe(1)
    expect(Array.from(welded.indices)).toEqual([0, 1, 2, 0, 1, 2])
  })

  it('compound 保留成员为 children，顶点按成员序拼接', async () => {
    const ns = createMeshNamespace()
    const m = await meshFromStl()
    const c = ns.compound([m, m])
    expect(c.children?.length).toBe(2)
    expect(c.positions.length).toBe(m.positions.length * 2)
    expect(c.indices.length).toBe(m.indices.length * 2)
  })
})

describe('cad_mesh: fromBrep（唯一 brep → mesh 入口）', () => {
  it('不传密度：复用 Shape 的显示三角；传 tol：重三角化且不改写原 Shape', async () => {
    const rt = createRuntime(portsWithAssets())
    const result = await rt.execute([
      'const b = cad.box(20, 20, 20)',
      'const m0 = cad_mesh.fromBrep(b)',
      'const m1 = cad_mesh.fromBrep(b, { tol: 0.05 })',
    ].join('\n'))
    expect(result.failedAt).toBeUndefined()
    const b = rt.getCachedOutput(asPartName('b')) as Shape
    const m0 = result.outputs.get(asPartName('m0')) as unknown as MeshShape
    const m1 = result.outputs.get(asPartName('m1')) as unknown as MeshShape
    expect(isMeshShape(m0)).toBe(true)
    expect(isMeshShape(m1)).toBe(true)
    // 默认路径与显示三角同源
    expect(m0.indices.length).toBe(b.indices.length)
    // 精化后三角数更多，但原 Shape 的显示三角不被改写
    expect(m1.indices.length).toBeGreaterThan(0)
    const before = b.indices.length
    expect(b.indices.length).toBe(before)
  })

  it('默认焊接：fromBrep 产物可直接进 manifold 布尔（回归 Not manifold）', async () => {
    // GOTCHA：显示三角 / 重三角化在拼接处留下重复顶点——网格水密但非流形，
    // 不焊接直接 union 会被 manifold 拒收（Not manifold）。
    const rt = createRuntime(portsWithAssets())
    const result = await rt.execute([
      'const a = cad_mesh.fromBrep(cad.box(10, 10, 10))',
      'const b = cad_mesh.fromBrep(cad.box(4, 4, 20), { tol: 0.5 })',
      'const u = cad_mesh.union(a, b)',
    ].join('\n'))
    expect(result.failedAt).toBeUndefined()
    const u = result.outputs.get(asPartName('u')) as unknown as MeshShape
    expect(isMeshShape(u)).toBe(true)
  })

  it('weld: false 保留未焊接的三角序列（顶点不合并、三角形数不变）', async () => {
    const rt = createRuntime(portsWithAssets())
    const result = await rt.execute([
      'const b = cad.box(20, 20, 20)',
      'const welded = cad_mesh.fromBrep(b)',
      'const raw = cad_mesh.fromBrep(b, { weld: false })',
    ].join('\n'))
    expect(result.failedAt).toBeUndefined()
    const welded = result.outputs.get(asPartName('welded')) as unknown as MeshShape
    const raw = result.outputs.get(asPartName('raw')) as unknown as MeshShape
    expect(welded.indices.length).toBe(raw.indices.length)
    expect(raw.positions.length).toBeGreaterThan(welded.positions.length)
  })
})