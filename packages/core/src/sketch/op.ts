/**
 * op — the `cad.createSketch` script-face op (sketch geometry + constraints → face).
 *
 * This op is built into the `cad` namespace by `createRuntime` (assembled in
 * `api/api-namespace.ts`), which also registers the legacy alias `cad.sketch`.
 * The planegcs solver is host-injected (`installSketchSolver`) because the wasm
 * source differs between Node and browser hosts — the library itself never
 * imports `node:*`.
 */
import { defineOp } from '../sdk'
import { angleSlotToRadians } from '../units'
import { reportRuntimeNotice } from '../runtime-state'
import type { Provenance } from '../topology/naming'
import type { Shape } from '../shape/types'
import {
  solveModeOf,
  type SketchConstraint,
  type SketchGeom,
  type SolveOutcome,
  type SolveStatus,
  type SketchWarning,
} from './canonical.js'
import { sketchFaces } from './faces.js'
import { expandShapes, normalizeShape, resolveConstraintRefs, type SketchShape } from './shapes.js'
import { sketchDimSpec } from './dim-spec.js'
import type { SketchSolver, ExternalFixedSeg } from './solver.js'
import { setSketchSolverInitFn, initSketchSolver } from './solver-loader.js'

// The op's canonical name + legacy aliases live in `op-names.ts` (a leaf
// module) so the check path can import them without pulling this execution
// chain; re-exported here for the existing importers.
export { SKETCH_OP_NAME, SKETCH_OP_ALIASES } from './op-names.js'
import { SKETCH_OP_NAME } from './op-names.js'

// ── degree → radian boundary (unit-system D8) ─────────────────────────────
// The script face declares every angle field `dim: 'angle'` whose base unit is
// DEGREE, so the runtime hands numbers here in degrees. The sketch library
// internals (expandShapes, planegcs, Math.cos/sin) all work in radians. This
// boundary converts once, at op entry — internals never see degrees.
//
// Angle-slot conversion uses `angleSlotToRadians` (units.ts 唯一真源):
// - Explicit units (`90 * DEGREE` / `1.5708 * RADIAN`) always win.
// - Bare numbers default to degrees; those matching the `isRadianByValue`
//   heuristic are guessed as radians and a runtime notice is reported.
// - `setUnitStrictness('error')` makes bare radian-like numbers throw
//   `E_DIM_BARE_NUMBER`.

/** Slot-keyed guess reporter factory (dedups per slot+value within one call). */
function makeGuessReporter(opLabel: string) {
  const reported = new Set<string>()
  return (slotKey: string) => (raw: number) => {
    const key = `${slotKey}:${raw}`
    if (reported.has(key)) return
    reported.add(key)
    reportRuntimeNotice(
      `[faijs] ${opLabel}: bare number ${raw} in angle slot "${slotKey}" interpreted as RADIANS ` +
      `by numeric heuristic; write \`${raw} * RADIAN\` to make it explicit, ` +
      `or \`${raw} * DEGREE\` if you meant degrees`,
    )
  }
}

function degToRad(angle: number, onGuess?: (raw: number) => void): number {
  return angleSlotToRadians(angle, onGuess)
}

/** Convert a plain record in place, returning it for chaining. */
function convertAngles<T extends Record<string, unknown>>(obj: T, keys: readonly string[], onGuess?: (raw: number) => void): T {
  for (const k of keys) {
    if (typeof obj[k] === 'number') (obj as Record<string, unknown>)[k] = degToRad(obj[k] as number, onGuess)
  }
  return obj
}

/** Angle-bearing fields per semantic shape kind (see `dim-spec.ts` shapeCases). */
const SHAPE_ANGLE_KEYS: Record<string, readonly string[]> = {
  rect: ['angle'], roundedRect: ['angle'], ellipse: ['angle'], polygon: ['angle'],
  slot: ['angle'], trapezoid: ['angle', 'a1', 'a2'], arc: ['a0', 'a1'],
}

/** Angle-bearing fields per canonical geom kind (see `dim-spec.ts` geomCases). */
const GEOM_ANGLE_KEYS: Record<string, readonly string[]> = {
  arc: ['a0', 'a1'], ellipse: ['angle', 'a0', 'a1'],
}

