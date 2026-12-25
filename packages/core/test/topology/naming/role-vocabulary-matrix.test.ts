/**
 * P2-3 角色词汇矩阵：真实建模 op 的 role 词汇合法性 + 全量命名面几何核验。
 *
 * 覆盖语义面（top/bottom/left/right/front/back）、生成面（gen:<op>:<i>）、
 * 阵列副本（replica[k]/...，grid 为嵌套 replica[ix]/replica[iy]/...）与抽壳内壁。
 * 对每个命名面同时核验：
 * 1. role 可被 parseRoleName 解析且 formatRoleName 字面往返一致（封闭词汇表）；
 * 2. faceRef(ordinal) 给出的 origin/role/hint 与 runtime naming 行逐字段一致；
 * 3. resolveFaceTopo 精确解析回同一 ordinal；
 * 4. 解析结果的拓扑面行（质心/法向/面积）与 hint 一致。
 */

import { describe, it, expect } from 'vitest'
import { CadRuntime } from '../../../src/cad-runtime/runtime'
import type { HostPorts } from '../../../src/cad-runtime/ports'
import { asPartName } from '../../../src/identity'
import { __resetEngineRegistriesForTests } from '../../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../../src/brep/engine/adapters/occt'
import { createApiNamespaceWithEditorOps } from '../../support/editor-ops'
import { faceRef } from '../../../src/api/face-ref'
import { buildEdgeResolutionContext } from '../../../src/api/topo-resolve'
import { getBrepApi } from '../../../src/brep/handle-bridge'
import { formatRoleName, parseRoleName, resolveFaceTopo } from '../../../src/topology/naming'
import type { Shape } from '../../../src/shape/types'

