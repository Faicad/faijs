/**
 * @vitest-environment node
 *
 * G5c — pocket / boss 的**前门闭合校验**（`E_PROFILE_OPEN`）
 *
 * 背景：开口轮廓当截面能一路通过 `makeFace` → `extrude` → `cut`，全程不报错，
 * 最后给出一个体积 **−27.73 mm³** 的坏实体。体积守门（G5b）只能事后说"结果不对"，
 * 说不出"轮廓开口"。闭合性是结构性质，调用当刻就能判，所以 `profileToFace` 现在
 * 先查 `curveIsClosed`，开口直接报 `E_PROFILE_OPEN`。
 *
 * 本文件钉住四条边界：
 * 1. `pocket` / `boss` 的开口 wire → `E_PROFILE_OPEN`，文案带修法（`closed: true`）；
 * 2. **近闭合**（差 0.5 mm 没合上）同样拦下——这正是 `makeFace` 造非法面的那一档；
 * 3. 闭合 wire 照常工作（体积 3952 / 4048），草图来自 `createSketch` 的同样放行；
 * 4. 非 wire（面句柄）当 profile 仍报 `COMPOUND_PROFILE_INVALID`，两条错误条件不相交。
 *
 * Run: npx vitest run test/api/profile-closed-gate.test.ts
 */

import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import { box } from '../../src/api/primitives'
import { wire } from '../../src/api/wire'
import { pocket, boss } from '../../src/api/generated/operations'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { asPartName } from '../../src/identity'

beforeAll(async () => {
  await initOcctWasm()
  await registerOcctBrepEngine()
  const brep = (await getActiveBrepEngine()).primitives
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt' },
    kernel: { brep, csg: undefined, sdf: undefined },
    fonts: undefined, texture: undefined, assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120_000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function volumeOf(s: Shape): number {
  const api = getBrepApi()
  const solids = api.getSubShapes(brepOf(s) as never, 'solid' as never) as unknown[]
  return solids.reduce<number>((sum, solid) => sum + Number(api.getVolume(solid as never)), 0)
}

async function rejectionOf(p: Promise<unknown>): Promise<Error & { code?: string }> {
  try {
    await p
  } catch (e) {
    return e as Error & { code?: string }
  }
  throw new Error('expected the call to reject, but it resolved')
}

/** 4×4 正方形，逆时针，首尾点重合（闭合）。 */
const CLOSED = [[-2, -2, 0], [2, -2, 0], [2, 2, 0], [-2, 2, 0]]
/** 同上但**去掉收口段**：首尾相距 4 mm 的开口链。 */
const OPEN = [[-2, -2, 0], [2, -2, 0], [2, 2, 0], [-2, 2, 0]]
/** 近闭合：最后一点离起点只差 0.5 mm——`makeFace` 会"成功"并造出非法面。 */
const NEAR_CLOSED = [[-2, -2, 0], [2, -2, 0], [2, 2, 0], [-2.5, 2, 0], [-2, -2 + 0.0, 0.5]]

const plate = async (): Promise<Shape> => (await box({ width: 20, depth: 20, height: 10, pnt: [-10, -10, -5] })) as Shape
const openWire = async (): Promise<Shape> => (await wire(OPEN as never)) as Shape
const closedWire = async (): Promise<Shape> => (await wire(CLOSED as never, { closed: true } as never)) as Shape

describe('G5c 开口轮廓在 pocket / boss 入口被拦下', () => {
  it('pocket 用开口 wire 当截面 → E_PROFILE_OPEN，文案点出 op 与修法', async () => {
    const err = await rejectionOf(
      Promise.resolve().then(async () => pocket((await plate()) as never, { profile: await openWire(), depth: 3 } as never)),
    )
    expect(err.code).toBe('E_PROFILE_OPEN')
    // 展示形如 `[faijs/op] pocket: E_PROFILE_OPEN: the profile is not a closed wire — …`
    expect(err.message).toMatch(/\[faijs\/op\] pocket: E_PROFILE_OPEN/)
    expect(err.message).toMatch(/not a closed wire/)
    expect(err.message).toMatch(/closed: true/)
    // 还得说清"开放链另有用途"，否则作者会以为 wire 本身不能用。
    expect(err.message).toMatch(/as:"wire"/)
  }, 240_000)

  it('boss 用开口 wire 当截面 → E_PROFILE_OPEN，点名 boss 而不是 pocket', async () => {
    const err = await rejectionOf(
      Promise.resolve().then(async () => boss((await plate()) as never, { profile: await openWire(), height: 3 } as never)),
    )
    expect(err.code).toBe('E_PROFILE_OPEN')
    expect(err.message).toMatch(/\[faijs\/op\] boss: E_PROFILE_OPEN/)
    expect(err.message).not.toMatch(/pocket/)
  }, 240_000)

  it('近闭合（差 0.5 mm）同样拦下——这是 makeFace 会造非法面的那一档', async () => {
    const near = (await wire(NEAR_CLOSED as never)) as Shape
    const err = await rejectionOf(
      Promise.resolve().then(async () => pocket((await plate()) as never, { profile: near, depth: 3 } as never)),
    )
    expect(err.code).toBe('E_PROFILE_OPEN')
  }, 240_000)
})

describe('G5c 闭合轮廓不受影响', () => {
  it('pocket({ closed wire }) 正常：体积 4000 − 48', async () => {
    const out = (await pocket((await plate()) as never, { profile: await closedWire(), depth: 3 } as never)) as Shape
    expect(volumeOf(out)).toBeCloseTo(3952, 3)
  }, 240_000)

  it('boss({ closed wire }) 正常：体积 4000 + 48', async () => {
    const out = (await boss((await plate()) as never, { profile: await closedWire(), height: 3 } as never)) as Shape
    expect(volumeOf(out)).toBeCloseTo(4048, 3)
  }, 240_000)

  it('脚本面：createSketch 的闭合轮廓当截面照常工作（不误杀草图路径）', async () => {
    const code = [
      'const base = cad.box(20, 20, 10, { pnt: [-10, -10, -5] })',
      "const sk = cad.createSketch({ shapes: [{ kind: 'rect', w: 4, d: 4 }], as: 'wire' })",
      'const out = cad.pocket(base, { profile: sk, depth: 3 })',
    ].join('\n')
    const result = await new CadRuntime({ events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts, { cad: createApiNamespaceWithEditorOps() }, ).execute(code)
    expect(result.failedAt).toBeUndefined()
    expect(volumeOf(result.outputs.get(asPartName('out')) as Shape)).toBeCloseTo(3952, 3)
  }, 240_000)
})

describe('G5c 错误条件不相交：非 wire 不报 E_PROFILE_OPEN', () => {
  it('面句柄当 profile → COMPOUND_PROFILE_INVALID（不是"开口"）', async () => {
    const face = (await box({ width: 4, depth: 4, height: 1, pnt: [-2, -2, -0.5] })) as Shape
    const err = await rejectionOf(
      Promise.resolve().then(async () =>
        pocket((await plate()) as never, { profile: { ...face, kind: 'face' } as never, depth: 3 } as never),
      ),
    )
    // 面句柄不是闭合 wire；曲线闭合查询会抛，落进 COMPOUND_PROFILE_INVALID 分支。
    expect(err.code).toBe('E_COMPOUND_PROFILE_INVALID')
    expect(err.message).toMatch(/closed wire/)
  }, 240_000)
})