/** Constraint kinds whose `value` is an angle (see `dim-spec.ts` constraintCases). */
const ANGLE_VALUE_CONSTRAINTS: ReadonlySet<string> = new Set(['angle', 'arcAngle'])

/**
 * Convert script-face angle values (degrees) into library-internal radians,
 * mutating the given arrays' entries in place. Unknown kinds pass through
 * untouched (the library validates them downstream).
 */
function anglesToRadians(
  shapes: Array<Record<string, unknown>> | undefined,
  geoms: Array<Record<string, unknown>> | undefined,
  constraints: Array<Record<string, unknown>> | undefined,
): void {
  const report = makeGuessReporter('createSketch')
  for (const s of shapes ?? []) {
    const kindKey = s.kind as string
    convertAngles(s, SHAPE_ANGLE_KEYS[kindKey] ?? [], report(`shapes.${kindKey}.angle`))
    convertInstanceAngles(s, report(`shapes.${kindKey}.instance`))
  }
  for (const g of geoms ?? []) {
    const kindKey = g.kind as string
    convertAngles(g, GEOM_ANGLE_KEYS[kindKey] ?? [], report(`geoms.${kindKey}.angle`))
  }
  for (const c of constraints ?? []) {
    const kindKey = c.kind as string
    if (ANGLE_VALUE_CONSTRAINTS.has(kindKey)) convertAngles(c, ['value'], report(`constraints.${kindKey}.value`))
  }
}

/**
 * 阵列/实例例外里的角度槽位：`pattern.step`（环形步距）与 `overrides[].angle`（追加旋转）。
 *
 * 与形状自身的 `angle` 在**同一处**换算（op 入口一次）—— 否则 script 面写 `45 * DEGREE`
 * 的实例转向会被当弧度消费，几何悄悄转错（`dim-spec.ts#instanceFields` 是同一份声明的镜像）。
 */
function convertInstanceAngles(shape: Record<string, unknown>, onGuess?: (raw: number) => void): void {
  const pattern = shape.pattern
  if (pattern && typeof pattern === 'object') convertAngles(pattern as Record<string, unknown>, ['step'], onGuess)
  const overrides = shape.overrides
  if (Array.isArray(overrides)) {
    for (const o of overrides) {
      if (o && typeof o === 'object') convertAngles(o as Record<string, unknown>, ['angle'], onGuess)
    }
  }
}

let diagnosticSink: ((outcome: SolveOutcome) => void) | undefined
let warningSink: ((w: SketchWarning) => void) | undefined

/**
 * Statuses that reach the host diagnostic sink.
 *
 * `'solved'` is the happy path and `'as-authored'` is not a solve result at
 * all (no constraint → no solver): sending either would flood the host's
 * "under-constrained / conflicting" banner for ordinary sketches.
 */
const DIAGNOSTIC_STATUSES: ReadonlySet<SolveStatus> = new Set<SolveStatus>([
  'underconstrained',
  'redundant',
  'conflicting',
  'failed',
])

/**
 * Install the host's planegcs solver factory (deprecated alias).
 *
 * Use `setSketchSolverInitFn` from `./solver-loader` instead. This alias
 * is retained for one release to avoid breaking downstream call sites.
 *
 * @param factory - async factory returning a `SketchSolver`.
 */
export function installSketchSolver(factory: () => Promise<SketchSolver>): void {
  setSketchSolverInitFn(factory)
}

/** Undo {@link installSketchSolver}. */
export function uninstallSketchSolver(): void {
  setSketchSolverInitFn(null)
}

/**
 * Install a diagnostics sink for non-`solved` outcomes (§5: allow ≠ silent).
 *
 * Hosts bridge this to their `HostPorts.events` sink / UI. Under-, redundant-
 * and conflicting-constraint sketches still produce geometry, but the
 * diagnostic must reach the host.
 *
 * @param sink - receives every non-`solved` solve outcome; `null` clears it.
 */
export function setSketchDiagnosticSink(sink: ((outcome: SolveOutcome) => void) | null): void {
  diagnosticSink = sink ?? undefined
}

