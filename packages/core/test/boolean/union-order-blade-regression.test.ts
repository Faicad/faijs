/**
 * boolean/union-order-blade-regression —— 「多叶片盘逐叶融合」静默出错的最小回归。
 *
 * ## 现象（真实件，非合成）
 *
 * 夹具 `fixtures/discs_union_order_blade.faijs` 取自 model3/discs.stl 的参数化重建
 * （10 叶盘：plate/rim/hub + 10 片真曲线 NURBS 截面叶片）。把盘体三段先融成基座
 * `nb = union(union(plate,rim),hubSolid)`（体积 194.7097），再**逐叶裸 fuse**：
 *
 * - 案例 A：`union(nb, blade6)` 在当前 OCCT 上或给出 `isValid=false` 的
 *   非正/异常实体，或在内核中直接抛错。两种结果都必须显式拒绝
 *   （`E_BOOLEAN_INVALID_SHAPE` / `E_BOOLEAN_FAILED`；旧内核曾在恢复重算后
 *   落到 `E_BOOLEAN_SUSPECT`），不得把坏形状交给后续步骤。
 * - 案例 D：`union(nb, blade9)` 同上，必须显式拒绝，不得产出可被继续
 *   `cad.volume` 消费的结果。
 * - 案例 C：`boolean([nb],[b6],'fuse',{glue:2})` 在 OCCT 5.33 上首片就因
 *   近切触交集抛 `E_BOOLEAN_FAILED`；旧内核则是首片通过、第二片被吞（零
 *   增长）后抛 `E_BOOLEAN_SUSPECT`。两种路径都属显式失败；测试同时断言
 *   绝不静默产出被吞后的结果。
 * - 案例 B（对照）：同一叶 blade6 在 `hub∪rim`（不含 plate）基座上 fuse 完全正常。
 *
 * ## 为什么拆多个变体执行
 *
 * A 与 D、C 现在都**按设计抛错**，而脚本语言没有 try/catch——一个变体里两处抛错只能
 * 观测到第一处。所以：变体①跑 B 对照组 + A（A 的抛错是预期终点），变体②跑 C，
 * 变体③跑 D（D 的抛错是预期终点）。（夹具前段三片 loft 叶片各建一次，这是主要成本。）
 *
 * ## 运行代价
 *
 * 单次变体执行在本机约数秒级（真实 OCCT 布尔 + 恢复重算）；用大超时保护。
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { executeScript } from '../../src/node-host/execute-script'

const here = dirname(fileURLToPath(import.meta.url))
const FIXTURE = readFileSync(join(here, 'fixtures/discs_union_order_blade.faijs'), 'utf8')
/** 夹具前段：三段基座 + 三片叶片的构建（不含「回归场景」段的案例代码）。 */
const PREAMBLE = FIXTURE.slice(0, FIXTURE.indexOf('// ---------------- 回归场景'))

interface FailedAt {
  index?: number
  code?: string
  expr?: string
  lineNo?: number
  message?: string
}
interface VariantResult {
  vols: Map<string, number>
  failedAt: FailedAt | undefined
}

async function runVariant(body: string): Promise<VariantResult> {
  const res = await executeScript(PREAMBLE + body, { includeOutputs: true })
  const vols = new Map<string, number>()
  for (const [k, v] of res.activeValues ?? []) {
    if (typeof v === 'number') vols.set(k, v)
  }
  const f = res.failedAt
  return {
    vols,
    failedAt: f
      ? { index: f.index, code: f.code, expr: f.expr, lineNo: f.lineNo, message: f.message }
      : undefined,
  }
}

const V1 = `
const nb = cad.union(cad.union(plate, rim), hubSolid);
const v_nb = cad.volume(nb);
const v_b6 = cad.volume(blade6);
const v_b7 = cad.volume(blade7);
const v_b9 = cad.volume(blade9);
const hr = cad.union(hubSolid, rim);
const v_hr = cad.volume(hr);
const o2 = cad.union(hr, blade6);
const v_o2 = cad.volume(o2);
const bad = cad.union(nb, blade6);
const v_bad = cad.volume(bad);
`

const V2 = `
const nb = cad.union(cad.union(plate, rim), hubSolid);
const v_nb = cad.volume(nb);
const g2_a = cad.boolean([nb], [blade6], 'fuse', { glue: 2 });
const v_g2_a = cad.volume(g2_a);
const g2_b = cad.boolean([g2_a], [blade7], 'fuse', { glue: 2 });
const v_g2_b = cad.volume(g2_b);
`

const V3 = `
const nb = cad.union(cad.union(plate, rim), hubSolid);
const bad9 = cad.union(nb, blade9);
const v_bad9 = cad.volume(bad9);
`

let r1: VariantResult
let r2: VariantResult
let r3: VariantResult

