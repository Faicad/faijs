/**
 * pattern-fuseall-oom-regression.test — pattern（circular/linear/grid）在
 * 「份数 × 单件复杂度」足够大时，`fuseReplicas` 一次性 `kernel.fuseAll(N 份)`
 * 耗尽 WebAssembly 内存，抛出原始 wasm 文案（缺陷留档 + 复现）。
 *
 * 缺陷（2026-12-22 实测，报告见 docs/bugs/2026-12-22-circular-pattern-fuseall-oom.md）：
 *   真实 063 齿轮 Pad（10 面，幅角≈步距、根部汇于旋转轴 → 相邻副本大幅重叠）
 *     cad.circularPattern(Pad, [0,1,-1.11e-16], 76, 0.08267349088394192, [0,0,0])
 *     → 约 203s 后 failedAt.message =
 *       "[faijs/op] <anon>: OUT_OF_MEMORY: fuseAll: out of memory:
 *        the WebAssembly memory could not grow"
 *   同形小份数完全正常（说明不是「共面贴合」类几何退化，而是资源规模问题）：
 *     count=8  → 1 solid / 9621.2015 mm³ / 130 面（0.76s）
 *     count=16 → 1 solid / 18214.4678 mm³ / 386 面（1.46s）
 *     count=56 → 1 solid / 61144.7903 mm³ / 3548 面（115s）
 *     count=64 → 1 solid / 69702.7150 mm³ / 4556 面（147s）
 *
 * 本文件两段：
 *  - 常驻段（便宜，~2.5s）：count=8/16 的 solid 数与体积基线。防「修 OOM 顺手修坏几何」。
 *  - 复现段（需环境变量 FAIJS_RUN_PATTERN_OOM_REPRO=1）：count=76 全量复现。
 *    修复前该例失败（~203s 后 OOM，失败信息即缺陷原文）；分组分层归并落地后
 *    2026-12-23 实测转绿：4 passed / 0 failed，count=76 用时约 13s。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { CadRuntime } from '../../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../../src/cad-runtime/runtime'
import type { HostPorts } from '../../../src/cad-runtime/ports'
import { __resetEngineRegistriesForTests } from '../../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../../src/brep/engine/adapters/occt'
import { createApiNamespaceWithEditorOps } from '../../support/editor-ops'
import { asPartName } from '../../../src/identity'

beforeAll(async () => {
  __resetEngineRegistriesForTests()
  await registerOcctBrepEngine()
}, 120000)
afterAll(() => {
  __resetEngineRegistriesForTests()
})

const ports = (): HostPorts => ({ events: { emit: () => undefined } } as HostPorts)
function run(code: string): Promise<ExecutionResult> {
  return new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() }).execute(code)
}

/** 063/Body 的真实 Pad（转换产物头部，含参数表 + Sketch + extrude），自包含可直接执行。 */
const PAD_HEAD = readFileSync(
  fileURLToPath(new URL('./fixtures/063-pad-head.faijs', import.meta.url)),
  'utf8',
)

/** 063 Body 的 circularPattern 调用参数（轴/步距/中心逐字保留）。 */
const AXIS = '[0, 1, -1.1102230246251565e-16]'
const STEP = '0.08267349088394192'
const CENTER = '[0, 0, 0]'

function patternScript(count: number): string {
  return `${PAD_HEAD}
Pad.keep();
let pat = cad.circularPattern(Pad, ${AXIS}, ${count}, ${STEP}, ${CENTER});
pat.keep();
`
}

type ShapeStat = { volume: number; faces: number; solids: number }

function statOf(r: ExecutionResult, varName: string): ShapeStat | null {
  const brep = r.brepSolids?.get(asPartName(varName))
  if (!brep) return null
  return {
    volume: brep.kernel.getVolume(brep.solid),
    faces: brep.kernel.subShapeCount(brep.solid, 'face'),
    solids: brep.kernel.subShapeCount(brep.solid, 'solid'),
  }
}

/** 相对容差比较（OCCT 不同构建间体积可能有末位差异，不追求 bit 级相等）。 */
function expectClose(actual: number, expected: number, rel = 1e-6): void {
  expect(Math.abs(actual - expected) / Math.abs(expected)).toBeLessThan(rel)
}

// ─── 常驻段：小份数语义 + 体积基线（~2.5s） ───

describe('pattern-fuseall（常驻）：真实 063 Pad 小份数语义', () => {
  it('Pad 原件：1 solid，体积基线 2102.0935', async () => {
    const r = await run(`${PAD_HEAD}\nPad.keep();\n`)
    expect(r.failedAt).toBeUndefined()
    const s = statOf(r, 'Pad')
    expect(s).not.toBeNull()
    expect(s!.solids).toBe(1)
    expectClose(s!.volume, 2102.0935208827145)
  })

  it('circularPattern count=8：1 solid，体积基线 9621.2015（远小于 8×原件：根部大幅重叠）', async () => {
    const r = await run(patternScript(8))
    expect(r.failedAt).toBeUndefined()
    const s = statOf(r, 'pat')
    expect(s).not.toBeNull()
    expect(s!.solids).toBe(1)
    expectClose(s!.volume, 9621.201522719852)
  })

  it('circularPattern count=16：1 solid，体积随份数单调增且基线 18214.4678', async () => {
    const r = await run(patternScript(16))
    expect(r.failedAt).toBeUndefined()
    const s = statOf(r, 'pat')
    expect(s).not.toBeNull()
    expect(s!.solids).toBe(1)
    expectClose(s!.volume, 18214.46781053348)
    expect(s!.volume).toBeGreaterThan(9621.201522719852)
  })
})

// ─── 复现段：count=76 全量（默认不跑，避免 CI 每次 ~200s + wasm 内存压力） ───

const RUN_OOM_REPRO = process.env.FAIJS_RUN_PATTERN_OOM_REPRO === '1'

describe.skipIf(!RUN_OOM_REPRO)(
  'pattern-fuseall（复现）：count=76 不应因 wasm 内存耗尽而失败',
  () => {
    it(
      'circularPattern count=76 成功且为 1 solid（修复前：OUT_OF_MEMORY: fuseAll）',
      async () => {
        const r = await run(patternScript(76))
        // 今天（未修复）失败在此：message 即缺陷原文，便于比对报告。
        expect(r.failedAt?.message ?? '').not.toMatch(/out of memory|OUT_OF_MEMORY|unreachable/i)
        expect(r.failedAt).toBeUndefined()

        const s = statOf(r, 'pat')
        expect(s).not.toBeNull()
        expect(s!.solids).toBe(1)
        // 体积夹在「count=16 基线」与「76 份互不相交的上界」之间（重叠根部使其远小于后者）。
        expect(s!.volume).toBeGreaterThan(18214.46781053348)
        expect(s!.volume).toBeLessThan(76 * 2102.0935208827145)
      },
      900000,
    )
  },
)
