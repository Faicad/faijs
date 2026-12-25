/**
 * P2-3 装配变换 —— 模块执行路径（多文件 import）验证。
 *
 * `assembly-entity-ref.test.ts` 只覆盖单文件直执行路径。这里把装配成员放进依赖模块
 * （`parts.faijs` 导出 a/b），主模块 import 后建装配、求解 mate，验证装配变换修复在
 * 「依赖模块各自 DirectExecutor」路径上同样成立：
 * 1. 求解位移只作用到 import 进来的成员实例（b / alias 同一实例，bbox 落在贴合位）；
 * 2. 求解后 faceBySelector 与 EntityRef 解析落在变换后的正确面；
 * 3. 成员的角色命名（origin/role）在跨模块 + 变换后仍可解析（命名面不丢）。
 */

import { describe, it, expect } from 'vitest'
import { CadRuntime } from '../../../src/cad-runtime/runtime'
import type { HostPorts, ProjectLoader } from '../../../src/cad-runtime/ports'
import { asPartName } from '../../../src/identity'
import { faceBySelector } from '../../../src/api/face-by-selector'
import { resolveFaceGeometryOfRef } from '../../../src/api/assembly/entities'
import type { EntityRef } from '../../../src/api/assembly/types'
import { shapeBoundingBox } from '../../../src/brep/shape-bbox'
import { getBrepApi } from '../../../src/brep/handle-bridge'
import { __resetEngineRegistriesForTests } from '../../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../../src/brep/engine/adapters/occt'
import { createApiNamespaceWithEditorOps } from '../../support/editor-ops'
import type { Shape } from '../../../src/shape/types'

const MODULES: Record<string, string> = {
  'parts.faijs': `
    let a = cad.box(20, 20, 10)
    let b = cad.box(10, 10, 5, { pnt: [100, 0, 0] })
  `,
}

const MAIN = `
  import { a, b } from './parts.faijs'
  let alias = b
  let topA = cad.faceBySelector(a, '>Z')
  let botB = cad.faceBySelector(alias, '<Z')
  let asm = cad.assembly({
    name: 'module-demo',
    members: [a, alias],
    constraints: [
      { type: 'fixed', part: 'a' },
      { type: 'mate', a: { part: 'a', face: { topoRef: topA } }, b: { part: 'alias', face: { topoRef: botB } } },
    ],
  })
  asm.solve()
`

const loader: ProjectLoader = {
  listModules: () => Object.keys(MODULES),
  readSource: async (key) => MODULES[key]!,
}

function expectVecClose(actual: readonly number[] | undefined, expected: readonly number[], digits = 4): void {
  expect(actual, 'missing vector').toBeDefined()
  for (let i = 0; i < expected.length; i++) expect(actual![i]).toBeCloseTo(expected[i]!, digits)
}

describe('P2-3 模块执行路径：装配变换作用于 import 成员', () => {
  it('依赖模块导出的 a/b 在主模块 mate 求解后位置/选面/EntityRef/命名角色均正确', async () => {
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
    const ports = { events: { emit: () => undefined }, projectLoader: loader, hostEnv: 'node' } as unknown as HostPorts
    const runtime = new CadRuntime(ports, { cad: createApiNamespaceWithEditorOps() })
    try {
      const r = await runtime.execute(MAIN)
      expect(r.failedAt, `${r.failedAt?.callee}: ${r.failedAt?.message}`).toBeUndefined()
      const outputs = r.outputs as ReadonlyMap<string, Shape>
      const a = outputs.get(asPartName('a')) ?? outputs.get('a' as never)
      const b = outputs.get(asPartName('b')) ?? outputs.get('b' as never)
      const alias = outputs.get(asPartName('alias')) ?? outputs.get('alias' as never)
      expect(a && b && alias, 'missing outputs').toBeTruthy()

      // 1. 位移只作用成员实例：a 不动，b/alias 同一实例抬到 a 顶面（z=10）。
      expectVecClose(shapeBoundingBox(a!).min, [0, 0, 0])
      expectVecClose(shapeBoundingBox(a!).max, [20, 20, 10])
      expectVecClose(shapeBoundingBox(alias!).min, [5, 5, 10])
      expectVecClose(shapeBoundingBox(alias!).max, [15, 15, 15])
      expectVecClose(shapeBoundingBox(b!).min, [5, 5, 10])
      expectVecClose(shapeBoundingBox(b!).max, [15, 15, 15])

      // 2. 求解后选择器与 EntityRef 落在贴合面（z=10）且法向正确。
      const aTop = faceBySelector(a!, '>Z')
      const bBottom = faceBySelector(alias!, '<Z')
      expectVecClose(aTop.hint.center, [10, 10, 10])
      expectVecClose(aTop.hint.normal, [0, 0, 1])
      expectVecClose(bBottom.hint.center, [10, 10, 10])
      expectVecClose(bBottom.hint.normal, [0, 0, -1])

      const kernel = getBrepApi()
      expect(kernel).not.toBeNull()
      const env = { kernel, memberOf: (part: string) => outputs.get(part as never) }
      const aliasRef: EntityRef = { part: asPartName('alias'), face: { topoRef: bBottom } }
      const geom = resolveFaceGeometryOfRef(aliasRef, env)
      expectVecClose(geom.center, [10, 10, 10])
      expectVecClose(geom.normal, [0, 0, -1])
      expect(geom.surfaceType).toBe('plane')

      // 3. 跨模块成员的命名角色仍在：a/b 的每个面孔都带 origin/role，alias 同样。
      for (const name of ['a', 'b', 'alias']) {
        const naming = r.naming?.get(asPartName(name))
        expect(naming, `${name} naming`).toBeDefined()
        for (const row of naming!.faceNaming) {
          expect(row.origin, `${name} face origin`).toBeTruthy()
          expect(row.role, `${name} face role`).toBeTruthy()
        }
      }
    } finally {
      runtime.dispose()
    }
  }, 180_000)
})