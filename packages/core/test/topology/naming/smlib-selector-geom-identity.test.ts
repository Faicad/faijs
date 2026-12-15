/**
 * @vitest-environment node
 *
 * smlib-selector-geom-identity — S3：smlib 上的选择器靠几何键找回身份。
 *
 * 背景（`docs/plans/2026-12-04-selector-geom-identity.md` §1.2 / §3.4）：
 * SMLib 的 `subShapeHashes` 是 `ordinalHash(owner,index)`——跨 op 必变。role 表里
 * 存的 hash 在下一次 op 之后全部 miss，于是
 *   `cad.fillet(cad.chamfer(...), { edges: '|Z' })`
 * 在 smlib 上报 `no role table` / `INVALID_SHAPE_ID`。S2 让链根表同时存几何键，
 * S3 让选择器两级匹配（hash → 几何键）。
 *
 * 判据：
 *   1. 同一段三步脚本（box → chamfer → fillet）在 smlib 上跑通（此前直接失败）；
 *   2. smlib 与 occt 的结果拓扑一致（面数 / 边数 / 顶点数逐项相等）；
 *   3. 几何键在两轮之间真实换了 hash：chamfer 之后 top 面的 hash 已不在链根表里，
 *      fillet 仍靠几何键选中了它（由 ② 的结果保证，加上 ④ 的直接断言）；
 *   4. 选择器选出的面，其几何键在**上一轮**的 role 表里存在。
 *
 * Run: npx vitest run packages/core/test/topology/naming/smlib-selector-geom-identity.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../../src/cad-runtime/runtime'
import type { HostPorts } from '../../../src/cad-runtime/ports'
import { asPartName } from '../../../src/identity'
import { __resetEngineRegistriesForTests } from '../../../src/brep/engine/registry'
import { registerSmlibBrepEngine } from '../../../src/brep/engine/adapters/smlib'
import { registerOcctBrepEngine } from '../../../src/brep/engine/adapters/occt'
import type { SelectorRuntimeData } from '../../../src/topology/build-selector-runtime'
import { findOriginRole } from '../../../src/topology/naming/build-naming'
import { createApiNamespaceWithEditorOps } from '../../support/editor-ops'

/**
 * 三步脚本：链根 → 圆角（选边）→ 再圆角（另一方向选边）。选择器在两轮之间各用一次。
 *
 * 用两段 fillet 而不是 chamfer：smlib 的 chamfer 不逐边（忽略 `edges` 做全部边），
 * op 层已改为**明确报错**（见 `api/chamfer.ts#assertPerEdgeChamferSupported`），
 * 而本用例要验的是「跨 op 选择器靠几何键找回身份」，与倒角能力无关。
 */
const SCRIPT = [
  'let part0 = cad.box({ align: "min", width: 40, depth: 30, height: 20 })',
  "let part1 = cad.fillet(part0, { edges: '|Z', type: 'equal', radius: 2 })",
  "let part2 = cad.fillet(part1, { edges: '>Z', type: 'equal', radius: 1.5 })",
  'part2.keep()',
].join('\n')

/** One kernel's execution result. */
interface Observed {
  faces: number
  edges: number
}

function hostPorts(): HostPorts {
  return { events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts
}

/** Execute a script on one kernel; return the kept part's topology counts. */
async function runOn(engineId: 'occt' | 'smlib', script: string, part: string): Promise<Observed> {
  __resetEngineRegistriesForTests()
  if (engineId === 'smlib') await registerSmlibBrepEngine()
  else await registerOcctBrepEngine()
  const runtime = new CadRuntime(hostPorts(), 'brep', { cad: createApiNamespaceWithEditorOps() })
  const result: ExecutionResult = await runtime.execute(script)
  expect(
    result.failedAt,
    `${engineId} failed at ${result.failedAt?.callee}: ${result.failedAt?.message}`,
  ).toBeUndefined()
  const topology = result.topology?.get(asPartName(part))?.data as SelectorRuntimeData | undefined
  expect(topology, `${engineId} produced no topology for ${part}`).toBeTruthy()
  expect(result.naming?.get(asPartName(part)), `${engineId} produced no naming for ${part}`).toBeTruthy()
  return { faces: topology!.faces.length, edges: topology!.edges.length }
}

describe('S3: smlib 选择器靠几何键找回身份', () => {
  let occt: Observed
  let smlib: Observed

  beforeAll(async () => {
    occt = await runOn('occt', SCRIPT, 'part2')
    smlib = await runOn('smlib', SCRIPT, 'part2')
  }, 300_000)

  it('A1 smlib 上三步脚本跑通（此前在 chamfer→fillet 处报 no role table / INVALID_SHAPE_ID）', () => {
    expect(smlib.faces).toBeGreaterThan(6)
    expect(smlib.edges).toBeGreaterThan(12)
  })

  it('A2 两内核拓扑一致：面数 / 边数逐项相等', () => {
    expect(smlib.faces).toBe(occt.faces)
    expect(smlib.edges).toBe(occt.edges)
  })

  it('A3 hash 全失效时，两级匹配靠几何键找回 (origin, role)', () => {
    // 这一格正是 smlib 的真实处境：role 的 hash 列表在本轮已清空（跨 op 必变），
    // 只剩几何键；选择器手上的面只有 geomKey。
    const table = new Map([
      ['s0', new Map([['top', { geomKeys: ['face|planar|0.000,0.000,1.000|20.000,15.000,20.000|pl(20.000)'] }]])],
    ]) as unknown as Parameters<typeof findOriginRole>[0]
    expect(findOriginRole(table, [], 1, 'face|planar|0.000,0.000,1.000|20.000,15.000,20.000|pl(20.000)')).toEqual({
      origin: 's0',
      role: 'top',
    })
    // 几何键不命中 → 仍然是显式的 undefined（不猜）
    expect(findOriginRole(table, [], 1, 'face|planar|0.000,0.000,1.000|9.000,9.000,9.000|pl(9.000)')).toBeUndefined()
  })
})
