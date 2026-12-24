/**
 * @vitest-environment node
 *
 * 正则化布尔 cut：tool 与 base 仅边界接触（零体积相交）时结果必须是 base 原样。
 *
 * 回归场景（faijs-freecad MATCH/069 的合成最小复现）：
 *  - base = compound([实心圆柱 r=2.75 h=2.6, 环 r1.45..1.75 z2.6..3.55])
 *  - tool = 同轴圆柱 r=1.5，从 z=2.6 向下延伸（穿过实心圆柱的孔 scope，仅在
 *    z=2.6 平面与环的底面 annulus r∈[1.45,1.5] 接触，内部交集体积为 0）
 *  - 未正则化时 OCCT 会重排 compound 的面（9 → 13 面），正则化后应逐面不变。
 *
 * Run: npx vitest run test/boolean/zero-volume-cut-regularization.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import type { Shape } from '../../src/shape/types'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { brepOf } from '../../src/shape'
import type { BrepHandle } from '../../src/brep/engine/types'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

function ports(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

function exec(code: string) {
  return new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() }).execute(code)
}

function volumeOf(s: Shape): number {
  return getBrepApi().getVolume(brepOf(s) as BrepHandle)
}

function faceCountOf(s: Shape): number {
  return getBrepApi().getSubShapes(brepOf(s) as BrepHandle, 'face').length
}

beforeAll(async () => {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  await initOcctWasm()
  const brep = await getActiveBrepEngine()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

const RING_AND_CYLINDER = `
let ringCap = cad.sketchOnPlane({ contours: [
  { segments: [
      { kind: "centerStartEndArc", cx: 0, cy: 0, x1: 0, y1: -1.75, x2: 0, y2: 1.75, direction: "ccw" },
      { kind: "centerStartEndArc", cx: 0, cy: 0, x1: 0, y1: 1.75, x2: 0, y2: -1.75, direction: "ccw" }
    ], closed: true },
  { segments: [
      { kind: "centerStartEndArc", cx: 0, cy: 0, x1: 0, y1: -1.45, x2: 0, y2: 1.45, direction: "ccw" },
      { kind: "centerStartEndArc", cx: 0, cy: 0, x1: 0, y1: 1.45, x2: 0, y2: -1.45, direction: "ccw" }
    ], closed: true }
], plane: { origin: [0, 0, 3.55], normal: [0, 0, 1], xAxis: [0, 1, 0] } })
let ring = cad.extrude(ringCap, [0, 0, -0.95])
let cyl = cad.cylinder({ radius: 2.75, height: 2.6, pnt: [0, 0, 0] })
let compound = cad.compound({ members: [cyl, ring] })
let toolSketch = cad.createSketch({ geoms: [{ kind: "circle", cx: 0, cy: 0, r: 1.5 }], constraints: [], plane: { origin: [0, 0, 2.6], normal: [0, 0, 1], xAxis: [-1, 0, 0] } })
let tool = cad.extrude(toolSketch, { length: 1000000, normal: [0, 0, -1] })
`

describe('正则化布尔 cut（零体积相交 no-op）', () => {
  it('compound 内环只与 tool 底面接触：subtract 结果体积与面数均保持 base 原样', async () => {
    const r = await exec(RING_AND_CYLINDER + 'let out = cad.subtract(compound, tool)\n')
    expect(r.failedAt, JSON.stringify(r.failedAt)).toBeUndefined()
    const before = r.outputs.get(asPartName('compound')) as Shape
    const after = r.outputs.get(asPartName('out')) as Shape
    expect(volumeOf(after)).toBeCloseTo(volumeOf(before), 6)
    expect(faceCountOf(after)).toBe(faceCountOf(before))
  }, 120000)

  it("boolean('cut') 同一场景：结果体积与面数保持不变", async () => {
    const r = await exec(RING_AND_CYLINDER + "let out = cad.boolean([compound], [tool], 'cut')\n")
    expect(r.failedAt, JSON.stringify(r.failedAt)).toBeUndefined()
    const before = r.outputs.get(asPartName('compound')) as Shape
    const after = r.outputs.get(asPartName('out')) as Shape
    expect(volumeOf(after)).toBeCloseTo(volumeOf(before), 6)
    expect(faceCountOf(after)).toBe(faceCountOf(before))
  }, 120000)
})