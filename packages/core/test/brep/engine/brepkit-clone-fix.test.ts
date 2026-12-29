/**
 * @vitest-environment node
 *
 * brepkit-clone-fix — clone op 从 engines:[occt] 白名单降级为中立 op 后的回归。
 *
 * 背景：clone 原声明 `kernel: 'occt'`，brepkit brep 模式执行前静态报
 * `requires kernel occt`。cloneBrep 纯调 `kernel.copyShape`（brepkit 实现面 A 批已接线
 * copyShape，调 kernel.copySolid），无 occt 特有 API，故移除引擎白名单；2026-10-08
 * 能力声明轴删除后它是纯中立 op（无任何收窄声明）。
 *
 * 命名契约（P2-3 更新）：clone 走 identity provenance——按 ordinal（面枚举序号）
 *   1:1 映射第 i 面→第 i 面。生成器 `withResultRoles(..., 'identity')` 把源 roleTable
 *   沿 `identityHashEvolution` 推进到 clone 产物（面数不等时安全降级 `gen:clone:<i>`）。
 *   ⇒ clone 产物在两引擎上都继承源的角色血统（与 place 的全传播同口径）。
 *
 * 本测试钉住三条不变量：
 *   (a) brepkit 三版本上 clone 返回有效几何，bbox/volume 与原 box 一致；
 *   (b) occt 上 clone 不回退（bbox/volume 仍正确）；
 *   (c) clone 继承源角色：edgeRef(clone, 1) 在所有引擎上可解析、clone 的面命名
 *       与源逐面一致（不崩溃、不静默退化成无名）。
 * Run: npx vitest run src/brep/engine/brepkit-clone-fix.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { getActiveBrepEngine } from '../../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../../src/brep/engine/adapters/occt'
import { CadRuntime } from '../../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../../src/cad-runtime/runtime'
import { createApiNamespaceWithEditorOps, registerEditorExtensions } from '../../support/editor-ops'
import { brepOf } from '../../../src/shape'
import { encodeRoleForTest } from '../../topology-journal/_support/shape-origin'
import { journalOfShape } from '../../../src/topology/journal/shape-journal'
import { listLiveEntries } from '../../../src/topology/journal/overlay-journal'
import { asPartName } from '../../../src/identity'
import type { Shape } from '../../../src/shape/types'
import {
  loadBrepkitVersion,
  resetToDefaultBrepkit,
  type BrepkitTestVersion,
} from '../../../src/brepkit-kernel/multi-version-test'
import { ensureTestFontLoader } from '../../../src/brep/text/fontTestHelper'

function makeRuntime(): CadRuntime {
  return new CadRuntime({ events: { emit() {} } }, {
    cad: createApiNamespaceWithEditorOps(),
  })
}

interface EngineSlot {
  label: string
  brepkitVersion: BrepkitTestVersion | null
  setup: () => Promise<void>
}

const ENGINES: EngineSlot[] = [
  { label: 'occt', brepkitVersion: null, setup: async () => {
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
  } },
  { label: 'brepkit-2.129.15', brepkitVersion: '2.129.15', setup: () => loadBrepkitVersion('2.129.15') },
  { label: 'brepkit-4.1.49', brepkitVersion: '4.1.49', setup: () => loadBrepkitVersion('4.1.49') },
  { label: 'brepkit-4.0.32', brepkitVersion: '4.0.32', setup: () => loadBrepkitVersion('4.0.32') },
]

/** 跑一段脚本，返回失败信息（成功为 undefined）。 */
async function runCode(code: string): Promise<{ result: ExecutionResult; error?: string }> {
  const rt = makeRuntime()
  let result: ExecutionResult
  try {
    result = await rt.execute(code)
  } catch (e) {
    return { result: undefined as never, error: `thrown: ${e instanceof Error ? e.message : String(e)}` }
  }
  if (result.failedAt) {
    return { result, error: `${result.failedAt.callee}: ${result.failedAt.message} [${result.failedAt.code ?? ''}]` }
  }
  return { result }
}

interface BBox { dx: number; dy: number; dz: number; volume: number }

/** 取某输出 Shape 的 bbox 尺寸 + volume（BREP 句柄直取，不依赖三角化）。 */
async function measureBBox(result: ExecutionResult, varName: string): Promise<BBox> {
  const shape = result.outputs.get(varName as never) as Shape | undefined
  if (!shape) throw new Error(`output "${varName}" not found`)
  const handle = brepOf(shape)
  if (handle === undefined) throw new Error(`"${varName}" has no brep handle`)
  const engine = await getActiveBrepEngine()
  const bb = engine.primitives.getBoundingBox(handle as never)
  const vol = engine.primitives.getVolume(handle as never)
  return { dx: bb.xmax - bb.xmin, dy: bb.ymax - bb.ymin, dz: bb.zmax - bb.zmin, volume: vol }
}

function close(a: number, b: number): boolean {
  const mag = Math.max(Math.abs(a), Math.abs(b))
  if (mag < 1e-6) return true
  if (mag < 0.01) return Math.abs(a - b) < 1e-3
  return Math.abs(a - b) <= 0.01 * mag
}

