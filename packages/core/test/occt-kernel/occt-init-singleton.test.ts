import { describe, it, expect, beforeEach } from 'vitest'
import {
  setOcctWasmInitFn,
  initOcctWasm,
  resetOcctWasmForTests,
} from '../../src/occt-kernel/occtKernel'

describe('occt wasm init singleton', () => {
  beforeEach(() => {
    resetOcctWasmForTests()
  })

  it('rejects replacing the init hook while a kernel instance is alive', async () => {
    const k1 = { dispose() {}, release() {} }
    const fnA = async () => k1 as never
    setOcctWasmInitFn(fnA)
    expect(await initOcctWasm()).toBe(k1)
    // Same hook is idempotent.
    expect(() => setOcctWasmInitFn(fnA)).not.toThrow()
    // Different hook while kernel alive would create a second instance.
    const fnB = async () => ({ dispose() {}, release() {} }) as never
    expect(() => setOcctWasmInitFn(fnB)).toThrow(/E_OCCT_INIT_AFTER_KERNEL/)
    // Clearing also requires disposing/resetting first.
    expect(() => setOcctWasmInitFn(null)).toThrow(/E_OCCT_INIT_AFTER_KERNEL/)
  })

  it('allows replacing the hook after reset for tests', async () => {
    const k1 = { dispose() {}, release() {} }
    setOcctWasmInitFn(async () => k1 as never)
    expect(await initOcctWasm()).toBe(k1)
    resetOcctWasmForTests()
    const k2 = { dispose() {}, release() {} }
    setOcctWasmInitFn(async () => k2 as never)
    expect(await initOcctWasm()).toBe(k2)
  })
})