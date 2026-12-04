/**
 * S5 探针：钉住 `Invalid shape ID` 的**原文与来源**（只记录，不改代码）。
 *
 * 背景（设计文档 `docs/plans/2026-12-04-selector-geom-identity.md` §3.5）：smlib 宿主上
 * 曾经在 `box → chamfer → fillet` 这种三步脚本里抛 `Invalid shape ID`。要判断这句话到底是
 * 「smlib 自己的报错」还是「occt 内核对陌生 id 的报错」，只能把原文钉住——
 * 本文件把三种来源分别复现一次：
 *
 * 1. occt-wasm 注册表里查不到的数字 id（`subShapeHashes` 直接吃）→ 原文；
 * 2. 已释放的句柄继续用 → 原文（同一句，id 号不同）；
 * 3. faijs 的入口形态断言（纯数据对象当句柄）→ `E_BAD_HANDLE`（**不是**内核原文）。
 *
 * 结论口径（写进 S6 的依据）：`Invalid shape ID` 是**内核注册表 miss**，不是身份判定失败；
 * 因此 faijs 侧只需要「用之前先判句柄是否还活着」，把崩溃降级成一次未命中，不需要猜身份。
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { getBrepApi, meshHandle } from '../../src/brep/handle-bridge'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import type { BrepHandle } from '../../src/brep/engine/types'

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

/** 抓住同步异常并取原文（内核抛的是普通 Error，message 里带 id）。 */
function captureMessage(fn: () => unknown): string {
  try {
    fn()
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
  throw new Error('期望抛错，实际没有抛')
}

describe('S5 探针：Invalid shape ID 的原文与来源', () => {
  it('A 未知数字 id → 内核原文含 "Invalid shape ID"', () => {
    const msg = captureMessage(() => kernel.subShapeHashes(987654 as unknown as BrepHandle, 'face', 1e6))
    // 钉原文：这是 occt-wasm 的注册表 miss 文案，不是 faijs 的命名/身份层报错。
    expect(msg).toContain('Invalid shape ID')
    expect(msg).toContain('987654')
  })

  it('B 已释放的句柄（仍被脚本引用）→ 同一句原文', () => {
    const box = kernel.makeBox(20, 20, 20)
    kernel.release(box)
    const msg = captureMessage(() => kernel.subShapeHashes(box, 'face', 1e6))
    expect(msg).toContain('Invalid shape ID')
  })

  it('C 纯数据对象当句柄 → faijs 的 E_BAD_HANDLE（入口断言先兜住，不会走到内核）', () => {
    const msg = captureMessage(() => meshHandle({ foo: 1 }))
    expect(msg).toContain('E_BAD_HANDLE')
    expect(msg).not.toContain('Invalid shape ID')
  })
})
