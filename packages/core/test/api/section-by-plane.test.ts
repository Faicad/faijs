/**
 * @vitest-environment node
 *
 * Phase 6.2 — `cad.sectionByPlane`（手写中立 op，1D compound 产物）验收。
 *
 * 覆盖：
 * 1. 可达 + 产物是 1D 曲线（kind:'curve'，Phase 3 判别位）；
 * 2. 几何正确：box 沿 z=5 横截 → 截面线包围盒 = box 的 XY 范围、Z 压平在 5；
 * 3. L1 wireframe 对产物出非空点列（1D 显示口径，不做伪三角化）；
 * 4. 平面不与体相交时显式报错（原则 9：不返回假空产物）。
 *
 * Run: npx vitest run src/api/section-by-plane.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { configureBackends } from '../../src/runtime-state'
import { fromBrep, brepOf, isCurveShape } from '../../src/shape'
import { solidToShape } from '../../src/brep/brep-ops'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import { sectionByPlane } from '../../src/api/section-by-plane'

beforeAll(async () => {
  await initOcctWasm()
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  configureBackends({
    contractVersion: 1,
    config: { brepEngineId: 'occt' },
    kernel: { brep: (await getActiveBrepEngine()).primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: undefined,
    cad: {} as never,
  } as never)
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function box10(): Shape {
  const kernel = getBrepApi()
  const h = kernel.makeBox(10, 10, 10)
  return fromBrep(solidToShape(kernel, h), { solid: h })
}

describe('cad.sectionByPlane (Phase 6.2)', () => {
  it('returns a 1D curve shape (kind:curve) carrying a BREP compound handle', async () => {
    const box = box10()
    const sec = (await sectionByPlane(box, { point: [0, 0, 5], normal: [0, 0, 1] })) as Shape
    expect(isCurveShape(sec)).toBe(true)
    expect(brepOf(sec)).toBeDefined()
  })

  it('section of a box at z=5 has XY bounds of the box and Z flattened to 5', async () => {
    const kernel = getBrepApi()
    const box = box10()
    const sec = (await sectionByPlane(box, { point: [0, 0, 5], normal: [0, 0, 1] })) as Shape
    const bb = kernel.getBoundingBox(brepOf(sec) as BrepHandle)
    expect(bb.xmin).toBeCloseTo(0, 3)
    expect(bb.xmax).toBeCloseTo(10, 3)
    expect(bb.ymin).toBeCloseTo(0, 3)
    expect(bb.ymax).toBeCloseTo(10, 3)
    expect(bb.zmin).toBeCloseTo(5, 3)
    expect(bb.zmax).toBeCloseTo(5, 3)
  })

  it('L1 wireframe supplies a non-empty point list for display', async () => {
    const box = box10()
    const sec = (await sectionByPlane(box, { point: [0, 0, 5], normal: [0, 0, 1] })) as Shape
    const wf = getBrepApi().wireframe(brepOf(sec) as BrepHandle)
    expect(wf.points.length).toBeGreaterThan(0)
    expect(Number.isFinite(wf.points[0])).toBe(true)
  })

  it('errors explicitly when the plane misses the shape', async () => {
    const box = box10()
    await expect(
      sectionByPlane(box, { point: [0, 0, 50], normal: [0, 0, 1] }),
    ).rejects.toThrow(/E_SECTION_BY_PLANE_NO_INTERSECTION/)
  })
})

/**
 * A1 (建模实测问题整改) — sectionByPlane large-coordinate normalization.
 *
 * Covers:
 * 1. Same box sectioned at z=5 in local frame AND in world frame (offset 1e4):
 *    both succeed and produce geometrically identical sections.
 * 2. Error message includes coordinate magnitude hint when the plane misses.
 * 3. Error is a FaijsError carrying structured hint and docsRef.
 */
