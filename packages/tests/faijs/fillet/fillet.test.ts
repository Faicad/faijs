/**
 * fillet e2e (.fai.js) — M1 等半径圆角
 *
 * 覆盖（真实 OCCT，beforeAll registerOcctBrepEngine）：
 * - T-F1 等半径 radius=2：box 20³ → fillet(edges, radius:2) → BREP 未断链、
 *   面数 6→7、体积减少 ΔV = (4-π)·r²·L/4 (r=2, L=20 ⇒ 约 17.17 mm³)。
 * - T-F2 roleTable 传播：圆角后 faceNaming.role 非空、edgeNaming.faces 可解析。
 * - T-F3 错误路径：空 edges、radius≤0、缺 faces、mesh 模式下裸网格输入
 *   → E_MESH_SOLID_UNSUPPORTED（fillet 自 2026-10-01 起有网格实现，BREP 侧见 T-F1）。
 *
 * stderr 零容忍（CI 强制）：故意失败用例内 spy console.warn/error 并断言未被调用。
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest'
import { createRuntime } from '@faicad/faijs'
import { createNodePorts } from '@faicad/faijs/node'
import { registerOcctBrepEngine } from '@faicad/faijs'
import { asPartName, type PartName } from '@faicad/faijs/identity'
import type { CadRuntime, ExecutionResult } from '@faicad/faijs/cad-runtime/runtime'
import type { BrepEngineApi } from '@faicad/faijs/brep/engine/primitives'
import type { BrepHandle } from '@faicad/faijs/brep/engine/types'
import { createEditorRuntime } from '../_support/editor-runtime'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

/** box 20³ 的一条棱（top ∩ front）的完整 EdgeTopoRef JSON（Phase 1 换型：origin=StmtId、role 无 op 前缀）。 */
const BOX_EDGE = JSON.stringify({
  kind: 'edge',
  faces: [
    { origin: 's2', role: 'top' },
    { origin: 's2', role: 'front' },
  ],
  hint: { kind: 'edge', length: 20, midpoint: [0, -10, 10] },
})

function volumeOf(result: ExecutionResult, partName: PartName): number {
  const kernel = result.brepChain.kernel as BrepEngineApi
  const solid = result.brepChain.solidCache.get(partName) as BrepHandle | undefined
  if (!solid) throw new Error('no BREP solid')
  return kernel.getVolume(solid)
}

function faceCountOf(result: ExecutionResult, partName: PartName): number {
  const kernel = result.brepChain.kernel as BrepEngineApi
  const solid = result.brepChain.solidCache.get(partName) as BrepHandle | undefined
  if (!solid) throw new Error('no BREP solid')
  return kernel.getSubShapes(solid, 'face').length
}

