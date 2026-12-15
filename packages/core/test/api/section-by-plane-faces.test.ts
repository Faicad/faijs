/**
 * 剖面「面」档（方案 2026-12-14 F5）。
 *
 * 病根：`cad.sectionByPlane` 只给 1D 交线，想拿「截面面积」这个数就得自己搭薄板
 * 做布尔（faijs-step `slice_slab.mjs` 就是这么绕的）。现在 `{ as: 'faces' }` 直接
 * 缝成平面面，`cad.area` 出面积。
 *
 * 这里钉住的**关键陷阱**：把全部截面边一次性 `makeWire` 再 `makeFace`，OCCT 会把
 * 内环当第二块外区**累加** —— 10×10 带 φ4 通孔会得 112.57（= 100 + 4π）而不是
 * 87.43（= 100 − 4π）。所以断面必须显式穿环 + `addHolesInFace`。
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import { assertSectionPointsOnPlane } from '../../src/api/section-by-plane'

/** 跑脚本并取标量结果（读完就返回，失败抛断言信息）。 */
async function run(code: string): Promise<{ failedCode?: string; area?: number; kind?: string }> {
  const r = await executeScript(code, { includeOutputs: true })
  if (r.failedAt) return { failedCode: r.failedAt.code }
  const area = r.activeValues?.get('a')
  const kind = (r.activeValues?.get('f') as { kind?: string } | undefined)?.kind
  return { area: typeof area === 'number' ? area : undefined, kind }
}

describe("sectionByPlane({ as: 'faces' })：截面面积", () => {
  it('中分 10³ 立方体 → 100 mm²', async () => {
    const out = await run(`
      let b = cad.box(10 * MM, 10 * MM, 10 * MM, { pnt: [0, 0, 0] })
      let f = cad.sectionByPlane(b, { point: [5 * MM, 5 * MM, 5 * MM], normal: [0, 0, 1], as: 'faces' })
      let a = await cad.area(f)
    `)
    // 2026-12-14：面产物不再借 'solid' 判别位——句柄解析为 'face'（R6 靠它判非体积）。
    expect(out.kind).toBe('face')
    expect(out.area).toBeCloseTo(100, 6)
  }, 120_000)

  it('带 φ4 通孔的板 → 100 − 4π（不是 100 + 4π）', async () => {
    const out = await run(`
      let b = cad.box(10 * MM, 10 * MM, 10 * MM, { pnt: [0, 0, 0] })
      let c = cad.cylinder(2 * MM, 20 * MM, { pnt: [5 * MM - 2 * 1 * MM + 2 * MM, 5 * MM - 2 * 1 * MM + 2 * MM, -5 * MM] })
      let h = cad.cut(b, c)
      let f = cad.sectionByPlane(h, { point: [0, 0, 5 * MM], normal: [0, 0, 1], as: 'faces' })
      let a = await cad.area(f)
    `)
    expect(out.area).toBeCloseTo(100 - 4 * Math.PI, 6)
    // 累加错误（内环当外区）会给出 112.57 —— 这条是护栏
    expect(out.area!).toBeLessThan(100)
  }, 120_000)

  it('圆环截面（R5 − R3）→ 16π', async () => {
    const out = await run(`
      let o = cad.cylinder(5 * MM, 10 * MM)
      let i = cad.cylinder(3 * MM, 20 * MM, { pnt: [-2 * 1.5 * MM + 3 * MM, -2 * 1.5 * MM + 3 * MM, -5 * MM] })
      let ring = cad.cut(o, i)
      let f = cad.sectionByPlane(ring, { point: [0, 0, 5 * MM], normal: [0, 0, 1], as: 'faces' })
      let a = await cad.area(f)
    `)
    expect(out.area).toBeCloseTo(16 * Math.PI, 6)
  }, 120_000)

  it('同一平面两个互不相连的区域 → 两片面积求和（底板 + 双柱 = 200）', async () => {
    const out = await run(`
      let base = cad.box(30 * MM, 10 * MM, 2 * MM, { pnt: [0, 0, 0] })
      let p1 = cad.box(10 * MM, 10 * MM, 8 * MM, { pnt: [-5 * MM, -5 * MM, 2 * MM] })
      let p2 = cad.box(10 * MM, 10 * MM, 8 * MM, { pnt: [20 * MM - 5 * MM, -5 * MM, 2 * MM] })
      let part = cad.union(base, p1, p2)
      let f = cad.sectionByPlane(part, { point: [0, 0, 5 * MM], normal: [0, 0, 1], as: 'faces' })
      let a = await cad.area(f)
    `)
    expect(out.area).toBeCloseTo(200, 6)
  }, 120_000)

  it('斜切：法向 [1,0,1] 过 (0,0,5) 切 10³ → 100/√2（平面 x+z=5 在体内是一条 10 × 5√2 的带）', async () => {
    const out = await run(`
      let b = cad.box(10 * MM, 10 * MM, 10 * MM, { pnt: [0, 0, 0] })
      let f = cad.sectionByPlane(b, { point: [0, 0, 5 * MM], normal: [1, 0, 1], as: 'faces' })
      let a = await cad.area(f)
    `)
    expect(out.area).toBeCloseTo(100 / Math.SQRT2, 6)
  }, 120_000)

  it('大坐标（x = 5000）走归一化路径后面积不变', async () => {
    const out = await run(`
      let b = cad.box(10 * MM, 10 * MM, 10 * MM, { pnt: [5000 * MM - 5 * MM, -5 * MM, 0] })
      let f = cad.sectionByPlane(b, { point: [5005 * MM, 5 * MM, 5 * MM], normal: [0, 0, 1], as: 'faces' })
      let a = await cad.area(f)
    `)
    expect(out.area).toBeCloseTo(100, 6)
  }, 120_000)
})

