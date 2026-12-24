/**
 * @vitest-environment node
 *
 * reconcile-role-table — S4b：无原生面演化的引擎用**几何差集**对表。
 *
 * 背景：smlib 的裸 `kernel.chamfer` 没有 `modified/generated`，hash 差集会把
 * 「每一个结果面都当新造」（hash 全变）。`reconcileRoleTableByGeom` 改按几何判：
 * 原样幸存（键相同）→ 改型幸存（同族同向、质心 ≤10 µm、面积不增）→ 新造。
 *
 * 判据（判据是覆盖率，不是「不报错」）：
 *   A. occt：`chamferWithRoleTable` 产出的表，每个结果面恰好被一个 role 认领；
 *   B. smlib：`chamfer` + reconcile 之后，覆盖率同样 100%；
 *   C. smlib：倒角后 `top` 面的 role 仍在（面积变小 → 走改型幸存，几何键换成新键）；
 *   D. 新造面数 = 结果面数 − 认领到的输入面数（不重复、不漏）。
 *
 * Run: npx vitest run packages/core/test/topology/naming/reconcile-role-table.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { getBrepEngine } from '../../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../../support/engine-registry-reset'
import { registerOcctBrepEngine, OCCT_BREP_ENGINE_ID } from '../../../src/brep/engine/adapters/occt'
import { registerSmlibBrepEngine, SMLIB_BREP_ENGINE_ID } from '../../../src/brep/engine/adapters/smlib'
import type { BrepEngineApi } from '../../../src/brep/engine/primitives'
import type { BrepHandle } from '../../../src/brep/engine/types'
import { chamferWithRoleTable, reconcileRoleTableByGeom } from '../../../src/brep/face-evolution'
import { assignRoles } from '../../../src/topology/naming/roles'
import { assignFaceGeomKeys, observeFaceGeom } from '../../../src/topology/naming/geom-key'
import type { RoleTable, RoleValue } from '../../../src/topology/naming/types'
import { geomKeysOf } from '../../../src/topology/naming/types'

/** 结果面上「被 role 认领」的比例 + 认领明细。 */
interface Coverage {
  total: number
  covered: number
  claims: number
  topKey: string | undefined
  genCount: number
}

/** 读一张表在某个结果实体上的覆盖率（keys 由结果面现场采集，不信任表自称）。 */
function coverageOf(kernel: BrepEngineApi, result: BrepHandle, table: ReadonlyMap<unknown, unknown>): Coverage {
  const faces = kernel.getSubShapes(result, 'face')
  try {
    const keys = assignFaceGeomKeys(faces.map((f) => observeFaceGeom(kernel, f))).filter(
      (k): k is string => k !== undefined,
    )
    const claimedBy = new Map<string, string[]>()
    let genCount = 0
    for (const [origin, roles] of table) {
      for (const [role, value] of roles as ReadonlyMap<string, RoleValue>) {
        if (role.startsWith('gen:') || role.startsWith('hole:')) genCount++
        for (const key of geomKeysOf(value)) {
          const list = claimedBy.get(key)
          const tag = `${String(origin)}:${role}`
          if (list) list.push(tag)
          else claimedBy.set(key, [tag])
        }
      }
    }
    let covered = 0
    let claims = 0
    for (const key of keys) {
      const owners = claimedBy.get(key)
      if (owners !== undefined) {
        covered++
        claims += owners.length
      }
    }
    const topRole = (table as Map<unknown, Map<string, RoleValue>>) // 只为取 top 的键
    let topKey: string | undefined
    for (const roles of topRole.values()) {
      const top = roles.get('top')
      if (top !== undefined) topKey = geomKeysOf(top)[0]
    }
    return { total: keys.length, covered, claims, topKey, genCount }
  } finally {
    for (const f of faces) {
      try {
        kernel.release(f)
      } catch {
        // 已释放
      }
    }
  }
}

/** 顶面四条边的句柄（起点 z = 20）。 */
function topEdges(kernel: BrepEngineApi, box: BrepHandle): BrepHandle[] {
  return kernel.getSubShapes(box, 'edge').filter((e) => {
    try {
      const p = kernel.curvePointAtParam(e, kernel.curveParameters(e).first)
      return Math.abs(p.z - 20) < 1e-6
    } catch {
      return false
    }
  })
}

