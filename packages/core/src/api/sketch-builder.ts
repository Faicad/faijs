/**
 * sketch-builder — 脚本面 `cad.beginSketch()`（P2）。
 *
 * 只做两件事：把 builder 的选项原样带过去，把 `build()` 绑到 **`cad.sketch` 同一条
 * op 路径**（`sketch(...)` 是 `defineOp` 包装后的函数，内部走引擎分派、参数归一化、
 * 量纲换算与命名）。因此链式与对象式产物逐字同源，不会出现第二套几何语义。
 */

import { sketch } from '../sketch/op'
import { createSketchBuilder, type SketchBuilder, type SketchBuilderOptions } from '../sketch/builder'

/**
 * 开一个链式草图（`let sk = cad.beginSketch({ plane: 'XY' })`）。
 *
 * 用法：
 * ```js
 * let sk = cad.beginSketch({ plane: 'XY' })
 * sk.rect({ w: 60, d: 40 }).circle({ r: 3, cx: 10, cy: 0 }).build()
 * ```
 *
 * @param options - 平面 / 产物形态（与 `cad.sketch` 同义，可省）。
 * @returns 链式 builder（图元 → 约束 → `.build()`）。
 */
export function beginSketch(options?: SketchBuilderOptions): SketchBuilder {
  return createSketchBuilder(
    (input) =>
      sketch({
        shapes: input.shapes,
        constraints: input.constraints,
        ...(input.plane !== undefined ? { plane: input.plane } : {}),
        ...(input.as !== undefined ? { as: input.as } : {}),
      } as Record<string, unknown>),
    options,
  )
}
