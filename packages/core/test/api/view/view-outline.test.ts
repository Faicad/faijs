/**
 * view-outline — `viewPolylines` 的契约测试（方案 `docs/plans/2026-11-23-view-outline-ink-compare-plan.md` §7）。
 *
 * 钉住五件事：
 *  1. **漏一组就是半个轮廓**：圆柱的 front 视图 `sharp` 与 `outline` 两组都要出
 *     （实测 3 + 1；两条竖直线里恰有一条来自 outline）；
 *  2. **弧长等距**：直线上每段弦长 = step；闭合圆上点数 = ⌈周长/step⌉（末点与首点重合故不入数组，
 *     629 = ⌈2π·10/0.1⌉）；
 *  3. **端点精确重合**：同一视图里相邻折线的共用端点距离 ≤ 1e-9 mm（下游据此闭合）；
 *  4. **投影平面坐标（mm，中心为原点）**：box 20×30×40 的 front 包围盒恰是 20×40；
 *  5. **语义映射**：`OBSERVER_VIEW`（top→bottom / left→right）与 `viewAtSlot`（第一/第三角）。
 *
 * 方案 §7 的「圆角立方体 8 条折线」这一条**未在本测试落地**：`cad.fillet` 的边选择器吃
 * 拓扑引用而非序号，构造批量化用例超出本接口范围；圆角弧与圆柱圆弧走同一条采样路径
 * （`curveType === 'circle'`），已由第 2 条覆盖。
 *
 * Run: npx vitest run test/api/view/view-outline.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../../src/cad-runtime/runtime'
import type { HostPorts } from '../../../src/cad-runtime/ports'
import { initOcctWasm } from '../../../src/occt-kernel/occtKernel'
import { viewPolylines, viewAtSlot, OBSERVER_VIEW, isOrthoView, faijsViewOf, DEFAULT_PROJECTION_SYSTEM, DEFAULT_STEP_MM } from '../../../src/api/view/outline'
import type { Point2d, ViewPolylines } from '../../../src/api/view/outline'
import type { Shape } from '../../../src/shape/types'
import { createApiNamespaceWithEditorOps } from '../../support/editor-ops'

function defaultPorts(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

function expectOk(r: ReturnType<typeof viewPolylines>): ViewPolylines {
  if (!r.ok) throw new Error(r.error.message)
  return r.value
}

/** 折线相邻点弦长。 */
function chords(line: Point2d[]): number[] {
  const out: number[] = []
  for (let i = 1; i < line.length; i++) {
    out.push(Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]))
  }
  return out
}

function dist(a: Point2d, b: Point2d): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1])
}