/**
 * Install a sink for **parameter-level** sketch warnings (`null` clears it).
 *
 * Parallel to {@link setSketchDiagnosticSink} on purpose: a solve outcome
 * describes what the solver did, a warning describes an argument that has no
 * effect (for now). A warning never changes the result and never fails the run.
 * Hosts that do not install this sink simply do not see warnings.
 *
 * @param sink - receives every `SketchWarning`.
 */
export function setSketchWarningSink(sink: ((w: SketchWarning) => void) | null): void {
  warningSink = sink ?? undefined
}

/** `cad.createSketch` parameters. */
export interface SketchParams {
  /**
   * 语义图元清单（**与 `geoms` 二选一**）：矩形/圆/圆角矩形/椭圆/正多边形/长圆槽/梯形
   * + 画笔图元（线/弧/样条/点）+ `close`。脚本面推荐这一形态——"画矩形"在语句里
   * 就是矩形，而不是 4 条线 + 8 条约束（铺开由库面 `expandShapes` 一处负责）。
   */
  shapes?: SketchShape[]
  /** 展开后的 canonical 几何（**与 `shapes` 二选一**；存量语句继续用这一形态）。 */
  geoms?: SketchGeom[]
  /** Optional — a constraint-free sketch is equivalent to `cad.profile` usage. */
  constraints?: SketchConstraint[]
  /** Product form: `'face'` (default) or `'wire'` (outer wire for sweep spines). */
  as?: 'face' | 'wire'
  /**
   * Named plane (`'XY'` default; e.g. `'XZ'` / `'YZ'`) or an explicit plane
   * frame: `{ origin, normal, xAxis? }` — places the solved
   * contours on an arbitrary plane in one step (the sketchOnPlane hand-off;
   * no post-hoc `cad.place` needed).
   */
  plane?: string | { origin: [number, number, number]; normal: [number, number, number]; xAxis?: [number, number, number] }
  /**
   * Fixed external geometry the constraints may reference: each entry is the
   * geoId (geoId <= -3), pinned as fixed solver points so external refs
   * resolve STATICALLY — a ref with no matching entry here is an unresolvable
   * constraint, not a run-time guess.
   */
  external?: ExternalFixedSeg[]
}

/**
 * Validate `cad.createSketch` parameters: **exactly one** of `shapes` / `geoms` must be a
 * non-empty array, `constraints` (when present) an array, `plane` a named plane or
 * an explicit frame.
 *
 * @param params - the raw sketch operation parameters.
 */
export function assertSketchParams(params: Record<string, unknown>): void {
  const hasShapes = params.shapes !== undefined
  const hasGeoms = params.geoms !== undefined
  if (hasShapes && hasGeoms) {
    throw new Error(
      'E_SKETCHC_BOTH_ENTRIES: sketch takes either `shapes` (semantic primitives) or `geoms` (expanded geometry), not both',
    )
  }
  const entry = hasShapes ? params.shapes : params.geoms
  if (!Array.isArray(entry) || entry.length === 0) {
    throw new Error('E_SKETCHC_NO_GEOMS: sketch requires at least one geometry')
  }
  if (params.constraints !== undefined && !Array.isArray(params.constraints)) {
    throw new Error('E_SKETCHC_BAD_CONSTRAINTS: constraints must be an array')
  }
  if (params.plane !== undefined && typeof params.plane !== 'string' &&
      (typeof params.plane !== 'object' || params.plane === null ||
        !Array.isArray((params.plane as { origin?: unknown }).origin) ||
        !Array.isArray((params.plane as { normal?: unknown }).normal))) {
    throw new Error('E_SKETCHC_BAD_PLANE: plane must be a named plane string or an explicit frame { origin, normal, xAxis? }')
  }
}

async function resolveSolver(): Promise<SketchSolver> {
  return initSketchSolver()
}