describe('sectionByPlane：曲线档零行为变化与参数守卫', () => {
  it("缺省仍给 1D 曲线（kind:'curve'）", async () => {
    const out = await run(`
      let b = cad.box(10 * MM, 10 * MM, 10 * MM, { pnt: [0, 0, 0] })
      let f = cad.sectionByPlane(b, { point: [0, 0, 5 * MM], normal: [0, 0, 1] })
    `)
    expect(out.kind).toMatch(/^(wire|edge|curve)$/)
  }, 120_000)

  it("`as` 只接受 'curves' / 'faces'", async () => {
    const out = await run(`
      let b = cad.box(10 * MM, 10 * MM, 10 * MM, { pnt: [0, 0, 0] })
      let f = cad.sectionByPlane(b, { point: [0, 0, 5 * MM], normal: [0, 0, 1], as: 'face' })
    `)
    expect(out.failedCode).toBe('E_ARGS_FORM')
  }, 120_000)
})

describe('assertSectionPointsOnPlane：缝面前的共面守卫', () => {
  const plane = { x: 0, y: 0, z: 5 }
  const normal = { x: 0, y: 0, z: 1 }

  it('平面内的采样点通过', () => {
    expect(() => assertSectionPointsOnPlane([0, 0, 5, 10, 0, 5, 10, 10, 5], plane, normal)).not.toThrow()
  })

  it('离开平面 → E_SECTION_NOT_PLANAR（带上实测最大偏差）', () => {
    try {
      assertSectionPointsOnPlane([0, 0, 5, 10, 0, 5.01], plane, normal)
      expect.unreachable('should have thrown')
    } catch (e) {
      const err = e as Error & { code?: string }
      expect(err.code).toBe('E_SECTION_NOT_PLANAR')
      expect(err.message).toContain('1.00e-2')
    }
  })

  it('零法向 → E_SECTION_BY_PLANE_BAD_VEC', () => {
    try {
      assertSectionPointsOnPlane([0, 0, 5], plane, { x: 0, y: 0, z: 0 })
      expect.unreachable('should have thrown')
    } catch (e) {
      expect((e as Error & { code?: string }).code).toBe('E_SECTION_BY_PLANE_BAD_VEC')
    }
  })
})
