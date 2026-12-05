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
  /** 游标画笔：把笔放到 `(x, y)`（或 `[x, y]`），之后 `lineTo` / `arcTo` 从这里接着画。 */
  moveTo(x: number, y: number): SketchBuilder
  moveTo(point: readonly [number, number]): SketchBuilder
  /** 从游标画一条直线到 `(x, y)`，游标跟到该点。未 `moveTo` 就调用 → `E_SKETCH_BUILDER_NO_CURSOR`。 */
  lineTo(x: number, y: number): SketchBuilder
  lineTo(point: readonly [number, number]): SketchBuilder
  /** 从游标画一段半径 `r` 的弧到 `(x, y)`；`ccw` 缺省 true 选逆时针那一侧。 */
  arcTo(r: number, x: number, y: number, ccw?: boolean): SketchBuilder
  arcTo(r: number, point: readonly [number, number], ccw?: boolean): SketchBuilder
  /**
   * 终端算子：草图直接出实体（`build()` 之后调 `cad.extrude` 的同一条 op）。
   * 位置参数是长度：`sk.extrude(10)` = `sk.extrude({ length: 10 })`。
   * `as:'wire'` 的草图 → `E_SKETCH_BUILDER_WIRE_NO_TERMINAL`；出实体后再调图元方法 →
   * `E_SKETCH_BUILDER_BUILT`。只有注入了拉伸函数时才存在（编辑器宿主可省略）。
   */
  extrude?(lengthOrOptions?: number | Record<string, unknown>): Promise<Shape>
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
 * @param extrudeFace - 终端 `sk.extrude()` 用的拉伸函数（注入 `cad.extrude` 的同一条 op 路径）；
 *   不注入时 builder 不提供 `extrude`。
 * @returns the builder object (plain object + methods; no geometry of its own).
 */
