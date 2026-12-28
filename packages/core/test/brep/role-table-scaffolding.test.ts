/**
 * @vitest-environment node
 *
 * role-table-scaffolding — kernel-backed coverage for the roleTable helpers that
 * are still exported (brep/face-evolution `constructRoleTable` /
 * `stampRoleTableByGeom`, shape `inputRoleTable`).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { getBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine, OCCT_BREP_ENGINE_ID } from '../../src/brep/engine/adapters/occt'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'
import { constructRoleTable, stampRoleTableByGeom } from '../../src/brep/face-evolution'
import { assignRoles } from '../../src/topology/naming/roles'
import { geomKeysOf, hashesOf, type RoleValue } from '../../src/topology/naming/types'
import { fromBrep, inputRoleTable } from '../../src/shape'
import { solidToShape } from '../../src/brep/brep-ops'

let k: BrepEngineApi

describe('role table scaffolding helpers (occt)', () => {
  beforeAll(async () => {
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
    const engine = await getBrepEngine(OCCT_BREP_ENGINE_ID)
    k = engine.primitives
  }, 120_000)

  afterAll(() => {
    __resetEngineRegistriesForTests()
  })

  it('constructRoleTable: every face gets a gen:<prefix>:i role with one hash and one geom key', () => {
    const box = k.makeBox(20, 20, 20)
    const table = constructRoleTable(k, box, 'var:x', 'gen:test') as unknown as ReadonlyMap<string, ReadonlyMap<string, RoleValue>>
    const sub = table.get('var:x') as ReadonlyMap<string, RoleValue> | undefined
    expect(sub).toBeDefined()
    const roles = [...sub!.keys()].sort()
    expect(roles).toHaveLength(6)
    for (const role of roles) expect(role.startsWith('gen:test:')).toBe(true)
    for (const value of sub!.values()) {
      expect(hashesOf(value)).toHaveLength(1)
      expect(geomKeysOf(value)).toHaveLength(1)
    }
  })

  it('stampRoleTableByGeom: identical solid keeps the input roles and generates nothing', () => {
    const box = k.makeBox(20, 20, 20)
    const rootRoles = assignRoles(k, box, 'box')
    const inputTable = new Map([['var:in', rootRoles]]) as unknown as ReadonlyMap<unknown, unknown>
    const stamped = stampRoleTableByGeom(k, [box], inputTable, box, 'var:out', 'gen:stamp') as unknown as ReadonlyMap<string, ReadonlyMap<string, RoleValue>>
    const kept = stamped.get('var:in') as ReadonlyMap<string, RoleValue> | undefined
    expect(kept).toBeDefined()
    expect([...kept!.keys()].sort()).toEqual(['back', 'bottom', 'front', 'left', 'right', 'top'])
    expect(stamped.get('var:out')).toBeUndefined()
  })

  it('stampRoleTableByGeom: a different solid yields gen:<prefix>:i roles under outOrigin', () => {
    const input = k.makeBox(20, 20, 20)
    const result = k.makeBox(30, 20, 20)
    const rootRoles = assignRoles(k, input, 'box')
    const inputTable = new Map([['var:in', rootRoles]]) as unknown as ReadonlyMap<unknown, unknown>
    const stamped = stampRoleTableByGeom(k, [input], inputTable, result, 'var:out', 'gen:stamp') as unknown as ReadonlyMap<string, ReadonlyMap<string, RoleValue>>
    const gen = stamped.get('var:out') as ReadonlyMap<string, RoleValue> | undefined
    expect(gen).toBeDefined()
    expect(gen!.size).toBeGreaterThan(0)
    for (const role of gen!.keys()) expect(role.startsWith('gen:stamp:')).toBe(true)
  })

  it('inputRoleTable: reads the table attached at fromBrep time and returns undefined for unknown shapes', () => {
    const box = k.makeBox(10, 10, 10)
    const rootRoles = assignRoles(k, box, 'box')
    const roleTable = new Map([['var:in', rootRoles]])
    const mesh = solidToShape(k, box)
    const shape = fromBrep(mesh, { solid: box, roleTable })
    expect(inputRoleTable(shape as object)).toBe(roleTable)
    expect(inputRoleTable({})).toBeUndefined()
  })
})