/**
 * builder — 草图链式 builder（P2，设计文档 `docs/plans/2026-12-05-remaining-improvements-design.md` §P2）。
 *
 * ── 为什么是链式 ────────────────────────────────────────────────────────────
 * 对象式 `cad.createSketch({ shapes: [...] })` 对「画→看→关→拉」这条流水线不合适：
 * 图元与约束挤在同一个字面量里，加一个孔要改三处。链式是 CAD 的既有直觉
 * （CadQuery / FreeCAD 草图器），且**顺序即真**：图元顺序就是轮廓顺序。
 *
 * ── 本文件只管「攒图元」，不管几何 ─────────────────────────────────────────
 * 它**不构面、不求解**：`build()` 把攒好的 `{shapes,constraints,plane,as}` 交给
 * 注入的构建函数（`api/sketch-builder.ts` 里绑到 `cad.createSketch` 同一条 op 路径），
 * 因此 builder 与 `cad.createSketch` 的几何、量纲、命名**逐字同源**，不存在第二套语义。
 *
 * ── 三条「不静默」──────────────────────────────────────────────────────────
 * - 空 builder `.build()` → `E_SKETCH_BUILDER_EMPTY`（而不是求出一个空草图）；
 * - `build()` 之后再添图元 → `E_SKETCH_BUILDER_BUILT`（几何已经产出，再改是自欺）；
 * - 未调 `build()` 就丢掉的 builder → `E_SKETCH_BUILDER_UNBUILT` 警告（引擎收尾报）；
 * - 未知方法名 → `E_SKETCH_BUILDER_UNKNOWN`（动态调用不许落进 `undefined is not a function`）。
 */

import type { Shape } from '../shape/types'
import { traceMethodEnter, traceMethodSettle } from '../op-trace'
import type { SketchConstraint } from './canonical.js'
import { shapeFromArgs, type ShapeHandleKind, type ShapeHandleRef, type SketchShape } from './shapes.js'
import { makePlane, namedPlane, type Vec3Input } from '../geometry2d/bridge/plane'
import type { PlaneSpec } from '../api/sketch-on-plane'

/** 草图平面的 3D 框架（终端把「草图局部轴」换算成全局轴要用它）。 */
export interface SketchFrame {
  /** 草图原点（全局坐标）。 */
  origin: [number, number, number]
  /** 草图局部 X 轴（全局方向）。 */
  xAxis: [number, number, number]
  /** 草图法向（全局方向）。 */
  normal: [number, number, number]
}

/**
 * 终端的注入表：**只做「构面 + 调用同名 op」**，不复制几何逻辑。
 *
 * 单位统一：`revolve` 收**弧度**（与 `cad.revolve` 一致，2026-12-18 起），
 * `axis` 缺省是草图局部 X 轴过草图原点（见 sketch-contract §6.2）。
 */
export interface SketchTerminals {
  /** `sk.extrude(...)` → `cad.extrude(face, params)`。 */
  extrude?: (face: Shape, params: unknown) => Promise<Shape>
  /** `sk.revolve(...)` → `cad.revolve(face, { angle: rad, axis, axisPoint })`。 */
  revolve?: (
    face: Shape,
    angleRad: number,
    frame: SketchFrame,
    axis?: [number, number, number],
    axisPoint?: [number, number, number],
  ) => Promise<Shape>
  /** `sk.sweep(spine, config?)` → `cad.sweep(section, spine, config)`。 */
  sweep?: (section: Shape, spine: unknown, config: unknown) => Promise<Shape>
  /** `sk.loft(others?, opts?)` → `cad.loft([first, ...others], opts)`。 */
  loft?: (sections: Shape[], opts: unknown) => Promise<Shape>
}

