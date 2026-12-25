/**
 * cad-runtime/native-handle-lifetime-gc — GC 驱动的原生句柄生命周期（方案 2026-12-11）。
 *
 * 背景：默认 `'eager'` 档在变量槽被覆盖时释放旧句柄，「是否还有引用者」按注册表视图
 * （solidCache + meshSolidRegistry）判定。逃逸进数组元素的 Shape 不在视图内——
 * 同一个「数组追加」的两种书写形态，只有碰巧触发 receiver 写回的那一种安全：
 *
 * ```
 * let xs = []
 * let a = cad.box(1, 1, 1)
 * xs.push(a)              // 裸成员调用 → receiver 写回 → 元素登记为 xs.0 → 被钉住
 * let n = xs.push(a)      // 赋值消费了成员调用 → 无写回 → 不登记 → a 被覆盖后悬垂
 * a = cad.box(2, 2, 2)
 * let c = cad.compound({ members: xs })
 * ```
 *
 * `nativeLifetime: 'gc'` 档把不变量改成「原生对象存活 ⇔ 至少一个 Shape wrapper 可达」：
 * 覆盖不释放，最后一个 wrapper 被 GC 回收后才释放。
 *
 * 本文件守护（occt 引擎）：
 *  1. `'eager'` 档行为不变——悬垂复现组仍然失败（特征测试，默认路径零行为变化）；
 *  2. `'gc'` 档两种书写形态都成功、产物几何等价；
 *  3. `'gc'` 档覆盖不即时释放；逃逸引用保活；wrapper 全部不可达并被 GC 回收后才释放，
 *     solidCache 里以该句柄登记的名字条目随之撤销；
 *  4. `'gc'` 档增量 update 后 solidCache 全部句柄仍可查询；
 *  5. `'gc'` 档 `dispose()` 释放全部存活句柄，且之后不再有 finalizer 触碰内核。
 *
 * Run: npx vitest run test/cad-runtime/native-handle-lifetime-gc.test.ts
 */
import { describe, it, expect } from 'vitest'
import type { HostPorts } from '../../src/cad-runtime/ports'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import type { PartName } from '../../src/identity'
import { createRuntime, CadRuntime } from '../../src/cad-runtime/runtime'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { getSlot } from '../../src/shape'
import {
  adoptNativeHandle,
  getNativeLifetime,
  getNativeLifetimeMode,
  setNativeLifetime,
} from '../../src/runtime-state'
import { untilAfterGc, churnFor } from '../support/force-gc'
import { createHandleCounter, type HandleCounterProbe } from '../support/handle-counter'

const ESCAPE_CONTROL = `let xs = []
let a = cad.box(1, 1, 1, { pnt: [0, 0, 0] })
xs.push(a)
a = cad.box(2, 2, 2, { pnt: [0, 0, 0] })
let c = cad.compound({ members: xs })
c.keep()
`

const ESCAPE_REPRO = `let xs = []
let a = cad.box(1, 1, 1, { pnt: [0, 0, 0] })
let n = xs.push(a)
a = cad.box(2, 2, 2, { pnt: [0, 0, 0] })
let c = cad.compound({ members: xs })
c.keep()
`

function ports(counter?: HandleCounterProbe): HostPorts {
  return { events: { emit: () => undefined }, ...(counter ? { handleCounter: counter.port } : {}) }
}

/** 测试诊断口：runtime 的持久名字登记表（既有 probe 测试同款的结构访问）。 */
interface RuntimeInternals {
  brepChain: { solidCache: Map<PartName, number> } | null
}

function solidCacheOf(runtime: CadRuntime): Map<PartName, number> {
  return (runtime as unknown as RuntimeInternals).brepChain!.solidCache
}

/** 当前引擎的 L1 内核面（engine.primitives；runtime 的释放调用就落在它上面）。 */
async function kernel(): Promise<BrepEngineApi> {
  return (await getActiveBrepEngine()).primitives
}


/**
 * 取执行器 ctx 里数组变量某个元素 Shape 携带的 BREP 句柄（逃逸引用的观察口）。
 * @param runtime - 已执行的 runtime。
 * @param name - 数组变量名。
 * @returns 该数组首元素 Shape 的句柄。
 */
