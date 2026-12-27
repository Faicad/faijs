/**
 * @vitest-environment node
 *
 * 句柄所有权验收（2026-12-13）：用一个注入的假内核统计存活句柄。
 * 1. 正常路径：函数返回后 live = 0；
 * 2. 异常路径：内核操作抛错时 finally 仍把函数级句柄全部释放（live = 0）；
 * 3. canonical-pose 扫描的约 1800 个临时句柄在产生点释放，不堆积到 dispose
 *    （否则峰值会接近扫描次数，最终仍能归零但句柄表已被冲垮）。
 *
 * 假内核必须在任何真实内核初始化之前注入：initOcctWasm 的实例是进程内单例，
 * 因此本文件独立（vitest 每个测试文件一个隔离环境）。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { setOcctWasmInitFn, disposeOcctWasm } from '../../src/occt-kernel/occtKernel'
import type { OcctKernel, ShapeHandle } from '../../src/occt-kernel/occtKernel'
import { compareStepBuffers } from '../../src/step/step-compare'

type Kind = 'shape' | 'sub' | 'cut' | 'transform' | 'compound'

interface FakeState {
  live: Set<number>
  peak: number
  /** Method name that throws on first invocation (exception-path test). */
  failOn: string | null
}

function makeFakeKernel(state: FakeState): OcctKernel {
  let next = 1
  const kinds = new Map<number, Kind>()

  const make = (kind: Kind): ShapeHandle => {
    const id = next++
    kinds.set(id, kind)
    state.live.add(id)
    state.peak = Math.max(state.peak, state.live.size)
    return id as unknown as ShapeHandle
  }
  const idOf = (h: ShapeHandle): number => h as unknown as number
  const guard = (name: string): void => {
    if (state.failOn === name) {
      state.failOn = null // throw once, so release() in finally can still run
      throw new Error(`fake kernel: ${name} exploded`)
    }
  }

  return {
    importStep: () => {
      guard('importStep')
      return make('shape')
    },
    getBoundingBox: () => ({ xmin: 0, ymin: 0, zmin: 0, xmax: 1, ymax: 1, zmax: 1 }),
    getSubShapes: (_shape: ShapeHandle, kind: string) => (kind === 'solid' ? [make('sub')] : []),
    getVolume: (h: ShapeHandle) => {
      guard('getVolume')
      return kinds.get(idOf(h)) === 'cut' ? 0 : 1
    },
    getCenterOfMass: (h: ShapeHandle) => {
      guard('getCenterOfMass')
      return kinds.get(idOf(h)) === 'cut' ? { x: 0, y: 0, z: 0 } : { x: 0.5, y: 0.5, z: 0.5 }
    },
    isValid: () => true,
    cut: () => {
      guard('cut')
      return make('cut')
    },
    transform: () => {
      guard('transform')
      return make('transform')
    },
    makeCompound: () => {
      guard('makeCompound')
      return make('compound')
    },
    release: (h: ShapeHandle) => {
      state.live.delete(idOf(h))
    },
    [Symbol.dispose]: () => {},
  } as unknown as OcctKernel
}

const BYTES = { data: new Uint8Array([1, 2, 3]) }

describe('compareStepBuffers: 句柄所有权', () => {
  const state: FakeState = { live: new Set(), peak: 0, failOn: null }

  beforeAll(() => {
    // 共享状态挂在 globalThis 上：同 worker 里可能已有别的文件初始化过的真实内核，
    // 必须先释放，否则 initOcctWasm 会直接返回缓存实例、注入函数不生效。
    disposeOcctWasm()
    setOcctWasmInitFn(async () => makeFakeKernel(state))
  })

  afterAll(() => {
    // 收尾：先释放假内核，再清注入函数（live 实例存在时禁止替换注入函数），
    // 避免同 worker 后续文件拿到假内核。
    disposeOcctWasm()
    setOcctWasmInitFn(null)
  })

  it('正常路径：返回后没有存活句柄', async () => {
    const r = await compareStepBuffers(BYTES, BYTES)
    expect(r.equivalent).toBe(true)
    expect(state.live.size).toBe(0)
  })

  it('异常路径：内核操作抛错也会释放全部函数级句柄', async () => {
    state.failOn = 'getCenterOfMass'
    await expect(compareStepBuffers(BYTES, BYTES)).rejects.toThrow(/exploded/)
    expect(state.live.size).toBe(0)
  })

  it('canonical-pose 扫描：临时句柄即时释放，峰值不随扫描次数增长', async () => {
    state.peak = 0
    const r = await compareStepBuffers(BYTES, BYTES, {
      poseMode: 'canonical-pose',
      canonicalFreeAxis: { x: 0, y: 0, z: 1 },
    })
    expect(r.equivalent).toBe(true)
    expect(state.live.size).toBe(0)
    // 扫描跑数百到上千次；若临时句柄被攒到 finally，峰值会接近扫描次数。
    expect(state.peak).toBeLessThan(50)
  })
})
