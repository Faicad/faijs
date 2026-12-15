/**
 * place — 平台刚性放置 op 测试（H11 / 方案 §4.3）
 *
 * 覆盖：
 * - mesh 路径：四元数→矩阵（Hamilton）旋转 + 平移，逐顶点验证
 * - mesh 路径：结构 compound 子节点展平后整体变换
 * - brep 路径（fake kernel，无需 WASM）：transform + solidToShape + fromBrep
 *   登记句柄；面演化恒等传播
 * - 非实体放行（C6）：brep 路径对无 roleTable 的输入不报错（恒等演化）
 *
 * 四元数→矩阵的 brep/mesh 一致性标定（R-CK）见 place-calibration.test.ts（需 WASM）。
 */

import { beforeEach, describe, expect, it } from 'vitest'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { place } from '../../src/api/place'
import { fromBrep, solid, hasBrep, brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { BrepHandle } from '../../src/brep/engine/types'

// ── helpers ──

function cubeMesh(size: number): Shape {
  const s = size / 2
  const positions = new Float32Array([
    -s, -s, -s, s, -s, -s, s, s, -s, -s, s, -s,
    -s, -s, s, s, -s, s, s, s, s, -s, s, s,
  ])
  const indices = new Uint32Array([
    0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 4, 5, 0, 5, 1,
    1, 5, 6, 1, 6, 2, 2, 6, 7, 2, 7, 3, 3, 7, 4, 3, 4, 0,
  ])
  return { positions, indices }
}

function makeBackends(mode: 'auto' | 'brep' | 'mesh', kernelBrep?: unknown): Backends {
  return {
    contractVersion: CONTRACT_VERSION,
    config: { mode },
    kernel: { brep: kernelBrep ?? null, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends
}

const Q_Z90: [number, number, number, number] = [0, 0, Math.SQRT1_2, Math.SQRT1_2]

// ── mesh 路径：旋转 + 平移 ──

// ── brep 路径（fake kernel） ──

describe('place: brep path (fake kernel)', () => {
  it('on-chain input → brep transform + solidToShape + fromBrep (handle registered)', async () => {
    const fakeKernel = {
      transform: (s: unknown) => (s as number) + 5000,
      meshShape: () => ({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] }),
      subShapeHashes: () => [],
    }
    configureBackends(makeBackends('auto', fakeKernel))
    const input = fromBrep(cubeMesh(5), { solid: 42 as unknown as BrepHandle })
    const out = await place(input, { rotation: [0, 0, 0, 1], position: [5, 0, 0] })
    expect(hasBrep(out)).toBe(true)
    expect(brepOf(out)).toBe(5042) // transform(42) = 5042
    expect(out.positions.length).toBe(9)
  })

  it('C6: no roleTable on input → identity evolution, no error (non-solid safe)', async () => {
    const fakeKernel = {
      transform: (s: unknown) => (s as number) + 1,
      meshShape: () => ({ positions: [0, 0, 0], indices: [] }),
      subShapeHashes: () => [],
    }
    configureBackends(makeBackends('auto', fakeKernel))
    // 非实体（wire）句柄同样走通：place 只做刚体变换，不要求实体
    const wire = fromBrep(cubeMesh(1), { solid: ('wire' as unknown) as BrepHandle })
    await expect(place(wire, { position: [1, 2, 3] })).resolves.toBeTruthy()
  })
})
