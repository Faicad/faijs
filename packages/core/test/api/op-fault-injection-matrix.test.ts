/**
 * P1-2 全 op 参数故障注入矩阵（批次 A3）。
 *
 * 清单单一事实源：`lang/symbol-table.generated.ts`（cad 脚本面全集）。
 * 每 op 注入 3 类非法实参（null / 错类型 / 越界负值），另在 L1 直连层对
 * 代表性几何 op 注入「无 BREP 柄」的 mesh-only 形状（第 4 类）。
 *
 * 契约：
 * - 几何/构造/变换/布尔/查询 op 必须以带 `E_` 码的结构化失败拒绝，不得
 *   静默产垃圾、不得抛未捕获 TypeError、不得挂死内核；
 * - 少数结构/元数据/历史查询 op 的语义本就接受任意值或空值（宽容语义），
 *   在 TOLERANT_OPS 中显式列出并断言其不含几何 op；
 * - 任意失败都必须有 `E_` 业务码（P1-2：内核原生码统一 E_ 前缀）与非空 `failedAt.hint`（hint 全覆盖兜底）。
 *
 * GOTCHA: torus(-1, -999, 0) 曾因 primitiveFns.ts 缺参数守卫直接进 OCCT
 * 造成病态几何挂死；本矩阵是防回归门禁。
 */
import { describe, expect, it } from 'vitest'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { createRuntime } from '../../src/cad-runtime/runtime'
import { createNodePorts } from '../../src/node-host'
import { withCliLibLoader } from '../../src/node-host/cli'
import { solid } from '../../src/shape'
import SYMBOL_TABLE from '../../src/lang/symbol-table.generated'
import {
  fillet, chamfer, extrude, revolve, union, cut, intersect,
  translate, rotate, scale, scale3d, shell, split, sweep, loft,
  circleArc, ellipseArc, curveDegreeElevate,
} from '../../src/api'

const ALL_OPS = Object.keys(SYMBOL_TABLE)
const INJECTIONS: readonly [string, string][] = [
  ['null', 'null'],
  ['wrongType', '"__BAD_TYPE__"'],
  ['outOfRange', '-1, -999, 0'],
]

/** 语义上接受任意/空输入的结构、元数据与历史查询 op（非几何构造）。 */
const TOLERANT_OPS = new Set([
  'evolution', 'history', 'lineage', 'beginSketch', 'segLine',
  'group', 'assembly', 'compound', 'setBooleanOperandValidation',
  'pmiItems', 'pmiOn', 'pmiDatums', 'pmiThreads',
  'pmiGeneralNotes', 'pmiGeneralSurfaceTextures', 'pmiLocalSurfaceTextures',
  'stepPlacements', 'planeFrame',
])

/** 顶层配置 op：语言层要求独立语句，非法实参由 parser 抛带码 ParseError。 */
const TOP_LEVEL_CONFIG_OPS = new Set(['setUnits'])

/** 几何 op 的符号特征（白名单不得包含这些）。 */
const GEOMETRY_MARKERS = /^(box|sphere|cylinder|cone|torus|ellipsoid|wedge|screw|extrude|revolve|sweep|loft|fillet|chamfer|union|cut|intersect|boolean|translate|rotate|scale|mirror|place|offset|shell|split|slice|hex|draft|thick|text|helix|pipe|tube|surface|wire|face|edge|line|arc|circle|profile|sketch|punch|drill|pattern|copy|transform)(\b|$)/

