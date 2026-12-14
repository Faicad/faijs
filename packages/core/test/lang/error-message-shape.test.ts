/**
 * 错误文案三段式门禁（方案 2026-12-14-common-sense-gaps §5.6）。
 *
 * ## 规则
 *
 * 面向 `.fai.js` 作者的错误文案必须三段齐全：
 *
 * 1. `E_*` 码（宿主据此分支、AI 据此修正）；
 * 2. 一句"发生了什么"（在哪个参数/哪一步、看到的值是什么）；
 * 3. 一句"怎么改"（可直接抄的写法、或合法取值集合）。
 *
 * 反例就是本轮被测出来的那些：
 * - `unknown pattern mode "undefined"`（没有 ③，也没说该写哪个）；
 * - `sketch produced no closed loop`（没有 ③）；
 * - `edge has 1 adjacent face(s); an EdgeTopoRef needs a two-face pair`（把内部
 *   数据模型当成用户能理解的理由）。
 *
 * ## 门禁范围（为什么不是全仓）
 *
 * 只强制**作者可行动**的码族（见 {@link AUTHOR_FACING}）：参数/选择器/草图/阵列/
 * pocket/boss/needs-solid。内核失败（`*_FAILED`、`E_OP_FAILED`、OCCT 报错透传）不在
 * 范围内——那些文案的"怎么改"取决于内核，硬塞一句"请重试"只会变成噪声。
 *
 * 因此这里**没有白名单**：范围内的每一条都必须合规。新增一条不写明怎么改的
 * 作者面向错误 → 本测试立刻红。
 *
 * 机械判据在 `error-message-scan.ts`（源码 AST 抽字面量 + 修法关键词），
 * 这里只负责范围、口径和"这条规则真的能抓住坏文案"的自检。
 */
import { describe, expect, it } from 'vitest'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { scanErrorMessages, scanSource } from './error-message-scan'

/** `packages/core/src` 的绝对路径（与 cwd 无关）。 */
const SRC_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src')

/**
 * 作者可行动的码族。
 *
 * 判据不是"哪条看着顺眼"，而是**用户能不能照着文案改代码**：
 * 这些都是"你写错了"（参数形状、选择器、草图轮廓、阵列规则、布尔方向），
 * 而不是"几何/内核没能算出来"。
 */
const AUTHOR_FACING: readonly RegExp[] = [
  /^E_ARGS_/,
  /^E_SELECTOR_/,
  /^E_SKETCH_PATTERN_/,
  /^E_SKETCH_BUILDER_/,
  /^E_SKETCHC_NO_CONTOUR$/,
  /^E_SKETCHC_DISJOINT$/,
  /^E_OP_NEEDS_SOLID$/,
  /^E_POCKET_/,
  /^E_BOSS_/,
]

describe('错误文案三段式（码 + 发生了什么 + 怎么改）', () => {
  it('作者面向的错误码：范围内每一条都带"怎么改"', () => {
    const all = scanErrorMessages(SRC_ROOT)
    const violations = all.filter((v) => AUTHOR_FACING.some((re) => re.test(v.code)))
    const report = violations
      .map((v) => `  ${v.key}\n      ${v.text}`)
      .join('\n')
    expect(
      violations.length,
      `以下作者面向的错误文案缺少"怎么改"（写出可抄的写法或合法取值集合）：\n${report}`,
    ).toBe(0)
  }, 120_000)

  it('扫描器覆盖到了源码树（不是空跑通过）', () => {
    const all = scanErrorMessages(SRC_ROOT)
    // 全仓错误构造点数量是量级事实：低于这个数说明扫描器坏了（路径/过滤写错）。
    expect(all.length).toBeGreaterThan(100)
  }, 120_000)

  it('规则自检：坏文案被判红、好文案放行（判据本身可测）', () => {
    const bad = scanSource(
      "throw new Error('E_ARGS_FORM: unexpected parameter')\n",
      'inline-bad.ts',
    )
    expect(bad).toHaveLength(1)
    expect(bad[0].code).toBe('E_ARGS_FORM')
    expect(bad[0].line).toBe(1)

    const good = scanSource(
      "throw new Error('E_ARGS_FORM: unexpected parameter cnt — write count: 6 instead')\n",
      'inline-good.ts',
    )
    expect(good).toEqual([])
  })

  it('规则自检：拼接文案按整条判（前半句没修法、后半句有，就算合规）', () => {
    const multi = scanSource(
      "throw new Error(\n  'E_ARGS_FORM: unexpected parameter cnt. ' +\n  'Use count instead.',\n)\n",
      'inline-multi.ts',
    )
    expect(multi).toEqual([])
  })

  it('规则自检：没有 E_* 码的普通错误不在范围内', () => {
    expect(scanSource("throw new Error('something went wrong')\n", 'inline-plain.ts')).toEqual([])
  })
})