function escapedHandleOf(runtime: CadRuntime, name: string): number {
  const ctx = (runtime as unknown as { directExecutor: { getCtxVar(key: string): unknown } }).directExecutor
  const xs = ctx.getCtxVar(name) as unknown
  const handle = getSlot((xs as unknown[])[0] as object)?.solid
  expect(typeof handle).toBe('number')
  return handle as number
}

/** 包围盒的三边边长（几何等价判据；occt 对 compound 的 getVolume 不具可比性）。 */
function extentsOf(api: BrepEngineApi, handle: number | undefined): number[] {
  expect(handle).toBeDefined()
  const bb = api.getBoundingBox(handle as never)
  return [bb.xmax - bb.xmin, bb.ymax - bb.ymin, bb.zmax - bb.zmin]
}

function makeRuntime(nativeLifetime: 'eager' | 'gc', counter?: HandleCounterProbe): CadRuntime {
  return createRuntime(ports(counter), undefined, { nativeLifetime })
}

describe('原生句柄生命周期：eager 档（缺省）行为不变', () => {
  it('GOTCHA: 裸成员调用 xs.push(a) 碰巧被 receiver 写回钉住 → 执行成功', async () => {
    const runtime = makeRuntime('eager')
    try {
      const r = await runtime.execute(ESCAPE_CONTROL)
      expect(r.failedAt).toBeUndefined()
    } finally {
      runtime.dispose()
    }
  })

  it('特征测试: let n = xs.push(a) 不触发写回 → 逃逸元素在变量被覆盖后悬垂', async () => {
    const runtime = makeRuntime('eager')
    try {
      const r = await runtime.execute(ESCAPE_REPRO)
      // 默认档的已知缺陷（本文件即为其治理方案的特征测试）：翻转默认档位时，
      // 这条断言必须一并更新。
      expect(r.failedAt).toBeDefined()
      expect(r.failedAt?.code).toBe('E_INVALID_SHAPE_ID')
    } finally {
      runtime.dispose()
    }
  })
})

