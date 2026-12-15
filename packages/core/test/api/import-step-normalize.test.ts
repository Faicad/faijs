/**
 * @vitest-environment node
 *
 * A3 (建模实测问题整改): STEP placement 往返与规范化测试。
 *
 * 验证两件事：
 * 1. `cad.import_step({ path, normalize: true })` 把导入几何平移到包围盒最小角
 *    对齐原点（xmin/ymin/zmin → 0），消除大坐标偏移。
 * 2. 原始 placement 记录在 `shape.meta.metadata['faijs:originalPlacement']` 中。
 *
 * 测试策略：
 * - 用 occt 建一个 box 并 translate 到大坐标（4020, -3595, 3384），
 *   导出 STEP 文本；
 * - 分别用无选项和 `normalize: true` 导入该 STEP；
 * - 无选项：包围盒最小角 ≈ (4020, -3595, 3384)（保留原始 placement）；
 * - normalize：包围盒最小角 ≈ (0, 0, 0)（归一化到原点）；
 * - normalize 的 Shape.meta.metadata 含 `faijs:originalPlacement`。
 *
 * Run: npx vitest run test/api/import-step-normalize.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { HostPorts } from '../../src/cad-runtime/ports'
import {
  configureBackends,
  CONTRACT_VERSION,
  type Backends,
} from '../../src/runtime-state'
import { __resetEngineRegistriesForTests } from '../../src/brep/engine/registry'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { createEditorRuntime } from '../support/editor-ops'
import { import_step } from '../../src/api/import-step'
import { asPartName } from '../../src/identity'
import type { Shape } from '../../src/shape/types'
import { brepOf } from '../../src/shape'
import type { BrepHandle } from '../../src/brep/engine/types'

const OFFSET = { dx: 4020, dy: -3595, dz: 3384 }
const BOX_SIZE = 10

let stepText: string

beforeAll(async () => {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
  await initOcctWasm()
  const brep = await getActiveBrepEngine()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { mode: 'auto', brepEngineId: 'occt' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)

  // 构造一个带大坐标偏移的 STEP 文件
  const kernel = getBrepApi()
  const box = kernel.makeBox(BOX_SIZE, BOX_SIZE, BOX_SIZE)
  const offsetBox = kernel.translate(box, OFFSET.dx, OFFSET.dy, OFFSET.dz)
  kernel.release(box)
  const text = kernel.exportStep(offsetBox)
  kernel.release(offsetBox)
  stepText = typeof text === 'string' ? text : new TextDecoder().decode(new Uint8Array(text as ArrayBuffer))
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function makePorts(buffer: ArrayBuffer): HostPorts {
  return {
    events: { emit: () => undefined },
    hostEnv: 'node',
    assets: {
      resolveByKey: async () => ({ bytes: buffer }),
      resolveFile: async () => buffer,
      resolveUrl: async () => ({ bytes: buffer }),
    },
  } as unknown as HostPorts
}

function bboxOf(s: Shape) {
  return getBrepApi().getBoundingBox(brepOf(s) as BrepHandle)
}

describe('A3: import_step normalize 选项', () => {
  it('无 normalize：保留原始 placement，包围盒最小角在大坐标', async () => {
    const buffer = new TextEncoder().encode(stepText).buffer
    const runtime = createEditorRuntime(makePorts(buffer), 'brep')
    const result = await runtime.execute(
      `let a = cad.import_step({ path: 'offset.step' })\nlet r = a`,
    )
    expect(result.failedAt).toBeUndefined()
    const entry = result.brepSolids!.get(asPartName('a'))
    expect(entry).toBeDefined()
    const bbox = entry!.kernel.getBoundingBox(entry!.solid)
    expect(bbox.xmin).toBeCloseTo(OFFSET.dx, 1)
    expect(bbox.ymin).toBeCloseTo(OFFSET.dy, 1)
    expect(bbox.zmin).toBeCloseTo(OFFSET.dz, 1)
  })

  it('normalize: true：平移到原点，包围盒最小角 ≈ (0, 0, 0)', async () => {
    const buffer = new TextEncoder().encode(stepText).buffer
    const runtime = createEditorRuntime(makePorts(buffer), 'brep')
    const result = await runtime.execute(
      `let a = cad.import_step({ path: 'offset.step', normalize: true })\nlet r = a`,
    )
    expect(result.failedAt).toBeUndefined()
    const entry = result.brepSolids!.get(asPartName('a'))
    expect(entry).toBeDefined()
    const bbox = entry!.kernel.getBoundingBox(entry!.solid)
    expect(bbox.xmin).toBeCloseTo(0, 1)
    expect(bbox.ymin).toBeCloseTo(0, 1)
    expect(bbox.zmin).toBeCloseTo(0, 1)
    // 体积不变
    expect(entry!.kernel.getVolume(entry!.solid)).toBeCloseTo(BOX_SIZE ** 3, 2)
  })

  it('normalize: true：Shape.meta.metadata 记录原始 placement', async () => {
    const buffer = new TextEncoder().encode(stepText).buffer
    const runtime = createEditorRuntime(makePorts(buffer), 'brep')
    const result = await runtime.execute(
      `let a = cad.import_step({ path: 'offset.step', normalize: true })\nlet r = a`,
    )
    expect(result.failedAt).toBeUndefined()
    const shape = result.outputs.get(asPartName('a')) as Shape
    expect(shape.meta).toBeDefined()
    expect(shape.meta!.metadata).toBeDefined()
    expect(shape.meta!.metadata!['faijs:normalized']).toBe('true')
    const placement = JSON.parse(shape.meta!.metadata!['faijs:originalPlacement'])
    expect(placement.dx).toBeCloseTo(OFFSET.dx, 1)
    expect(placement.dy).toBeCloseTo(OFFSET.dy, 1)
    expect(placement.dz).toBeCloseTo(OFFSET.dz, 1)
  })

  it('normalize: true 对已在原点的几何无副作用', async () => {
    // 构造一个在原点的 box 的 STEP（xmin=0, ymin=0, zmin=0）
    const kernel = getBrepApi()
    const box = kernel.makeBox(BOX_SIZE, BOX_SIZE, BOX_SIZE)
    const text = kernel.exportStep(box)
    kernel.release(box)
    const originStep = typeof text === 'string' ? text : new TextDecoder().decode(new Uint8Array(text as ArrayBuffer))
    const buffer = new TextEncoder().encode(originStep).buffer
    const runtime = createEditorRuntime(makePorts(buffer), 'brep')
    const result = await runtime.execute(
      `let a = cad.import_step({ path: 'origin.step', normalize: true })\nlet r = a`,
    )
    expect(result.failedAt).toBeUndefined()
    const entry = result.brepSolids!.get(asPartName('a'))
    expect(entry).toBeDefined()
    const bbox = entry!.kernel.getBoundingBox(entry!.solid)
    expect(bbox.xmin).toBeCloseTo(0, 6)
    expect(bbox.ymin).toBeCloseTo(0, 6)
    expect(bbox.zmin).toBeCloseTo(0, 6)
  })

  it('直连 import_step({ path, normalize })：与脚本面同结论（L2 覆盖）', async () => {
    // 直连路径没有 runtime 的 ports，`assets.resolveFile` 要从 backends 自备——
    // 这正是"脚本面走 ports、TS 面走 backends"两条通道的分界。
    const buffer = new TextEncoder().encode(stepText).buffer
    const brep = await getActiveBrepEngine()
    configureBackends({
      contractVersion: CONTRACT_VERSION,
      config: { mode: 'brep', brepEngineId: 'occt' },
      kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
      fonts: undefined,
      texture: undefined,
      assets: { resolveFile: async () => buffer },
      events: { emit: () => undefined },
    } as unknown as Backends)

    const shape = await import_step({ path: 'offset.step', normalize: true })
    const bbox = bboxOf(shape)
    expect(bbox.xmin).toBeCloseTo(0, 1)
    expect(bbox.ymin).toBeCloseTo(0, 1)
    expect(bbox.zmin).toBeCloseTo(0, 1)
    expect(shape.meta?.metadata?.['faijs:normalized']).toBe('true')
    const placement = JSON.parse(shape.meta!.metadata!['faijs:originalPlacement'])
    expect(placement.dx).toBeCloseTo(OFFSET.dx, 1)

    // 不传 normalize：原样保留大坐标（同一个直连入口的对照）
    const raw = await import_step({ path: 'offset.step' })
    expect(bboxOf(raw).xmin).toBeCloseTo(OFFSET.dx, 1)
  })
})
