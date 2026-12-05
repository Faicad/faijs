/**
 * builder — 草图链式 builder（P2，设计文档 `docs/plans/2026-12-05-remaining-improvements-design.md` §P2）。
 *
 * ── 为什么是链式 ────────────────────────────────────────────────────────────
 * 对象式 `cad.sketch({ shapes: [...] })` 对「画→看→关→拉」这条流水线不合适：
 * 图元与约束挤在同一个字面量里，加一个孔要改三处。链式是 CAD 的既有直觉
 * （CadQuery / FreeCAD 草图器），且**顺序即真**：图元顺序就是轮廓顺序。
 *
 * ── 本文件只管「攒图元」，不管几何 ─────────────────────────────────────────
 * 它**不构面、不求解**：`build()` 把攒好的 `{shapes,constraints,plane,as}` 交给
 * 注入的构建函数（`api/sketch-builder.ts` 里绑到 `cad.sketch` 同一条 op 路径），
 * 因此 builder 与 `cad.sketch` 的几何、量纲、命名**逐字同源**，不存在第二套语义。
 *
 * ── 三条「不静默」──────────────────────────────────────────────────────────
 * - 空 builder `.build()` → `E_SKETCH_BUILDER_EMPTY`（而不是求出一个空草图）；
 * - `build()` 之后再添图元 → `E_SKETCH_BUILDER_BUILT`（几何已经产出，再改是自欺）；
 * - 未调 `build()` 就丢掉的 builder → `E_SKETCH_BUILDER_UNBUILT` 警告（引擎收尾报）；
 * - 未知方法名 → `E_SKETCH_BUILDER_UNKNOWN`（动态调用不许落进 `undefined is not a function`）。
 */

import type { Shape } from '../mesh/types'
import type { SketchConstraint } from './canonical.js'
import { shapeFromArgs, type SketchShape } from './shapes.js'

/** builder 可调的图元种类（与 `cad.sketch` 的 `shapes[].kind` 同一张表）。 */
export const SKETCH_BUILDER_KINDS = [
  'rect', 'roundedRect', 'circle', 'ellipse', 'polygon', 'slot', 'trapezoid',
  'line', 'polyline', 'arc', 'bspline', 'point', 'close',
] as const

/** 单个图元种类名。 */
export type SketchBuilderKind = (typeof SKETCH_BUILDER_KINDS)[number]

/** builder 的构造选项（与 `cad.sketch` 的同名字段同义）。 */
export interface SketchBuilderOptions {
  /** 命名平面（默认 'XY'）或显式框架。 */
  plane?: string | { origin: [number, number, number]; normal: [number, number, number]; xAxis?: [number, number, number] }
  /** 产物形态：'face'（默认）| 'wire'。 */
  as?: 'face' | 'wire'
}

/** 交给注入构建函数的参数（与 `cad.sketch` 的入参逐字同名）。 */
export interface SketchBuildInput extends SketchBuilderOptions {
  shapes: SketchShape[]
  constraints: SketchConstraint[]
}

/** 链式草图 builder 的对外面（脚本面 `cad.beginSketch()` 的返回值）。 */
export type SketchBuilder = {
  /** 交出去构面（同一个 builder 只能 build 一次）。 */
  build(): Promise<Shape>
  /** 追加一条约束（顺序即求解顺序，与 `cad.sketch` 的 `constraints` 同义）。 */
  constraint(c: SketchConstraint): SketchBuilder
} & {
  /**
   * 图元方法：**位置参数或对象**，两种写法等价（`rect(60, 40)` = `rect({ w: 60, d: 40 })`）。
   * 位置参数顺序见 `shapes.ts#SHAPE_POSITIONAL_FIELDS`；字段别名（`width` → `w`）
   * 与 `at: [x, y]`（→ `cx/cy`）在 `normalizeShape` 一处归一。
   */
  [K in SketchBuilderKind]: (...args: unknown[]) => SketchBuilder
}

/** 未 build 的 builder 计数（模块级；引擎在每次执行起点清空、收尾取走）。 */
let unbuilt = 0

/** 已创建的 builder 身份表（WeakSet：不持有引用，不干扰 GC）。 */
const builders = new WeakSet<object>()

/**
 * 是否为「草图 builder」（而不是几何）。
 *
 * 用于几何入参的统一入口：`cad.extrude(sk, …)` 这类误用在**第一个**接触点就报
 * `E_SKETCH_BUILDER_UNBUILT`，而不是让下游报「不是 Shape」或静默产出空几何。
 *
 * @param v - the candidate value.
 * @returns true when `v` was produced by {@link createSketchBuilder}.
 */
