/**
 * api pattern-object — `cad.pattern(solid, rule)`：实体级阵列的**统一规则入口**。
 *
 * 为什么需要它：实体级现在有四套签名——`linearPattern(solid, dir, count, spacing)`、
 * `circularPattern(solid, axis, count, step?)`、`gridPattern(solid, dx, dy, countX,
 * countY, spacingX, spacingY)`（七个位置参数）、`rectangularPattern(solid, {xDir, …})`
 * （键名又不同）。同一件事四种写法，学一种不够、错一个槽还不报错。
 *
 * 本入口接受与草图 `pattern` / `fai.repeated` **同一套规则对象**（键名契约在
 * `sketch/pattern-spec.ts`），向量升三维，内部只做参数翻译后交给既有 op：
 *
 * ```js
 * cad.pattern(blade, { mode: 'polar', axis: [0, 0, 1], count: 10 })
 * cad.pattern(disc,  { mode: 'grid', x: { dir: [1, 0, 0], count: 2, spacing: 14.298 * MM },
 *                                 y: { dir: [0, 1, 0], count: 2, spacing: 14.298 * MM } })
 * ```
 *
 * **为什么是普通函数而不是新 op**：它没有自己的几何语义——每一份副本的融合、`keep`
 * 语义、`replica[k]` 角色表都由被委托的 op 负责（那些 op 已经过验收）。再定义一遍
 * 等于把角色表逻辑复制第三份。代价是规则对象不走 arg-schema 校验，因此这里自己做
 * 形态校验并抛出带码的错误。
 *
 * `sites`（点表驱动实体阵列，对齐 SolidWorks Sketch Driven Pattern）暂不支持：它需要
 * 逐点平移 + fuse 的新 BREP 路径，与"只翻译参数"的定位不同，留作独立功能点
 * （方案 2026-12-15-script-facility-extension §4.6 / §9）。给显式错误码而不是静默降级。
 *
 * @module
 */

import { linearPattern } from './pattern'
import { circularPattern, gridPattern } from './replicate'
import type { Shape, Vec3 } from '../shape/types'
import { FaiProfileError } from '../geometry2d/profile-construct'
import { defineOp } from '../sdk'

/** 三维规则里的 x/y 子规则（grid / rectangular）。 */
interface AxisRule {
  dir?: unknown
  count?: unknown
  spacing?: unknown
}

/**
 * 模式归一：`mode` / `kind` / `type` 三个别名都接受，但**同时出现且不一致**时报错
 * （与草图侧 `alias-conflict` 同一口径，宁可报错也不猜哪个是真意图）。
 */
function ruleMode(obj: Record<string, unknown>): string {
  const seen: string[] = []
  for (const key of ['mode', 'kind', 'type'] as const) {
    const v = obj[key]
    if (v === undefined) continue
    if (typeof v !== 'string') {
      throw new FaiProfileError('E_PATTERN_MODE', `pattern.${key} must be a string, got ${JSON.stringify(v)}`)
    }
    seen.push(v.toLowerCase())
  }
  if (seen.length === 0) {
    throw new FaiProfileError('E_PATTERN_MODE', 'pattern rule needs { mode: "linear" | "polar" | "grid", … }')
  }
  if (new Set(seen).size > 1) {
    throw new FaiProfileError(
      'E_PATTERN_MODE',
      `pattern mode alias conflict: ${seen.join(' vs ')} — use one of mode/kind/type only`,
    )
  }
  return seen[0] as string
}

/** 取三维方向向量（缺省给主轴），长度归一由被委托的 op 负责。 */
function dirOf(value: unknown, fallback: Vec3, what = 'dir'): Vec3 {
  if (value === undefined) return fallback
  const ok =
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((v) => typeof v === 'number' && Number.isFinite(v))
  if (!ok) {
    throw new FaiProfileError(
      'E_PATTERN_INVALID_STEP',
      `pattern.${what} must be [x, y, z], got ${JSON.stringify(value)}`,
    )
  }
  return value as Vec3
}

/** op 的返回类型是 `Shape | Record<string, Shape>`（多输出 op 才用后者），pattern op 恒单输出。 */
async function asShape(p: Promise<Shape | Record<string, Shape>>): Promise<Shape> {
  return (await p) as Shape
}