/** 把 builder 的平面声明解析成 3D 框架（不做任何几何）。 */
function frameOf(plane: SketchBuilderOptions['plane']): SketchFrame {
  const toV = (v: Vec3Input): [number, number, number] =>
    Array.isArray(v) ? [v[0]!, v[1]!, v[2]!] : [(v as { x: number }).x, (v as { y: number }).y, (v as { z: number }).z]
  const spec: PlaneSpec = typeof plane === 'string' ? { plane } : (plane ?? { plane: 'XY' })
  const name = spec.plane ?? spec.name
  if (spec.plane !== undefined && spec.name !== undefined && spec.plane !== spec.name) {
    throw new Error(`E_PLANE_SPEC_CONFLICT: plane spec gives both plane:"${spec.plane}" and name:"${spec.name}"`)
  }
  if (name !== undefined && spec.normal !== undefined) {
    throw new Error(`E_PLANE_SPEC_CONFLICT: plane spec mixes named plane "${name}" with explicit normal`)
  }
  const baseOrigin = spec.origin ?? [0, 0, 0]
  let f = name !== undefined
    ? namedPlane(name, baseOrigin)
    : spec.normal !== undefined
      ? makePlane(baseOrigin, spec.normal, spec.xAxis)
      : namedPlane('XY', baseOrigin)
  const offset = spec.offset ?? 0
  if (!Number.isFinite(offset)) {
    throw new Error(`E_PLANE_SPEC_BAD_OFFSET: plane offset must be a finite number (mm), got ${String(spec.offset)}`)
  }
  if (offset !== 0) {
    f = {
      ...f,
      origin: {
        x: f.origin.x + offset * f.zDir.x,
        y: f.origin.y + offset * f.zDir.y,
        z: f.origin.z + offset * f.zDir.z,
      },
    }
  }
  const o = toV(f.origin)
  const x = toV(f.xDir)
  const n = toV(f.zDir)
  return { origin: o, xAxis: x, normal: n }
}

/** 把 `[x,y,z]`-形状的轴/点收成三元组（其余形态交给下游 op 报错）。 */
function vec3OrUndefined(v: unknown): [number, number, number] | undefined {
  if (!Array.isArray(v) || v.length !== 3 || v.some((n) => typeof n !== 'number' || !Number.isFinite(n))) {
    return undefined
  }
  return [v[0] as number, v[1] as number, v[2] as number]
}

/** builder 可调的图元种类（与 `cad.createSketch` 的 `shapes[].kind` 同一张表）。 */
export const SKETCH_BUILDER_KINDS = [
'rect', 'roundedRect', 'circle', 'ellipse', 'polygon', 'slot', 'trapezoid',
'line', 'polyline', 'arc', 'hyperbola', 'parabola', 'bspline', 'bsplineInterp', 'point', 'close',
] as const

/** 单个图元种类名。 */
export type SketchBuilderKind = (typeof SKETCH_BUILDER_KINDS)[number]

/** builder 的构造选项（与 `cad.createSketch` 的同名字段同义）。 */
export interface SketchBuilderOptions {
  /** 命名平面（默认 'XY'）、`{ plane, origin?, offset? }` 或显式框架 `{ origin, normal, xAxis? }`。 */
  plane?: PlaneSpec | string
  /** 产物形态：'face'（默认）| 'wire'。 */
  as?: 'face' | 'wire'
  /** true 时输出 I_SKETCH_FRAME 诊断。 */
  diagnose?: boolean
  /** 位置写法 `beginSketch('XZ', { origin, offset })` 的世界原点（合并进 PlaneSpec）。 */
  origin?: Vec3Input
  /** 位置写法 `beginSketch('XZ', { offset })` 的沿法向偏移（mm，合并进 PlaneSpec）。 */
  offset?: number
}

/** 交给注入构建函数的参数（与 `cad.createSketch` 的入参逐字同名）。 */
export interface SketchBuildInput extends SketchBuilderOptions {
  shapes: SketchShape[]
  constraints: SketchConstraint[]
}

