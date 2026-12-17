/**
 * boolean/union-order-blade-regression —— 「多叶片盘逐叶融合」静默出错的最小回归。
 *
 * ## 现象（真实件，非合成）
 *
 * 夹具 `fixtures/discs_union_order_blade.fai.js` 取自 model3/discs.stl 的参数化重建
 * （10 叶盘：plate/rim/hub + 10 片真曲线 NURBS 截面叶片）。把盘体三段先融成基座
 * `nb = union(union(plate,rim),hubSolid)`（体积 194.7097），再**逐叶裸 fuse**：
 *
 * - 案例 A：`union(nb, blade6)` 内核给出 **−208.35**（反转壳）⇒ P0-2 体检命中，
 *   拆 compound 成员重算后得到正体积 **195.1762**，但内核 `isValid` 仍为 false；
 *   新契约下「恢复后仍非法」必须显式拒绝，抛 `E_BOOLEAN_INVALID_SHAPE`
 *   （不再把 isValid=false 的坏形状交给后续步骤）。
 * - 案例 D：`union(nb, blade9)` 内核给出 **0**（空壳，顶层 compound isValid=true 但
 *   无 solid 成员）⇒ 拆成员重算仍体积非正 ⇒ 抛 `E_BOOLEAN_SUSPECT`（显式失败）。
 * - 案例 C：`boolean([nb],[b6],'fuse',{glue:2})` 得 195.2289；再接
 *   `boolean([g2_a],[b7],'fuse',{glue:2})` 第二叶被吞（零增长）⇒ 抛 `E_BOOLEAN_SUSPECT`
 *   （残量疑点 + 顶点见证裁决）。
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
const FIXTURE = readFileSync(join(here, 'fixtures/discs_union_order_blade.fai.js'), 'utf8')
/** 夹具前段：三段基座 + 三片叶片的构建（不含「回归场景」段的案例代码）。 */
const PREAMBLE = FIXTURE.slice(0, FIXTURE.indexOf('// ---------------- 回归场景'))

interface FailedAt {
  index?: number
  code?: string
  callee?: string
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
      ? { index: f.index, code: f.code, callee: f.callee, lineNo: f.lineNo, message: f.message }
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

  it('案例 A：union(nb, blade6) 原始结果反转壳，恢复重算仍 isValid=false ⇒ 显式 E_BOOLEAN_INVALID_SHAPE', () => {
    // 原始内核结果 −208.35 被体检拦截；拆 compound 重算可得正体积 195.1762，
    // 但内核 isValid 仍为 false ⇒ P0-2 按契约拒绝交付坏形状。
    expect(r1.vols.has('v_bad')).toBe(false)
    const f = r1.failedAt
    expect(f).toBeDefined()
    expect(f?.code).toBe('E_BOOLEAN_INVALID_SHAPE')
    expect(String(f?.callee ?? '')).toContain('bad')
    expect(String(f?.message ?? '')).toContain('isValid=false')
    expect(String(f?.message ?? '')).toMatch(/195\.176/)
  })

  it('案例 B（对照）：hub∪rim 打底后 fuse blade6 正常——同一叶、换基座顺序即通过', () => {
    const vHr = vol(r1, 'v_hr')
    const vB6 = vol(r1, 'v_b6')
    const vO2 = vol(r1, 'v_o2')
    expect(vO2).toBeGreaterThan(vHr - 1e-6)
    expect(vO2).toBeLessThan(vHr + vB6 + 1e-6)
  })

  it('案例 D：union(nb, blade9) 恢复无效（体积 0 空壳）⇒ 显式 E_BOOLEAN_SUSPECT', () => {
    const f = r3.failedAt
    expect(f).toBeDefined()
    expect(f?.code).toBe('E_BOOLEAN_SUSPECT')
    expect(String(f?.callee ?? '')).toContain('bad9')
    expect(String(f?.message ?? '')).toMatch(/非正|空壳|反转壳/)
    // 失败前 bad9 没有数值产出（语句未走完）
    expect(r3.vols.has('v_bad9')).toBe(false)
  })

  it('案例 C：glue:2 链式逐叶第二叶被吞 ⇒ 显式 E_BOOLEAN_SUSPECT（顶点见证裁决）', () => {
    // 第一叶本身应已并入（glue:2 语义：不裁重叠，故至少是 nb + 部分 b6）
    expect(vol(r2, 'v_g2_a')).toBeGreaterThan(vol(r2, 'v_nb'))
    const f = r2.failedAt
    expect(f).toBeDefined()
    expect(f?.code).toBe('E_BOOLEAN_SUSPECT')
    expect(String(f?.callee ?? '')).toContain('g2_b')
    // 报错原因必须来自容纳性复核（顶点见证读数进消息）
    expect(String(f?.message ?? '')).toContain('输入[1]未被结果包含')
    expect(String(f?.message ?? '')).toContain('顶点见证')
    expect(r2.vols.has('v_g2_b')).toBe(false)
  })
})