describe('cad.sectionByPlane A1 — large-coordinate normalization', () => {
  const OFFSET = [4020, -3595.5081, 3384.2614] as const

  it('section succeeds in world coordinates (offset ≈ 4e3, same as clamp task)', async () => {
    const kernel = getBrepApi()
    // Build box at world offset (simulate real-world clamp coordinates)
    const h = kernel.makeBox(10, 10, 10)
    const worldH = kernel.translate(h, OFFSET[0], OFFSET[1], OFFSET[2])
    kernel.release(h)
    const box = fromBrep(solidToShape(kernel, worldH), { solid: worldH })

    // Section at z = OFFSET[2] + 5 (mid-height in world coords)
    const sec = (await sectionByPlane(box, {
      point: [OFFSET[0], OFFSET[1], OFFSET[2] + 5],
      normal: [0, 0, 1],
    })) as Shape

    expect(isCurveShape(sec)).toBe(true)
    expect(brepOf(sec)).toBeDefined()

    // Verify section bounds are at the correct world coordinates
    const bb = kernel.getBoundingBox(brepOf(sec) as BrepHandle)
    expect(bb.xmin).toBeCloseTo(OFFSET[0], 1)
    expect(bb.xmax).toBeCloseTo(OFFSET[0] + 10, 1)
    expect(bb.ymin).toBeCloseTo(OFFSET[1], 1)
    expect(bb.ymax).toBeCloseTo(OFFSET[1] + 10, 1)
    expect(bb.zmin).toBeCloseTo(OFFSET[2] + 5, 1)
    expect(bb.zmax).toBeCloseTo(OFFSET[2] + 5, 1)
  })

  it('world-coordinate section matches local-coordinate section (geometric equivalence)', async () => {
    const kernel = getBrepApi()

    // Local frame: box at origin, section at z=5
    const localH = kernel.makeBox(10, 10, 10)
    const localBox = fromBrep(solidToShape(kernel, localH), { solid: localH })
    const localSec = (await sectionByPlane(localBox, {
      point: [0, 0, 5],
      normal: [0, 0, 1],
    })) as Shape
    const localBb = kernel.getBoundingBox(brepOf(localSec) as BrepHandle)

    // World frame: same box offset by 1e4, section at z=1e4+5
    const worldOffset = [10000, -10000, 10000] as const
    const worldH = kernel.makeBox(10, 10, 10)
    const translatedH = kernel.translate(worldH, worldOffset[0], worldOffset[1], worldOffset[2])
    kernel.release(worldH)
    const worldBox = fromBrep(solidToShape(kernel, translatedH), { solid: translatedH })
    const worldSec = (await sectionByPlane(worldBox, {
      point: [worldOffset[0], worldOffset[1], worldOffset[2] + 5],
      normal: [0, 0, 1],
    })) as Shape
    const worldBb = kernel.getBoundingBox(brepOf(worldSec) as BrepHandle)

    // The sections should be geometrically identical after removing the offset.
    // Compare XY extents (the section footprint), tolerance 1e-6 relative.
    expect(worldBb.xmax - worldBb.xmin).toBeCloseTo(localBb.xmax - localBb.xmin, 4)
    expect(worldBb.ymax - worldBb.ymin).toBeCloseTo(localBb.ymax - localBb.ymin, 4)
    // Z should be flat at the section plane in both cases.
    expect(worldBb.zmax - worldBb.zmin).toBeCloseTo(0, 4)
    expect(localBb.zmax - localBb.zmin).toBeCloseTo(0, 4)
  })

  it('error message includes coordinate magnitude hint for large-coordinate miss', async () => {
    const kernel = getBrepApi()
    // Build box at large offset, then try a plane that genuinely misses.
    const h = kernel.makeBox(10, 10, 10)
    const worldH = kernel.translate(h, OFFSET[0], OFFSET[1], OFFSET[2])
    kernel.release(h)
    const box = fromBrep(solidToShape(kernel, worldH), { solid: worldH })

    try {
      await sectionByPlane(box, {
        point: [OFFSET[0], OFFSET[1], OFFSET[2] + 500],
        normal: [0, 0, 1],
      })
      expect.unreachable('should have thrown')
    } catch (e: unknown) {
      expect(e).toBeInstanceOf(Error)
      const err = e as Error & { code?: string; hint?: string; docsRef?: string }
      // Error message should mention coordinate magnitude
      expect(err.message).toMatch(/E_SECTION_BY_PLANE_NO_INTERSECTION/)
      expect(err.message).toMatch(/coordinate magnitude|may exceed tolerance/i)
      // FaijsError structured fields
      expect(err.code).toBe('E_SECTION_BY_PLANE_NO_INTERSECTION')
      expect(err.hint).toBeDefined()
      expect(err.hint).toMatch(/translate/i)
      expect(err.docsRef).toBe('#sectionbyplane')
    }
  })
})
