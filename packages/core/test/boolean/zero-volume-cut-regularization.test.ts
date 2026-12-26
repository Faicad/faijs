/**
 * @vitest-environment node
 *
 * 正则化布尔 cut：tool 与 base 仅边界接触（零体积相交）时结果必须是 base 原样。
 *
 * 回归场景（faijs-freecad MATCH/069 的合成最小复现）：
 *  - base = compound([空心圆柱 外r2.75/内r1.5 h2.6, 环 r1.45..1.75 z2.6..3.55])
 *  - tool = 同轴圆柱 r=1.5，从 z=2.6 向下延伸（从空心圆柱的孔 scope 穿过，内壁
 *    与孔壁贴齐，顶面仅在 z=2.6 平面与环的底面 annulus r∈[1.45,1.5] 接触，
 *    内部交集体积为 0）
 *  - 未正则化时 OCCT 会重排 compound 的面（12 → 15 面），正则化后应逐面不变。
 *
 * 另有一条反例回归：实心圆柱版本里 tool 实际与实体内部交叠，但当前 occt-wasm
 * 的 `intersect(compound, tool)` 退化返回 0 体积；此时必须由 classifyPoint
 * 三态点分类识别出真实内部交叠，不能误判成零体积 no-op。
 *
 * Run: npx vitest run test/boolean/zero-volume-cut-regularization.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { isZeroVolumeCut } from '../../src/api/internal/zero-volume-cut'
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
let hollowCap = cad.sketchOnPlane({ contours: [
  { segments: [
      { kind: "centerStartEndArc", cx: 0, cy: 0, x1: 0, y1: -2.75, x2: 0, y2: 2.75, direction: "ccw" },
      { kind: "centerStartEndArc", cx: 0, cy: 0, x1: 0, y1: 2.75, x2: 0, y2: -2.75, direction: "ccw" }
    ], closed: true },
  { segments: [
      { kind: "centerStartEndArc", cx: 0, cy: 0, x1: 0, y1: -1.5, x2: 0, y2: 1.5, direction: "ccw" },
      { kind: "centerStartEndArc", cx: 0, cy: 0, x1: 0, y1: 1.5, x2: 0, y2: -1.5, direction: "ccw" }
    ], closed: true }
], plane: { origin: [0, 0, 0], normal: [0, 0, 1], xAxis: [0, 1, 0] } })
let cyl = cad.extrude(hollowCap, [0, 0, 2.6])
let compound = cad.compound({ members: [cyl, ring] })
let toolSketch = cad.createSketch({ geoms: [{ kind: "circle", cx: 0, cy: 0, r: 1.5 }], constraints: [], plane: { origin: [0, 0, 2.6], normal: [0, 0, 1], xAxis: [-1, 0, 0] } })
let tool = cad.extrude(toolSketch, { length: 1000000, normal: [0, 0, -1] })
`

/** 旧版误把实心圆柱当孔 scope 的夹具：tool 与实体真实交叠，intersect 却返回 0。 */
const SOLID_CYLINDER_AND_RING = RING_AND_CYLINDER.replace(
  /let hollowCap =[\s\S]*?let cyl = cad\.extrude\(hollowCap, \[0, 0, 2\.6\]\)/,
  'let cyl = cad.cylinder({ radius: 2.75, height: 2.6, pnt: [0, 0, 0] })',
)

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

  it('intersect 公共体积退化返回 0 时，classifyPoint 仍识别出真实内部交叠（不判零体积）', async () => {
    const r = await exec(SOLID_CYLINDER_AND_RING)
    expect(r.failedAt, JSON.stringify(r.failedAt)).toBeUndefined()
    const base = brepOf(r.outputs.get(asPartName('compound')) as Shape) as BrepHandle
    const tool = brepOf(r.outputs.get(asPartName('tool')) as Shape) as BrepHandle
    const kernel = getBrepApi()
    // 当前 occt-wasm 5.29 对这份 compound 的 intersect 误报 0 体积。
    const common = kernel.intersect(kernel.copy(base), kernel.copy(tool))
    expect(Math.abs(kernel.getVolume(common))).toBeLessThan(1e-6)
    kernel.release(common)
    // 点 (0,0,1.378) 同时位于空心前实心圆柱与 tool 内部，必须判为非零体积。
    expect(kernel.classifyPoint?.(base, { x: 0, y: 0, z: 1.378 }, 1e-7)).toBe('in')
    expect(kernel.classifyPoint?.(tool, { x: 0, y: 0, z: 1.378 }, 1e-7)).toBe('in')
    expect(isZeroVolumeCut(kernel, base, tool)).toBe(false)
  }, 120000)

  it('occt 适配器暴露三态 classifyPoint（in / on / out）', async () => {
    const r = await exec('let b = cad.box(10, 10, 10)\n')
    expect(r.failedAt, JSON.stringify(r.failedAt)).toBeUndefined()
    const box = brepOf(r.outputs.get(asPartName('b')) as Shape) as BrepHandle
    const kernel = getBrepApi()
    const box3d = kernel.getBoundingBox(box)
    const cx = (box3d.xmin + box3d.xmax) / 2
    const cy = (box3d.ymin + box3d.ymax) / 2
    const cz = (box3d.zmin + box3d.zmax) / 2
    expect(kernel.classifyPoint?.(box, { x: cx, y: cy, z: cz }, 1e-7)).toBe('in')
    expect(kernel.classifyPoint?.(box, { x: box3d.xmin, y: cy, z: cz }, 1e-7)).toBe('on')
    expect(kernel.classifyPoint?.(box, { x: box3d.xmin - 1, y: cy, z: cz }, 1e-7)).toBe('out')
  }, 120000)
})