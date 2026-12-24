/**
 * @vitest-environment node
 *
 * role-table-two-state — S2：role 表值两态（内核 hash + 几何键）。
 *
 * 判据（`docs/plans/2026-12-04-selector-geom-identity.md` §5 S2）：
 *   1. 链根建表时两种身份同时落表：hash 态 ≠ 空、几何键态 ≠ 空、几何键两两不同；
 *   2. 演化传播（`propagateRoles`）不动几何键——几何没变，身份就不该变；
 *   3. 裸 hash 数组（历史写法）仍可读（`hashesOf` 归一），不迫使所有旧写点改造；
 *   4. occt 与 smlib 对同一个 box 给出同一组几何键（跨内核可迁移的前提）。
 *
 * Run: npx vitest run packages/core/test/topology/naming/role-table-two-state.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { getBrepEngine } from '../../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../../support/engine-registry-reset'
import { registerOcctBrepEngine, OCCT_BREP_ENGINE_ID } from '../../../src/brep/engine/adapters/occt'
import { registerSmlibBrepEngine, SMLIB_BREP_ENGINE_ID } from '../../../src/brep/engine/adapters/smlib'
import type { BrepEngineApi } from '../../../src/brep/engine/primitives'
import type { BrepHandle } from '../../../src/brep/engine/types'
import { assignRoles, propagateRoles } from '../../../src/topology/naming/roles'
import type { RoleTable } from '../../../src/topology/naming/types'
import { geomKeysOf, hashesOf, makeRoleValue } from '../../../src/topology/naming/types'

/** One kernel's box role table: role → (hash count, geom keys). */
interface BoxRoles {
  hashCount: Map<string, number>
  geomKeys: Map<string, string[]>
}

/** Build a 40×30×20 box on `engineId` and return its chain-root role table shape. */
async function boxRoles(engineId: string): Promise<BoxRoles> {
  const engine = await getBrepEngine(engineId)
  const k: BrepEngineApi = engine.primitives
  const roles = assignRoles(k, k.makeBox(40, 30, 20), 'box')
  const hashCount = new Map<string, number>()
  const geomKeys = new Map<string, string[]>()
  for (const [role, value] of roles) {
    hashCount.set(role, hashesOf(value).length)
    geomKeys.set(role, [...geomKeysOf(value)])
  }
  return { hashCount, geomKeys }
}

describe('S2: role 表值两态', () => {
  it('裸 hash 数组仍可读：hashesOf 归一到数组，geomKeysOf 给空', () => {
    expect(hashesOf([1, 2, 3])).toEqual([1, 2, 3])
    expect(geomKeysOf([1, 2, 3])).toEqual([])
  })

  it('两态值：两态各取各的，缺一态即为空', () => {
    expect(hashesOf(makeRoleValue([7], ['face|x']))).toEqual([7])
    expect(geomKeysOf(makeRoleValue([7], ['face|x']))).toEqual(['face|x'])
    expect(hashesOf({ geomKeys: ['face|y'] })).toEqual([])
    expect(geomKeysOf({ hashes: [9] })).toEqual([])
  })

  it('makeRoleValue 不写空态（空数组不进对象）', () => {
    expect(makeRoleValue([], [])).toEqual({})
    expect(makeRoleValue([], ['face|z'])).toEqual({ geomKeys: ['face|z'] })
  })

  describe('真内核', () => {
    let occt: BoxRoles
    let smlib: BoxRoles

    beforeAll(async () => {
      __resetEngineRegistriesForTests()
      await registerOcctBrepEngine()
      await registerSmlibBrepEngine()
      occt = await boxRoles(OCCT_BREP_ENGINE_ID)
      smlib = await boxRoles(SMLIB_BREP_ENGINE_ID)
    }, 180_000)

    afterAll(() => {
      __resetEngineRegistriesForTests()
    })

    it('occt：6 个语义 role 各带 1 个 hash + 1 个几何键，几何键两两不同', () => {
      expect(occt.hashCount.size).toBe(6)
      for (const [role, n] of occt.hashCount) expect(n, `role ${role} 缺 hash`).toBe(1)
      const keys = [...occt.geomKeys.values()].flat()
      expect(keys.length).toBe(6)
      expect(new Set(keys).size).toBe(6)
    })

    it('smlib：同样 6 个 role 各带 1 个 hash + 1 个几何键（hash 在 smlib 上不可跨 op，但表里有）', () => {
      expect(smlib.hashCount.size).toBe(6)
      for (const [role, n] of smlib.hashCount) expect(n, `role ${role} 缺 hash`).toBe(1)
      const keys = [...smlib.geomKeys.values()].flat()
      expect(keys.length).toBe(6)
      expect(new Set(keys).size).toBe(6)
    })

    it('两内核给出同一组几何键（按 role 对齐）', () => {
      expect([...smlib.geomKeys.keys()].sort()).toEqual([...occt.geomKeys.keys()].sort())
      for (const [role, keys] of occt.geomKeys) {
        expect(smlib.geomKeys.get(role), `role ${role} 的几何键跨内核不一致`).toEqual(keys)
      }
    })

    it('propagateRoles 保留几何键（几何没变，身份不变）', () => {
      const enginePromise = getBrepEngine(OCCT_BREP_ENGINE_ID)
      return enginePromise.then((engine) => {
        const k: BrepEngineApi = engine.primitives
        const roles = assignRoles(k, k.makeBox(10, 10, 10), 'box')
        const table = new Map([['s0', roles]]) as unknown as RoleTable
        const advanced = propagateRoles(table, 's0' as never, { modified: new Map(), deleted: new Set() })
        for (const [role, value] of roles) {
          expect(geomKeysOf(advanced.get('s0' as never)!.get(role)!)).toEqual(geomKeysOf(value))
          expect(hashesOf(advanced.get('s0' as never)!.get(role)!)).toEqual(hashesOf(value))
        }
      })
    })

    it('propagateRoles 删面时丢 hash 但保留几何键（跨轮仍可认这个 role）', () => {
      const enginePromise = getBrepEngine(OCCT_BREP_ENGINE_ID)
      return enginePromise.then((engine) => {
        const k: BrepEngineApi = engine.primitives
        const roles = assignRoles(k, k.makeBox(10, 10, 10), 'box')
        const topHash = hashesOf(roles.get('top')!)[0]!
        const table = new Map([['s0', roles]]) as unknown as RoleTable
        const advanced = propagateRoles(table, 's0' as never, {
          modified: new Map(),
          deleted: new Set([topHash]),
        })
        const top = advanced.get('s0' as never)!.get('top')!
        expect(hashesOf(top)).toEqual([])
        expect(geomKeysOf(top).length).toBe(1)
      })
    })
  })
})

/** Keep the unused-import checker happy for a type-only reference. */
export type _KeepBrepHandle = BrepHandle
