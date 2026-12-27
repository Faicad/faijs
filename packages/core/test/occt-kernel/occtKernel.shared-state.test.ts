/**
 * occtKernel 跨实例共享状态测试。
 *
 * 内核单例（kernelInstance/initPromise/customInitFn）挂在 globalThis 共享，保证多份
 * faijs 模块实例看到同一个内核与句柄域。本测试钉住共享语义与生命周期边界：
 * - 注入挂点写入 globalThis 共享状态；
 * - init 幂等且全局共享；
 * - dispose 重置并允许重新初始化；
 * - 实例存活时替换挂点显式报错 E_OCCT_INIT_AFTER_KERNEL；
 * - stateVersion 不匹配显式报错（禁止静默混用旧结构）。
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  setOcctWasmInitFn,
  initOcctWasm,
  getKernel,
  disposeOcctWasm,
} from '../../src/occt-kernel/occtKernel'
import type { OcctKernel } from 'occt-wasm'

const OCCT_KERNEL_KEY = '__FAICAD_FAIJS_OCCT_KERNEL__'

interface SharedState {
  stateVersion: number
  kernelInstance: unknown
  initPromise: unknown
  customInitFn: unknown
}

function sharedOcctState(): SharedState | undefined {
  return (globalThis as unknown as Record<string, SharedState>)[OCCT_KERNEL_KEY]
}

function makeFakeKernel(): OcctKernel {
  return {
    fake: true,
    disposed: false,
    [Symbol.dispose]() {
      ;(this as { disposed: boolean }).disposed = true
    },
  } as unknown as OcctKernel
}

beforeEach(() => {
  delete (globalThis as Record<string, unknown>)[OCCT_KERNEL_KEY]
})

afterEach(() => {
  delete (globalThis as Record<string, unknown>)[OCCT_KERNEL_KEY]
})

describe('occt kernel globalThis 共享状态', () => {
  it('OCCT-1: setOcctWasmInitFn 写入 globalThis 共享挂点（跨实例生效的机制前提）', () => {
    const fn = async () => makeFakeKernel()
    setOcctWasmInitFn(fn)
    const st = sharedOcctState()
    expect(st).toBeDefined()
    expect(st?.stateVersion).toBe(1)
    expect(st?.customInitFn).toBe(fn)
  })

  it('OCCT-2: init 幂等——多次调用共享同一次初始化，内核写入共享状态', async () => {
    let calls = 0
    const kernel = makeFakeKernel()
    setOcctWasmInitFn(async () => {
      calls += 1
      return kernel
    })
    const a = await initOcctWasm()
    const b = await initOcctWasm()
    expect(a).toBe(b)
    expect(a).toBe(kernel)
    expect(calls).toBe(1)
    expect(sharedOcctState()?.kernelInstance).toBe(kernel)
    expect(getKernel()).toBe(kernel)
  })

  it('OCCT-3: 第二份"实例"通过 globalThis 拿到同一内核（跨实例句柄互通的前提）', async () => {
    const kernel = makeFakeKernel()
    setOcctWasmInitFn(async () => kernel)
    await initOcctWasm()
    expect(sharedOcctState()?.kernelInstance).toBe(kernel)
    expect(getKernel()).toBe(kernel)
  })

  it('OCCT-4: dispose 重置共享状态并允许重新初始化', async () => {
    const k1 = makeFakeKernel()
    const k2 = makeFakeKernel()
    setOcctWasmInitFn(async () => k1)
    await initOcctWasm()
    expect(getKernel()).toBe(k1)

    disposeOcctWasm()
    expect(() => getKernel()).toThrow(/occt-wasm kernel not initialized/)
    expect(sharedOcctState()?.kernelInstance).toBeNull()
    expect(sharedOcctState()?.initPromise).toBeNull()

    setOcctWasmInitFn(async () => k2)
    await initOcctWasm()
    expect(getKernel()).toBe(k2)
  })

  it('OCCT-5: stateVersion 不匹配显式报错（禁止静默混用旧结构）', () => {
    setOcctWasmInitFn(async () => makeFakeKernel())
    const st = sharedOcctState()!
    st.stateVersion = 99
    try {
      expect(() => setOcctWasmInitFn(null)).toThrow(/state version mismatch/)
      expect(() => disposeOcctWasm()).toThrow(/state version mismatch/)
    } finally {
      st.stateVersion = 1
    }
  })

  it('OCCT-6: 实例存活时更换挂点显式报 E_OCCT_INIT_AFTER_KERNEL', async () => {
    const k1 = makeFakeKernel()
    const fnA = async () => k1
    setOcctWasmInitFn(fnA)
    expect(await initOcctWasm()).toBe(k1)
    expect(() => setOcctWasmInitFn(fnA)).not.toThrow()
    expect(() => setOcctWasmInitFn(async () => makeFakeKernel())).toThrow(/E_OCCT_INIT_AFTER_KERNEL/)
    expect(() => setOcctWasmInitFn(null)).toThrow(/E_OCCT_INIT_AFTER_KERNEL/)
  })
})