/** 规则翻译 + 分派（`pattern` op 的实现体；拆出来便于单测直接调用）。 */
async function planSolidPattern(input: Shape, rule: unknown): Promise<Shape> {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
    throw new FaiProfileError('E_PATTERN_MODE', 'pattern rule must be an object, e.g. { mode: "polar", axis: [0,0,1], count: 10 }')
  }
  const obj = rule as Record<string, unknown>
  // `sites`（点表驱动）先判：它可能没写 mode，若先走模式归一会报"缺 mode"，把"不支持"
  // 这一真实原因藏起来。
  if (obj.sites !== undefined) {
    throw new FaiProfileError(
      'E_PATTERN_UNSUPPORTED',
      'cad.pattern does not support sites yet — use fai.repeated for 2D contours, ' +
        'or linearPattern/circularPattern for solids',
    )
  }
  // 只做**模式归一与分派**：份数/间距/轴的合法性由被委托的 op 自己断言（`assertLinearArgs` /
  // `circularStep` / grid 内部），错误码与文案因此与直接调用 op 完全一致——这是"不复制语义"
  // 的一半；另一半是不复制 fusion 与 roleTable。
  const mode = ruleMode(obj)

  if (mode === 'linear') {
    return asShape(linearPattern(input, dirOf(obj.dir, [1, 0, 0]), Number(obj.count), Number(obj.spacing)))
  }
  if (mode === 'polar') {
    // `circularPattern` 的夹角单位是**度**（脚本面惯例），规则里的 `step` 同口径。
    return asShape(
      circularPattern(
        input,
        dirOf(obj.axis, [0, 0, 1], 'axis'),
        Number(obj.count),
        obj.step === undefined ? undefined : Number(obj.step),
        dirOf(obj.center, [0, 0, 0], 'center'),
      ),
    )
  }
  if (mode === 'grid' || mode === 'rectangular') {
    const x = (obj.x ?? {}) as AxisRule
    const y = (obj.y ?? {}) as AxisRule
    const xCount = Number(x.count)
    const yCount = Number(y.count)
    const xSpacing = Number(x.spacing)
    const ySpacing = Number(y.spacing)
    // 单轴 → 退化成 linear（`gridPattern` 的单向副本与 linear 同一几何，但角色表标签
    // 会变成 replica[ix_iy]，与 linear 的 replica[k] 不同；退让给 linear 保持标签稳定）。
    if (yCount === 1) return asShape(linearPattern(input, dirOf(x.dir, [1, 0, 0], 'x.dir'), xCount, xSpacing))
    if (xCount === 1) return asShape(linearPattern(input, dirOf(y.dir, [0, 1, 0], 'y.dir'), yCount, ySpacing))
    return asShape(
      gridPattern(
        input,
        dirOf(x.dir, [1, 0, 0], 'x.dir'),
        dirOf(y.dir, [0, 1, 0], 'y.dir'),
        xCount,
        yCount,
        xSpacing,
        ySpacing,
      ),
    )
  }
  if (mode === 'sites') {
    throw new FaiProfileError(
      'E_PATTERN_UNSUPPORTED',
      'cad.pattern does not support sites yet — use fai.repeated for 2D contours, ' +
        'or linearPattern/circularPattern for solids',
    )
  }
  throw new FaiProfileError('E_PATTERN_MODE', `unsupported pattern mode ${JSON.stringify(mode)} for solids`)
}

/**
 * 实体级阵列（统一规则入口）。
 *
 * 与草图 `cad.pattern` / `fai.repeated` **同一套规则对象**，向量升到三维；实现上只做
 * 参数翻译后交给既有 pattern op，因此融合、`keep`、`replica[k]` 角色表都不复制。
 *
 * 支持的规则（其余模式显式报错，不猜）：
 * - `{ mode: 'linear', dir?: [x,y,z], count, spacing }`
 * - `{ mode: 'polar', axis?: [x,y,z], count, step?, center? }`（`step` 缺省 360/count，单位度）
 * - `{ mode: 'grid', x: { dir?, count, spacing }, y: { dir?, count, spacing } }`
 *
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name pattern
 * @note BREP-only。keep 语义与角色表由被委托的 op 负责（`replica[k]` 命名照旧）。
 * @note `sites`（点表驱动实体阵列）**尚未支持**，显式抛 `E_PATTERN_UNSUPPORTED`；2D 轮廓的点表驱动请用 `fai.repeated`。
 * @returns Shape 全部副本融合（grid 为 compound）后的几何。
 * @param input - 目标几何。type:Shape required:true
 * @param rule - 阵列规则对象（与草图 pattern 同名同义）。type:object required:true
 * @example
 * const ring = cad.pattern(blade, { mode: 'polar', axis: [0, 0, 1], count: 10 })
 * const mat = cad.pattern(cell, { mode: 'grid', x: { count: 3, spacing: 20 }, y: { count: 2, spacing: 20 } })
 */
export const pattern = defineOp({
  name: 'pattern',
  paramDims: { input: 'plain', rule: 'plain' },
  brep: (input: Shape, rule: unknown) => planSolidPattern(input, rule),
  // 与被委托的 pattern op 同一来源类型：副本语义、命名族都归 replicate。
  naming: { kind: 'replicate', k: 0 } as Parameters<typeof defineOp>[0]['naming'],
})