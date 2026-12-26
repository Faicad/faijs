/**
 * V5.3 — 第三方库声明实现（defineOp），与内置 op 同一条 BREP 静态契约
 *
 * 2026-12-15 分面（docs/plans/2026-12-15-api-split-brep-mesh.md）之后：
 * - `defineOp` 只收 **`brep` 实现槽**：`defineOp({ mesh, brep })` 的双槽形态已废除，
 *   网格面迁到独立的 `cad_mesh` 命名空间（`@faicad/faijs-mesh`），不再经 `defineOp` 声明；
 * - `dispatchPath` 与 `mode`（auto | brep | mesh）已删除：cad 只有 BREP 一条链，
 *   op 侧唯一的收窄轴是 `kernel`（`'common' | 'occt' | 'smlib'`；内核不匹配时执行前静态抛
 *   `BrepUnsupportedError`，不做运行时回退）。
 *
 * 本文件钉住新契约：SDK 公开面、构建期校验（缺 brep 槽即报错、mesh 槽不再被接受）、
 * `kernel` 静态校验、产物包装与 `assertLibConforms`。
 *
 * Run: npx vitest run faijs/v53-lib-brep-dispatch/v53-lib-brep-dispatch.test.ts
 */

import { describe, it, expect } from 'vitest'
import * as sdk from '@faicad/faijs/sdk'
import { configureBackends, CONTRACT_VERSION, BrepUnsupportedError } from '@faicad/faijs/runtime-state'
import type { Backends } from '@faicad/faijs/runtime-state'
import { defineOp, assertLibConforms } from '@faicad/faijs/sdk'
import { fromBrep, isShape, hasBrep } from '@faicad/faijs/shape'
import type { Shape } from '@faicad/faijs/shape/types'
import type { Provenance } from '@faicad/faijs/topology/naming/lineage'

/**
 * GOTCHA (2026-09-24): `DualOpOptions.naming` is **required** by the op-metadata
 * contract, so a library op declaration that omits it fails to typecheck (and the
 * overload that matches instead returns `Record<string, Shape>`, producing a
 * confusing "conversion may be a mistake" error at every call site). The
 * production ops declare the same shape; the mocks here had drifted.
 */
const NAMING = { kind: 'construct', newFaces: { via: 'explicit', vocab: [] } } as Provenance

// ── 工具：fake backends（只喂 kernel 校验需要读的 config.brepEngineId） ──

function cubeMesh(size: number): Shape {
  const s = size / 2
  return {
    positions: new Float32Array([-s, -s, -s, s, -s, -s, s, s, -s, -s, s, -s, -s, -s, s, -s, s, s, s, s, s]),
    indices: new Uint32Array([
      0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1,
      1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
    ]),
  }
}

function setEngine(brepEngineId: string | null): void {
  const backends = {
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId, hostEnv: 'node' },
    kernel: { brep: null },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends
  configureBackends(backends)
}

const inChain = fromBrep(cubeMesh(10), { solid: { h: 1 }, faceEvolution: new Map<number, number[]>() })

// ── ① SDK 公开面：defineOp 是库作者的声明入口；dispatchPath 不在公开面 ──

describe('V5.3: SDK 公开面与 defineOp（第三方库声明实现）', () => {
  it('SDK 导出 defineOp / assertLibConforms（declaration-driven，无需手写 dispatchPath）', () => {
    expect(typeof sdk.defineOp).toBe('function')
    expect(typeof sdk.assertLibConforms).toBe('function')
    // dispatchPath 已删除（分面后无执行路径分派可写）；实现声明与引擎校验都经 defineOp。
    expect('dispatchPath' in sdk).toBe(false)
  })

  it('构建期校验：缺 brep 槽即报错（含已废除的 mesh 槽写法）', () => {
    expect(() => defineOp({} as never)).toThrow(/brep implementation is required/)
    expect(() => defineOp({ brep: 42 } as never)).toThrow(/brep implementation is required/)
    // GOTCHA（2026-12-15 分面）：双槽形态已废除——`mesh` 槽不再是合法声明，
    // 只写 mesh 的 op 在构建期就被拒绝（旧口径是「at least one implementation」）。
    expect(() => defineOp({ mesh: () => cubeMesh(10) } as never)).toThrow(/brep implementation is required/)
  })
})

// ── ② 执行：BREP 产物包装 + 引擎白名单静态校验 ──

describe('V5.3: 库 op 执行（brep 槽唯一）', () => {
  it('brep 实现返回 fromBrep 产物 → 链身份保留（hasBrep === true）', async () => {
    setEngine('occt')
    const op = defineOp({
      naming: NAMING,
      brep: (input: Shape) => fromBrep(input, { solid: { h: 2 }, faceEvolution: new Map<number, number[]>() }),
    })
    const r = (await op(inChain)) as Shape
    expect(hasBrep(r)).toBe(true)
  })

  it('透传原对象：链身份保留', async () => {
    setEngine('occt')
    const libOp = defineOp({ naming: NAMING, brep: (input: Shape) => input })
    const r = (await libOp(inChain)) as Shape
    expect(r).toBe(inChain)
  })

  it('kernel 收窄：kernel occt 在 smlib 上执行前抛 BrepUnsupportedError（不运行时回退）', async () => {
    setEngine('smlib')
    const occtOnly = defineOp({
      naming: NAMING,
      kernel: 'occt',
      brep: (..._args: unknown[]) => fromBrep(cubeMesh(1), { solid: { h: 3 }, faceEvolution: new Map<number, number[]>() }),
    })
    await expect(occtOnly(inChain)).rejects.toThrow(BrepUnsupportedError)
    // 当前内核在范围内 → 正常执行
    setEngine('occt')
    const r = (await occtOnly(inChain)) as Shape
    expect(hasBrep(r)).toBe(true)
  })

  it('无 kernel 声明（默认 common）= 中立 op，任意 BREP 引擎可调', async () => {
    setEngine('brepkit')
    const neutral = defineOp({
      naming: NAMING,
      brep: (..._args: unknown[]) => fromBrep(cubeMesh(1), { solid: { h: 4 }, faceEvolution: new Map<number, number[]>() }),
    })
    const r = (await neutral(inChain)) as Shape
    expect(hasBrep(r)).toBe(true)
  })
})

describe('V5.3: 第三方库装配校验', () => {
  it('assertLibConforms：导出 defineOp 的库必须带匹配 contractVersion（否则 registerLib 拒绝）', () => {
    const dup = defineOp({ naming: NAMING, brep: (..._args: unknown[]) => fromBrep(cubeMesh(1), { solid: { h: 5 }, faceEvolution: new Map<number, number[]>() }) })
    expect(() => assertLibConforms({ dup })).toThrow(/contractVersion/)
    expect(() => assertLibConforms({ dup, contractVersion: CONTRACT_VERSION })).not.toThrow()
  })

  it('纯函数：同一输入多次调用结果一致（无环境副作用、无网络）', async () => {
    setEngine('occt')
    const op = defineOp({ naming: NAMING, brep: (input: Shape) => input })
    const a = await op(inChain)
    const b = await op(inChain)
    expect(isShape(a as Shape)).toBe(true)
    expect(isShape(b as Shape)).toBe(true)
    expect((a as Shape).positions.length).toBe((b as Shape).positions.length)
  })
})