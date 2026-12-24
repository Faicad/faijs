/**
 * smlib-kernel/smlib-native-lifetime-gc — GC 驱动的原生句柄生命周期在 GC-less 引擎上的守护。
 *
 * smlib 的 `release` 是 no-op（引用语义），真正释放靠三条「按注册表视图判定逃逸」的路径：
 *  ① 语句作用域 pop（帧内未逃逸的 owned 句柄语句末释放）；
 *  ② 失败路径 drain（同 ① 的兜底）；
 *  ③ 轮末清扫 `releaseAllExcept(keep)`，keep = solidCache + 网格实体句柄。
 * 三条路径与「变量槽覆盖即释放」是同一个不完整视图——所以只摘掉覆盖释放并不够：
 *
 * ```
 * let xs = []
 * let n = xs.push(cad.box(1, 1, 1))   // 赋值消费了成员调用 → 不进 solidCache
 * let c = cad.compound({ members: xs }) // 'eager' 档：① 在上一行语句末就把 box 释放了
 * ```
 *
 * `nativeLifetime: 'gc'` 档下，①②③ 的 keep 集合并入「被 wrapper 持有的句柄」。
 *
 * smlib 的 compound / wire 是 JS 侧合成句柄（本身不是内核对象，`disposeHandle` 对它
 * no-op），成员才是内核对象：带 wrapper 的容器被 GC 回收后，没有 wrapper 的成员随容器
 * 释放（`__disposeUnwrappedMembers`），有 wrapper 的成员由各自的 RefBox 负责。
 *
 * Run: npx vitest run test/smlib-kernel/smlib-native-lifetime-gc.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import type { HostPorts } from '../../src/cad-runtime/ports'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import type { PartName } from '../../src/identity'
import { createRuntime, type CadRuntime } from '../../src/cad-runtime/runtime'
import { getActiveBrepEngine, getActiveBrepEngineId } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import {
  registerSmlibBrepEngine,
  SMLIB_BREP_ENGINE_ID,
} from '../../src/brep/engine/adapters/smlib'
import { untilAfterGc } from '../support/force-gc'

const ESCAPE_REPRO = `let xs = []
let a = cad.box(1, 1, 1, { pnt: [0, 0, 0] })
let n = xs.push(a)
a = cad.box(2, 2, 2, { pnt: [0, 0, 0] })
let c = cad.compound({ members: xs })
c.keep()
`

const STMT_SCOPE_REPRO = `let xs = []
let n = xs.push(cad.box(1, 1, 1, { pnt: [0, 0, 0] }))
let c = cad.compound({ members: xs })
c.keep()
`

function ports(): HostPorts {
  return { events: { emit: () => undefined } }
}

function solidCacheOf(runtime: CadRuntime): Map<PartName, number> {
  return (runtime as unknown as { brepChain: { solidCache: Map<PartName, number> } }).brepChain!.solidCache
}

function makeRuntime(nativeLifetime: 'eager' | 'gc'): CadRuntime {
  return createRuntime(ports(), undefined, { nativeLifetime })
}

describe('smlib：GC 驱动的原生句柄生命周期', () => {
  let kernel: BrepEngineApi

  beforeAll(async () => {
    __resetEngineRegistriesForTests()
    await registerSmlibBrepEngine()
    expect(getActiveBrepEngineId()).toBe(SMLIB_BREP_ENGINE_ID)
    kernel = (await getActiveBrepEngine()).primitives
  }, 120000)

  afterAll(() => {
    __resetEngineRegistriesForTests()
  })

  it('特征测试（eager 档）: 两条逃逸路径都悬垂——变量覆盖释放 / 语句作用域释放', async () => {
    for (const code of [ESCAPE_REPRO, STMT_SCOPE_REPRO]) {
      const runtime = makeRuntime('eager')
      try {
        const r = await runtime.execute(code)
        // 默认档的已知缺陷：翻转默认档位时，这条断言必须一并更新。
        expect(r.failedAt, code).toBeDefined()
        expect(r.failedAt?.message).toContain('not a live solid id')
      } finally {
        runtime.dispose()
      }
    }
  }, 180000)

  it('gc 档: 变量覆盖与语句作用域两条路径都执行成功；轮末清扫后逃逸元素仍是活体', async () => {
    // 不带 keep()：后面的 append 才能通过元数据解析。
    const cases: Array<{ code: string; volume: number }> = [
      { code: ESCAPE_REPRO.replace('c.keep()\n', ''), volume: 1 },
      { code: STMT_SCOPE_REPRO.replace('c.keep()\n', ''), volume: 1 },
    ]
    for (const { code, volume } of cases) {
      const runtime = makeRuntime('gc')
      try {
        let r = await runtime.execute(code)
        expect(r.failedAt, code).toBeUndefined()
        r = null as never
        // 再跑一轮 append：轮末清扫 releaseAllExcept 之后逃逸元素仍是活体。
        let r2 = await runtime.append(`let d = cad.box(4, 4, 4, { pnt: [0, 0, 0] })
`)
        expect(r2.failedAt).toBeUndefined()
        const cache = solidCacheOf(runtime)
        expect(kernel.getVolume(cache.get('c' as PartName) as never)).toBeCloseTo(volume, 6)
        r2 = null as never
      } finally {
        runtime.dispose()
      }
    }
  }, 180000)

  it('gc 档: 内联成员的 compound——成员 wrapper 语句末即不可达，容器仍持有成员', async () => {
    const runtime = makeRuntime('gc')
    try {
      let r = await runtime.execute(`let c = cad.compound({ members: [cad.box(1, 1, 1, { pnt: [0, 0, 0] }), cad.box(1, 1, 1, { pnt: [0, 0, 0] })] })
`)
      expect(r.failedAt).toBeUndefined()
      const compound = solidCacheOf(runtime).get('c' as PartName) as number
      r = null as never
      // 成员不是具名变量：它们的 wrapper 在本条语句之后不可达。容器 wrapper（变量 c）
      // 存活 ⇒ 成员存活（引擎的合成容器不持有成员的内核对象，持有边由生命周期层建立）。
      await untilAfterGc(() => false, 1500)
      expect(kernel.getVolume(compound as never), '容器存活时成员必须存活').toBeCloseTo(2, 6)
      expect(() => kernel.meshShape(compound as never)).not.toThrow()
    } finally {
      runtime.dispose()
    }
  }, 180000)

  it('gc 档: 变量覆盖不即时释放；旧 wrapper 被 GC 回收后才释放，名字条目不被误删', async () => {
    const original = kernel.disposeHandle!.bind(kernel)
    const released: number[] = []
    kernel.disposeHandle = (shape) => {
      released.push(shape as unknown as number)
      original(shape)
    }
    const runtime = makeRuntime('gc')
    try {
      let r = await runtime.execute(`let a = cad.box(1, 1, 1, { pnt: [0, 0, 0] })
`)
      expect(r.failedAt).toBeUndefined()
      const first = solidCacheOf(runtime).get('a' as PartName)!
      r = null as never
      let r2 = await runtime.append(`a = cad.box(2, 2, 2, { pnt: [0, 0, 0] })
`)
      expect(r2.failedAt).toBeUndefined()
      const second = solidCacheOf(runtime).get('a' as PartName)
      r2 = null as never
      expect(second).not.toBe(first)
      expect(kernel.getVolume(second as never)).toBeCloseTo(8, 6)

      // 预算给到 60s：全套并行跑时 CPU 被抢，回收可能拖到数十秒（隔离跑通常 < 1s）。
      const ok = await untilAfterGc(() => released.includes(first), 60_000)
      expect(ok, `旧句柄 ${first} 应在 GC 后被释放`).toBe(true)
      const cache = solidCacheOf(runtime)
      expect(cache.get('a' as PartName)).toBe(second)
      expect(cache.size).toBe(1)
      expect(released).not.toContain(second)
    } finally {
      runtime.dispose()
      kernel.disposeHandle = original
    }
  }, 180000)

  it('GOTCHA: 没有分配压力时 finalizer 不运行（死 wrapper 攒着不释放）；分配压力一来全部释放', async () => {
    // 每轮 5 个产物（b/s/u/c/w），变量每轮被顶替 → 上一轮的 5 个 wrapper 不可达。
    // 原生内存不计入 JS 堆：JS 侧没有足够分配压力时 V8 不做回收它们的那次 GC，
    // finalizer 也就不执行——这是本档位「释放时机不可控」风险的直接证据，
    // 也是宿主必须能主动触发 GC（端侧）才能翻默认的原因。
    const original = kernel.disposeHandle!.bind(kernel)
    let released = 0
    kernel.disposeHandle = (shape) => {
      released++
      original(shape)
    }
    const script = `const b = cad.box(10, 10, 10, { pnt: [0, 0, 0] })
const s = cad.sphere({ radius: 5 * MM, segments: 24 })
const u = cad.union(b, s)
const c = cad.cylinder(3, 12)
const w = cad.subtract(u, c)
w.keep()
`
    const runtime = makeRuntime('gc')
    try {
      let warm = await runtime.execute(script)
      expect(warm.failedAt).toBeUndefined()
      warm = null as never
      for (let i = 0; i < 10; i++) {
        let r = await runtime.execute(script)
        expect(r.failedAt).toBeUndefined()
        r = null as never
      }
      expect(runtime.persistentHandleCounts().solid).toBe(5)
      // 不加分配压力：已不可达的 50 个句柄（10 轮 × 5）基本还占着原生内存。这里不断言
      // 「恰好 0」——全套并行跑时 V8 可能因别处的分配压力偶发回收一两个；要点是「远没有
      // 全部释放」，即释放不是随覆盖发生的。
      expect(released).toBeLessThan(50)
      // 制造分配压力：GC 运行 → finalizer 把它们全部释放；名字登记表里的 5 个活体不受影响。
      const allReleased = await untilAfterGc(() => released >= 50, 60_000)
      expect(allReleased, `加压后 50 个旧句柄都应被释放，实际 ${released}`).toBe(true)
      expect(runtime.persistentHandleCounts().solid).toBe(5)
      const cache = solidCacheOf(runtime)
      for (const handle of cache.values()) {
        expect(() => kernel.getSubShapes(handle as never, 'face')).not.toThrow()
      }
    } finally {
      runtime.dispose()
      kernel.disposeHandle = original
    }
  }, 180000)

  it('gc 档: dispose 之后不再有 finalizer 触碰内核', async () => {
    const runtime = makeRuntime('gc')
    const r = await runtime.execute(ESCAPE_REPRO)
    expect(r.failedAt).toBeUndefined()
    const live = solidCacheOf(runtime).get('c' as PartName) as number
    runtime.dispose()
    let threw = false
    try {
      kernel.getVolume(live as never)
    } catch {
      threw = true
    }
    expect(threw, 'dispose 后 solidCache 的句柄必须已被释放').toBe(true)
    // 再分配一轮压力：任何晚到的 finalizer 都不得抛出（stderr 零容忍由 CI 兜底）。
    await untilAfterGc(() => false, 800)
  }, 180000)
})