describe('P1-2 全 op 参数故障注入矩阵', () => {
  it('白名单仅含宽容语义 op，不含几何构造/变换/布尔 op', () => {
    for (const op of TOLERANT_OPS) {
      expect(ALL_OPS, `tolerant op ${op} must exist in symbol table`).toContain(op)
      expect(GEOMETRY_MARKERS.test(op), `tolerant op ${op} must not be a geometry op`).toBe(false)
    }
  })

  it(`${ALL_OPS.length} op × ${INJECTIONS.length} 类非法实参：带码失败或宽容语义`, async () => {
    await registerOcctBrepEngine()
    const runtime = createRuntime(withCliLibLoader(createNodePorts()))
    let idx = 0
    const violations: string[] = []
    const summary: { failures: number; coded: number; tolerant: number } = { failures: 0, coded: 0, tolerant: 0 }
    for (const op of ALL_OPS) {
      for (const [kind, arg] of INJECTIONS) {
        const code = `let _fi${idx++} = cad.${op}(${arg})`
        let thrown: unknown
        let failed: { code?: string; message?: string; hint?: string } | undefined
        try {
          const r = await runtime.execute(code)
          failed = r.failedAt
        } catch (e) {
          thrown = e
        }
        if (TOP_LEVEL_CONFIG_OPS.has(op)) {
          const parseErr = thrown as { code?: unknown } | undefined
          if (!parseErr || !/^E_[A-Z0-9_]+$/.test(String(parseErr.code))) {
            violations.push(`${op}(${kind}) must reject with a coded ParseError`)
          }
          summary.failures++
          summary.coded++
          continue
        }
        if (thrown !== undefined) {
          violations.push(`${op}(${kind}) threw uncaught exception: ${String(thrown).slice(0, 120)}`)
          continue
        }
        if (failed === undefined) {
          if (!TOLERANT_OPS.has(op)) violations.push(`${op}(${kind}) silently succeeded`)
          summary.tolerant++
          continue
        }
        summary.failures++
        // P1-2 终态：一律 E_ 业务码（内核原生码在语句边界已归一加 E_ 前缀）。
        if (!/^E_[A-Z0-9_]+$/.test(failed.code ?? '')) {
          violations.push(`${op}(${kind}) code=${failed.code ?? 'NONE'} message=${failed.message?.slice(0, 110)}`)
        }
        // P1-2 hint 全覆盖：每条失败都必须带非空可执行提示。
        if (typeof failed.hint !== 'string' || failed.hint.trim().length === 0) {
          violations.push(`${op}(${kind}) missing hint (code=${failed.code ?? 'NONE'})`)
        }
        // E_TYPE_MISMATCH is the script runtime's own type-error contract; its
        // message explains the JS method that was unavailable. Any other code
        // leaking a raw TypeError means a missing parameter guard.
        if (failed.code !== 'E_TYPE_MISMATCH' &&
            /Cannot read properties|is not a function|is not iterable|Cannot destructure|\.map is not a function/.test(failed.message ?? '')) {
          violations.push(`${op}(${kind}) leaked raw TypeError: ${failed.message?.slice(0, 110)}`)
        }
        summary.coded++
      }
    }
    expect(violations, `${violations.length} violation(s) in ${ALL_OPS.length * INJECTIONS.length} injections`).toEqual([])
    expect(summary.coded).toBe(summary.failures)
    expect(summary.failures + summary.tolerant).toBe(ALL_OPS.length * INJECTIONS.length)
  }, 120_000)

  it('L1 直连无 BREP 柄注入：几何 op 必须带码拒绝', async () => {
    await registerOcctBrepEngine()
    const meshOnly = solid({ positions: new Float32Array([]), indices: new Uint32Array([]) })
    /** Deliberately pass ill-typed arguments to exercise runtime parameter guards. */
    const callWithBadArgs = (fn: unknown, ...args: unknown[]): unknown =>
      (fn as (...a: unknown[]) => unknown)(...args)
    const cases: readonly [string, () => unknown][] = [
      ['fillet', () => callWithBadArgs(fillet, meshOnly, 0.1)],
      ['chamfer', () => callWithBadArgs(chamfer, meshOnly, 0.1)],
      ['extrude', () => callWithBadArgs(extrude, meshOnly, 1)],
      ['revolve', () => callWithBadArgs(revolve, meshOnly, 1)],
      ['union', () => callWithBadArgs(union, meshOnly, meshOnly)],
      ['cut', () => callWithBadArgs(cut, meshOnly, meshOnly)],
      ['intersect', () => callWithBadArgs(intersect, meshOnly, meshOnly)],
      ['translate', () => callWithBadArgs(translate, meshOnly, [1, 0, 0])],
      ['rotate', () => callWithBadArgs(rotate, meshOnly, [0, 0, 1], 90)],
      ['scale', () => callWithBadArgs(scale, meshOnly, 2)],
      ['scale3d', () => callWithBadArgs(scale3d, meshOnly, 1, 1, 1)],
      ['shell', () => callWithBadArgs(shell, meshOnly, 1)],
      ['split', () => callWithBadArgs(split, meshOnly, [0, 0, 1])],
      ['sweep', () => callWithBadArgs(sweep, meshOnly, meshOnly)],
      ['loft', () => callWithBadArgs(loft, [meshOnly, meshOnly])],
      ['circleArc', () => callWithBadArgs(circleArc, meshOnly, 1, 0, 90)],
      ['ellipseArc', () => callWithBadArgs(ellipseArc, meshOnly, 2, 1, 0, 90)],
      ['curveDegreeElevate', () => callWithBadArgs(curveDegreeElevate, meshOnly, 1)],
    ]
    for (const [name, run] of cases) {
      let caught: unknown
      try {
        await run()
      } catch (e) {
        caught = e
      }
      expect(caught, `${name}(meshOnly) must reject`).toBeDefined()
      const err = caught as { code?: unknown; message?: unknown }
      const code = typeof err.code === 'string'
        ? err.code
        : String(err.message ?? '').match(/\b(E_[A-Z0-9_]{2,})\b/)?.[1]
      expect(code, `${name}(meshOnly) must expose a stable E_ code`).toMatch(/^E_[A-Z0-9_]+$/)
    }
  }, 120_000)
})