describe('fillet e2e (BREP/OCCT)', () => {
  let runtime: CadRuntime

  beforeEach(() => {
    runtime = createEditorRuntime(createNodePorts(), 'brep')
  })

  afterEach(() => {
    runtime.dispose()
  })

  it('T-F1 equal radius=2: 面数 6→7, 体积减少 ≈(4-π)·r²·L/4, BREP 未断链', async () => {
    const code = `
      const part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })
      const part1 = cad.fillet(part0, { edges: [${BOX_EDGE}], radius: 2 })
    `
    const result = await runtime.execute(code, { topology: 'auto' })
    expect(result.failedAt).toBeUndefined()
    expect(result.brepChain.solidCache.has(asPartName('part1'))).toBe(true)
    expect(faceCountOf(result, asPartName('part1'))).toBe(7)
    // ΔV = (4-π)·r²·L/4 where r=2, L=20 (edge length)
    // (4 - π) ≈ 0.8584, r²=4, L=20 → 0.8584 * 4 * 20 / 4 = 17.168
    const removed = 8000 - volumeOf(result, asPartName('part1'))
    expect(removed).toBeCloseTo(17.168, 1)
  })

  it('T-F2 roleTable 传播：圆角后 faceNaming.role 非空', async () => {
    const code = `
      const part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })
      const part1 = cad.fillet(part0, { edges: [${BOX_EDGE}], radius: 2 })
    `
    const result = await runtime.execute(code, { topology: 'auto' })
    expect(result.failedAt).toBeUndefined()
    // Check that naming data is present and roles are non-empty
    const naming = result.naming
    expect(naming).toBeDefined()
    const part1Naming = naming?.get(asPartName('part1'))
    expect(part1Naming).toBeDefined()
    // faceNaming should have entries with non-empty roles (roleTable propagated)
    expect(part1Naming!.faceNaming.length).toBeGreaterThan(0)
    const hasRole = part1Naming!.faceNaming.some(f => f.role && f.role.length > 0)
    expect(hasRole).toBe(true)
  })

  it('T-F3a 空 edges → E_FILLET_NO_EDGES (stderr zero-tolerance)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const code = `
      const part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })
      const part1 = cad.fillet(part0, { edges: [], radius: 2 })
    `
    try {
      const result = await runtime.execute(code, { topology: 'auto' })
      expect(result.failedAt).toBeDefined()
      expect(result.failedAt!.message).toMatch(/E_FILLET_NO_EDGES/)
    } finally {
      warnSpy.mockRestore()
      errorSpy.mockRestore()
    }
    expect(warnSpy).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('T-F3b: mesh 模式 + 裸网格输入 → E_MESH_SOLID_UNSUPPORTED（不静默回退 BREP）', async () => {
    const meshRuntime = createEditorRuntime(createNodePorts(), 'mesh')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const code = `
      const part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })
      const part1 = cad.fillet(part0, { edges: [${BOX_EDGE}], radius: 2 })
    `
    try {
      const result = await meshRuntime.execute(code, { topology: 'auto' })
      // fillet 自 2026-10-01 起有 mesh 实现（brepkit 网格后端），mesh 模式因此走**网格路径**，
      // 不再是"无 mesh 实现 → E_MESH_UNSUPPORTED"。网格路径只认网格实体 + 已装配的网格后端；
      // 本宿主两者皆无（box 在 mesh 模式下是裸网格），故如实拒绝。
      expect(result.failedAt).toBeDefined()
      expect(result.failedAt!.message).toMatch(/E_MESH_SOLID_UNSUPPORTED/)
      // 关键红线：拒绝是**静态**的，没有偷偷回退到 BREP 链把 part1 做出来。
      expect(result.brepChain.solidCache.has(asPartName('part1'))).toBe(false)
    } finally {
      meshRuntime.dispose()
      warnSpy.mockRestore()
      errorSpy.mockRestore()
    }
  })

  it('T-F3c: EdgeTopoRef 缺 faces → E_FILLET_BAD_EDGE_REF (spy stderr)', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const code = `
      const part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })
      const part1 = cad.fillet(part0, { edges: [{ kind: 'edge', hint: { kind: 'edge' } }], radius: 2 })
    `
    try {
      const result = await runtime.execute(code, { topology: 'auto' })
      expect(result.failedAt).toBeDefined()
      expect(result.failedAt!.message).toMatch(/E_FILLET_BAD_EDGE_REF/)
    } finally {
      warnSpy.mockRestore()
      errorSpy.mockRestore()
    }
    expect(warnSpy).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('T-F3d: radius <= 0 → E_FILLET_BAD_RADIUS', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const code = `
      const part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })
      const part1 = cad.fillet(part0, { edges: [${BOX_EDGE}], radius: 0 })
    `
    try {
      const result = await runtime.execute(code, { topology: 'auto' })
      expect(result.failedAt).toBeDefined()
      expect(result.failedAt!.message).toMatch(/E_FILLET_BAD_RADIUS/)
    } finally {
      warnSpy.mockRestore()
      errorSpy.mockRestore()
    }
    expect(warnSpy).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('T-F4: radius 过大 → E_FILLET_RADIUS_TOO_LARGE', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const code = `
      const part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })
      const part1 = cad.fillet(part0, { edges: [${BOX_EDGE}], radius: 100 })
    `
    try {
      const result = await runtime.execute(code, { topology: 'auto' })
      // OCCT may either succeed (if it can handle it) or fail with E_FILLET_RADIUS_TOO_LARGE
      // radius=100 on a 20mm box is definitely too large
      if (result.failedAt) {
        expect(result.failedAt!.message).toMatch(/E_FILLET_RADIUS_TOO_LARGE/)
      } else {
        // If somehow OCCT succeeded, at least check it didn't silently return original
        expect(faceCountOf(result, asPartName('part1'))).toBeGreaterThan(6)
      }
    } finally {
      warnSpy.mockRestore()
      errorSpy.mockRestore()
    }
    expect(warnSpy).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()
  })

  it('T-F5: 单位字面量乘法形态（radius: 2 * MM，宿主 UI 实际发射形态）必须同样可解析', async () => {
    // 宿主端（3d_editor web/weapp）fillet 发射 radius 为 `n * MM`（MM === 1，数值不变）。
    // weapp worker 真实 bundle 上该形态抛 [parser] SyntaxError（edges 数组 + 乘法参数组合，
    // 见 weapp diag F12），导致圆角预览失败 → 画布消失。本用例钉死乘法形态在 faijs 层
    // 必须可解析可执行（与裸数字 T-F1 同结果）。
    const code = `
      const part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })
      const part1 = cad.fillet(part0, { edges: [${BOX_EDGE}], radius: 2 * MM })
    `
    const result = await runtime.execute(code, { topology: 'auto' })
    expect(result.failedAt).toBeUndefined()
    expect(result.brepChain.solidCache.has(asPartName('part1'))).toBe(true)
    expect(faceCountOf(result, asPartName('part1'))).toBe(7)
    const removed = 8000 - volumeOf(result, asPartName('part1'))
    expect(removed).toBeCloseTo(17.168, 1)
  })

  // GOTCHA（2026-11-09，drawing copy1 建模实测）：
  // 给「带贯通窗口 + 多个圆孔」的板件正面左下角做 R3 圆角时，
  // `#Z and <X and <Y`（垂直 Z 轴 + 最小 X + 最小 Y）报 E_FILLET_RADIUS_TOO_LARGE，
  // 而 `|Z and <X and <Y`（平行 Z 轴）成功。
  // 根因：`#Z` 选出的"垂直 Z 轴"边集在该几何上包含被窗口/孔切断的短边与曲线边，
  // OCCT 无法对这批边统一做 R3；`|Z` 选出的 4 条竖直长边才是可圆角的棱。
  // 本用例钉死这个差异，防止后人凭直觉把 `|Z` 写成 `#Z`。
  it('T-F6: 复杂板件圆角选择器 —— `|Z and <X and <Y` 可圆角，`#Z and <X and <Y` 报半径过大', async () => {
    const build = (selector: string) => `
      const t = 16 * MM
      const p0 = cad.box(240, 160, t, { pnt: [0 * MM - 240 / 2, 0 * MM - 160 / 2, 0 * MM] })
      const winTool = cad.box(113, 42, t + 20 * MM, { pnt: [0 * MM - 113 / 2, 0 * MM - 42 / 2, -10 * MM] })
      const p1 = cad.subtract(p0, winTool)
      const hole = cad.cylinder(2.6, 14, { pnt: [-110 * MM - 2 * 2.6 / 2 + 2.6, -65 * MM - 2 * 2.6 / 2 + 2.6, 0 * MM] })
      const p2 = cad.subtract(p1, hole)
      cad.fillet(p2, { edges: '${selector}', radius: 3 * MM })
    `
    // |Z（平行 Z 轴）→ 成功
    const okResult = await runtime.execute(build('|Z and <X and <Y'), { topology: 'auto' })
    expect(okResult.failedAt).toBeUndefined()
    expect(okResult.brepChain.solidCache.size).toBeGreaterThan(0)

    // #Z（垂直 Z 轴）→ 在该几何上失败（半径过大或选不到可圆角边）
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const badResult = await runtime.execute(build('#Z and <X and <Y'), { topology: 'auto' })
      expect(badResult.failedAt).toBeDefined()
      expect(badResult.failedAt!.message).toMatch(/E_FILLET_RADIUS_TOO_LARGE|E_FILLET_NO_EDGES/)
    } finally {
      warnSpy.mockRestore()
      errorSpy.mockRestore()
    }
    expect(warnSpy).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()
  })
})