describe('S4b: 几何差集对表（两内核）', () => {
  let k: BrepEngineApi

  beforeAll(async () => {
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
    k = (await getBrepEngine(OCCT_BREP_ENGINE_ID)).primitives
  }, 120_000)

  afterAll(() => {
    __resetEngineRegistriesForTests()
  })

  it('A occt：chamferWithRoleTable 的表覆盖全部结果面，且不重复认领', () => {
    const box = k.makeBox(20, 20, 20)
    const table = new Map([['s0', assignRoles(k, box, 'box')]]) as unknown as RoleTable
    const top = topEdges(k, box)
    const { result, roleTable } = chamferWithRoleTable(k, box, top, 1, table, 's1')
    const cov = coverageOf(k, result, roleTable as ReadonlyMap<unknown, unknown>)
    expect(cov.total).toBeGreaterThan(0)
    expect(cov.covered, `occt 覆盖 ${cov.covered}/${cov.total}`).toBe(cov.total)
    expect(cov.claims, '同一个面被两个 role 同时认领').toBe(cov.covered)
    expect(cov.topKey, 'occt 上倒角后 top 面必须仍有身份').toBeTruthy()
  })

  it('B smlib：裸 chamfer + reconcile 后覆盖率同样 100%', async () => {
    __resetEngineRegistriesForTests()
    await registerSmlibBrepEngine()
    const sm = (await getBrepEngine(SMLIB_BREP_ENGINE_ID)).primitives
    const box = sm.makeBox(20, 20, 20)
    const table = new Map([['s0', assignRoles(sm, box, 'box')]]) as unknown as RoleTable
    const top = topEdges(sm, box)
    expect(top.length, 'smlib 顶边应当是 4 条').toBe(4)
    const result = sm.chamfer(box, top, 1)
    const reconciled = reconcileRoleTableByGeom(sm, box, result, table as ReadonlyMap<unknown, unknown>, 's1', 'gen:chamfer')
    const cov = coverageOf(sm, result, reconciled)
    expect(cov.total).toBeGreaterThan(6)
    expect(cov.covered, `smlib 覆盖 ${cov.covered}/${cov.total}`).toBe(cov.total)
    expect(cov.claims).toBe(cov.covered)
  })

  it('C smlib：倒角削小的 top 面走「改型幸存」，role 不丢', async () => {
    const sm = (await getBrepEngine(SMLIB_BREP_ENGINE_ID)).primitives
    const box = sm.makeBox(20, 20, 20)
    const rootRoles = assignRoles(sm, box, 'box')
    const table = new Map([['s0', rootRoles]]) as unknown as RoleTable
    const result = sm.chamfer(box, topEdges(sm, box), 1)
    const reconciled = reconcileRoleTableByGeom(sm, box, result, table as ReadonlyMap<unknown, unknown>, 's1', 'gen:chamfer')
    const cov = coverageOf(sm, result, reconciled)
    expect(cov.topKey, 'smlib 上倒角后 top 面丢了 role（改型幸存没接上）').toBeTruthy()
    // 结果里确实有一张顶面，且它的键正是 top 现在指向的键
    const faces = sm.getSubShapes(result, 'face')
    try {
      const keys = assignFaceGeomKeys(faces.map((f) => observeFaceGeom(sm, f)))
      expect(keys.includes(cov.topKey!)).toBe(true)
    } finally {
      for (const f of faces) {
        try {
          sm.release(f)
        } catch {
          // 已释放
        }
      }
    }
  })

  it('D 新造面数 = 结果面数 − 认领到的输入面数（不重复、不漏）', async () => {
    const sm = (await getBrepEngine(SMLIB_BREP_ENGINE_ID)).primitives
    const box = sm.makeBox(20, 20, 20)
    const table = new Map([['s0', assignRoles(sm, box, 'box')]]) as unknown as RoleTable
    const result = sm.chamfer(box, topEdges(sm, box), 1)
    const reconciled = reconcileRoleTableByGeom(sm, box, result, table as ReadonlyMap<unknown, unknown>, 's1', 'gen:chamfer')
    const cov = coverageOf(sm, result, reconciled)
    // smlib 的裸 chamfer 是「全部边」倒角：6 面 + 12 条棱各一面 = 18 面；其中 6 张原有面改型幸存
    expect(cov.total).toBe(18)
    expect(cov.genCount).toBe(cov.total - 6)
    expect(cov.covered).toBe(cov.total)
  })
})