export function isSketchBuilder(v: unknown): boolean {
  return typeof v === 'object' && v !== null && builders.has(v as object)
}

/** 清空未 build 计数（引擎执行起点调用）。 */
export function clearUnbuiltSketchBuilders(): void {
  unbuilt = 0
}

/**
 * 取走「到执行结束仍未 build」的 builder 数量并清零。
 *
 * @returns 本次执行里被丢掉、从未 build 的 builder 个数。
 */
export function takeUnbuiltSketchBuilders(): number {
  const n = unbuilt
  unbuilt = 0
  return n
}

/**
 * 创建一个链式草图 builder。
 *
 * @param build - 把攒好的 {@link SketchBuildInput} 变成几何（`api/sketch-builder.ts` 注入
 *   `cad.sketch` 的同一条 op 路径）。
 * @param options - 平面 / 产物形态（可省）。
 * @returns the builder object (plain object + methods; no geometry of its own).
 */
export function createSketchBuilder(
  build: (input: SketchBuildInput) => Promise<Shape>,
  options: SketchBuilderOptions = {},
): SketchBuilder {
  const shapes: SketchShape[] = []
  const constraints: SketchConstraint[] = []
  let built = false
  unbuilt++

  const assertMutable = (method: string): void => {
    if (!built) return
    throw new Error(
      `E_SKETCH_BUILDER_BUILT: ${method}() after build() — the face already exists; ` +
        `start a new builder with cad.beginSketch()`,
    )
  }

  const api: Record<string, unknown> = {}

  const pushShape = (method: string, kind: SketchBuilderKind, params: Record<string, unknown>) => {
    assertMutable(method)
    // **不改写 mode**：`sketch/shapes.ts` 的缺省语义是 `mode:'a'`（并入轮廓），
    // 闭合画笔链经 `.close()` 自然成外环。本文 §P2 初稿写「闭合图元默认 's'(subtract)、
    // 画笔默认 'c'(construction)」是错的——`'s'` 是**挖孔**，套在唯一外框上会直接
    // `E_SKETCHC_SUBTRACT_NOT_CONTAINED`（实测）。要用孔/构造线就显式传 `mode`。
    shapes.push(params as unknown as SketchShape)
    return builder
  }

  for (const kind of SKETCH_BUILDER_KINDS) {
    // 位置参数在这里装配（顺序表只在 `shapes.ts` 一处）：`sk.rect(60, 40)`。
    api[kind] = (...args: unknown[]) => pushShape(kind, kind, shapeFromArgs(kind, args))
  }

  api.constraint = (c: SketchConstraint) => {
    assertMutable('constraint')
    constraints.push(c)
    return builder
  }

  api.build = async (): Promise<Shape> => {
    if (shapes.length === 0) {
      throw new Error(
        'E_SKETCH_BUILDER_EMPTY: sketch builder has no shapes — add at least one ' +
          '(e.g. .rect({ w: 60, d: 40 })) before .build()',
      )
    }
    // 幂等：重复 build 从同一份图元再构一次面（不重复消费、不锁死）；只是不再减未构建计数。
    if (!built) {
      built = true
      unbuilt--
    }
    return build({ shapes, constraints, plane: options.plane, as: options.as })
  }

  /** 允许直接读的属性（Promise 协商 / 调试 / 序列化），不触发「未知方法」错误。 */
  const PASSTHROUGH = new Set(['then', 'catch', 'finally', 'toJSON', 'constructor', 'inspect', 'valueOf', 'toString'])

  /** 已创建 builder 的身份表（几何入参入口据此报 `E_SKETCH_BUILDER_UNBUILT`）。 */
  const created = builders

  const builder = new Proxy(api, {
    get(target, prop, receiver) {
      if (typeof prop === 'symbol' || PASSTHROUGH.has(prop)) return Reflect.get(target, prop, receiver)
      if (prop in target) return Reflect.get(target, prop, receiver)
      // 未知名字：**返回一个会报错的函数**而不是直接抛。
      // 直接 throw 会误伤结构探测（`isCompoundLike` 读 `.kind`、宿主读 `.meta`）——
      // 那些读取不该被当成「调错方法」。真正的错法 `sk.bogus(...)` 仍是调用，
      // 调到时给明确错误，而不是 `undefined is not a function`。
      return () => {
        throw new Error(
          `E_SKETCH_BUILDER_UNKNOWN: "${String(prop)}" is not a sketch builder method ` +
            `(use ${[...SKETCH_BUILDER_KINDS, 'constraint', 'build'].join('/')})`,
        )
      }
    },
  }) as unknown as SketchBuilder

  created.add(builder)
  return builder
}
