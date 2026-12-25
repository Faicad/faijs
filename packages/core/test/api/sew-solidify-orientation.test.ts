/**
 * @vitest-environment node
 *
 * F10：`cad.sewAndSolidify` 实体定向/有效性条件修复探针留档。
 *
 * 探针结论（OCCT）：
 * - 正常 6 面盒子 → 直接返回 solid（valid, volume +1000, 6 面），不触发 ShapeFix；
 * - 单面反向 / 全反向 → 返回 solid 但 `getVolume` 为负 → `healSolid`（ShapeFix_Solid）
 *   修正后返回新句柄，体积 +1000，各面外法向均指向实体外部；
 * - 开口壳（5 面）→ 产物 invalid solid（volume 800）；`healSolid` 只得到 shell，
 *   无法成体 → 抛 `E_SEW_AND_SOLIDIFY_INVALID`（type=shell），不返回伪 solid。
 *
 * Run: npx vitest run test/api/sew-solidify-orientation.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { getBackends } from '../../src/runtime-state'
import type { Shape } from '../../src/shape/types'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import { brepOf } from '../../src/shape'
import { getFaces } from '../../src/api/brep-topology'
import { reverseShape, sewAndSolidify } from '../../src/api/feature-repair'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

beforeAll(async () => {
  await initOcctWasm()
}, 120_000)

const kernel = (): BrepEngineApi => getBackends().kernel.brep! as BrepEngineApi

async function boxFaces(): Promise<Shape[]> {
  const rt = new CadRuntime(
    { events: { emit: () => {} } } as HostPorts,
    { cad: createApiNamespaceWithEditorOps() },
  )
  const r = await rt.execute('let b = cad.box(10,10,10,{pnt:[0,0,0]})\n')
  if (r.failedAt) throw new Error(r.failedAt.message)
  const box = r.outputs.get(asPartName('b')) as Shape
  return getFaces(box) as unknown as Shape[]
}

/** 抽取每个面的几何中点与法向，断言法向指向实体外部（外偏点不在体内、内偏点在体内）。 */
function expectOutwardNormals(solid: Shape): void {
  const k = kernel()
  const h = brepOf(solid) as never
  const faces = k.getSubShapes(h, 'face')
  expect(faces.length).toBeGreaterThan(0)
  for (const f of faces) {
    const b = k.uvBounds(f)
    const u = (b.uMin + b.uMax) / 2
    const v = (b.vMin + b.vMax) / 2
    const c = k.surfaceCenterOfMass(f)
    const n = k.surfaceNormal(f, u, v)
    const out = { x: c.x + n.x * 1e-3, y: c.y + n.y * 1e-3, z: c.z + n.z * 1e-3 }
    const inn = { x: c.x - n.x * 1e-3, y: c.y - n.y * 1e-3, z: c.z - n.z * 1e-3 }
    expect(k.containsPoint(h, inn, 1e-6)).toBe(true)
    expect(k.containsPoint(h, out, 1e-6)).toBe(false)
  }
}

describe('F10 sewAndSolidify 条件定向修复', () => {
  it('正常 6 面盒子：零额外修复，solid / valid / volume=1000 / 面数=6', async () => {
    const faces = await boxFaces()
    const s = await sewAndSolidify(faces)
    const k = kernel()
    const h = brepOf(s) as never
    expect(k.shapeType(h)).toBe('solid')
    expect(k.isValid(h)).toBe(true)
    expect(k.getVolume(h)).toBeCloseTo(1000, 6)
    expect(k.getSubShapes(h, 'face').length).toBe(6)
    expectOutwardNormals(s)
  }, 60_000)

  it('单面反向的缝合壳：修复为正向有效实体且外法向朝外', async () => {
    const faces = await boxFaces()
    const flipped = await Promise.all(faces.map((f, i) => (i === 1 ? reverseShape(f) : f)))
    const s = await sewAndSolidify(flipped)
    const k = kernel()
    const h = brepOf(s) as never
    expect(k.shapeType(h)).toBe('solid')
    expect(k.isValid(h)).toBe(true)
    expect(k.getVolume(h)).toBeCloseTo(1000, 6)
    expectOutwardNormals(s)
  }, 60_000)

  it('全反向的缝合壳：符号反向同样修正为正体积实体', async () => {
    const faces = await boxFaces()
    const flipped = await Promise.all(faces.map((f) => reverseShape(f)))
    const s = await sewAndSolidify(flipped)
    const k = kernel()
    const h = brepOf(s) as never
    expect(k.shapeType(h)).toBe('solid')
    expect(k.isValid(h)).toBe(true)
    expect(k.getVolume(h)).toBeCloseTo(1000, 6)
  }, 60_000)

  it('开口壳（5 面）：不产出伪 solid，抛 E_SEW_AND_SOLIDIFY_INVALID（修复后为 shell）', async () => {
    const faces = await boxFaces()
    await expect(sewAndSolidify(faces.slice(0, 5))).rejects.toThrow(/E_SEW_AND_SOLIDIFY_INVALID/)
    await expect(sewAndSolidify(faces.slice(0, 5))).rejects.toThrow(/type=shell/)
  }, 60_000)
})