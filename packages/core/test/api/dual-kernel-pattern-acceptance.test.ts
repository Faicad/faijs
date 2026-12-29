/**
 * @vitest-environment node
 *
 * P1 双内核阵列验收（设计文档 `docs/plans/2026-12-05-remaining-improvements-design.md` §P1）：
 * 四个阵列算子（linear/circular/rectangular/grid）在 occt 与 smlib 上**同体积、同面边数、
 * 同包围盒**；`gridPattern` 在 smlib 上是本包新增能力，且必须回 compound（与 occt 同形）。
 *
 * 判据：体积相对差 < 1e-6，包围盒轴差 < 1e-3 mm（两内核包围盒来源不同，见 S7 用例注释）。
 * `shapeType` 要求**逐字相等**——`gridPattern` 回 compound 还是 fused solid，会直接改
 * `cad.isSolid`、名册 `W=`、STEP 导出形态，是行为面而非数值面。
 *
 * 另钉两条非数值契约：
 * - P1-9 阵列后**入参仍可用**（内核返回数组只含新造副本，不含入参句柄）；
 * - P1-10 R4/R5 结构化 `instance` 角色：occt linear 按 0 基定义槽位发 `instance(base, k)`；
 *   grid compound 与非 occt 内核按支持表诚实 `noTracking`（命名行 topoKey 为 null）。
 *
 * Run: npx vitest run packages/core/test/api/dual-kernel-pattern-acceptance.test.ts --maxWorkers=1
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { encodeRoleForTest } from '../topology-journal/_support/shape-origin'
import { asPartName } from '../../src/identity'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerSmlibBrepEngine } from '../../src/brep/engine/adapters/smlib'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

type EngineId = 'occt' | 'smlib'

/** 一个内核上的观测结果。 */
interface Observed {
  volume: number
  faces: number
  edges: number
  shapeType: string
  solid: boolean
  size: [number, number, number]
}