/** 链式草图 builder 的对外面（脚本面 `cad.beginSketch()` 的返回值）。 */
export type SketchBuilder = {
  /** 交出去构面（同一个 builder 只能 build 一次）。 */
  build(): Promise<Shape>
  /** 追加一条约束（顺序即求解顺序，与 `cad.createSketch` 的 `constraints` 同义）。 */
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
   * 终端算子：草图直接出实体（`build()` 之后调同名 op 的同一条路径）。
   * 位置参数是长度：`sk.extrude(10)` = `sk.extrude({ length: 10 })`。
   * `as:'wire'` 的草图 → `E_SKETCH_BUILDER_WIRE_NO_TERMINAL`；出实体后再调图元方法 →
   * `E_SKETCH_BUILDER_BUILT`。只有注入了对应终端时才存在（编辑器宿主可省略）。
   */
  extrude?(lengthOrOptions?: number | Record<string, unknown>): Promise<Shape>
  /**
   * 终端算子：绕草图局部 X 轴（过草图原点）旋转成形。
   *
   * 角度收**弧度**（`sk.revolve(2 * Math.PI)` / `sk.revolve(DEGREE(360))`），也可显式给轴：
   * `sk.revolve(2 * Math.PI, [0,0,1])` / `sk.revolve({ angle: Math.PI, axis, axisPoint })`。
   * `as:'wire'` → `E_SKETCH_BUILDER_WIRE_NO_TERMINAL`。
   */
  revolve?(angleOrOptions?: number | Record<string, unknown>, axis?: unknown): Promise<Shape>
  /**
   * 终端算子：把本草图当等截面沿 `spine` 扫掠。
   *
   * `spine` 可以是 `cad.wire*` 产物、边集合，或另一张草图 `build()` 出来的 wire。
   * `as:'wire'` 只允许**无孔**草图（wire 只交外环，孔会被静默丢掉 →
   * `E_SKETCH_BUILDER_WIRE_HOLES_DROPPED`）。
   */
  sweep?(spine: unknown, config?: unknown): Promise<Shape>
  /**
   * 终端算子：本草图是第一截面，`others` 按给出顺序排在后面（可为 builder、面或数组，
   * 未 build 的 builder 由终端内部替你 build）。
   */
  loft?(others?: unknown, opts?: unknown): Promise<Shape>
  /**
   * 本图元的**可序列化引用**（A4）：`{ shape: 'g0' }`。图元方法返回的对象既是 builder
   * （可继续链式），也是这条图元的引用——`at` / `sites` / 约束的 `of` 都能直接吃它。
   */
  readonly of: { readonly shape: string }
  /** 矩形/圆角矩形的角点（0 基，`rect` 角序：左下 → 右下 → 右上 → 左上）。 */
  corner(index?: number): ShapeHandleRef
  /** 边（0 基，与 `shapeHandles` 的 edge 序号同源；约束里写成 `of: r.edge(0)`）。 */
  edge(index?: number): ShapeHandleRef
  /** 中心（圆/椭圆/多边形/槽/梯形/矩形……）。 */
  center(): ShapeHandleRef
  /** 半径手柄（圆/椭圆/圆角矩形；椭圆 0 = rx、1 = ry）。 */
  radius(index?: number): ShapeHandleRef
  /** 画笔段起点。 */
  start(): ShapeHandleRef
  /** 画笔段终点。 */
  end(): ShapeHandleRef
  /** 线段/弧的中点。 */
  mid(): ShapeHandleRef
  /** 折线/多边形/样条的第 k 个顶点。 */
  vertex(index?: number): ShapeHandleRef
} & {
  /**
   * 图元方法：**位置参数或对象**，两种写法等价（`rect(60, 40)` = `rect({ w: 60, d: 40 })`）。
   * 位置参数顺序见 `shapes.ts#SHAPE_POSITIONAL_FIELDS`；字段别名（`width` → `w`）
   * 与 `at: [x, y]`（→ `cx/cy`）在 `normalizeShape` 一处归一。
   */
  [K in SketchBuilderKind]: (...args: unknown[]) => SketchBuilder
}

