/**
 * @vitest-environment node
 *
 * face-evolution 工具函数测试（faceOrdinal 拓扑引用）
 *
 * 测试内容：
 * - face-evolution 工具函数正确性（cutWithHistoryBrep / fuseWithHistoryBrep / getFaceHashes）
 *
 * 说明：resolveGeomRef 测试块已删除——GeomRef 类型在语言正常化中退役（退役为 CallRefIR，
 * faceOrdinal/anchor 成为普通实参），拓扑语义由 api/geom.ts 的 geomQuery 承担。
 *
 * Run: npx vitest run src/brep/face-evolution-impl.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { createOcctPrimitives } from '../../src/occt-kernel/occt-primitives'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
// D3：booleanWithRoleTable 的 cut/intersect 分叉读引擎事实（hasAuthoritativeHistory
// → getBackends）。测试用 L1 内核直调也要配置 backends（声明活动引擎 occt），
// 否则 backends 未配置即抛错。
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import {
  booleanWithRoleTable,
  cutWithHistoryBrep,
  fuseWithHistoryBrep,
  getFaceHashes,
  getUnionFaceHashes,
} from '../../src/brep/face-evolution'

let kernel: BrepEngineApi

beforeAll(async () => {
  // L1 契约面（createOcctPrimitives），不是原生 occt-wasm kernel（L2 面）。
  // 此前把 getKernel()（L2，surfaceCenterOfMass 叫 getSurfaceCenterOfMass）
  // 谎转成 BrepEngineApi 直接喂进 booleanWithRoleTable → captureFaceHint 调
  // kernel.surfaceCenterOfMass 时 TypeError——分层漂移，G 组用例自 80003f1
  // 加该调用起红。face-evolution 系列按签名就是 BrepEngineApi 消费者。
  kernel = await createOcctPrimitives()
  // 配置引擎身份（D3 分叉读 backends.config.brepEngineId；内核仍用上面的 L1 实例）。
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { mode: 'brep', brepEngineId: 'occt' },
    kernel: { brep: kernel, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120000)

// ─── face-evolution 工具函数测试 ───

describe('face-evolution utility functions', () => {
  it('getFaceHashes returns correct number of hashes', () => {
    const box = kernel.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 10, y: 10, z: 10 })
    const hashes = getFaceHashes(kernel, box)
    expect(hashes.length).toBe(6) // box has 6 faces
    kernel.release(box)
  })

  it('getUnionFaceHashes returns union of both shapes hashes', () => {
    const boxA = kernel.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 10, y: 10, z: 10 })
    const boxB = kernel.makeBoxFromCorners({ x: 5, y: 5, z: 0 }, { x: 15, y: 15, z: 10 })
    const { union, hashesA, hashesB } = getUnionFaceHashes(kernel, boxA, boxB)
    // 12 = 6 + 6（两个 box 的面 hash 互异）
    expect(union.length).toBe(12)
    // D3 hash 透传：两侧列表一并带回（拆流用，不再重复 subShapeHashes）。
    expect(hashesA.length).toBe(6)
    expect(hashesB.length).toBe(6)
    kernel.release(boxA)
    kernel.release(boxB)
  })

  it('cutWithHistoryBrep returns result and faceEvolution', () => {
    const box = kernel.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 10, y: 10, z: 10 })
    const cyl = kernel.makeCylinder(2, 10)
    const cylMoved = kernel.translate(cyl, 5, 5, 0)
    kernel.release(cyl)

    const { result, faceEvolution } = cutWithHistoryBrep(kernel, box, cylMoved)

    expect(result).toBeDefined()
    // faceEvolution 应有映射条目
    expect(faceEvolution.size).toBeGreaterThan(0)

    // 所有映射的 ordinal 应有效
    const resultFaces = kernel.getSubShapes(result, 'face')
    for (const [inOrdinal, outOrdinals] of faceEvolution) {
      expect(inOrdinal).toBeGreaterThanOrEqual(0)
      expect(inOrdinal).toBeLessThan(6) // box has 6 faces
      for (const outOrdinal of outOrdinals) {
        expect(outOrdinal).toBeGreaterThanOrEqual(0)
        expect(outOrdinal).toBeLessThan(resultFaces.length)
      }
    }
    for (const f of resultFaces) kernel.release(f)

    kernel.release(result)
    kernel.release(box)
    kernel.release(cylMoved)
  })

  it('fuseWithHistoryBrep returns result and faceEvolution', () => {
    const boxA = kernel.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 10, y: 10, z: 10 })
    const boxB = kernel.makeBoxFromCorners({ x: 5, y: 5, z: 0 }, { x: 15, y: 15, z: 10 })

    const { result, faceEvolution } = fuseWithHistoryBrep(kernel, boxA, boxB)

    expect(result).toBeDefined()
    expect(faceEvolution.size).toBeGreaterThan(0)

    kernel.release(result)
    kernel.release(boxA)
    kernel.release(boxB)
  })

  // G 组 (edgeRef-lineage corpus, 2026-10-03): fuse SEAM faces belong to
  // neither parent's lineage — they were left role-less, so a downstream
  // edgeRef at a fillet hit 'adjacent face ordinal N has no role lineage'
  // (Flapper LHS takepoint: midplane pad = union of two half-prisms, the
  // seam plane face had no role). booleanWithRoleTable now registers
  // uncovered result faces as seam faces under the boolean statement's
  // origin — real lineage (the face WAS born there), not a forged mapping.
  it('fuse seam faces get a seam role under the boolean statement origin (G组)', () => {
    const boxA = kernel.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 10, y: 10, z: 10 })
    const boxB = kernel.makeBoxFromCorners({ x: 10, y: 0, z: 0 }, { x: 20, y: 10, z: 10 })
    const { result, roleTable } = booleanWithRoleTable(kernel, 'fuse', boxA, boxB, new Map(), new Map(), 's9')
    // role 值两态（face-evolution roleHashesOf 同口径）：裸 hash 数组（旧）或
    // roleEntry { hashes, geomKeys }（80003f1 起 generated/seam 角色带几何键）。
    const roleHashes = (value: unknown): readonly number[] => {
      if (Array.isArray(value)) return value as readonly number[]
      return (value as { hashes?: readonly number[] } | null | undefined)?.hashes ?? []
    }
    // every result face must now carry lineage (parent faces + seam faces)
    const covered = new Set<unknown>()
    for (const roles of roleTable.values()) {
      for (const value of (roles as ReadonlyMap<string, unknown>).values()) {
        for (const h of roleHashes(value)) covered.add(h)
      }
    }
    const faces = kernel.getSubShapes(result, 'face')
    const hashes = getFaceHashes(kernel, result)
    const uncovered = hashes.filter((h) => !covered.has(h))
    expect(uncovered).toEqual([])
    // and the seam origin exists when seam faces were produced
    const seamRoles = roleTable.get('s9') as ReadonlyMap<string, unknown> | undefined
    const seamCount = roleHashes(seamRoles?.get('seam')).length
    expect(covered.size + seamCount).toBeGreaterThan(0)
    for (const f of faces) kernel.release(f)
    kernel.release(result)
    kernel.release(boxA)
    kernel.release(boxB)
  })

  // D3（2026-12-08）：occt 的 cutWithHistory 是权威 BOP 历史——新面（孔壁）按
  // 内容 hash 差集判定（不再跑几何对账），登记为 `gen:cut:<i>`；几何键刷新按
  // 触及集 hash 定向。本用例钉住「每个结果面都有血缘 + 新造面落在 gen:cut:*」。
  it('cut new faces are hash-diffed into gen:cut roles under the statement origin (D3)', () => {
    const box = kernel.makeBoxFromCorners({ x: 0, y: 0, z: 0 }, { x: 10, y: 10, z: 10 })
    const cyl = kernel.makeCylinder(2, 10)
    const cylMoved = kernel.translate(cyl, 5, 5, 0)
    kernel.release(cyl)
    const { result, roleTable } = booleanWithRoleTable(kernel, 'cut', box, cylMoved, new Map(), new Map(), 's10')
    const roleHashes = (value: unknown): readonly number[] => {
      if (Array.isArray(value)) return value as readonly number[]
      return (value as { hashes?: readonly number[] } | null | undefined)?.hashes ?? []
    }
    // every result face must carry lineage (survivors via evolution, hole wall via gen:cut)
    const covered = new Set<unknown>()
    for (const roles of roleTable.values()) {
      for (const value of (roles as ReadonlyMap<string, unknown>).values()) {
        for (const h of roleHashes(value)) covered.add(h)
      }
    }
    const hashes = getFaceHashes(kernel, result)
    expect(hashes.filter((h) => !covered.has(h))).toEqual([])
    // the hole wall is born by this cut → gen:cut:<i> under the statement origin
    const cutRoles = roleTable.get('s10') as ReadonlyMap<string, unknown> | undefined
    expect(cutRoles).toBeTruthy()
    expect([...cutRoles!.keys()].some((r) => r.startsWith('gen:cut:'))).toBe(true)
    // gen:cut 角色带 hash + 几何键（generatedRoleValue，S4a）
    const genEntry = [...cutRoles!.entries()].find(([r]) => r.startsWith('gen:cut:'))!
    expect(roleHashes(genEntry[1]).length).toBe(1)
    expect((genEntry[1] as { geomKeys?: readonly string[] }).geomKeys?.length).toBe(1)
    kernel.release(result)
    kernel.release(box)
    kernel.release(cylMoved)
  })
})
