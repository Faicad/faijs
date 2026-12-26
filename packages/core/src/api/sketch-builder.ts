/**
 * sketch-builder — 脚本面 `cad.beginSketch()`（P2）。
 *
 * 只做两件事：把 builder 的选项原样带过去，把 `build()` 绑到 **`cad.createSketch` 同一条
 * op 路径**（`sketch(...)` 是 `defineOp` 包装后的函数，内部走引擎分派、参数归一化、
 * 量纲换算与命名）。因此链式与对象式产物逐字同源，不会出现第二套几何语义。
 *
 * ── 入口的位置参数（A1b，2026-12-05）────────────────────────────────────────
 * 入口唯一「可辨」的参数是平面，所以允许与 CadQuery 的 `Workplane('XY')` 同形：
 * `cad.beginSketch('XY')`。判定顺序固定、命中即停（见 {@link resolveBuilderOptions}），
 * 两种形态同时命中（`{ plane, origin }`）显式报错，不静默取一。
 */

import { createSketch } from '../sketch/op'
import { extrude } from './extrude'
import { revolve } from './revolve'
import { sweep } from './sweep'
import { loft } from './loft'
import type { Shape } from '../shape/types'
import { createSketchBuilder, type SketchBuilder, type SketchBuilderOptions } from '../sketch/builder'
import { FaijsError } from './faijs-error'

/** 显式平面框架（与 `SketchBuilderOptions['plane']` 的对象形态同一份声明）。 */
export interface SketchPlaneFrame {
  origin: [number, number, number]
  normal: [number, number, number]
  xAxis?: [number, number, number]
}

/** 入口实参的静态类型（四种可接受形态的并集）。 */
export type SketchBuilderEntryOptions = SketchBuilderOptions | string | SketchPlaneFrame

/** 入口实参不合法：一条错误列全四种形态，别让模型猜。 */
function badArgs(detail: string): never {
  throw new FaijsError("E_SKETCH_BUILDER_BAD_ARGS",
    `E_SKETCH_BUILDER_BAD_ARGS: ${detail} — beginSketch accepts ` +
      '(1) no argument, (2) a plane name: beginSketch("XY"), ' +
      '(3) an options object: beginSketch({ plane: "XY", as: "wire" }), ' +
      '(4) an explicit frame: beginSketch({ origin: [0, 0, 0], normal: [0, 0, 1] })',
  { hint: "beginSketch 参数不合法：支持无参、平面名（如 'XY'/'XZ'/'YZ'）、平面对象或已算出的平面，按报错列出的形式传参。" })
}

/** 普通记录（不是数组、不是 null）。 */
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** 是不是显式平面框架（`origin` 与 `normal` 都是数组）。 */
function isPlaneFrame(v: Record<string, unknown>): v is SketchPlaneFrame & Record<string, unknown> {
  return Array.isArray(v.origin) && Array.isArray(v.normal)
}

/**
 * 把入口实参解释成 builder 选项。
 *
 * 判定顺序（命中即停）：缺省 → 字符串（命名平面）→ 含 `plane`/`as` 的对象（选项）
 * → 含 `origin`+`normal` 的对象（框架）→ 其余报 `E_SKETCH_BUILDER_BAD_ARGS`。
 *
 * @param first - 第一个实参。
 * @param extra - 第二个实参（只接受选项对象；`as` 不走第二个位置参数）。
 * @returns 归一后的 builder 选项。
 */
function resolveBuilderOptions(
  first?: SketchBuilderEntryOptions,
  extra?: SketchBuilderOptions,
): SketchBuilderOptions {
  if (first === undefined) {
    if (extra !== undefined) badArgs('the second argument needs a plane name or options object first')
    return {}
  }
  if (typeof first === 'string') {
    if (extra === undefined) return { plane: first }
    if (!isRecord(extra)) {
      badArgs(
        `beginSketch("${first}", ${JSON.stringify(extra)}) — the second argument must be an options ` +
          'object such as { as: "wire" }; `as` is not a positional argument',
      )
    }
    if (extra.plane !== undefined) {
      badArgs(
        `beginSketch("${first}", { plane: … }) gives the plane twice — ` +
          'pass the plane name positionally or inside the options object, not both',
      )
    }
    return { ...(extra as SketchBuilderOptions), plane: first }
  }
  if (!isRecord(first)) {
    badArgs(`got ${JSON.stringify(first)}`)
  }
  // resolveBuilderOptions now accepts PlaneSpec via SketchBuilderOptions; entry type stays compatible.
  const hasOptionKeys = first.plane !== undefined || first.as !== undefined || first.diagnose !== undefined
  const hasFrame = isPlaneFrame(first)
  if (hasOptionKeys && hasFrame) {
    const keys = [first.plane !== undefined ? 'plane' : null, first.as !== undefined ? 'as' : null, first.diagnose !== undefined ? 'diagnose' : null]
      .filter((k): k is string => k !== null)
    badArgs(
      `{ ${keys.join(', ')} } and { origin, normal } name two different things — ` +
        'an options object and an explicit plane frame cannot be mixed in one literal',
    )
  }
  if (hasOptionKeys) {
    if (extra !== undefined) badArgs('options already given in the first argument — do not pass a second one')
    return first as SketchBuilderOptions
  }
  if (hasFrame) {
    if (extra !== undefined) badArgs('a plane frame already given in the first argument — do not pass a second one')
    return { plane: first }
  }
  badArgs(`got an object without plane/as/origin+normal keys (${Object.keys(first).join(', ') || 'empty'})`)
}