/**
 * Sketch (semantic shapes / geometry + constraints) → solve → face / outer wire.
 *
 * 两条入口（二选一）：
 * - `shapes`：语义图元（矩形/圆/……/画笔图元/close）→ 库面 `expandShapes` 展开成
 *   canonical 几何 + 形状自带约束，再与调用方给的 `constraints` 合并求解；
 * - `geoms`：直接给展开后的 canonical 几何（存量语句形态）。
 *
 * BREP-only (the `cad` face has only the BREP chain); mesh modelling lives
 * in the separate `cad_mesh` namespace. Sketch APIs are never part of the
 * mesh face — industry precedent (CadQuery, FreeCAD) solves sketches onto
 * exact BREP edges.
 *
  * 推荐写法：草图链整链一条语句——`cad.beginSketch('XY').rect(60, 40)
  * .circle(5, { hole: true }).extrude(10)` 是默认建模惯用法（执行原样放行；语句位链
  * 元数据零登记，宿主要逐步特征节点先 `expandChains` 展开，`check` 逐行警告
  * `metadata invisible`）。位置参数、字段别名、游标画笔、`hole:true`、句柄引用、
  * 终端 `.extrude()` 都在这条路上。下面的例子先给整链金样例与逐图元种类示例
  * （模型该照着写的样子），最后是对象式 `cad.createSketch` 的参数参考。
 *
 * @group 创建
 * @inputs 0
 * @async true
 * @qual ok
 * @name createSketch
 * @returns Shape 平面几何（求解后构面）；`as:'wire'` 时返回外环 1D 曲线。
 * @param params.shapes - 语义图元清单（与 geoms 二选一）。type:SketchShape[] required:false
 * @param params.geoms - 展开后的草图几何（线段/圆/圆弧，与 shapes 二选一）。type:SketchGeom[] required:false
 * @param params.constraints - 草图约束（可空；追加在形状自带约束之后）。type:SketchConstraint[] required:false
 * @param params.as - 产物形态：'face'（默认）构面；'wire' 只交外环 wire。type:'face'|'wire' required:false
 * @param params.plane - 放置目标命名平面（默认 'XY'；如 'XZ' / 'YZ'）。type:string required:false
  * @example
  * // 金样例①：板件带孔，一次出实体（整链一条语句）
  * const plate = cad.beginSketch('XY').rect(60, 40).circle(5, { hole: true }).extrude(10)
  * @example
  * // 金样例②：长圆槽按位置表阵列（sites 是绝对坐标）
  * const plate2 = cad.beginSketch('XY').rect(80, 40).slot(12, 6, { sites: [[-20, 0], [20, 0]], hole: true }).build()
  * @example
  * // 金样例③：草图当扫掠脊柱（as:'wire' 出外环，不能再 extrude）
  * const path = cad.beginSketch('XZ', { as: 'wire' }).moveTo(0, 0).lineTo(80, 0).build()
  * const tube = cad.sweep(section, path)
  * @example
  * // rect — 位置参数 w, d（= { w: 60, d: 40 }；别名 width/height 也认）
  * cad.beginSketch('XY').rect(60, 40).build()
  * @example
  * // roundedRect — w, d, r
  * cad.beginSketch('XY').roundedRect(60, 40, 4).build()          // 四角 R4
  * @example
  * // circle — r，at 是圆心
  * cad.beginSketch('XY').circle(5).build()                       // 圆心 (0,0)
  * cad.beginSketch('XY').circle(5, { at: [20, 0] }).build()      // 圆心 (20,0)
  * cad.beginSketch('XY').circle(3, { hole: true }).build()       // 孔（= mode: 's'）
  * @example
  * // ellipse — rx, ry
  * cad.beginSketch('XY').ellipse(12, 6).build()
  * @example
  * // polygon — 边数 n, 外接圆半径 r（n=6 时顶点朝 +x）
  * cad.beginSketch('XY').polygon(6, 10).build()
  * @example
  * // slot — 直边长度 w, 槽宽 d（两端半圆）
  * cad.beginSketch('XY').slot(20, 5).build()
  * @example
  * // trapezoid — 下底 w, 高 h, 左下底角 a1（度）
  * cad.beginSketch('XY').trapezoid(60, 30, 15).build()
  * @example
  * // line — 两点
  * cad.beginSketch('XY').line([0, 0], [60, 0]).build()
  * @example
  * // polyline — 折线顶点表（相邻段自动接上）
  * cad.beginSketch('XY').polyline([[0, 0], [60, 0], [60, 40]]).build()
  * @example
  * // arc — 圆心 cx, cy, 半径 r, 起始角 a0, 终止角 a1（度，逆时针）
  * cad.beginSketch('XY').arc(0, 0, 10, 0, 90).build()            // 四分之一圆
  * @example
  * // bspline — 控制点表（缺省 3 次）
  * cad.beginSketch('XY').bspline([[0, 0], [20, 10], [40, -10], [60, 0]]).build()
  * @example
  * // point — 单个点（参与约束、不进轮廓）
  * cad.beginSketch('XY').point(10, 10).build()
  * @example
  * // close — 收口紧邻的画笔链（缺省回到链首；也可 close('g0')）
  * cad.beginSketch('XY').moveTo(0, 0).lineTo(60, 0).lineTo(60, 40).close().build()
  * @example
  * const plate = cad.createSketch({
  *   plane: 'XY',
  *   shapes: [
  *     { kind: 'rect', w: 100, d: 60, tag: 'g0' },
  *     { kind: 'circle', r: 10, cx: 30, cy: 20, tag: 'hole', mode: 's' },
  *   ],
  *   constraints: [{ kind: 'length', of: { tag: 'g0.0' }, value: 100 }],
  * })
  * @example
  * const f = cad.createSketch({
  *   geoms: [{ tag:'bottom', kind:'line', x1:0, y1:0, x2:80, y2:3 }],
  *   constraints: [{ kind:'horizontal', of: { tag:'bottom' } }, { kind:'length', of: { tag:'bottom' }, value: 80 }],
  * })
  */