describe('brepkit-clone-fix（clone 能力路由回归）', () => {
  beforeAll(() => {
    ensureTestFontLoader()
    registerEditorExtensions()
  }, 60000)

  it(
    '(a)(b) clone 几何在 occt × brepkit 三版本一致：bbox/volume 与原 box 相等',
    async () => {
      // 20×10×5 box → clone；期望 clone 与源同尺寸同体积。
      const code = [
        'const b = cad.box(20, 10, 5, { pnt: [-10, -5, -2.5] })',
        'const c = cad.clone(b)',
      ].join('\n')

      for (const engine of ENGINES) {
        await engine.setup()
        const { result, error } = await runCode(code)
        expect(error, `clone on ${engine.label} should succeed`).toBeUndefined()

        const src = await measureBBox(result, 'b')
        const clone = await measureBBox(result, 'c')

        // (b) occt 基准：box 20×10×5，体积 1000。
        expect(close(src.dx, 20), `[${engine.label}] src dx`).toBe(true)
        expect(close(src.dy, 10), `[${engine.label}] src dy`).toBe(true)
        expect(close(src.dz, 5), `[${engine.label}] src dz`).toBe(true)

        // (a) clone 与源几何一致（bbox + volume）。
        expect(close(clone.dx, src.dx), `[${engine.label}] clone dx vs src`).toBe(true)
        expect(close(clone.dy, src.dy), `[${engine.label}] clone dy vs src`).toBe(true)
        expect(close(clone.dz, src.dz), `[${engine.label}] clone dz vs src`).toBe(true)
        expect(close(clone.volume, src.volume), `[${engine.label}] clone volume vs src`).toBe(true)
        expect(clone.volume, `[${engine.label}] clone volume ≈ 1000`).toBeGreaterThan(900)
        expect(clone.volume, `[${engine.label}] clone volume ≈ 1000`).toBeLessThan(1100)
      }
    },
    180000,
  )

  it(
    '(c) clone 继承源角色：edgeRef(clone, 1) 在所有引擎上可解析且面命名与源一致',
    async () => {
      // P2-3：clone 走 identity 血统（ordinal 1:1），源 roleTable 沿恒等演化推进到
      // clone 产物——edgeRef 是带角色限定词的具名引用，必须可解析且不丢角色。
      const code = [
        'const b = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
        'const c = cad.clone(b)',
        'const e = cad.edgeRef(c, 1)',
        'const f = cad.fillet(c, { edges: [e], radius: 2 })',
      ].join('\n')

      for (const engine of ENGINES) {
        await engine.setup()
        const { result, error } = await runCode(code)
        expect(error, `edgeRef(clone) on ${engine.label} should resolve via inherited roles`).toBeUndefined()
        // edgeRef(clone, 1) 必须真的解析到 clone 的一条边（fillet 成功且体积变小）。
        const filleted = await measureBBox(result, 'f')
        expect(filleted.volume, `[${engine.label}] fillet via edgeRef(clone) volume`).toBeLessThan(8000)
        expect(filleted.volume, `[${engine.label}] fillet via edgeRef(clone) keeps most volume`).toBeGreaterThan(7900)

        // R4/R5：clone 的 identity 血统在所有引擎上都继承源 box 的语义角色；
        // 下游 fillet 仅在拥有原生历史通道的引擎（occt）上产出结构化角色，
        // brepkit 三版本无权威历史通道 → 诚实 noTracking，不伪造 fillet 角色。
        const srcNaming = result.naming?.get(asPartName('b'))
        const cloneShape = result.outputs.get('c' as never) as never
        const filletShape = result.outputs.get('f' as never) as never
        const cloneJournal = journalOfShape(cloneShape)
        const filletJournal = journalOfShape(filletShape)
        expect(cloneJournal, `[${engine.label}] clone journal`).toBeDefined()
        expect(cloneJournal!.noTracking, `[${engine.label}] clone tracked`).not.toBe(true)
        const BOX_FACE_NAMES = new Set(['top', 'bottom', 'left', 'right', 'front', 'back'])
        const srcRoles = new Set(srcNaming!.faceNaming.map((r) => (r.topoKey ? encodeRoleForTest(r.topoKey.role) : '')))
        expect(
          [...srcRoles].every((r) => {
            const role = JSON.parse(r) as { type: string; name?: string }
            return role.type === 'named' && BOX_FACE_NAMES.has(role.name ?? '')
          }),
          `[${engine.label}] box source roles semantic, got [${[...srcRoles].join(', ')}]`,
        ).toBe(true)
        const cloneRoles = listLiveEntries(cloneJournal, 'face').map((e) => encodeRoleForTest(e.entity.role))
        expect(cloneRoles.length, `[${engine.label}] clone inherited semantic faces`).toBe(6)
        expect(
          cloneRoles.every((r) => srcRoles.has(r)),
          `[${engine.label}] clone roles inherit source box roles, got [${cloneRoles.join(', ')}]`,
        ).toBe(true)

        const filletNaming = result.naming?.get(asPartName('f'))
        expect(filletNaming, `[${engine.label}] fillet naming`).toBeDefined()
        const filletRoles = filletNaming!.faceNaming.map((r) => (r.topoKey ? encodeRoleForTest(r.topoKey.role) : ''))
        if (filletJournal?.noTracking === true) {
          expect(
            filletRoles.every((r) => r === ''),
            `[${engine.label}] noTracking fillet emits no fake roles`,
          ).toBe(true)
        } else {
          for (const r of filletRoles) {
            expect(r, `[${engine.label}] fillet face role`).toBeTruthy()
            // R4/R5 硬切：命名行 topoKey.role 是结构化 Role 对象（编码为 JSON 串），
            // 继承面保留源语义 role，occt 的改型新生面为 fillet-face。
            const role = JSON.parse(r) as { type: string; name?: string }
            expect(
              role.type === 'named' || role.type === 'fillet-face',
              `[${engine.label}] role ${r} semantic or fillet-face`,
            ).toBe(true)
          }
          expect(filletRoles.filter((r) => srcRoles.has(r)).length, `[${engine.label}] inherited semantic faces`).toBeGreaterThanOrEqual(5)
        }
      }
    },
    180000,
  )

  afterAll(async () => {
    await resetToDefaultBrepkit()
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
  }, 60000)
})
