/**
 * view-parts — 多零件多视图数值投影（projectPartsPolylines）契约测试
 *
 * 方案：docs/plans/native-port/2026-11-27-mobile-drawing-local-design.md §4.4
 * 对齐 gateway project-sheet.ts：容器展开 + 引用去重 + 折线拼接 + viewBox 并集一次 margin；
 * 零回退（mesh-only / 空容器整体抛错）。
 *
 * Run: npx vitest run test/api/view/view-parts.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../../src/cad-runtime/runtime'
import type { HostPorts } from '../../../src/cad-runtime/ports'
import { initOcctWasm } from '../../../src/occt-kernel/occtKernel'
import { projectPartsPolylines, type ShapeLike } from '../../../src/api/view/view-parts'
import { projectViewPolylines } from '../../../src/api/view/view-projection'
import { compound, solid } from '../../../src/shape'
import type { Shape } from '../../../src/mesh/types'
import { createApiNamespaceWithEditorOps } from '../../support/editor-ops'

function defaultPorts(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

describe('projectPartsPolylines：多零件拼接契约', () => {
  let rt: CadRuntime

  beforeAll(async () => {
    await initOcctWasm()
    rt = new CadRuntime(defaultPorts(), 'auto', { cad: createApiNamespaceWithEditorOps() })
    await rt.execute('let warmup = cad.box(1, 1, 1, { centered: true })')
  }, 120000)

  async function shapeOf(code: string, name: string): Promise<Shape> {
    const res = await rt.execute(code)
    expect(res.failedAt?.message ?? 'no failure').toBe('no failure')
    return res.outputs.get(name as never) as Shape
  }

  it('两个分离零件（x=0 / x=100）同视图：折线条数 = 各自之和，bbox 横跨两者，viewBox 只外扩一次 margin', async () => {
    const a = await shapeOf('let pa = cad.box(10, 10, 10, { centered: true })', 'pa')
    // 用脚本 translate 生成真正平移的零件（保留 BREP 句柄；spread 复制会丢槽）。
    const shifted = await shapeOf(
      'let pb0 = cad.box(10, 10, 10, { centered: true })\nlet pb = cad.translate(pb0, { offset: [100, 0, 0] })',
      'pb',
    )
    const merged = projectPartsPolylines([a, shifted], ['front'])
    expect(merged).toHaveLength(1)
    const pa = projectViewPolylines(a, 'front')
    const pb = projectViewPolylines(shifted, 'front')
    expect(merged[0]!.visible.length).toBe(pa.visible.length + pb.visible.length)
    expect(merged[0]!.hidden.length).toBe(pa.hidden.length + pb.hidden.length)
    expect(merged[0]!.bbox[0]).toBeLessThanOrEqual(0)
    expect(merged[0]!.bbox[2]).toBeGreaterThanOrEqual(100)
    // 单 margin：merged viewBox 左边界 = min(a.left, b.left) - 1
    const vb = merged[0]!.viewBox.split(/\s+/).map(Number)
    expect(vb[0]).toBeCloseTo(Math.min(pa.bbox[0], pb.bbox[0]) - 1, 4)
  })

  it('容器展开 + 引用去重：makeCompound([a, b, a]) 只投两次', async () => {
    const a = await shapeOf('let ca = cad.box(6, 6, 6, { centered: true })', 'ca')
    const b = await shapeOf('let cb = cad.box(7, 7, 7, { centered: true })', 'cb')
    const c = compound([a, b, a] as ShapeLike[])
    const merged = projectPartsPolylines([c], ['front'])
    const direct = projectPartsPolylines([a, b], ['front'])
    expect(merged[0]!.visible.length).toBe(direct[0]!.visible.length)
    expect(merged[0]!.hidden.length).toBe(direct[0]!.hidden.length)
    expect(merged[0]!.viewBox).toBe(direct[0]!.viewBox)
  })

  it('展开后为空 → 抛错（no projectable part）', async () => {
    const c = compound([] as ShapeLike[])
    expect(() => projectPartsPolylines([c], ['front'])).toThrow(/no projectable part/)
    expect(() => projectPartsPolylines([], ['front'])).toThrow(/no projectable part/)
  })

  it('某零件 mesh-only → 整体抛错（不跳过，E_BREP_ONLY_INPUT）', async () => {
    const a = await shapeOf('let da = cad.box(6, 6, 6, { centered: true })', 'da')
    const bare = solid({
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    })
    expect(() => projectPartsPolylines([a, bare], ['front'])).toThrow(/E_BREP_ONLY_INPUT/)
  })

  it('views 顺序保持；方向对象 → view 拼 x,y,z', async () => {
    const a = await shapeOf('let ea = cad.box(4, 4, 4, { centered: true })', 'ea')
    const views = ['front', 'top', 'iso', { dir: [1, 0, 0] }] as const
    const merged = projectPartsPolylines([a], [...views])
    expect(merged).toHaveLength(4)
    expect(merged.map((v) => v.view)).toEqual(['front', 'top', 'iso', '1,0,0'])
  })

  it('margin 选项透传到各零件的 viewBox（折线不变）', async () => {
    const a = await shapeOf('let ma = cad.box(8, 8, 8, { centered: true })', 'ma')
    const small = projectPartsPolylines([a], ['front'], { margin: 1 })
    const large = projectPartsPolylines([a], ['front'], { margin: 5 })
    expect(small[0]!.visible).toEqual(large[0]!.visible)
    expect(small[0]!.bbox).toEqual(large[0]!.bbox)
    const vb = large[0]!.viewBox.split(/\s+/).map(Number)
    expect(vb[2]! - (small[0]!.viewBox.split(/\s+/).map(Number)[2] ?? 0)).toBeCloseTo(8, 6)
  })

  it('各视图的折线与单零件 projectViewPolylines 逐点相等', async () => {
    const a = await shapeOf('let fa = cad.box(9, 11, 13, { centered: true })', 'fa')
    const merged = projectPartsPolylines([a], ['front', 'iso'])
    for (let i = 0; i < merged.length; i++) {
      const single = projectViewPolylines(a, ['front', 'iso'][i] as 'front' | 'iso')
      expect(merged[i]!.visible).toEqual(single.visible)
      expect(merged[i]!.hidden).toEqual(single.hidden)
      expect(merged[i]!.viewBox).toBe(single.viewBox)
    }
  })
})