import { sketchBuilders as builders, isSketchBuilder } from './builder-registry'
import { getActiveExecutionContext, getRuntimeState, withExecutionContext } from '../runtime-state'

// Re-export the predicate for existing consumers (P1-5: the identity WeakSet lives in
// the leaf module sketch/builder-registry.ts so op-trace.ts can classify builders without a cycle).
export { isSketchBuilder }

/** 清空未 build 计数（引擎执行起点调用；每执行上下文隔离）。 */
export function clearUnbuiltSketchBuilders(): void {
  getRuntimeState().unbuiltSketchBuilders = 0
}

/**
 * 取走「到执行结束仍未 build」的 builder 数量并清零。
 *
 * @returns 本次执行里被丢掉、从未 build 的 builder 个数。
 */
export function takeUnbuiltSketchBuilders(): number {
  const st = getRuntimeState()
  const n = st.unbuiltSketchBuilders ?? 0
  st.unbuiltSketchBuilders = 0
  return n
}

/**
 * 创建一个链式草图 builder。
 *
 * @param build - 把攒好的 {@link SketchBuildInput} 变成几何（`api/sketch-builder.ts` 注入
 *   `cad.createSketch` 的同一条 op 路径）。
 * @param options - 平面 / 产物形态（可省）。
 * @param terminals - 终端表（`extrude` / `revolve` / `sweep` / `loft`，各自注入同名 op）；
 *   不注入的终端在 builder 上不存在。
 * @returns the builder object (plain object + methods; no geometry of its own).
 */