export function createSketchBuilder(
  build: (input: SketchBuildInput) => Promise<Shape>,
  options: SketchBuilderOptions = {},
  extrudeFace?: (face: Shape, params: unknown) => Promise<Shape>,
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

  // ── 游标画笔（A2，2026-12-05）────────────────────────────────────────────
  // 游标只是 builder 的内部状态：`lineTo` 生成 `{kind:'line', from: cursor, to}`，
  // `arcTo` 生成对应 `arc`。**不在这里追加 `coincident`** —— `expandShapes` 的
  // 隐式重合（A3）已经按「端点坐标相等」补上同一条，重复添加只会让求解器报冗余。
  let cursor: readonly [number, number] | undefined

  /** 读一个点：`(x, y)` 或 `[x, y]`，其余形态显式报错。 */
  const readPoint = (method: string, a: unknown, b: unknown): [number, number] => {
    const pair = Array.isArray(a) && b === undefined ? a : [a, b]
    if (
      pair.length !== 2 ||
      typeof pair[0] !== 'number' || !Number.isFinite(pair[0]) ||
      typeof pair[1] !== 'number' || !Number.isFinite(pair[1])
    ) {
      throw new Error(
        `E_SKETCH_BUILDER_BAD_ARGS: ${method}() takes a point as (x, y) or [x, y] — got ` +
          `${JSON.stringify(b === undefined ? a : [a, b])}`,
      )
    }
    return [pair[0] as number, pair[1] as number]
  }

  /** 取当前游标；没有就报 `E_SKETCH_BUILDER_NO_CURSOR`。 */
  const requireCursor = (method: string): [number, number] => {
    if (cursor === undefined) {
      throw new Error(
        `E_SKETCH_BUILDER_NO_CURSOR: ${method}() needs a cursor — call sk.moveTo(x, y) first ` +
          '(the pen has to be put down before it can draw)',
      )
    }
    return [cursor[0], cursor[1]]
  }

  api.moveTo = (a: unknown, b?: unknown) => {
    assertMutable('moveTo')
    cursor = readPoint('moveTo', a, b)
    return builder
  }

  api.lineTo = (a: unknown, b?: unknown) => {
    assertMutable('lineTo')
    const from = requireCursor('lineTo')
    const to = readPoint('lineTo', a, b)
    shapes.push({ kind: 'line', from, to } as unknown as SketchShape)
    cursor = to
    return builder
  }

  api.arcTo = (r: unknown, a: unknown, b?: unknown, ccw?: unknown) => {
    assertMutable('arcTo')
    const from = requireCursor('arcTo')
    // 形态：arcTo(r, x, y, ccw?) 或 arcTo(r, [x, y], ccw?)
    const isPair = Array.isArray(a) && (b === undefined || typeof b === 'boolean')
    const to = isPair ? readPoint('arcTo', a, undefined) : readPoint('arcTo', a, b)
    const direction = isPair ? (b === undefined ? true : b !== false) : ccw !== false
    if (typeof r !== 'number' || !Number.isFinite(r) || r <= 0) {
      throw new Error(`E_SKETCH_BUILDER_BAD_ARGS: arcTo() needs a positive radius — got ${String(r)}`)
    }
    const dx = to[0] - from[0]
    const dy = to[1] - from[1]
    const chord = Math.hypot(dx, dy)
    if (chord === 0) {
      throw new Error('E_SKETCH_BUILDER_BAD_ARGS: arcTo() got the cursor position as its target — move somewhere first')
    }
    if (2 * r < chord - 1e-9) {
      throw new Error(
        `E_SKETCH_BUILDER_BAD_ARGS: arcTo() radius ${r} is smaller than half the chord ${chord / 2} ` +
          '(no arc of that radius reaches the target point)',
      )
    }
    // 半径 + 两端点确定两段弧；`ccw` 选哪一侧：圆心落在弦方向的左侧（逆时针）或右侧。
    const mx = (from[0] + to[0]) / 2
    const my = (from[1] + to[1]) / 2
    const h = Math.sqrt(Math.max(0, r * r - (chord / 2) * (chord / 2)))
    const ux = dx / chord
    const uy = dy / chord
    const side = direction ? 1 : -1
    const cx = mx - side * uy * h
    const cy = my + side * ux * h
    const a0 = Math.atan2(from[1] - cy, from[0] - cx)
    const a1 = Math.atan2(to[1] - cy, to[0] - cx)
    // ⚠️ 角度单位：builder 攒的是**脚本面数据**，`arc` 的 `a0`/`a1` 在脚本面是**度**
    // （`dim-spec.ts` 声明的角度槽，op 入口统一度→弧度）。这里由 `atan2` 得到的弧度
    // 必须先换成度，否则会被再除一次 180/π——弧长只剩 1/57，轮廓接不上。
    const toDeg = (rad: number): number => (rad * 180) / Math.PI
    shapes.push({
      kind: 'arc', cx, cy, r, a0: toDeg(a0), a1: toDeg(a1), ccw: direction,
    } as unknown as SketchShape)
    cursor = to
    return builder
  }

  api.close = (ref?: unknown) => {
    assertMutable('close')
    // 三种写法：`close()`、`close('g0')`（收口到该画笔形状的起点）、`close({ ref: 'g0' })`。
    const target = typeof ref === 'string'
      ? ref
      : (typeof ref === 'object' && ref !== null && 'ref' in ref ? (ref as { ref?: string }).ref : undefined)
    shapes.push({ kind: 'close', ...(target !== undefined ? { ref: target } : {}) } as unknown as SketchShape)
    // 收口之后链就结束了：再画要先 moveTo，避免「接着上一段悄悄延长」。
    cursor = undefined
    return builder
  }

  api.constraint = (c: SketchConstraint) => {
    assertMutable('constraint')
    constraints.push(c)
    return builder
  }

  // build 的实体：`api.build` 与终端 `extrude` 共用（先出脸、再拉伸），避免在
  // `api` 这个 `unknown` 收窄的字典上二次取方法。
  const doBuild = async (): Promise<Shape> => {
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

  api.build = doBuild

  // ── 终端 extrude（A5，2026-12-05）──────────────────────────────────────────
  // 草图直接出实体：`build()` 之后再把面交给 `cad.extrude` 的同一条 op。
  // 返回的是 `Shape`（不再可链），因此「extrude 之后再调图元方法」天然落进
  // `E_SKETCH_BUILDER_BUILT`，不需要另一套状态。
  if (extrudeFace) {
    api.extrude = async (lengthOrOptions?: unknown): Promise<Shape> => {
      assertMutable('extrude')
      if (options.as === 'wire') {
        throw new Error(
          'E_SKETCH_BUILDER_WIRE_NO_TERMINAL: this sketch is as:"wire" (a 1D outer wire), ' +
            'which cannot be extruded — open the sketch without as:"wire" to get a face',
        )
      }
      const params = typeof lengthOrOptions === 'number'
        ? { length: lengthOrOptions }
        : (typeof lengthOrOptions === 'object' && lengthOrOptions !== null && !Array.isArray(lengthOrOptions)
          ? lengthOrOptions
          : undefined)
      if (params === undefined) {
        throw new Error(
          'E_SKETCH_BUILDER_BAD_ARGS: extrude() takes a length (sk.extrude(10)) or an options object ' +
            '(sk.extrude({ length: 10 }))',
        )
      }
      const face = await doBuild()
      return extrudeFace(face, params)
    }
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
            `(use ${[...SKETCH_BUILDER_KINDS, 'constraint', 'moveTo', 'lineTo', 'arcTo', 'build', ...(extrudeFace ? ['extrude'] : [])].join('/')})`,
        )
      }
    },
  }) as unknown as SketchBuilder

  created.add(builder)
  return builder
}
