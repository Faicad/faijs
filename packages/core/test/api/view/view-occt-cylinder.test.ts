/**
 * view-occt-cylinder — 圆柱投影在 occt 引擎下的行为留档（2026-10-14 调研；
 * 2026-12-31 改为类型化投影断言）。
 *
 * 本测试钉住 occt（HLRBRep HLR 通道）的行为：
 *   - **occt 有母线**：front/right/iso 的 visible 组含两条竖直轮廓线
 *     （x=±10，覆盖 y∈[-15,15]）——母线来自曲面 silhouette（outline 组）；
 *   - **y 向上契约**：iso 顶部（y 大处）visible、底部（y 小处）hidden；
 *   - **原生线型保留**：top 视图端面圆是 `circle`（半径 10，整圆 → SVG 两段 `A`），
 *     iso 视图端面圆是 `ellipse`（长半轴 10、短半轴 10/√3≈5.7735，`A` 输出）。
 *
 * Run: npx vitest run test/api/view/view-occt-cylinder.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../../src/cad-runtime/runtime'
import type { HostPorts } from '../../../src/cad-runtime/ports'
import { initOcctWasm } from '../../../src/occt-kernel/occtKernel'
import { projectViewCurves, projectViewSvg } from '../../../src/api/view/view-projection'
import type { Shape } from '../../../src/shape/types'
import { createApiNamespaceWithEditorOps } from '../../support/editor-ops'

function defaultPorts(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

describe('occt × 圆柱投影（母线存在 + 类型化投影 + y 向上契约）', () => {
  let rt: CadRuntime
  beforeAll(async () => {
    await initOcctWasm()
    rt = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
  }, 120000)

  async function cylinderShape(): Promise<Shape> {
    const res = await rt.execute('let p0 = cad.cylinder(10, 30, { pnt: [0, 0, -15] })')
    expect(res.failedAt?.message ?? 'no failure').toBe('no failure')
    const s = res.outputs.get('p0' as never) as Shape
    expect(s).toBeDefined()
    return s
  }

  it('front/right/iso 均含两条竖直母线（outline 组直线 x=±10）', async () => {
    const s = await cylinderShape()
    for (const view of ['front', 'right', 'iso'] as const) {
      const proj = projectViewCurves(s, view)
      const verticals = proj.curves.filter((c) => {
        if (c.visibility !== 'visible' || c.kind !== 'line') return false
        return Math.abs(c.start[0] - c.end[0]) < 1e-6 && Math.abs(Math.abs(c.start[0]) - 10) < 1e-6
      })
      expect(verticals.length).toBe(2)
      for (const v of verticals) {
        if (v.kind !== 'line') continue
        const ys = [v.start[1], v.end[1]].sort((a, b) => a - b)
        // 投影后母线关于 y=0 对称；front/right 全高 30，iso 被压缩到 30/√6*2≈24.494
        expect(ys[0]!).toBeLessThan(-10)
        expect(ys[1]!).toBeGreaterThan(10)
        expect(ys[0]! + ys[1]!).toBeCloseTo(0, 6)
        if (view !== 'iso') {
          expect(ys[0]!).toBeCloseTo(-15, 4)
          expect(ys[1]!).toBeCloseTo(15, 4)
        }
      }
    }
  })

  it('top 视图端面圆保留 circle 类型，SVG 输出两段 A；iso 保留 ellipse 类型', async () => {
    const s = await cylinderShape()

    const top = projectViewCurves(s, 'top')
    const circles = top.curves.filter((c) => c.kind === 'circle')
    expect(circles.length).toBeGreaterThanOrEqual(2)
    for (const c of circles) {
      if (c.kind !== 'circle') continue
      expect(c.radius).toBeCloseTo(10, 6)
      expect(c.endAngle - c.startAngle).toBeCloseTo(2 * Math.PI, 6)
    }
    const topSvg = projectViewSvg(s, 'top', { pmi: false })
    for (const d of [...topSvg.paths.visible, ...topSvg.paths.hidden]) {
      // 整圆：起点 + 两段 A（rx ry rot large sweep x y）
      expect(d).toMatch(/^M [-\d.]+ [-\d.]+ A 10\.0000 10\.0000 0 0 1 /)
      expect((d.match(/ A /g) ?? []).length).toBe(2)
    }

    const iso = projectViewCurves(s, 'iso')
    const ellipses = iso.curves.filter((c) => c.visibility === 'visible' && c.kind === 'ellipse')
    expect(ellipses.length).toBeGreaterThan(0)
    for (const e of ellipses) {
      if (e.kind !== 'ellipse') continue
      expect(e.majorRadius).toBeCloseTo(10, 6)
      expect(e.minorRadius).toBeCloseTo(10 / Math.sqrt(3), 4)
      expect(e.majorAxisAngle).toBeCloseTo(0, 6)
    }
    const isoSvg = projectViewSvg(s, 'iso', { pmi: false })
    expect(isoSvg.paths.visible.some((d) => d.includes(' A '))).toBe(true)
  })

  it('iso 顶部（y 大处）visible、底部（y 小处）hidden —— y 向上契约', async () => {
    const s = await cylinderShape()
    const iso = projectViewCurves(s, 'iso')
    const visibleY = iso.curves
      .filter((c) => c.visibility === 'visible')
      .map((c) => (c.kind === 'ellipse' ? c.center[1] + c.minorRadius : c.kind === 'line' ? Math.max(c.start[1], c.end[1]) : 0))
    const hiddenCenters = iso.curves
      .filter((c) => c.visibility === 'hidden' && c.kind === 'ellipse')
      .map((c) => (c.kind === 'ellipse' ? c.center[1] : 0))
    expect(Math.max(...visibleY)).toBeGreaterThan(17) // 顶圆顶部可见
    expect(hiddenCenters.length).toBeGreaterThan(0)
    expect(Math.max(...hiddenCenters)).toBeLessThan(0) // 隐藏整圈在下半区
  })
})
