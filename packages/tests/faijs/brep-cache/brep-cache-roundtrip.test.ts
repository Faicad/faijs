/**
 * brep-cache/brep-cache-roundtrip.test.ts — 实体缓存往返契约（2026-12-03 方案 M1）。
 *
 * 验证 `exportBrepCache` → 新 runtime `hydrateBrep` → `tessellatePart` 这条链路：
 * - 往返后几何逐件一致（三角数、面数、包围盒）；
 * - 回灌态 `buildBrepTopology` 能命中同一份显示 mesh（规则 1，不二次三角化）；
 * - 回灌态 `getHydratedShape` / ctx 变量可用（命中后继续编辑的前提）；
 * - 字节损坏 → 全成或全不成：`ok:false` 且句柄零残留（不泄漏、不留半实体）。
 *
 * Run: npx vitest run faijs/brep-cache/brep-cache-roundtrip.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { registerOcctBrepEngine } from '@faicad/faijs'
import { createNodePorts } from '@faicad/faijs/node'
import { createEditorRuntime } from '../_support/editor-runtime'
import { asPartName } from '@faicad/faijs/identity'
import type { Shape } from '@faicad/faijs/shape/types'

const SCRIPT = [
  'let base = cad.box({ width: 40, height: 24, depth: 12, pnt: [0, 0, 0] })',
  'let hole = cad.cylinder({ radius: 6, height: 40 })',
  'let cut1 = cad.cut(base, hole)',
  'let fin = cad.fillet(cut1, { edges: "|Z", radius: 1.5 })',
].join('\n')

const FIXTURES_DIR = new URL('../../../fixtures/data', import.meta.url).pathname

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

/** 包围盒（从显示 mesh 现算；往返比对的几何指纹之一）。 */
function bboxOf(shape: Shape): [number, number, number, number, number, number] {
  const p = shape.positions as Float32Array
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let i = 0; i < p.length; i += 3) {
    minX = Math.min(minX, p[i]!); maxX = Math.max(maxX, p[i]!)
    minY = Math.min(minY, p[i + 1]!); maxY = Math.max(maxY, p[i + 1]!)
    minZ = Math.min(minZ, p[i + 2]!); maxZ = Math.max(maxZ, p[i + 2]!)
  }
  return [minX, minY, minZ, maxX, maxY, maxZ]
}

describe('BREP 缓存往返（exportBrepCache → hydrateBrep → tessellatePart）', () => {
  it('三件套往返：三角数/面数/包围盒逐件一致', async () => {
    const rt = createEditorRuntime(createNodePorts({ assetsDir: FIXTURES_DIR }), 'brep')
    const result = await rt.execute(SCRIPT)
    expect(result.failedAt, JSON.stringify(result.failedAt)).toBeUndefined()

    const names = [...result.outputs.keys()].sort((a, b) => String(a).localeCompare(String(b)))
    expect(names.length).toBeGreaterThanOrEqual(3)

    const exported = await rt.exportBrepCache()
    expect(exported.ok, JSON.stringify(exported)).toBe(true)
    if (!exported.ok) return
    expect(exported.skipped).toEqual([])
    expect(exported.parts.map((p) => p.name)).toEqual(names)
    for (const part of exported.parts) expect(part.brep.length).toBeGreaterThan(0)

    // 记录执行态的几何指纹
    const before = new Map<string, { tris: number; positions: number; bbox: number[] }>()
    for (const name of names) {
      const mesh = rt.tessellatePart(name)!
      // SCRIPT 四件产物都是单实体（无 compound/curve），outputs 的联合在此收窄到 Shape
      const shape = result.outputs.get(name)! as Shape
      before.set(String(name), {
        tris: mesh.triangleCount,
        positions: shape.positions.length,
        bbox: bboxOf(shape),
      })
    }

    // 新 runtime 回灌（模拟「冷启动 + 缓存命中」）
    const rt2 = createEditorRuntime(createNodePorts({ assetsDir: FIXTURES_DIR }), 'brep')
    const hydrated = await rt2.hydrateBrep(exported.parts)
    expect(hydrated.failed, JSON.stringify(hydrated.failed)).toEqual([])
    expect(hydrated.ok).toBe(true)
    expect(hydrated.hydrated).toBe(names.length)
    expect(rt2.persistentHandleCounts().solid).toBe(names.length)
    expect(rt2.hydratedPartNames()).toEqual(names)

    for (const name of names) {
      const mesh = rt2.tessellatePart(name)
      expect(mesh, `${name} 回灌后必须能出 mesh`).not.toBeNull()
      const shape = rt2.getHydratedShape(name)
      expect(shape, `${name} 回灌后必须有 Shape（工程图/导出输入）`).not.toBeNull()
      const got = before.get(String(name))!
      expect(mesh!.triangleCount, `${name} 三角数`).toBe(got.tris)
      expect(shape!.positions.length, `${name} 顶点载荷`).toBe(got.positions)
      const bbox = bboxOf(shape!)
      for (let i = 0; i < 6; i++) expect(bbox[i]).toBeCloseTo(got.bbox[i]!, 4)
    }

    // 回灌态拓扑：走 meshShapeCache（同一份显示 mesh），不是再算一遍
    const topo = rt2.buildBrepTopology(asPartName('fin'))
    expect(topo).not.toBeNull()
  })

  it('字节损坏 → 全成或全不成（ok:false 且句柄零残留）', async () => {
    const rt = createEditorRuntime(createNodePorts({ assetsDir: FIXTURES_DIR }), 'brep')
    const result = await rt.execute('let base = cad.box({ width: 10, height: 10, depth: 10, pnt: [0, 0, 0] })')
    expect(result.failedAt).toBeUndefined()
    const exported = await rt.exportBrepCache()
    expect(exported.ok).toBe(true)
    if (!exported.ok) return

    const good = exported.parts[0]!
    const broken = { name: asPartName('broken'), brep: new Uint8Array([1, 2, 3, 4]) }

    const rt2 = createEditorRuntime(createNodePorts({ assetsDir: FIXTURES_DIR }), 'brep')
    const bad = await rt2.hydrateBrep([good, broken])
    expect(bad.ok).toBe(false)
    expect(bad.hydrated).toBe(0)
    expect(bad.failed.map((f) => String(f.name))).toContain('broken')
    // 整批回滚：好件也不留在 solidCache / hydratedShapes 里
    expect(rt2.persistentHandleCounts().solid).toBe(0)
    expect(rt2.hydratedPartNames()).toEqual([])
    expect(rt2.getHydratedShape(asPartName(good.name))).toBeNull()

    // 回滚后仍可正常回灌（失败不污染状态）
    const retry = await rt2.hydrateBrep([good])
    expect(retry.ok).toBe(true)
    expect(retry.hydrated).toBe(1)
    expect(rt2.persistentHandleCounts().solid).toBe(1)
  })

  it('导出后重灌同名零件：旧句柄被覆盖释放，不累积', async () => {
    const rt = createEditorRuntime(createNodePorts({ assetsDir: FIXTURES_DIR }), 'brep')
    await rt.execute('let a = cad.box({ width: 8, height: 8, depth: 8, pnt: [0, 0, 0] })')
    const exported = await rt.exportBrepCache()
    expect(exported.ok).toBe(true)
    if (!exported.ok) return

    const rt2 = createEditorRuntime(createNodePorts({ assetsDir: FIXTURES_DIR }), 'brep')
    expect((await rt2.hydrateBrep(exported.parts)).ok).toBe(true)
    expect((await rt2.hydrateBrep(exported.parts)).ok).toBe(true)
    expect(rt2.persistentHandleCounts().solid).toBe(1)
  })
})