export const createSketch = defineOp({
  name: SKETCH_OP_NAME,
  async brep(params: Record<string, unknown>): Promise<Shape> {
    assertSketchParams(params)
    const p = params as unknown as SketchParams
    // 语法糖归一必须在**角度换算之前**：别名 `startAngle` / `endAngle` 只有在
    // 变成 `a0` / `a1` 之后才会被 `SHAPE_ANGLE_KEYS` 认出来并换算成弧度。
    if (p.shapes) p.shapes = p.shapes.map(normalizeShape)
    // Unit boundary: script-face angles arrive in degrees (angle base unit);
    // library internals work in radians. Mutates the caller's arrays — safe
    // because params are per-execution, never retained by the host.
    anglesToRadians(
      p.shapes as Array<Record<string, unknown>> | undefined,
      p.geoms as Array<Record<string, unknown>> | undefined,
      p.constraints as Array<Record<string, unknown>> | undefined,
    )
    const expansion = p.shapes ? expandShapes(p.shapes) : undefined
    const geoms = expansion ? expansion.geoms : p.geoms!
    // 约束里的句柄引用（A4）：`of: rect.edge(0)` → `{ tag: 'g0.0' }`。字符串 tag 原样通过；
    // 没有 `shapes`（`geoms` 形态）时引用无处可解，`resolveConstraintRefs` 会点名报错。
    const userConstraints = resolveConstraintRefs(p.constraints ?? [], p.shapes ?? [])
    // 判定只看**用户**约束：`expandShapes` 的隐式约束按构造成立，不触发求解。
    // 分叉、构面、选项转发都只在 sketchFaces 一处发生；求解器经工厂惰性装载，
    // 零约束草图永远不会碰 planegcs（也不需要宿主有 wasm 资产）。
    return sketchFaces(geoms, [...(expansion?.constraints ?? []), ...userConstraints], {
      mode: solveModeOf(userConstraints),
      solverFactory: resolveSolver,
      as: p.as,
      plane: p.plane,
      external: p.external,
      expectHoles: (expansion?.subtractRanges.length ?? 0) > 0,
      onDiagnostic: (outcome) => {
        if (DIAGNOSTIC_STATUSES.has(outcome.status)) diagnosticSink?.(outcome)
      },
      onWarning: (w) => warningSink?.(w),
    })
  },
  naming: { kind: 'construct', newFaces: { via: 'explicit', vocab: [] } } as Provenance,
  spec: sketchDimSpec(),
})

/**
 * 模块内的旧名（同一函数对象）。
 *
 * 脚本面的旧键由 `api/api-namespace.ts` 注册（那里才是用户看得见的 `cad.sketch`）；
 * 这个导出只服务于仓库内部仍以 `sketch` 名字 import 的代码，不产出第二份实现。
 *
 * @deprecated use {@link createSketch}.
 */
export const sketch = createSketch