beforeAll(async () => {
  r1 = await runVariant(V1)
  r2 = await runVariant(V2)
  r3 = await runVariant(V3)
}, 3_000_000)

function vol(r: VariantResult, name: string): number {
  const v = r.vols.get(name)
  if (v === undefined) throw new Error(`变体未产出数值变量 ${name}`)
  return v
}

/** 当前 OCCT 5.33 可能把同一退化接触报成内核失败，或整理成 invalid shape/残量疑点。 */
const EXPLICIT_BOOLEAN_FAILURE_CODES = ['E_BOOLEAN_SUSPECT', 'E_BOOLEAN_INVALID_SHAPE', 'E_BOOLEAN_FAILED'] as const

function expectExplicitBooleanFailure(f: FailedAt | undefined, name: string): FailedAt {
  expect(f, `变体应显式失败而不是成功产出 ${name}`).toBeDefined()
  expect(EXPLICIT_BOOLEAN_FAILURE_CODES).toContain(f?.code)
  expect(String(f?.expr ?? '')).toContain(name)
  expect(String(f?.message ?? '')).toMatch(/非正|空壳|反转壳|isValid=false|almost touch|布尔运算失败|kernel/i)
  return f!
}

/** 相对误差护栏（比 toBeCloseTo 更适合跨 OCCT 版本的量级稳定量）。 */
function nearRel(actual: number, expected: number, rel: number): void {
  expect(actual).toBeGreaterThan(expected * (1 - rel))
  expect(actual).toBeLessThan(expected * (1 + rel))
}

describe('叶片逐叶融合顺序回归（discs.stl 逆向件）', () => {
  it('夹具可执行且基座/叶片自身体积稳定', () => {
    // nb = plate(189.5504) ∪ rim(4.8661) ∪ hub(0.5453) ≈ 194.7097
    nearRel(vol(r1, 'v_nb'), 194.7097, 0.01)
    // hub∪rim ≈ 5.4113
    nearRel(vol(r1, 'v_hr'), 5.41134, 0.01)
    // 三叶自身体积
    nearRel(vol(r1, 'v_b6'), 0.519156, 0.01)
    nearRel(vol(r1, 'v_b7'), 0.575214, 0.01)
    nearRel(vol(r1, 'v_b9'), 0.550071, 0.01)
  })

  it('案例 A：union(nb, blade6) 返回坏壳或内核抛错 ⇒ 显式失败，不静默返回坏形状', () => {
    expect(r1.vols.has('v_bad')).toBe(false)
    const f = expectExplicitBooleanFailure(r1.failedAt, 'bad')
    expect(String(f.expr ?? '')).toContain('bad')
    expect(String(f.message ?? '')).not.toContain('E_OP_FAILED')
  })

  it('案例 B（对照）：hub∪rim 打底后 fuse blade6 正常——同一叶、换基座顺序即通过', () => {
    const vHr = vol(r1, 'v_hr')
    const vB6 = vol(r1, 'v_b6')
    const vO2 = vol(r1, 'v_o2')
    expect(vO2).toBeGreaterThan(vHr - 1e-6)
    expect(vO2).toBeLessThan(vHr + vB6 + 1e-6)
  })

  it('案例 D：union(nb, blade9) 恢复无效或内核抛错 ⇒ 显式失败，不静默产出', () => {
    const f = expectExplicitBooleanFailure(r3.failedAt, 'bad9')
    expect(String(f.expr ?? '')).toContain('bad9')
    // 失败前 bad9 没有数值产出（语句未走完）
    expect(r3.vols.has('v_bad9')).toBe(false)
  })

  it('案例 C：glue:2 链式逐叶近切触失败或被吞 ⇒ 显式失败，不静默接受零增长', () => {
    const f = r2.failedAt
    expect(f, '变体应显式失败').toBeDefined()
    expect(EXPLICIT_BOOLEAN_FAILURE_CODES).toContain(f?.code)
    expect(r2.vols.has('v_g2_b')).toBe(false)
    const expr = String(f?.expr ?? '')
    if (r2.vols.has('v_g2_a')) {
      // 旧内核：第一叶已并入，第二叶零增长被吞 ⇒ 体检/顶点见证拦截。
      expect(vol(r2, 'v_g2_a')).toBeGreaterThan(vol(r2, 'v_nb'))
      expect(expr).toContain('g2_b')
      expect(String(f?.message ?? '')).toMatch(/输入\[1\]未被结果包含|顶点见证|E_BOOLEAN_SUSPECT/)
    } else {
      // OCCT 5.33：第一叶在 glue:2 近切触交集上直接显式报错。
      expect(expr).toContain('g2_a')
      expect(String(f?.message ?? '')).toMatch(/almost touch|布尔运算失败|kernel/i)
    }
  })
})