function hostPorts(): HostPorts {
  return { events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts
}

interface MatrixCase {
  name: string
  script: string
  part: string
  /** 该 op 家族必须出现的 role 族。 */
  requireRole: RegExp
}

const CASES: MatrixCase[] = [
  {
    name: 'fillet 竖向边',
    script: `
      let base = cad.box({ width: 40, depth: 30, height: 20 })
      let out = cad.fillet(base, { edges: '|Z', type: 'equal', radius: 3 })
    `,
    part: 'out',
    requireRole: /^gen:fillet:\d+$/,
  },
  {
    name: 'chamfer 顶边',
    script: `
      let base = cad.box({ width: 40, depth: 30, height: 20 })
      let out = cad.chamfer(base, { edges: '>Z', type: 'equal', width: 2 })
    `,
    part: 'out',
    requireRole: /^gen:chamfer:\d+$/,
  },
  {
    name: 'boolean union',
    script: `
      let a = cad.box({ width: 30, depth: 30, height: 20 })
      let b = cad.box({ width: 12, depth: 12, height: 20, pnt: [26, 9, 0] })
      let out = cad.union(a, b)
    `,
    part: 'out',
    requireRole: /^(top|bottom|left|right|front|back)$/,
  },
  {
    name: 'shell 开口抽壳',
    script: `
      let base = cad.box({ width: 30, depth: 20, height: 15 })
      let out = cad.shell(base, { openFaces: '>Z', thickness: 1 })
    `,
    part: 'out',
    requireRole: /^gen:shell:\d+$/,
  },
  {
    name: 'linearPattern',
    script: `
      let base = cad.box({ width: 10, depth: 10, height: 10 })
      let out = cad.linearPattern(base, [1, 0, 0], 3, 15)
    `,
    part: 'out',
    requireRole: /^replica\[0\]\//,
  },
  {
    name: 'circularPattern',
    script: `
      let base = cad.box({ width: 10, depth: 10, height: 10 })
      let out = cad.circularPattern(base, [0, 0, 1], 4, DEGREE(90))
    `,
    part: 'out',
    requireRole: /^replica\[0\]\//,
  },
  {
    name: 'gridPattern',
    script: `
      let base = cad.box({ width: 10, depth: 10, height: 10 })
      let out = cad.gridPattern(base, [1, 0, 0], [0, 1, 0], 2, 2, 15, 15)
    `,
    part: 'out',
    requireRole: /^replica\[\d+\]\/replica\[\d+\]\//,
  },
  {
    name: 'rectangularPattern',
    script: `
      let base = cad.box({ width: 10, depth: 10, height: 10 })
      let out = cad.rectangularPattern(base, { xDir: [1, 0, 0], xCount: 2, xSpacing: 15, yDir: [0, 1, 0], yCount: 2, ySpacing: 15 })
    `,
    part: 'out',
    requireRole: /^replica\[\d+\]\/replica\[\d+\]\//,
  },
  {
    name: 'mirrorJoin',
    script: `
      let base = cad.box({ width: 10, depth: 20, height: 20 })
      let out = cad.mirrorJoin(base, { normal: [1, 0, 0] })
    `,
    part: 'out',
    requireRole: /^replica\[[01]\]\//,
  },
]

function expectVec(actual: readonly number[] | undefined, expected: readonly number[] | undefined, digits = 4): void {
  expect(actual, 'missing vector').toBeDefined()
  expect(expected, 'missing expected vector').toBeDefined()
  for (let i = 0; i < 3; i++) expect(actual![i]).toBeCloseTo(expected![i]!, digits)
}

describe('P2-3 角色词汇矩阵与面解析几何核验（OCCT）', () => {
  for (const c of CASES) {
    it(`${c.name}：全部命名面 role 合法且逐个解析回原面的正确几何`, async () => {
      __resetEngineRegistriesForTests()
      await registerOcctBrepEngine()
      const runtime = new CadRuntime(hostPorts(), { cad: createApiNamespaceWithEditorOps() })
      try {
        const result = await runtime.execute(c.script)
        expect(result.failedAt, `${result.failedAt?.callee}: ${result.failedAt?.message}`).toBeUndefined()

        const part = asPartName(c.part)
        const shape = result.outputs.get(part) as unknown as Shape | undefined
        expect(shape).toBeDefined()
        const naming = result.naming?.get(part)
        expect(naming, 'missing naming').toBeDefined()
        const topo = result.topology?.get(part)
        expect(topo?.data.faces.length).toBeGreaterThan(0)

        const kernel = getBrepApi()
        expect(kernel).not.toBeNull()
        const ctx = buildEdgeResolutionContext(kernel!, shape as object)
        expect(ctx, 'missing resolution context').toBeDefined()
        expect(ctx!.roleTable, 'missing role table').toBeDefined()
        expect(ctx!.faces.length).toBe(topo!.data.faces.length)

        const roles: string[] = []
        for (let i = 0; i < naming!.faceNaming.length; i++) {
          const row = naming!.faceNaming[i]!
          const ordinal = i + 1
          expect(row.origin, `face ${ordinal} origin`).toBeTruthy()
          expect(row.role, `face ${ordinal} role`).toBeTruthy()
          const role = String(row.role)
          roles.push(role)

          // 封闭词汇表：字面往返一致（grid 的旧 replica[ix_iy] 在此会失败）。
          const parsed = parseRoleName(role)
          expect(parsed, `face ${ordinal} role "${role}" must be parseable`).not.toBeNull()
          expect(formatRoleName(parsed!)).toBe(role)

          // 权威面引用与命名行同源。
          const ref = faceRef(shape as Shape, ordinal)
          expect(ref.origin).toBe(row.origin)
          expect(ref.role).toBe(row.role)

          // 解析回同一个 ordinal。
          const resolved = resolveFaceTopo(ref, ctx!)
          expect(resolved.ok, `face ${ordinal} (${role}) resolve failed: ${JSON.stringify(resolved)}`).toBe(true)
          if (!resolved.ok) continue
          expect(resolved.ordinal).toBe(ordinal)

          // 几何核验：hint（质心/法向）与拓扑面行一致；行面积必须为正
          // （现场 hint 在 OCCT 无公开面积 API 时允许不填 area，不强制）。
          const faceRow = topo!.data.faces[i]!
          expect(faceRow.area, `face ${ordinal} area`).toBeGreaterThan(0)
          expectVec(row.hint.center, faceRow.center)
          expectVec(row.hint.normal, faceRow.normal)
          if (row.hint.area !== undefined && faceRow.area !== undefined) {
            expect(row.hint.area).toBeCloseTo(faceRow.area, 1)
          }
          const ctxFace = ctx!.faces[ordinal - 1]!
          expect(ctxFace.hash ?? ctxFace.geomKey).toBeDefined()
        }

        expect(
          roles.some((r) => c.requireRole.test(r)),
          `expected role family ${c.requireRole} in [${[...new Set(roles)].slice(0, 12).join(', ')}]`,
        ).toBe(true)
      } finally {
        runtime.dispose()
      }
    }, 120_000)
  }
})