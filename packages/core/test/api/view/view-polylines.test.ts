/**
 * view-polylines — 数值投影 API（projectViewPolylines）契约测试
 *
 * 核心不变量：数值折线 == parse(SVG d 串) **精确相等**（同一量化口径 4dp）；
 * SVG 快照零改动（本文件不碰 projectViewSvg 的既有断言）。
 *
 * Run: npx vitest run test/api/view/view-polylines.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../../src/cad-runtime/runtime'
import type { HostPorts } from '../../../src/cad-runtime/ports'
import { initOcctWasm } from '../../../src/occt-kernel/occtKernel'
import {
  projectViewPolylines,
  projectViewSvg,
  DEFAULT_VIEW_MARGIN,
} from '../../../src/api/view/view-projection'
import { solid } from '../../../src/shape'
import type { Shape } from '../../../src/shape/types'
import { createApiNamespaceWithEditorOps } from '../../support/editor-ops'

function defaultPorts(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

/** 解析 d 串为扁平点列（与 3d_editor 的 parsePolylinePath 同口径）。 */
function parsePath(d: string): number[] {
  const nums = d.match(/[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?/g)
  if (!nums) return []
  const out: number[] = []
  for (let i = 0; i + 1 < nums.length; i += 2) out.push(Number(nums[i]), Number(nums[i + 1]))
  return out
}

/** Point2d[][] → 扁平点列（x,y 交替）。 */
function flatten(polys: readonly (readonly (readonly [number, number])[])[]): number[] {
  const out: number[] = []
  for (const poly of polys) for (const [x, y] of poly) out.push(x, y)
  return out
}

/** 一组 d 串 → 扁平点列。 */
function pathsFlat(ds: readonly string[]): number[] {
  return ds.flatMap(parsePath)
}

describe('projectViewPolylines：数值折线 == SVG d 串（精确相等）', () => {
  let rt: CadRuntime

  beforeAll(async () => {
    await initOcctWasm()
    rt = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
  }, 120000)

  async function shapeOf(code: string, name: string): Promise<Shape> {
    const res = await rt.execute(code)
    expect(res.failedAt?.message ?? 'no failure').toBe('no failure')
    const s = res.outputs.get(name as never) as Shape
    expect(s).toBeDefined()
    return s
  }

  it('box 三视图：数值折线与 SVG 直线端点逐点相等，viewBox 一致（4dp 内）', async () => {
    const part = await shapeOf('let box0 = cad.box(10, 20, 30, { pnt: [-5, -10, -15] })', 'box0')
    for (const view of ['front', 'top', 'right', 'iso'] as const) {
      const numeric = projectViewPolylines(part, view)
      const svg = projectViewSvg(part, view, { pmi: false })
      // box 的每条投影曲线都是直线：数值折线 = 2 点线段，与 SVG 的 M/L 端点一致
      expect(flatten(numeric.visible)).toEqual(pathsFlat(svg.paths.visible))
      expect(flatten(numeric.hidden)).toEqual(pathsFlat(svg.paths.hidden))
      const a = numeric.viewBox.split(/\s+/).map(Number)
      const b = svg.viewBox.split(/\s+/).map(Number)
      expect(a.length).toBe(4)
      for (let i = 0; i < 4; i += 1) expect(a[i]!).toBeCloseTo(b[i]!, 3)
    }
  })

  it('圆柱 iso：hidden 组非空，条数与 SVG paths.hidden 相同', async () => {
    const part = await shapeOf('let cyl0 = cad.cylinder(10, 30, { pnt: [0, 0, -15] })', 'cyl0')
    const numeric = projectViewPolylines(part, 'iso')
    const svg = projectViewSvg(part, 'iso', { pmi: false })
    expect(numeric.hidden.length).toBeGreaterThan(0)
    expect(numeric.hidden.length).toBe(svg.paths.hidden.length)
    expect(numeric.visible.length).toBe(svg.paths.visible.length)
  })

  it('mesh-only 输入 → 抛 E_BREP_ONLY_INPUT（文本与 projectViewSvg 相同）', () => {
    const bare = solid({
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    })
    let numericMsg = ''
    let svgMsg = ''
    try { projectViewPolylines(bare, 'front') } catch (e) { numericMsg = String(e) }
    try { projectViewSvg(bare, 'front') } catch (e) { svgMsg = String(e) }
    expect(numericMsg).toContain('E_BREP_ONLY_INPUT')
    expect(svgMsg).toContain('E_BREP_ONLY_INPUT')
    expect(numericMsg).toBe(svgMsg)
  })

  it('退化折线（采样失败曲线）被丢弃：所有返回折线点数 >= 2', async () => {
    const part = await shapeOf('let box1 = cad.box(5, 5, 5, { pnt: [-2.5, -2.5, -2.5] })', 'box1')
    const numeric = projectViewPolylines(part, 'iso')
    for (const poly of [...numeric.visible, ...numeric.hidden]) {
      expect(poly.length).toBeGreaterThanOrEqual(2)
    }
  })

  it('margin 只改 viewBox，不改折线坐标', async () => {
    const part = await shapeOf('let box2 = cad.box(8, 8, 8, { pnt: [-4, -4, -4] })', 'box2')
    const a = projectViewPolylines(part, 'front', { margin: 1 })
    const b = projectViewPolylines(part, 'front', { margin: 5 })
    expect(flatten(a.visible)).toEqual(flatten(b.visible))
    expect(flatten(a.hidden)).toEqual(flatten(b.hidden))
    expect(a.bbox).toEqual(b.bbox)
    expect(a.viewBox).not.toBe(b.viewBox)
    // 宽高差 = 2 × (marginB - marginA) = 8
    const pa = a.viewBox.split(/\s+/).map(Number)
    const pb = b.viewBox.split(/\s+/).map(Number)
    expect(pb[2]! - pa[2]!).toBeCloseTo(8, 6)
    expect(pb[3]! - pa[3]!).toBeCloseTo(8, 6)
  })

  it('DEFAULT_VIEW_MARGIN = 1（与 projectViewSvg 缺省同源）', () => {
    expect(DEFAULT_VIEW_MARGIN).toBe(1)
  })

  it('未知视图名抛错（resolveCamera 单源）', () => {
    const bare = solid({
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2]),
    })
    // 先过视图解析（非法视图名在 BREP 检查之前抛）
    expect(() => projectViewPolylines(bare, 'northwest' as never)).toThrow(/unknown view/)
  })
})
