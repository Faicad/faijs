/**
 * @vitest-environment node
 *
 * generated-face-geom-keys — S4a：新造面（`gen:*` / `hole:*` / `seam`）落几何键。
 *
 * 背景：hash 是 occt 同轮内的加速键，跨轮/跨内核靠几何键。S2 只给链根写了几何键，
 * 倒角 / 圆角 / 钻孔新造出来的面此前只有 hash——下游选择器 / 标注引用新造面时
 * 没有可用的稳定身份。
 *
 * 本用例只跑 occt：`*WithRoleTable` 系列内部固定用 occt 内核（`getOcctKernel()`），
 * smlib 的倒角走适配器自己的路径、不经过本模块（smlib 侧的新造面身份属 S4b 的
 * 几何差集，见 `docs/plans/2026-12-04-selector-geom-identity.md` §5）。
 *
 * 判据：
 *   A. 每个 `gen:chamfer:*` 带 1 个几何键，键两两不同，数量 = 倒角边数；
 *   B. 新造面的几何键与链根（box 的 6 个面）的键不相交——「新造」判得住；
 *   C. 钻孔的 `hole:*` 同样带几何键（同一 helper，防止只在一条路径上打补丁）。
 *
 * Run: npx vitest run packages/core/test/topology/naming/generated-face-geom-keys.test.ts
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { getBrepEngine } from '../../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../../support/engine-registry-reset'
import { registerOcctBrepEngine, OCCT_BREP_ENGINE_ID } from '../../../src/brep/engine/adapters/occt'
import type { BrepEngineApi } from '../../../src/brep/engine/primitives'
import type { BrepHandle } from '../../../src/brep/engine/types'
import { chamferWithRoleTable, drillBrepWithRoleTable } from '../../../src/brep/face-evolution'
import { assignRoles } from '../../../src/topology/naming/roles'
import type { RoleTable, RoleValue } from '../../../src/topology/naming/types'
import { geomKeysOf } from '../../../src/topology/naming/types'

/** The occt kernel (the `*WithRoleTable` helpers take a BrepEngineApi). */
let k: BrepEngineApi

/** Release handles quietly (already-released is not an error). */
function releaseAll(handles: readonly BrepHandle[]): void {
  for (const h of handles) {
    try {
      k.release(h)
    } catch {
      // 已释放
    }
  }
}

/** Pick the box's top edges (start point z = 20; the box corner sits at the origin). */
function topEdgesOf(box: BrepHandle): BrepHandle[] {
  const edges = k.getSubShapes(box, 'edge')
  const top = edges.filter((e) => {
    try {
      const p = k.curvePointAtParam(e, k.curveParameters(e).first)
      return Math.abs(p.z - 20) < 1e-6
    } catch {
      return false
    }
  })
  // 只保留选中的句柄；其余立即释放
  releaseAll(edges.filter((e) => !top.includes(e)))
  return top
}

/** Collect one origin's roles whose name starts with `prefix`. */
function rolesWithPrefix(table: ReadonlyMap<unknown, unknown>, origin: string, prefix: string): Map<string, RoleValue> {
  const sub = table.get(origin) as ReadonlyMap<string, RoleValue> | undefined
  const out = new Map<string, RoleValue>()
  if (!sub) return out
  for (const [role, value] of sub) if (role.startsWith(prefix)) out.set(role, value)
  return out
}

describe('S4a: 新造面落几何键（occt）', () => {
  beforeAll(async () => {
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
    const engine = await getBrepEngine(OCCT_BREP_ENGINE_ID)
    k = engine.primitives
  }, 120_000)

  afterAll(() => {
    __resetEngineRegistriesForTests()
  })

  it('A chamfer: gen:chamfer:* 各带 1 个几何键，键唯一，数量 = 倒角边数', () => {
    const box = k.makeBox(20, 20, 20)
    const rootRoles = assignRoles(k, box, 'box')
    const table = new Map([['s0', rootRoles]]) as unknown as RoleTable
    const top = topEdgesOf(box)
    try {
      const { roleTable } = chamferWithRoleTable(k, box, top, 1, table, 's1')
      const gen = rolesWithPrefix(roleTable, 's1', 'gen:chamfer:')
      expect(gen.size).toBe(top.length)
      const keys = [...gen.values()].flatMap((v) => [...geomKeysOf(v)])
      expect(keys.length).toBe(gen.size)
      expect(new Set(keys).size).toBe(keys.length)
    } finally {
      releaseAll(top)
    }
  })

  it('B 新造面的几何键与链根 6 个面的键不相交', () => {
    const box = k.makeBox(20, 20, 20)
    const rootRoles = assignRoles(k, box, 'box')
    const rootKeys = new Set([...rootRoles.values()].flatMap((v) => [...geomKeysOf(v)]))
    expect(rootKeys.size).toBe(6)
    const table = new Map([['s0', rootRoles]]) as unknown as RoleTable
    const top = topEdgesOf(box)
    try {
      const { roleTable } = chamferWithRoleTable(k, box, top, 1, table, 's1')
      const genKeys = [...rolesWithPrefix(roleTable, 's1', 'gen:chamfer:').values()].flatMap((v) => [...geomKeysOf(v)])
      expect(genKeys.length).toBeGreaterThan(0)
      for (const key of genKeys) expect(rootKeys.has(key), `新造面与链根面撞键：${key}`).toBe(false)
    } finally {
      releaseAll(top)
    }
  })

  it('C drill: hole:* 同样带几何键', () => {
    const solid = k.makeBox(40, 30, 20)
    const rootRoles = assignRoles(k, solid, 'box')
    const table = new Map([['s0', rootRoles]]) as unknown as RoleTable
    // 钻一个 Ø8 的通孔：工具圆柱与 box 同高、位于中心
    const tool = k.makeCylinder(4, 20)
    try {
      const { roleTable } = drillBrepWithRoleTable(k, solid, tool, table, 's2')
      const holes = rolesWithPrefix(roleTable, 's2', 'hole:')
      expect(holes.size).toBeGreaterThan(0)
      const keys = [...holes.values()].flatMap((v) => [...geomKeysOf(v)])
      expect(keys.length).toBe(holes.size)
      expect(new Set(keys).size).toBe(keys.length)
    } finally {
      try {
        k.release(tool)
      } catch {
        // 已释放
      }
    }
  })
})
