/**
 * S6：句柄失效的收口（`Invalid shape ID` → 一次未命中）。
 *
 * 设计文档 `docs/plans/2026-12-04-selector-geom-identity.md` §3.5。三件事的验收：
 * 1. `faceHashesOrEmpty` 把「句柄不在内核登记表」降级成 `[]`，其它异常照旧抛（不拿容错掩 bug）；
 * 2. `isHandleAlive` 可判存活（活句柄 true，已释放 false）；
 * 3. `buildShapeResolutionContext` 拿到失效句柄时**不把 raw id 送进内核**——
 *    返回 undefined（调用方按 not-found / hint 快照处理），而不是抛 `Invalid shape ID`。
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { faceHashesOrEmpty, isHandleAlive, buildShapeResolutionContext } from '../../../src/api/topo-resolve'
import { getBrepApi } from '../../../src/brep/handle-bridge'
import { registerOcctBrepEngine } from '../../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../../src/brep/engine/registry'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../../src/runtime-state'
import { ensureSlot } from '../../../src/shape'
import type { BrepEngineApi } from '../../../src/brep/engine/primitives'
import type { BrepHandle } from '../../../src/brep/engine/types'

const CAD_LIBS = undefined
void CAD_LIBS

let kernel: BrepEngineApi

beforeAll(async () => {
  await registerOcctBrepEngine()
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
  kernel = getBrepApi()
}, 120000)

describe('S6 句柄失效收口', () => {
  it('A 活句柄：能取 hash、isHandleAlive 为 true', () => {
    const box = kernel.makeBox(20, 20, 20)
    expect(faceHashesOrEmpty(kernel, box).length).toBe(6)
    expect(isHandleAlive(kernel, box)).toBe(true)
    kernel.release(box)
  })

  it('B 已释放句柄：降级成空集合 + false，不抛', () => {
    const box = kernel.makeBox(20, 20, 20)
    kernel.release(box)
    expect(faceHashesOrEmpty(kernel, box)).toEqual([])
    expect(isHandleAlive(kernel, box)).toBe(false)
  })

  it('C 非「句柄失效」的异常照旧抛出（容错不许掩住真 bug）', () => {
    const stub = {
      subShapeHashes: vi.fn(() => {
        throw new Error('[kernel] tessellation exploded')
      }),
    } as unknown as BrepEngineApi
    expect(() => faceHashesOrEmpty(stub, 1 as unknown as BrepHandle)).toThrow(/tessellation exploded/)
  })

  it('D 槽里是失效句柄时：上下文构造不触内核、返回 undefined', () => {
    const box = kernel.makeBox(20, 20, 20)
    const shape = { positions: new Float32Array(), indices: new Uint32Array() }
    ensureSlot(shape).solid = box
    kernel.release(box)
    expect(buildShapeResolutionContext(kernel, shape as never)).toBeUndefined()
  })
})
