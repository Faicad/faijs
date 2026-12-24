/**
 * @vitest-environment node
 *
 * S7 双内核验收（设计文档 `docs/plans/2026-12-04-selector-geom-identity.md` §6-2）：
 * **同一段脚本**在 occt 与 smlib 上跑，判据是**几何等价**，不是「不报错」。
 *
 * 逐项比：面数 / 边数（选择器命中的东西数量相同）、终端体积（相对差 < 1e-6）、包围盒尺寸。
 *
 * 三段脚本覆盖 F8 报告里 smlib 报 `no role table` / `Invalid shape ID` 的入口：
 * - `edges`：box → fillet(`|Z`)；
 * - `edges` 反向：box → fillet(`>Z`)；
 * - `openFaces`：box → shell(`>Z`)。
 *
 * **不纳入本用例的两类**（不是忘了，是它们卡在别的已知缺口上，与「选择器身份」无关；
 * 实测数字见设计文档 §6-3）：
 * - `chamfer`：smlib 的裸 chamfer 不逐边（忽略 `edges`，做全部边）——`docs/plans/2026-11-24-smlib-per-edge-chamfer-tree.md`；
 *   同一脚本 `chamfer(|Z, width 2)` 在 occt 上 10 面 23840 mm³、smlib 上 18 面 23656.971 mm³。
 *   op 层现已**明确报错**（`E_CHAMFER_NO_PER_EDGE`，见 `test/smlib-kernel/chamfer-per-edge-unsupported.test.ts`）。
 * - `cut` 之后在 `>Z` 上选边：smlib 的布尔多留了面（22 面 / 48 边 vs occt 18 面 / 40 边），
 *   于是 `>Z` 选中的面集不同、体积差 0.083 mm³（相对 3.8e-6）。`|Z` 选边已完全一致（见下）。
 *
 * Run: npx vitest run packages/core/test/api/dual-kernel-selector-acceptance.test.ts
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerSmlibBrepEngine } from '../../src/brep/engine/adapters/smlib'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import type { SelectorRuntimeData } from '../../src/topology/build-selector-runtime'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

/** 一个内核上的观测结果。 */
interface Observed {
  faces: number
  edges: number
  volume: number
  size: [number, number, number]
}

function hostPorts(): HostPorts {
  return { events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts
}

/** 在一个内核上执行脚本，取终端拓扑计数 + 体积 + 包围盒。 */
async function runOn(engineId: 'occt' | 'smlib', script: string, part: string): Promise<Observed> {
  __resetEngineRegistriesForTests()
  if (engineId === 'smlib') await registerSmlibBrepEngine()
  else await registerOcctBrepEngine()
  const runtime = new CadRuntime(hostPorts(), { cad: createApiNamespaceWithEditorOps() })
  const result: ExecutionResult = await runtime.execute(script)
  expect(
    result.failedAt,
    `${engineId} failed at ${result.failedAt?.callee}: ${result.failedAt?.message}`,
  ).toBeUndefined()
  const topology = result.topology?.get(asPartName(part))?.data as SelectorRuntimeData | undefined
  expect(topology, `${engineId} produced no topology for ${part}`).toBeTruthy()
  const brep = result.brepSolids?.get(asPartName(part))
  expect(brep, `${engineId} produced no brep solid for ${part}`).toBeTruthy()
  const volume = brep!.kernel.getVolume(brep!.solid)
  const bb = brep!.kernel.getBoundingBox(brep!.solid, false)
  const size: [number, number, number] = [bb.xmax - bb.xmin, bb.ymax - bb.ymin, bb.zmax - bb.zmin]
  return { faces: topology!.faces.length, edges: topology!.edges.length, volume, size }
}

/** 三段脚本：`edges`（两个方向）+ `openFaces`。 */
const CASES: Array<{ label: string; part: string; script: string }> = [
  {
    label: 'edges: box→fillet(|Z, r=2)',
    part: 'part',
    script: [
      'let base = cad.box(40, 30, 20, { pnt: [0, 0, 0] })',
      "let part = cad.fillet(base, { edges: '|Z', type: 'equal', radius: 2 })",
      'part.keep()',
    ].join('\n'),
  },
  {
    label: 'edges: box→fillet(>Z, r=2)',
    part: 'part',
    script: [
      'let base = cad.box(40, 30, 20, { pnt: [0, 0, 0] })',
      "let part = cad.fillet(base, { edges: '>Z', type: 'equal', radius: 2 })",
      'part.keep()',
    ].join('\n'),
  },
  {
    label: 'openFaces: box→shell(>Z, t=2)',
    part: 'part',
    script: [
      'let base = cad.box(40, 30, 20, { pnt: [0, 0, 0] })',
      "let part = cad.shell(base, { openFaces: '>Z', thickness: 2 })",
      'part.keep()',
    ].join('\n'),
  },
  {
    // S8：cut 的新造面（孔壁）先登记成 `gen:cut:<i>`，选择器才可能选中它们。
    label: 'cut 后选边: box→cut(方孔)→fillet(|Z, r=1)',
    part: 'part',
    script: [
      'let a = cad.box(40, 30, 20, { pnt: [0, 0, 0] })',
      'let b = cad.box(10, 10, 40, { pnt: [15, 10, 0] })',
      'let c = cad.cut(a, b)',
      "let part = cad.fillet(c, { edges: '|Z', type: 'equal', radius: 1 })",
      'part.keep()',
    ].join('\n'),
  },
]

describe('S7 双内核选择器验收（occt vs smlib）', () => {
  const observed = new Map<string, { occt: Observed; smlib: Observed }>()

  beforeAll(async () => {
    for (const c of CASES) {
      const occt = await runOn('occt', c.script, c.part)
      const smlib = await runOn('smlib', c.script, c.part)
      observed.set(c.label, { occt, smlib })
    }
  }, 600_000)

  for (const c of CASES) {
    it(`${c.label}：面数 / 边数 / 体积 / 包围盒四项一致`, () => {
      const { occt, smlib } = observed.get(c.label)!
      expect(occt.faces).toBeGreaterThan(6)
      expect(smlib.faces, '面数').toBe(occt.faces)
      expect(smlib.edges, '边数').toBe(occt.edges)
      const rel = Math.abs(smlib.volume - occt.volume) / Math.max(Math.abs(occt.volume), 1)
      expect(rel, `体积 occt=${occt.volume} smlib=${smlib.volume}`).toBeLessThan(1e-6)
      // 包围盒容差 1e-3 mm：两内核的包围盒来源不同（occt 解析 Bnd_Box，smlib 按采样/网格近似），
      // 实测差 4e-5 / 1.6e-4 mm —— µ 级、只影响包围盒，不影响体积（体积按 1e-6 相对差判）。
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(smlib.size[i]! - occt.size[i]!), `包围盒轴 ${i}`).toBeLessThan(1e-3)
      }
    })
  }
})