describe('viewPolylines × occt', () => {
  let rt: CadRuntime
  beforeAll(async () => {
    await initOcctWasm()
    rt = new CadRuntime(defaultPorts(), { cad: createApiNamespaceWithEditorOps() })
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')
  }, 120000)

  async function shapeOf(code: string): Promise<Shape> {
    const res = await rt.execute(code)
    expect(res.failedAt?.message ?? 'no failure').toBe('no failure')
    const s = res.outputs.get('p0' as never) as Shape
    expect(s).toBeDefined()
    return s
  }

  it('box 20×30×40：front = 4 条折线、包围盒 20×40 mm、弦长恒为 step', async () => {
    const s = await shapeOf('let p0 = cad.box(20, 30, 40, { pnt: [-10, -15, -20] })')
    const v = expectOk(viewPolylines(s, 'front'))
    expect(v.view).toBe('front')
    expect(v.faijsView).toBe('front')
    expect(v.system).toBe('first-angle')
    expect(v.stepMm).toBe(0.1)
    expect(v.polylines.length).toBe(4)
    expect(v.counts.sharp).toBe(4)
    expect(v.bboxMm).not.toBeNull()
    const [uMin, vMin, uMax, vMax] = v.bboxMm!
    expect(uMax - uMin).toBeCloseTo(20, 6)
    expect(vMax - vMin).toBeCloseTo(40, 6)
    expect(uMin).toBeCloseTo(-10, 6)
    expect(vMin).toBeCloseTo(-20, 6)
    // 点数 = ⌈长度/step⌉+1：40 mm → 401、20 mm → 201
    const counts = v.polylines.map((p) => p.length).sort((a, b) => a - b)
    expect(counts).toEqual([201, 201, 401, 401])
    // 直线参数 = 长度 ⇒ 每段弦长严格等于 step
    for (const line of v.polylines) {
      for (const c of chords(line)) expect(c).toBeCloseTo(0.1, 9)
    }
  })

  it('四条折线端点精确落在四个角上（≤ 1e-9 mm）', async () => {
    const s = await shapeOf('let p0 = cad.box(20, 30, 40, { pnt: [-10, -15, -20] })')
    const v = expectOk(viewPolylines(s, 'front'))
    const corners: Point2d[] = [
      [-10, -20],
      [10, -20],
      [10, 20],
      [-10, 20],
    ]
    for (const line of v.polylines) {
      const ends: Point2d[] = [line[0], line[line.length - 1]]
      for (const end of ends) {
        const nearest = Math.min(...corners.map((c) => dist(c, end)))
        expect(nearest).toBeLessThan(1e-9)
      }
    }
  })

  it('圆柱 front：sharp 3 + outline 1（两组缺一都只有半个轮廓）', async () => {
    const s = await shapeOf('let p0 = cad.cylinder(10, 30, { pnt: [0, 0, -15] })')
    const v = expectOk(viewPolylines(s, 'front'))
    expect(v.polylines.length).toBe(4)
    expect(v.counts.sharp).toBe(3)
    expect(v.counts.outline).toBe(1)
    const [uMin, vMin, uMax, vMax] = v.bboxMm!
    expect(uMax - uMin).toBeCloseTo(20, 6)
    expect(vMax - vMin).toBeCloseTo(30, 6)
  })

  it('圆柱 top：整圆一条折线，点数 = ⌈周长/step⌉、点全在 R10 上、首尾间距 = step', async () => {
    const s = await shapeOf('let p0 = cad.cylinder(10, 30, { pnt: [0, 0, -15] })')
    const v = expectOk(viewPolylines(s, 'top'))
    // top 是观察方向语义（俯视）→ faijs 名是 bottom
    expect(v.faijsView).toBe('bottom')
    expect(v.polylines.length).toBe(1)
    const circle = v.polylines[0]
    // 闭合环：末点（= 首点）不入数组 ⇒ 点数 = ⌈周长/step⌉（629 ≠ 630）
    expect(circle.length).toBe(Math.ceil((2 * Math.PI * 10) / 0.1))
    for (const p of circle) expect(Math.hypot(p[0], p[1])).toBeCloseTo(10, 6)
    // 弧长等距：弦长与 step 的相对差 < 1%（0.1 mm 弦对应的弦高误差 ~1e-4）
    for (const c of chords(circle)) expect(Math.abs(c / 0.1 - 1)).toBeLessThan(0.01)
    // 首尾间距同样是一个 step —— 闭环闭合处没有断口
    expect(dist(circle[0], circle[circle.length - 1]) / 0.1).toBeCloseTo(1, 1)
  })

  it('step 参数生效：step=1 → 40 mm 边长 41 点', async () => {
    const s = await shapeOf('let p0 = cad.box(20, 30, 40, { pnt: [-10, -15, -20] })')
    const v = expectOk(viewPolylines(s, 'front', { step: 1 }))
    expect(v.stepMm).toBe(1)
    const counts = v.polylines.map((p) => p.length).sort((a, b) => a - b)
    expect(counts).toEqual([21, 21, 41, 41])
  })

  it('system 参数回显：省略即 first-angle，显式 third-angle 亦回显', async () => {
    const s = await shapeOf('let p0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })')
    expect(expectOk(viewPolylines(s, 'front')).system).toBe(DEFAULT_PROJECTION_SYSTEM)
    expect(DEFAULT_PROJECTION_SYSTEM).toBe('first-angle')
    expect(expectOk(viewPolylines(s, 'front', { system: 'third-angle' })).system).toBe('third-angle')
    // 缺省步长常量与实测 stepMm 同源
    const v = expectOk(viewPolylines(s, 'front'))
    expect(v.stepMm).toBe(DEFAULT_STEP_MM)
    expect(DEFAULT_STEP_MM).toBe(0.1)
  })

  it('非法入参：未知名 / 非正步长给出结构化错误', async () => {
    const s = await shapeOf('let p0 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })')
    const badView = viewPolylines(s, 'iso' as never)
    expect(badView.ok).toBe(false)
    if (!badView.ok) expect(badView.error.code).toBe('E_VIEW_UNKNOWN')
    const badStep = viewPolylines(s, 'front', { step: 0 })
    expect(badStep.ok).toBe(false)
    if (!badStep.ok) expect(badStep.error.code).toBe('E_STEP_INVALID')
  })
})

describe('观察方向语义 ↔ faijs 视图名', () => {
  it('OBSERVER_VIEW：top→bottom、bottom→top、left→right、right→left，front/back 不变', () => {
    expect(OBSERVER_VIEW).toEqual({
      front: 'front',
      back: 'back',
      top: 'bottom',
      bottom: 'top',
      left: 'right',
      right: 'left',
    })
    // 取值函数与表同源
    for (const key of Object.keys(OBSERVER_VIEW) as Array<keyof typeof OBSERVER_VIEW>) {
      expect(faijsViewOf(key)).toBe(OBSERVER_VIEW[key])
    }
  })

  it('viewAtSlot：第一角俯视在下、左视图在右；第三角相反', () => {
    expect(viewAtSlot('center')).toBe('front')
    expect(viewAtSlot('below', 'first-angle')).toBe('top')
    expect(viewAtSlot('above', 'first-angle')).toBe('bottom')
    expect(viewAtSlot('right', 'first-angle')).toBe('left')
    expect(viewAtSlot('left', 'first-angle')).toBe('right')
    expect(viewAtSlot('below', 'third-angle')).toBe('bottom')
    expect(viewAtSlot('above', 'third-angle')).toBe('top')
    expect(viewAtSlot('right', 'third-angle')).toBe('right')
    expect(viewAtSlot('left', 'third-angle')).toBe('left')
    // 缺省体系 = 第一角
    expect(viewAtSlot('below')).toBe('top')
  })

  it('isOrthoView：只认六个基本视图', () => {
    for (const v of ['front', 'back', 'top', 'bottom', 'left', 'right']) expect(isOrthoView(v)).toBe(true)
    for (const v of ['iso', 'xy', '', undefined, null, 3]) expect(isOrthoView(v)).toBe(false)
  })
})
