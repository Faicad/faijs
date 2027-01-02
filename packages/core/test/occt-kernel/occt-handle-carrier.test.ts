/**
 * occt-kernel 句柄载体转换契约。
 *
 * `toOcctShapeHandle` / `fromOcctShapeHandle` / `fromOcctShapeHandles` 是 faijs
 * `BrepHandle` 与 occt-wasm `ShapeHandle` 之间的**纯载体转换**：同一值换类型
 * 标签，不拷贝、不触内核。API 覆盖门禁此前对这三个导出无测试引用，本文件补齐
 * 引用并用真实 OCCT 句柄钉住语义（恒等往返 / undefined → 空数组 / 保序）。
 *
 * @vitest-environment node
 */

import { describe, it, expect, beforeAll } from 'vitest'
import {
  initOcctWasm,
  toOcctShapeHandle,
  fromOcctShapeHandle,
  fromOcctShapeHandles,
} from '../../src/occt-kernel/occtKernel'
import type { OcctKernel } from 'occt-wasm'

let kernel: OcctKernel

beforeAll(async () => {
  kernel = await initOcctWasm()
}, 120000)

describe('occt-kernel: BrepHandle ↔ ShapeHandle 载体转换', () => {
  it('toOcctShapeHandle / fromOcctShapeHandle 恒等往返（真实内核句柄）', () => {
    const sh = kernel.makeBox(1, 1, 1)
    try {
      const bh = fromOcctShapeHandle(sh)
      expect(bh).toBe(sh)
      expect(toOcctShapeHandle(bh)).toBe(sh)
    } finally {
      kernel.release(sh)
    }
  })

  it('fromOcctShapeHandles：undefined → 空数组；数组保序且元素恒等', () => {
    expect(fromOcctShapeHandles(undefined)).toEqual([])

    const a = kernel.makeBox(2, 2, 2)
    const b = kernel.makeBox(3, 3, 3)
    try {
      const out = fromOcctShapeHandles([a, b])
      expect(out).toHaveLength(2)
      expect(out[0]).toBe(a)
      expect(out[1]).toBe(b)
    } finally {
      kernel.release(a)
      kernel.release(b)
    }
  })
})
