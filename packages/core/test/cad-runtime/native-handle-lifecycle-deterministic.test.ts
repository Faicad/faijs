/**
 * cad-runtime/native-handle-lifecycle-deterministic — P1-6 确定性句柄计数断言。
 *
 * 通过 HostPorts.handleCounter 注入计数端口，统计原生 handle 的认领与释放：
 * - 成功脚本：执行结束后 liveHandles 恰等于 solidCache 持有的结果句柄集合；
 * - 异常中断（参数守卫/布尔失败）：临时句柄零泄漏（live 回落到基线）；
 * - dispose：全部存活句柄被释放，之后不再产生释放事件。
 * 全部断言不依赖 FinalizationRegistry 时序。
 */
import { describe, it, expect } from 'vitest'
import type { HostPorts } from '../../src/cad-runtime/ports'
import type { PartName } from '../../src/identity'
import { createRuntime, type CadRuntime } from '../../src/cad-runtime/runtime'
import { createHandleCounter, type HandleCounterProbe } from '../support/handle-counter'

const COMPLEX = `let a = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
let b = cad.box(4, 4, 4, { pnt: [0, 0, 0] })
let u = cad.union(a, b)
let c = cad.cylinder(3, 12)
let cut = cad.subtract(u, c)
cut.keep()
`

const FAIL_TEMP = `let bad = cad.union(cad.box(2, 2, 2, { pnt: [0, 0, 0] }), cad.sphere({ radius: -1 }))`

function portsWith(counter: HandleCounterProbe): HostPorts {
  return { events: { emit: () => undefined }, handleCounter: counter.port }
}

function solidHandlesOf(runtime: CadRuntime): Set<unknown> {
  const cache = (runtime as unknown as { brepChain: { solidCache: Map<PartName, unknown> } }).brepChain?.solidCache
  return new Set(cache ? cache.values() : [])
}

function makeRuntime(nativeLifetime: 'eager' | 'gc', counter: HandleCounterProbe): CadRuntime {
  return createRuntime(portsWith(counter), undefined, { nativeLifetime })
}

describe('P1-6 deterministic handle lifecycle (handleCounter port)', () => {
  it('eager: 成功脚本结束后 liveHandles 恰等于 solidCache 结果句柄集合', async () => {
    const counter = createHandleCounter()
    const runtime = makeRuntime('eager', counter)
    try {
      const res = await runtime.execute(COMPLEX)
      expect(res.failedAt).toBeUndefined()
      const expected = solidHandlesOf(runtime)
      expect(expected.size).toBeGreaterThan(0)
      expect([...counter.live]).toEqual(expect.arrayContaining([...expected]))
      expect(counter.live.size).toBe(expected.size)
      expect(counter.live).toEqual(expected)
      expect(counter.allocations).toBeGreaterThan(0)
    } finally {
      runtime.dispose()
    }
  })

  it('eager: 异常中断 op 的临时句柄零泄漏（失败执行后 live 回落到基线）', async () => {
    const counter = createHandleCounter()
    const runtime = makeRuntime('eager', counter)
    try {
      const res = await runtime.execute(FAIL_TEMP)
      expect(res.failedAt).toBeDefined()
      expect(counter.live.size).toBe(0)
      expect(runtime.persistentHandleCounts().solid).toBe(0)
      // 再跑一轮成功脚本，确认失败后计数没有被污染。
      const ok = await runtime.execute(COMPLEX)
      expect(ok.failedAt).toBeUndefined()
      expect(counter.live).toEqual(solidHandlesOf(runtime))
    } finally {
      runtime.dispose()
    }
  })

  it('eager: dispose 释放全部存活句柄（live 归零）', async () => {
    const counter = createHandleCounter()
    const runtime = makeRuntime('eager', counter)
    const res = await runtime.execute(COMPLEX)
    expect(res.failedAt).toBeUndefined()
    expect(counter.live.size).toBeGreaterThan(0)
    runtime.dispose()
    expect(counter.live.size).toBe(0)
  })

  it('gc: dispose 确定性释放全部存活句柄，之后不再有释放事件', async () => {
    const counter = createHandleCounter()
    const runtime = makeRuntime('gc', counter)
    const res = await runtime.execute(COMPLEX)
    expect(res.failedAt).toBeUndefined()
    expect(counter.live.size).toBeGreaterThan(0)
    runtime.dispose()
    expect(counter.live.size).toBe(0)
    const countAtDispose = counter.releaseEvents.length
    await new Promise<void>((resolve) => setTimeout(resolve, 50))
    expect(counter.releaseEvents.length).toBe(countAtDispose)
    expect(counter.releaseEvents.every((e) => e.reason === 'explicit')).toBe(true)
  })
})