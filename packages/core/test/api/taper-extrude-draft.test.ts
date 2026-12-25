/**
 * @vitest-environment node
 *
 * F7 探针留档：`taper` 在 CQ 侧可用 `cad.extrude + cad.draft` 组合实现，faijs 不改
 * `draftPrism`。验证底面为中性面时拔模后顶面尺寸 = 底边 ∓ 2·height·tan(angle)，
 * 体积等于对应棱台解析体积。
 *
 * Run: npx vitest run test/api/taper-extrude-draft.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { getBackends } from '../../src/runtime-state'
import { asPartName } from '../../src/identity'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { BrepEngineApi, BrepHandle } from '../../src/brep/engine/primitives'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

beforeAll(async () => {
  await initOcctWasm()
}, 120_000)

const kernel = (): BrepEngineApi => getBackends().kernel.brep! as BrepEngineApi

const SQ20 = `{"segments":[
  {"kind":"line","x1":0,"y1":0,"x2":20,"y2":0},{"kind":"line","x1":20,"y1":0,"x2":20,"y2":20},
  {"kind":"line","x1":20,"y1":20,"x2":0,"y2":20},{"kind":"line","x1":0,"y1":20,"x2":0,"y2":0}],"closed":true}`

async function tapered(angleDeg: number): Promise<Shape> {
  const rt = new CadRuntime(
    { events: { emit: () => {} } } as HostPorts,
    { cad: createApiNamespaceWithEditorOps() },
  )
  const r = await rt.execute(
    `let sk = cad.profile({ contours: [${SQ20}] })\n` +
    `let solid = cad.extrude(sk, 10)\n` +
    `let d = cad.draft(solid, { faces: '#Z', angleRad: ${angleDeg} * DEGREE, pull: [0,0,1], neutral: { point: [0,0,0], normal: [0,0,1] } })\n`,
  )
  if (r.failedAt) throw new Error(r.failedAt.message)
  const s = r.outputs.get(asPartName('d'))
  if (!s) throw new Error('missing d')
  return s as Shape
}

/** 顶面（中心 z≈10 的平面）的 x/y 尺寸。 */
function topFaceSpanX(shape: Shape): number {
  const k = kernel()
  const solid = brepOf(shape) as never
  const faces = k.getSubShapes(solid, 'face')
  let top: BrepHandle | undefined
  for (const f of faces) {
    if (k.surfaceType(f) !== 'plane') continue
    const c = k.surfaceCenterOfMass(f)
    if (Math.abs(c.z - 10) < 1e-6) { top = f; break }
  }
  if (top === undefined) throw new Error('top face not found')
  const verts = k.getSubShapes(top, 'vertex')
  let minX = Infinity
  let maxX = -Infinity
  for (const v of verts) {
    const p = k.vertexPosition(v)
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
  }
  return maxX - minX
}

function frustumVolume(bottom: number, top: number, h: number): number {
  const a1 = bottom * bottom
  const a2 = top * top
  return (h / 3) * (a1 + a2 + Math.sqrt(a1 * a2))
}

describe('F7 taper 组合探针：extrude + draft（底面中性面）', () => {
  it('正拔模角：顶面尺寸 = 20 - 2·10·tan(3°)，体积等于棱台解析值', async () => {
    const shape = await tapered(3)
    const k = kernel()
    expect(k.isValid(brepOf(shape) as never)).toBe(true)
    const top = 20 - 2 * 10 * Math.tan((3 * Math.PI) / 180)
    expect(topFaceSpanX(shape)).toBeCloseTo(top, 3)
    expect(Math.abs(k.getVolume(brepOf(shape) as never))).toBeCloseTo(frustumVolume(20, top, 10), 1)
  }, 60_000)

  it('负拔模角：顶面尺寸 = 20 + 2·10·tan(3°)，体积等于棱台解析值', async () => {
    const shape = await tapered(-3)
    const k = kernel()
    expect(k.isValid(brepOf(shape) as never)).toBe(true)
    const top = 20 + 2 * 10 * Math.tan((3 * Math.PI) / 180)
    expect(topFaceSpanX(shape)).toBeCloseTo(top, 3)
    expect(Math.abs(k.getVolume(brepOf(shape) as never))).toBeCloseTo(frustumVolume(20, top, 10), 1)
  }, 60_000)
})