describe('原生句柄生命周期：gc 档（nativeLifetime: "gc"）', () => {
  it('两种书写形态都执行成功，且产物几何等价', async () => {
    const api = await kernel()
    const perForm: Array<{ a: number[]; c: number[] }> = []
    for (const code of [ESCAPE_CONTROL, ESCAPE_REPRO]) {
      const runtime = makeRuntime('gc')
      try {
        let r = await runtime.execute(code)
        expect(r.failedAt).toBeUndefined()
        const cache = solidCacheOf(runtime)
        perForm.push({ a: extentsOf(api, cache.get('a' as PartName)), c: extentsOf(api, cache.get('c' as PartName)) })
        r = null as never
      } finally {
        runtime.dispose()
      }
    }
    // a = 2×2×2；c = 只含逃逸元素 xs[0]（1×1×1）的 compound。
    for (const form of perForm) {
      expect(form.a).toEqual([2, 2, 2])
      expect(form.c).toEqual([1, 1, 1])
    }
  })

  it('覆盖不即时释放；wrapper 全部不可达并被 GC 回收后才释放，名字条目不被误删', async () => {
    const counter = createHandleCounter()
    const api = await kernel()
    const runtime = makeRuntime('gc', counter)
    try {
      let r1 = await runtime.execute(`let a = cad.box(1, 1, 1, { pnt: [0, 0, 0] })`)
      expect(r1.failedAt).toBeUndefined()
      const first = solidCacheOf(runtime).get('a' as PartName)!
      expect(counter.live.has(first)).toBe(true)
      r1 = null as never

      let r2 = await runtime.append(`a = cad.box(2, 2, 2, { pnt: [0, 0, 0] })`)
      expect(r2.failedAt).toBeUndefined()
      const second = solidCacheOf(runtime).get('a' as PartName)
      r2 = null as never
      expect(second).not.toBe(first)
      // 新句柄是活体（2×2×2）；旧句柄的名字条目已被新句柄顶替；覆盖不即时释放。
      expect(extentsOf(api, second)).toEqual([2, 2, 2])
      expect(solidCacheOf(runtime).size).toBe(1)
      expect(counter.live.has(first)).toBe(true)
      expect(counter.releaseEvents.some((e) => e.handle === first)).toBe(false)

      // 旧 wrapper 不可达：GC 回收后 finalizer 释放旧句柄（计数端口确定性观察）。
      const released = await untilAfterGc(() => !counter.live.has(first), 60_000)
      expect(released, `旧句柄 ${first} 应在 GC 后被释放`).toBe(true)
      expect(counter.releaseEvents.some((e) => e.handle === first && e.reason === 'collected')).toBe(true)
      // 名字条目没有被晚到的 finalizer 误删：登记表里仍是新句柄，新句柄也未被释放。
      expect(solidCacheOf(runtime).get('a' as PartName)).toBe(second)
      expect(solidCacheOf(runtime).size).toBe(1)
      expect(counter.live.has(second)).toBe(true)
    } finally {
      runtime.dispose()
    }
  }, 120_000)

  it('逃逸进数组的引用保活旧句柄：分配压力下旧句柄不被释放，后续 compound 仍可用', async () => {
    const counter = createHandleCounter()
    const api = await kernel()
    const runtime = makeRuntime('gc', counter)
    try {
      let r = await runtime.execute(`let xs = []
let a = cad.box(1, 1, 1, { pnt: [0, 0, 0] })
let n = xs.push(a)
a = cad.box(2, 2, 2, { pnt: [0, 0, 0] })
`)
      expect(r.failedAt).toBeUndefined()
      r = null as never
      // 第一个 box 的句柄：变量 a 已被顶替，solidCache 里没有它，只剩 xs[0] 的引用。
      const escaped = escapedHandleOf(runtime, 'xs')
      expect(solidCacheOf(runtime).values() as unknown as number[]).not.toContain(escaped)
      expect(counter.live.has(escaped)).toBe(true)
      await churnFor(1500)
      // xs[0] 仍引用旧 Shape wrapper：该句柄（1×1×1）绝不能被释放，仍是可查询的活体。
      // （拓扑构建产生的子形状临时 wrapper 会被 GC 正常回收，不在断言范围内。）
      expect(counter.releaseEvents.some((e) => e.handle === escaped), '被逃逸引用持有的句柄不得释放').toBe(false)
      expect(counter.live.has(escaped)).toBe(true)
      expect(() => api.getBoundingBox(escaped as never)).not.toThrow()
      let r2 = await runtime.append(`let c = cad.compound({ members: xs })
c.keep()
`)
      expect(r2.failedAt).toBeUndefined()
      expect(extentsOf(api, solidCacheOf(runtime).get('c' as PartName))).toEqual([1, 1, 1])
      r2 = null as never
    } finally {
      runtime.dispose()
    }
  }, 120_000)

  it('内联成员的 compound：成员 wrapper 不可达并被 GC 回收后，容器仍是活体', async () => {
    const api = await kernel()
    const runtime = makeRuntime('gc')
    try {
      let r = await runtime.execute(`let c = cad.compound({ members: [cad.box(1, 1, 1, { pnt: [0, 0, 0] }), cad.box(2, 2, 2, { pnt: [0, 0, 0] })] })
`)
      expect(r.failedAt).toBeUndefined()
      const compound = solidCacheOf(runtime).get('c' as PartName)
      r = null as never
      await churnFor(1500)
      // occt 的 compound 是内核对象、自己持有成员；成员句柄被回收不影响容器。
      expect(extentsOf(api, compound)).toEqual([2, 2, 2])
      expect(() => api.getSubShapes(compound as never, 'solid')).not.toThrow()
    } finally {
      runtime.dispose()
    }
  }, 120_000)

  it('增量 update（后缀重放）成功，solidCache 全部句柄仍可查询', async () => {
    const api = await kernel()
    const runtime = makeRuntime('gc')
    try {
      let r1 = await runtime.execute(ESCAPE_REPRO)
      expect(r1.failedAt).toBeUndefined()
      r1 = null as never
      const next = ESCAPE_REPRO.replace("cad.box(2, 2, 2, { pnt: [0, 0, 0] })", "cad.box(3, 3, 3, { pnt: [0, 0, 0] })")
      let r2 = await runtime.update(ESCAPE_REPRO, next)
      expect(r2.failedAt).toBeUndefined()
      const cache = solidCacheOf(runtime)
      for (const [part, handle] of cache) {
        expect(
          () => api.getSubShapes(handle as never, 'face'),
          `update 后 solidCache 句柄必须存活可查询：part=${part} handle=${handle}`,
        ).not.toThrow()
      }
      expect(extentsOf(api, cache.get('a' as PartName))).toEqual([3, 3, 3])
      expect(extentsOf(api, cache.get('c' as PartName))).toEqual([1, 1, 1])
      r2 = null as never
    } finally {
      runtime.dispose()
    }
  })

  it('dispose 释放全部存活句柄（含只被逃逸引用持有的），之后不再有 finalizer 触碰内核', async () => {
    const counter = createHandleCounter()
    const runtime = makeRuntime('gc', counter)
    try {
      let r = await runtime.execute(`let xs = []
let a = cad.box(1, 1, 1, { pnt: [0, 0, 0] })
let n = xs.push(a)
a = cad.box(2, 2, 2, { pnt: [0, 0, 0] })
`)
      expect(r.failedAt).toBeUndefined()
      const current = solidCacheOf(runtime).get('a' as PartName)!
      const escaped = escapedHandleOf(runtime, 'xs')
      r = null as never
      expect(counter.live.has(current)).toBe(true)
      expect(counter.live.has(escaped)).toBe(true)
      runtime.dispose()
      // a 当前的句柄（2×2×2）与只被 xs[0] 持有的句柄（1×1×1）都被释放。
      expect(counter.live.has(current)).toBe(false)
      expect(counter.live.has(escaped)).toBe(false)
      expect(counter.live.size).toBe(0)
    } finally {
      runtime.dispose()
    }
    const countAtDispose = counter.releaseEvents.length
    await churnFor(1500)
    expect(counter.releaseEvents.length, 'dispose 之后不得再有任何内核释放').toBe(countAtDispose)
  }, 120_000)

  it('登记表接线：默认档为 eager；gc 档按 runtime 安装登记表；同一句柄共用一个 RefBox；dispose 后卸载', async () => {
    // 构造参数即公开契约：CadRuntime 的 options.nativeLifetime。
    const direct = new CadRuntime(ports(), undefined, { nativeLifetime: 'gc' })
    direct.dispose()
    // 没有 runtime 时：历史档位、无登记表。
    expect(getNativeLifetimeMode()).toBe('eager')
    expect(getNativeLifetime()).toBeNull()
    const eager = makeRuntime('eager')
    try {
      await eager.execute(`let a = cad.box(1, 1, 1, { pnt: [0, 0, 0] })\na.keep()\n`)
      expect(getNativeLifetimeMode()).toBe('eager')
      expect(getNativeLifetime()).toBeNull()
    } finally {
      eager.dispose()
    }
    const gc = makeRuntime('gc')
    const inGc = <T>(fn: () => T): T => (gc as unknown as { runInCtx<T>(fn: () => T): T }).runInCtx(fn)
    try {
      let r = await gc.execute(`let a = cad.box(1, 1, 1, { pnt: [0, 0, 0] })\na.keep()\n`)
      expect(r.failedAt).toBeUndefined()
      expect(inGc(() => getNativeLifetimeMode())).toBe('gc')
      const registry = inGc(() => getNativeLifetime())
      expect(registry?.mode).toBe('gc')
      // 同一句柄多次认领 → 同一个 RefBox（未释放）。
      const handle = solidCacheOf(gc).get('a' as PartName)
      const first = inGc(() => adoptNativeHandle(handle))
      const second = inGc(() => adoptNativeHandle(handle))
      expect(first).toBeDefined()
      expect(first!.disposed).toBe(false)
      expect(second).toBe(first)
      r = null as never
    } finally {
      gc.dispose()
    }
    expect(inGc(() => getNativeLifetime()), 'dispose 后登记表必须卸载').toBeNull()
    expect(inGc(() => getNativeLifetimeMode())).toBe('eager')
    // setNativeLifetime(null) 是幂等的卸载动作（宿主重复 dispose 不得出错）。
    inGc(() => setNativeLifetime(null))
    expect(inGc(() => adoptNativeHandle(123456)), '无登记表时认领返回 undefined、不登记').toBeUndefined()
  }, 120_000)
})