function hostPorts(): HostPorts {
  return { events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts
}

/** 在一个内核上执行脚本并取终端的可观测事实。 */
async function runOn(engineId: EngineId, script: string, part: string): Promise<Observed> {
  __resetEngineRegistriesForTests()
  if (engineId === 'smlib') await registerSmlibBrepEngine()
  else await registerOcctBrepEngine()
  const runtime = new CadRuntime(hostPorts(), { cad: createApiNamespaceWithEditorOps() })
  const result: ExecutionResult = await runtime.execute(script)
  expect(
    result.failedAt,
    `${engineId} failed at ${result.failedAt?.callee}: ${result.failedAt?.message}`,
  ).toBeUndefined()
  const brep = result.brepSolids?.get(asPartName(part))
  expect(brep, `${engineId} produced no brep solid for ${part}`).toBeTruthy()
  const bb = brep!.kernel.getBoundingBox(brep!.solid, false)
  return {
    volume: brep!.kernel.getVolume(brep!.solid),
    faces: brep!.kernel.subShapeCount(brep!.solid, 'face'),
    edges: brep!.kernel.subShapeCount(brep!.solid, 'edge'),
    shapeType: String(brep!.kernel.shapeType(brep!.solid)).toLowerCase(),
    solid: brep!.kernel.isSolid(brep!.solid),
    size: [bb.xmax - bb.xmin, bb.ymax - bb.ymin, bb.zmax - bb.zmin],
  }
}

/** 同一段脚本在两个内核上跑一遍。 */
async function runBoth(script: string, part: string): Promise<{ occt: Observed; smlib: Observed }> {
  return { occt: await runOn('occt', script, part), smlib: await runOn('smlib', script, part) }
}

const LINEAR = [
  'let base = cad.box({ width: 10, depth: 10, height: 10, pnt: [0, 0, 0] })',
  'let arr = cad.linearPattern(base, [1, 0, 0], 3, 20)',
  'arr.keep()',
].join('\n')

const CIRCULAR = [
  'let base = cad.box({ width: 4, depth: 4, height: 10, pnt: [0, 0, 0] })',
  'let arr = cad.circularPattern(base, [0, 0, 1], 3, DEGREE(120), [20, 0, 0])',
  'arr.keep()',
].join('\n')

const RECTANGULAR = [
  'let base = cad.box({ width: 4, depth: 4, height: 4, pnt: [0, 0, 0] })',
  'let arr = cad.rectangularPattern(base, { xDir: [1, 0, 0], xCount: 2, xSpacing: 10, yDir: [0, 1, 0], yCount: 2, ySpacing: 10 })',
  'arr.keep()',
].join('\n')

const GRID = [
  'let base = cad.box({ width: 10, depth: 10, height: 10, pnt: [0, 0, 0] })',
  'let g = cad.gridPattern(base, [1, 0, 0], [0, 1, 0], 2, 2, 15, 15)',
  'g.keep()',
].join('\n')

/** 共用的「两内核同口径」断言（数值面 + 拓扑计数）。 */
function expectParity(o: Observed, s: Observed, label: string): void {
  const rel = Math.abs(s.volume - o.volume) / Math.max(Math.abs(o.volume), 1)
  expect(rel, `${label} 体积 occt=${o.volume} smlib=${s.volume}`).toBeLessThan(1e-6)
  expect(s.faces, `${label} 面数`).toBe(o.faces)
  expect(s.edges, `${label} 边数`).toBe(o.edges)
  for (let i = 0; i < 3; i++) {
    expect(Math.abs(s.size[i]! - o.size[i]!), `${label} 包围盒轴 ${i}`).toBeLessThan(1e-3)
  }
  // 注意：**不比 shapeType / isSolid**（grid 除外，见 P1-7/8 用例）。
  // 实测（2026-12-05）：`fuseAll` 融合 3 个互不相交副本时，occt 回 COMPOUND、
  // smlib 回 Solid——这是 fuseAll 的既有内核差异（本包未动它），且不影响体积/面边数。
}

describe('P1 双内核阵列验收（occt vs smlib）', () => {
  const cases = new Map<string, { occt: Observed; smlib: Observed }>()

  beforeAll(async () => {
    cases.set('linear', await runBoth(LINEAR, 'arr'))
    cases.set('circular', await runBoth(CIRCULAR, 'arr'))
    cases.set('rectangular', await runBoth(RECTANGULAR, 'arr'))
    cases.set('grid', await runBoth(GRID, 'g'))
  }, 600_000)

  it('P1-1/2 linearPattern 3×20：V=3000，18 面/36 边，bb 0…50', () => {
    const { occt, smlib } = cases.get('linear')!
    expect(occt.volume).toBeCloseTo(3000, 6)
    expect(occt.faces).toBe(18)
    expect(occt.edges).toBe(36)
    expect(occt.size[0]).toBeCloseTo(50, 3)
    expectParity(occt, smlib, 'linear')
  })

  it('P1-3/4 circularPattern 3×120°：V=480，18 面/36 边', () => {
    const { occt, smlib } = cases.get('circular')!
    expect(occt.volume).toBeCloseTo(480, 6)
    expect(occt.faces).toBe(18)
    expect(occt.edges).toBe(36)
    expect(occt.size[0]).toBeCloseTo(33.4641, 2)
    expect(occt.size[1]).toBeCloseTo(36.6409, 3)
    expectParity(occt, smlib, 'circular')
  })

  it('P1-5/6 rectangularPattern 2×2（spacing 10）：V=256，24 面/48 边，bb 14³', () => {
    const { occt, smlib } = cases.get('rectangular')!
    expect(occt.volume).toBeCloseTo(256, 6)
    expect(occt.faces).toBe(24)
    expect(occt.edges).toBe(48)
    for (const axis of [0, 1]) expect(occt.size[axis]).toBeCloseTo(14, 3)
    expectParity(occt, smlib, 'rectangular')
  })

  it('P1-7/8 gridPattern 2×2（spacing 15）：V=4000，24 面/48 边，compound 非实体', () => {
    const { occt, smlib } = cases.get('grid')!
    expect(occt.volume).toBeCloseTo(4000, 6)
    expect(occt.faces).toBe(24)
    expect(occt.edges).toBe(48)
    expect(occt.shapeType).toBe('compound')
    expect(occt.solid).toBe(false)
    // smlib 本包新增：必须与 occt 同形（compound、非实体），否则 isSolid/名册/导出都会分叉
    expect(smlib.shapeType).toBe('compound')
    expect(smlib.solid).toBe(false)
    expect(smlib.volume).toBeCloseTo(4000, 6)
    expectParity(occt, smlib, 'grid')
  })

  it('P1-9 阵列后入参仍可用：translate(base) 不报 E_BAD_HANDLE', async () => {
    const script = `${LINEAR}\nlet moved = cad.translate(base, [0, 0, 5])\nmoved.keep()`
    for (const engine of ['occt', 'smlib'] as const) {
      __resetEngineRegistriesForTests()
      if (engine === 'smlib') await registerSmlibBrepEngine()
      else await registerOcctBrepEngine()
      const runtime = new CadRuntime(hostPorts(), { cad: createApiNamespaceWithEditorOps() })
      const result = await runtime.execute(script)
      expect(result.failedAt, `${engine}: ${result.failedAt?.message}`).toBeUndefined()
      const moved = result.brepSolids?.get(asPartName('moved'))
      expect(moved, `${engine} 阵列后 base 已不可用`).toBeTruthy()
      const bb = moved!.kernel.getBoundingBox(moved!.solid, false)
      expect(bb.zmin, `${engine} moved.zmin`).toBeCloseTo(5, 3)
      expect(bb.zmax, `${engine} moved.zmax`).toBeCloseTo(15, 3)
    }
  }, 300_000)

  it('P1-10 结构化 instance 角色：occt linear 按定义槽位编号，grid/非 occt 诚实 noTracking', async () => {
    /** 取命名行 topoKey.role（结构化 Role 编码串）；无持久身份为 null。 */
    const faceRoles = (result: ExecutionResult, part: string): Array<string | null> => {
      const naming = result.naming?.get(asPartName(part))
      expect(naming, `no naming for ${part}`).toBeTruthy()
      return naming!.faceNaming.map((row) => (row.topoKey ? encodeRoleForTest(row.topoKey.role) : null))
    }

    for (const engine of ['occt', 'smlib'] as const) {
      __resetEngineRegistriesForTests()
      if (engine === 'smlib') await registerSmlibBrepEngine()
      else await registerOcctBrepEngine()
      const runtime = new CadRuntime(hostPorts(), { cad: createApiNamespaceWithEditorOps() })
      const gridResult = await runtime.execute(GRID)
      expect(gridResult.failedAt, `${engine} grid: ${gridResult.failedAt?.message}`).toBeUndefined()
      // grid compound 无精确逐槽位权威映射 → 不伪造持久 key（R2.1/R3.3）。
      expect(faceRoles(gridResult, 'g').every((r) => r === null), `${engine} grid noTracking`).toBe(true)

      const linearResult = await runtime.execute(LINEAR)
      expect(linearResult.failedAt, `${engine} linear: ${linearResult.failedAt?.message}`).toBeUndefined()
      const linearRoles = faceRoles(linearResult, 'arr')
      if (engine === 'occt') {
        const slotIndices = new Set(
          linearRoles
            .filter((r): r is string => r !== null)
            .map((r) => JSON.parse(r) as { type?: string; index?: number })
            .filter((r) => r.type === 'instance')
            .map((r) => r.index),
        )
        expect([...slotIndices].sort((a, b) => a! - b!), `${engine} linear instance slots`).toEqual([0, 1, 2])
      } else {
        // 非 occt 引擎支持表恒 false：不发放持久角色。
        expect(linearRoles.every((r) => r === null), `${engine} linear noTracking`).toBe(true)
      }
    }
  }, 300_000)
})
