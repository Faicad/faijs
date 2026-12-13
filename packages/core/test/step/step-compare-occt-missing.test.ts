/**
 * @vitest-environment node
 *
 * OCCT 未初始化时的错误契约（2026-12-13）：compareStepBuffers 必须抛出带
 * `code: 'E_OCCT_NOT_INITIALIZED'` 的错误，且不做任何降级比较（无旁路红线）。
 *
 * 本文件独立：initOcctWasm 的单例一旦初始化失败会缓存 rejected promise，
 * 放进共享文件会污染其他用例。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { setOcctWasmInitFn, disposeOcctWasm } from '../../src/occt-kernel/occtKernel'
import { compareStepBuffers, E_OCCT_NOT_INITIALIZED } from '../../src/step/step-compare'

describe('compareStepBuffers: 内核缺失', () => {
  beforeAll(() => {
    // 丢掉同 worker 可能已缓存的真实内核，确保注入的失败挂点真的被调用。
    disposeOcctWasm()
    setOcctWasmInitFn(async () => {
      throw new Error('no wasm in this realm')
    })
  })

  afterAll(() => {
    // 恢复干净状态：清挂点并丢弃缓存的 rejected promise。
    setOcctWasmInitFn(null)
    disposeOcctWasm()
  })

  it('抛 E_OCCT_NOT_INITIALIZED 并保留 cause', async () => {
    const bytes = { data: new Uint8Array([1, 2, 3]) }
    const err = await compareStepBuffers(bytes, bytes).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    const e = err as Error & { code?: string; cause?: unknown }
    expect(e.code).toBe(E_OCCT_NOT_INITIALIZED)
    expect(e.message).toContain(E_OCCT_NOT_INITIALIZED)
    expect(String(e.cause)).toContain('no wasm in this realm')
  })
})