export function createSketchBuilder(
  build: (input: SketchBuildInput) => Promise<Shape>,
  options: SketchBuilderOptions = {},
  terminals: SketchTerminals = {},
): SketchBuilder {
  const ownerCtx = getActiveExecutionContext()
  const inOwnerCtx = <T>(fn: () => T): T => (ownerCtx ? withExecutionContext(ownerCtx, fn) : fn())
  const shapes: SketchShape[] = []
  const constraints: SketchConstraint[] = []
  let built = false
  let hasHoles = false
  getRuntimeState().unbuiltSketchBuilders = (getRuntimeState().unbuiltSketchBuilders ?? 0) + 1

  const assertMutable = (method: string): void => {
    if (!built) return
    throw new Error(
      `E_SKETCH_BUILDER_BUILT: ${method}() after build() — the face already exists; ` +
        `start a new builder with cad.beginSketch()`,
    )
  }

  const api: Record<string, unknown> = {}

  /**
   * 形状引用视图（A4）：每个图元一个，既是 builder（继续链式）也是该图元的引用。
   *
   * 为什么要给每条图元**显式** `tag`：引用必须能在展开之前解析，而自动编号发生在
   * `expandShapes` 内部（引用读不到）。`g<N>` 与自动编号同形，所以存量脚本的 tag
   * 一字不变；用户自己写了 `tag` 就沿用，编号跳过已占用的。
   */
  let nextShapeNumber = 0

  /** 分配本条图元的 tag：显式 `tag` 优先，否则取第一个未被占用的 `g<N>`。 */
  const allocShapeTag = (explicit: unknown): string => {
    if (typeof explicit === 'string' && explicit.length > 0) return explicit
    const used = new Set<string>()
    for (const s of shapes) {
      const t = 'tag' in s ? s.tag : undefined
      if (t !== undefined) used.add(t)
    }
    while (used.has(`g${nextShapeNumber}`)) nextShapeNumber++
    return `g${nextShapeNumber++}`
  }

  /** 生成一条手柄引用；`index` 必须是**非负整数**（其余形态显式报错）。 */
  const makeHandleRef = (tag: string, handle: ShapeHandleKind, index: unknown): ShapeHandleRef => {
    if (index !== undefined && (typeof index !== 'number' || !Number.isInteger(index) || index < 0)) {
      throw new Error(
        `E_SKETCH_BUILDER_BAD_ARGS: ${handle}() takes a non-negative integer index — got ${JSON.stringify(index)}. ` +
          'Use .corner(0), .edge(1), … (0-based), or pass no index for the whole shape.',
      )
    }
    return { of: { shape: tag, handle, ...(index !== undefined ? { index } : {}) } }
  }

  const HANDLE_ACCESSORS: ReadonlySet<string> = new Set([
    'corner', 'edge', 'center', 'radius', 'start', 'end', 'mid', 'vertex',
  ])

  /** tag → 引用视图（同一条图元重复取到同一个对象，句柄访问器才不会被当成未知方法）。 */
  const views = new Map<string, SketchBuilder>()

  const pushShape = (method: string, _kind: SketchBuilderKind, params: Record<string, unknown>) => {
    assertMutable(method)
    // **不改写 mode**：`sketch/shapes.ts` 的缺省语义是 `mode:'a'`（并入轮廓），
    // 闭合画笔链经 `.close()` 自然成外环。本文 §P2 初稿写「闭合图元默认 's'(subtract)、
    // 画笔默认 'c'(construction)」是错的——`'s'` 是**挖孔**，套在唯一外框上会直接
    // `E_SKETCHC_SUBTRACT_NOT_CONTAINED`（实测）。要用孔/构造线就显式传 `mode`。
    const tag = allocShapeTag(params.tag)
    // 孔标记：`mode:'s'` 与 `hole:true` 是同一件事的两种写法（`normalizeShape` 归一）。
    // 记下来只为一件事：`as:'wire'` 只交外环，带孔草图扫掠会静默变实心管（§15.7）。
    if (params.mode === 's' || params.hole === true) hasHoles = true
    shapes.push({ ...params, tag } as unknown as SketchShape)
    return refView(tag)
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
          `${JSON.stringify(b === undefined ? a : [a, b])}. Use two finite numbers, e.g. ` +
          `${method}(10, 20) or ${method}([10, 20]).`,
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
    const tag = allocShapeTag(undefined)
    shapes.push({ kind: 'line', from, to, tag } as unknown as SketchShape)
    cursor = to
    return refView(tag)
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
          '(no arc of that radius reaches the target point) — use a radius of at least ' +
          `${chord / 2}, or a straight lineTo() instead`,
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
    // 2026-12-18 弧度默认：脚本面 `arc` 的 a0/a1 就是弧度，builder 内部由 atan2
    // 得到的值直接存储，不再换度（op 入口也不再做度→弧度换算）。
    const tag = allocShapeTag(undefined)
    shapes.push({
      kind: 'arc', cx, cy, r, a0, a1, ccw: direction, tag,
    } as unknown as SketchShape)
    cursor = to
    return refView(tag)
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
      getRuntimeState().unbuiltSketchBuilders = Math.max(0, (getRuntimeState().unbuiltSketchBuilders ?? 0) - 1)
    }
    return build({ shapes, constraints, plane: options.plane, as: options.as, ...(options.diagnose ? { diagnose: true } : {}) })
  }

  api.build = doBuild

  // ── 终端表（A5 2026-12-05；四终端 2026-12-06 sketch §5.6）─────────────────
  // 草图直接出实体：`build()` 之后再把产物交给**同名 op 的同一条路径**。
  // 返回的是 `Shape`（不再可链），因此「终端之后再调图元方法」天然落进
  // `E_SKETCH_BUILDER_BUILT`，不需要另一套状态。

  /** 面类终端的公共前置：已 build 过 → BUILT；wire 草图 → WIRE_NO_TERMINAL。 */
  const assertFaceTerminal = (method: string, why: string): void => {
    assertMutable(method)
    if (options.as === 'wire') {
      throw new Error(
        `E_SKETCH_BUILDER_WIRE_NO_TERMINAL: this sketch is as:"wire" (a 1D outer wire), ` +
          `which cannot be ${why} — use the default face mode (drop as:"wire") to get a face`,
      )
    }
  }

  const asRecord = (v: unknown): Record<string, unknown> | undefined =>
    typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined

  if (terminals.extrude) {
    const extrudeFace = terminals.extrude
    api.extrude = async (lengthOrOptions?: unknown): Promise<Shape> => {
      assertFaceTerminal('extrude', 'extruded')
      const params = typeof lengthOrOptions === 'number'
        ? { length: lengthOrOptions }
        : asRecord(lengthOrOptions)
      if (params === undefined) {
        throw new Error(
          'E_SKETCH_BUILDER_BAD_ARGS: extrude() takes a length (sk.extrude(10)) or an options object ' +
            '(sk.extrude({ length: 10 })) — use one of those two forms',
        )
      }
      const face = await (doBuild())
      return inOwnerCtx(() => extrudeFace(face, params))
    }
  }

  if (terminals.revolve) {
    const revolveFace = terminals.revolve
    api.revolve = async (angleOrOptions?: unknown, axis?: unknown): Promise<Shape> => {
      assertFaceTerminal('revolve', 'revolved')
      // 三种写法：revolve(2π) / revolve(2π, [0,0,1]) / revolve({ angle, axis, axisPoint })
      const opts = asRecord(angleOrOptions)
      const angle = typeof angleOrOptions === 'number' ? angleOrOptions : opts?.angle
      if (typeof angle !== 'number' || !Number.isFinite(angle)) {
        throw new Error(
          'E_SKETCH_BUILDER_BAD_ARGS: revolve() takes an angle in radians (sk.revolve(2 * Math.PI) or sk.revolve(DEGREE(360))) ' +
            'or an options object (sk.revolve({ angle: Math.PI, axis: [0,0,1], axisPoint: [0,0,0] })) — ' +
            'use one of those two forms',
        )
      }
      // 局部 X 轴必须在 build() 之前从 builder 持有的 frame 解析：build() 只返回
      // Shape，不带平面信息，事后反推平面是不允许的。
      const frame = frameOf(options.plane)
      const axisOverride = vec3OrUndefined(opts?.axis) ?? vec3OrUndefined(axis)
      // `at` 是历史名，静默兼容（不进文档面）。
      const axisPointOverride = vec3OrUndefined(opts?.axisPoint ?? opts?.at)
      const face = await (doBuild())
      return inOwnerCtx(() => revolveFace(face, angle, frame, axisOverride, axisPointOverride))
    }
  }

  if (terminals.sweep) {
    const sweepSection = terminals.sweep
    api.sweep = async (spine?: unknown, config?: unknown): Promise<Shape> => {
      assertMutable('sweep')
      // wire 只交外环：带孔草图扫出的会是**实心管**，这是静默错，必须静态拒绝。
      if (options.as === 'wire' && hasHoles) {
        throw new Error(
          'E_SKETCH_BUILDER_WIRE_HOLES_DROPPED: as:"wire" carries only the outer loop, so this ' +
            'hole-bearing sketch would sweep into a solid tube — build a face (drop as:"wire") and sweep that',
        )
      }
      if (spine === undefined) {
        throw new Error(
          'E_SKETCH_BUILDER_BAD_ARGS: sweep() takes a spine (a wire, an edge set, or another sketch\'s build())',
        )
      }
      const section = await (doBuild())
      return inOwnerCtx(() => sweepSection(section, spine, config))
    }
  }

  if (terminals.loft) {
    const loftSections = terminals.loft
    api.loft = async (others?: unknown, opts?: unknown): Promise<Shape> => {
      assertFaceTerminal('loft', 'lofted')
      const first = await (doBuild())
      // `others` 可为：单个 builder / 面 / 数组（含 builder）。未 build 的 builder
      // 由终端内部替你 build——不要求调用方记得「先 build 再传」。
      const list = (Array.isArray(others) ? others : others === undefined ? [] : [others]) as unknown[]
      const builtOthers = await (Promise.all(
        list.map(async (o) => (isSketchBuilder(o) ? await (o as SketchBuilder).build() : o)),
      ))
      return inOwnerCtx(() => loftSections([first, ...(builtOthers as Shape[])], opts))
    }
  }

  /** 允许直接读的属性（Promise 协商 / 调试 / 序列化），不触发「未知方法」错误。 */
  const PASSTHROUGH = new Set(['then', 'catch', 'finally', 'toJSON', 'constructor', 'inspect', 'valueOf', 'toString'])

  /** 已创建 builder 的身份表（几何入参入口据此报 `E_SKETCH_BUILDER_UNBUILT`）。 */
  const created = builders

  /** builder / 引用视图共用的读取规则。 */
  const canonicalBuilder: { current?: object } = {}
  const getTrap = (target: object, prop: string | symbol, receiver: unknown): unknown => {
    if (typeof prop === 'symbol' || PASSTHROUGH.has(prop)) return Reflect.get(target, prop, receiver as object)
    if (prop in target) {
      const value = Reflect.get(target, prop, receiver as object)
      if (typeof value !== 'function') return value
      // Read-only op trace (D4): every builder method (rect / circle / constraint /
      // build / terminals) emits a `method` event keyed on the canonical builder.
      return (...args: unknown[]): unknown => inOwnerCtx(() => {
        const recv = canonicalBuilder.current ?? target
        const frame = traceMethodEnter(recv, prop, args)
        try {
          const out = (value as (...a: unknown[]) => unknown).apply(receiver as object, args)
          traceMethodSettle(frame, out)
          return out
        } catch (err) {
          traceMethodSettle(frame, undefined, err)
          throw err
        }
      })
    }
    // 未知名字：**返回一个会报错的函数**而不是直接抛。
    // 直接 throw 会误伤结构探测（`isCompoundLike` 读 `.kind`、宿主读 `.meta`）——
    // 那些读取不该被当成「调错方法」。真正的错法 `sk.bogus(...)` 仍是调用，
    // 调到时给明确错误，而不是 `undefined is not a function`。
    return () => {
      const terminalNames = (['extrude', 'revolve', 'sweep', 'loft'] as const).filter(
        (n) => terminals[n] !== undefined,
      )
      throw new Error(
        `E_SKETCH_BUILDER_UNKNOWN: "${String(prop)}" is not a sketch builder method ` +
          `(use ${[...SKETCH_BUILDER_KINDS, 'constraint', 'moveTo', 'lineTo', 'arcTo', 'build', ...terminalNames].join('/')})`,
      )
    }
  }

  const builder = new Proxy(api, { get: getTrap }) as unknown as SketchBuilder
  canonicalBuilder.current = builder as unknown as object

  /**
   * 取（或建）某条图元的引用视图：`of` 与句柄访问器是本图元独有的，其余全部落回
   * builder 的方法表——所以 `sk.rect(...).circle(...)` 继续链式，而
   * `let r = sk.rect(...)` 之后 `r.corner(0)` 拿到的是**那条**矩形的角点。
   */
  function refView(tag: string): SketchBuilder {
    const cached = views.get(tag)
    if (cached !== undefined) return cached
    const view = new Proxy(api, {
      get(target, prop, receiver) {
        if (prop === 'of') return Object.freeze({ shape: tag })
        if (typeof prop === 'string' && HANDLE_ACCESSORS.has(prop)) {
          return (index?: unknown) => inOwnerCtx(() => {
            const ref = makeHandleRef(tag, prop as ShapeHandleKind, index)
            const args = index === undefined ? [] : [index]
            const frame = traceMethodEnter(canonicalBuilder.current ?? api, prop, args)
            traceMethodSettle(frame, ref)
            return ref
          })
        }
        return getTrap(target, prop, receiver)
      },
    }) as unknown as SketchBuilder
    views.set(tag, view)
    created.add(view)
    return view
  }

  created.add(builder)
  return builder
}