/**
 * 开一个链式草图 builder —— 草图链是默认建模惯用法。
 *
 * 整链一条语句即可执行（`cad.beginSketch('XY').rect(60, 40).extrude(10)`），不发任何警告；
 * 语句位链元数据零登记，需要逐步特征节点的宿主先 `expandChains(code)` 展开。
 * 位置参数、字段别名、
 * 游标画笔、`hole:true`、句柄引用、终端 `.extrude()` 的完整契约见
 * sketch-contract §6。
 *
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name beginSketch
 * @note 草图链入口：返回 builder（非 Shape）；`.build()` 交 `cad.createSketch` 同一条 op 路径，终端 `.extrude()` 走 `cad.extrude` 同一条 op。
 * @param optionsOrPlane - 平面名 / 选项对象 / 显式框架（可省）。type:string|SketchBuilderOptions|PlaneFrame required:false
 * @param extra - 追尾的选项对象（仅当首参是平面名时可用）。type:SketchBuilderOptions required:false
 * @returns SketchBuilder 链式 builder（图元 → 约束 → `.build()` / 终端 `.extrude()`）。
 * @example
 * let f = cad.beginSketch('XY').rect(60, 40).circle(5, { hole: true }).extrude(10)
 */
export function beginSketch(
  optionsOrPlane?: SketchBuilderEntryOptions,
  extra?: SketchBuilderOptions,
): SketchBuilder {
  const opts = resolveBuilderOptions(optionsOrPlane, extra)
  const planeOpt = opts.plane
  const hasPosOrigin = opts.origin !== undefined || opts.offset !== undefined
  let plane: SketchBuilderOptions['plane'] = planeOpt
  if (hasPosOrigin) {
    if (typeof planeOpt === 'string') {
      plane = { plane: planeOpt, ...(opts.origin !== undefined ? { origin: opts.origin } : {}), ...(opts.offset !== undefined ? { offset: opts.offset } : {}) }
    } else if (planeOpt && typeof planeOpt === 'object') {
      plane = {
        ...planeOpt,
        ...(opts.origin !== undefined ? { origin: opts.origin } : {}),
        ...(opts.offset !== undefined ? { offset: opts.offset } : {}),
      }
    } else {
      plane = { plane: 'XY', ...(opts.origin !== undefined ? { origin: opts.origin } : {}), ...(opts.offset !== undefined ? { offset: opts.offset } : {}) }
    }
  }
  return createSketchBuilder(
    (input) =>
      createSketch({
        shapes: input.shapes,
        constraints: input.constraints,
        ...(plane !== undefined ? { plane } : {}),
        ...(opts.as !== undefined ? { as: opts.as } : {}),
        ...(opts.diagnose !== undefined ? { diagnose: opts.diagnose } : {}),
      } as Record<string, unknown>),
    opts,
    // 终端表：四个终端各自走**同名 op 的同一条可调用体**，本文件不做任何几何。
    // 缺省轴（草图局部 X 轴过草图原点）在这里落地；
    // 2026-12-18 起 cad.revolve 与 sk.revolve 统一收弧度，不再做度→弧度换算。
    {
      extrude: (face, params) => extrude(face as never, params as never) as Promise<Shape>,
      revolve: (face, angleRad, frame, axis, axisPoint) =>
        revolve(face as never, {
          angle: angleRad,
          axis: axis ?? frame.xAxis,
          axisPoint: axisPoint ?? frame.origin,
        } as never) as Promise<Shape>,
      sweep: (section, spine, config) => sweep(section as never, spine as never, config as never) as Promise<Shape>,
      loft: (sections, opts) => loft(sections as never, opts as never) as Promise<Shape>,
    },
  )
}
