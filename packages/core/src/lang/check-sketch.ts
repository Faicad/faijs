/**
 * check-sketch — `check` 期的草图校验（A6，2026-12-05，设计文档
 * `docs/plans/2026-12-05-sketch-ai-syntax.md` §A6）。
 *
 * ── 为什么要在 check 期校验草图 ─────────────────────────────────────────────
 * 草图是**参数最密集**的 op（13 个 kind、每个一套字段），而 `check` 原本只做语法 +
 * 引用 + 量纲：字段名写错（`{ widht: 60 }`）一路通过，直到执行期才报
 * `E_SKETCHC_SHAPE_BAD_PARAM: rect.w must be a positive number, got undefined` ——
 * 这条消息说的是「缺什么」，从不点出「你写了什么」。A1 让别名与位置参数成为合法写法，
 * A6 才可能给出「你是不是想写 w」这种可执行的修法。
 *
 * ── 不做的事（三条，都是故意的）─────────────────────────────────────────────
 * 1. **不求解**：不 import 求解器、不加载 wasm、不构面。只做字段级与展开级校验
 *    （`normalizeShape` + `expandShapes`，与执行期同一份实现）。
 * 2. **不求值**：参数里有变量/表达式（`HostRef`）就标 dynamic 并跳过该校验，不猜数字。
 * 3. **不看对象式 `cad.sketch({ shapes: [...] })`**：那是已经展开的字面量，字段错误
 *    由执行期同一份 `shapes[]` 校验报出；本模块只补链式 builder 这条「模型最常写、
 *    却完全看不见参数值」的路径。
 */

import type { StatementSummary } from './statement-summary'
import type { HostArg } from './host-arg'
import { isHostRef } from './host-arg'
import {
  acceptedShapeFields,
  expandShapes,
  normalizeShape,
  shapeFromArgs,
  SketchShapeError,
  type SketchShape,
} from '../sketch/shapes'

/** 一条草图诊断（`stage` 由 runtime 补；这里只给内容与定位）。 */
export interface SketchCheckIssue {
  /** 完整错误码 + 文案（与执行期同一批 `E_SKETCHC_*` / `E_SKETCH_BUILDER_*`）。 */
  message: string
  /** 源码行号（1 基）。 */
  line?: number
  /** 语句 id。 */
  stmtId?: string
}

/** `checkSketchStatements` 的产出：诊断 + 给 CLI 的 `sketch:` 行。 */
export interface SketchCheckOutcome {
  /** 图元摘要（`rect 60×40`、`circle r5 (hole)`、`rect ?`），按语句顺序。 */
  shapes: string[]
  issues: SketchCheckIssue[]
}

/** builder 上不属于「图元」的方法（调用它们不该被报成未知方法）。 */
const BUILDER_NON_SHAPE_METHODS: ReadonlySet<string> = new Set([
  'build', 'extrude', 'constraint', 'moveTo', 'lineTo', 'arcTo',
])

/** 图元种类名（与 builder 的 `SKETCH_BUILDER_KINDS` 同表；本地复制避免 lang → builder 的循环 import）。 */
const SKETCH_SHAPE_KINDS: ReadonlySet<string> = new Set([
  'rect', 'roundedRect', 'circle', 'ellipse', 'polygon', 'slot', 'trapezoid',
  'line', 'polyline', 'arc', 'bspline', 'point', 'close',
])

/** 图元方法返回的引用视图上的句柄访问器（`let c = r.corner(0)`）。 */
const BUILDER_HANDLE_METHODS: ReadonlySet<string> = new Set([
  'corner', 'edge', 'center', 'radius', 'start', 'end', 'mid', 'vertex',
])

/** 「值不可静态折叠」的哨兵（参数里有变量/表达式/嵌套调用）。 */
const DYNAMIC = Symbol('dynamic')

/**
 * 把 `HostArg` 递归还原成字面量；任一位置是引用就返回 {@link DYNAMIC}。
 *
 * @param arg - host-visible argument value.
 * @returns the literal value, or the DYNAMIC sentinel.
 */
function literalOf(arg: HostArg | undefined): unknown {
  if (arg === undefined) return undefined
  if (isHostRef(arg)) return DYNAMIC
  if (Array.isArray(arg)) {
    const out: unknown[] = []
    for (const v of arg) {
      const lit = literalOf(v as HostArg)
      if (lit === DYNAMIC) return DYNAMIC
      out.push(lit)
    }
    return out
  }
  if (typeof arg === 'object' && arg !== null) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(arg as Record<string, HostArg>)) {
      const lit = literalOf(v)
      if (lit === DYNAMIC) return DYNAMIC
      out[k] = lit
    }
    return out
  }
  return arg
}

/** 把一个成员调用语句的实参还原成 `shapeFromArgs` 要的实参序列（动态则 undefined）。 */
function callArgsOf(line: StatementSummary): unknown[] | undefined {
  const args: unknown[] = []
  for (const p of line.positional) {
    const lit = literalOf(p)
    if (lit === DYNAMIC) return undefined
    args.push(lit)
  }
  const optionKeys = Object.keys(line.args ?? {})
  if (optionKeys.length > 0) {
    const opts: Record<string, unknown> = {}
    for (const key of optionKeys) {
      const lit = literalOf(line.args[key])
      if (lit === DYNAMIC) return undefined
      opts[key] = lit
    }
    args.push(opts)
  }
  return args
}

/**
 * Damerau-Levenshtein 距离（相邻换位算 1，只用于「你是不是想写 X」，输入都很短）。
 *
 * 为什么带换位：模型最常犯的正是 `hegith` / `widht` 这种相邻字母颠倒——纯 Levenshtein
 * 会把它算成 4，于是最该给的修法反而给不出来。
 */
function editDistance(a: string, b: string): number {
  const rows = a.length + 1
  const cols = b.length + 1
  const dp: number[][] = Array.from({ length: rows }, (_, i) =>
    Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  )
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      dp[i]![j] = Math.min(dp[i - 1]![j]! + 1, dp[i]![j - 1]! + 1, dp[i - 1]![j - 1]! + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        dp[i]![j] = Math.min(dp[i]![j]!, dp[i - 2]![j - 2]! + 1)
      }
    }
  }
  return dp[a.length]![b.length]!
}

/**
 * 未知字段的诊断文案（含修法）。
 *
 * @param kind - shape kind (`rect` …).
 * @param field - the unknown field name the author wrote.
 * @returns `E_SKETCHC_SHAPE_UNKNOWN_FIELD` message with a suggestion and the accepted list.
 */
function unknownFieldMessage(kind: string, field: string): string {
  const accepted = acceptedShapeFields(kind as SketchShape['kind'])
  const lower = field.toLowerCase()
  const ranked = accepted
    .map((name) => ({ name, d: editDistance(name.toLowerCase(), lower) }))
    .sort((a, b) => a.d - b.d)
  const best = ranked[0]
  const guess = best !== undefined && best.d <= Math.max(1, Math.floor(field.length / 3)) ? best.name : undefined
  const hint = guess !== undefined && guess !== field ? ` — did you mean "${guess}"?` : ''
  return (
    `E_SKETCHC_SHAPE_UNKNOWN_FIELD: ${kind}: unknown field "${field}"${hint} ` +
    `(accepted: ${accepted.join(' | ')})`
  )
}

/** 数字格式化（摘要用）：整数字面量不带小数点。 */
function num(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)))
}

/**
 * 一条图元的摘要（`rect 60×40`、`circle r5 (hole)`）——CLI 的 `sketch:` 行用它。
 *
 * @param shape - normalized shape entry.
 * @returns a one-line description.
 */
function describeShape(shape: SketchShape): string {
  const at = 'cx' in shape && ((shape.cx ?? 0) !== 0 || (shape.cy ?? 0) !== 0)
    ? ` @(${num(shape.cx ?? 0)},${num(shape.cy ?? 0)})`
    : ''
  const hole = ('mode' in shape && shape.mode === 's') || ('construction' in shape && shape.construction === true)
    ? (shape.mode === 's' ? ' (hole)' : ' (construction)')
    : ''
  switch (shape.kind) {
    case 'rect': return `rect ${num(shape.w)}×${num(shape.d)}${at}${hole}`
    case 'roundedRect': return `roundedRect ${num(shape.w)}×${num(shape.d)} r${num(shape.r)}${at}${hole}`
    case 'circle': return `circle r${num(shape.r)}${at}${hole}`
    case 'ellipse': return `ellipse ${num(shape.rx)}×${num(shape.ry)}${at}${hole}`
    case 'polygon': return `polygon n${num(shape.n)} r${num(shape.r)}${at}${hole}`
    case 'slot': return `slot ${num(shape.w)}×${num(shape.d)}${at}${hole}`
    case 'trapezoid': return `trapezoid ${num(shape.w)}×${num(shape.h)}${at}${hole}`
    case 'line': return `line (${num(shape.from[0])},${num(shape.from[1])})→(${num(shape.to[0])},${num(shape.to[1])})`
    case 'polyline': return `polyline ${shape.pts.length} pts`
    case 'arc': return `arc r${num(shape.r)} @(${num(shape.cx)},${num(shape.cy)})`
    case 'bspline': return `bspline ${shape.pts.length} pts`
    case 'point': return `point (${num(shape.x)},${num(shape.y)})`
    case 'close': return 'close'
  }
}

/**
 * 校验一个链式 builder 的图元语句（纯函数：不求解、不求值、不碰内核）。
 *
 * 三种输入形态的处理：
 * - 全部字面量 → 逐条 `shapeFromArgs` + `normalizeShape`（字段级），再把累积清单交给
 *   `expandShapes`（跨图元：tag 重复、`close` 链、句柄引用）——**增量**展开，出错语句
 *   就是刚加的那一条，行号因此准确；
 * - 任一图元含变量/表达式 → 该 builder 只做字段级校验（数量与坐标都可能变，不猜）；
 * - `receiver` 指向的变量不是 `beginSketch` 的产物 → 一律不看（别的对象的 `circle(...)`）。
 *
 * @param lines - statement summaries from metadata extraction (statement order).
 * @returns digest lines for `sketch:` plus issues for `check` to fail on.
 */
export function checkSketchStatements(lines: readonly StatementSummary[]): SketchCheckOutcome {
  const shapes: string[] = []
  const issues: SketchCheckIssue[] = []

  /** builder 变量 → 已接受的图元（含 dynamic 标记）；用于增量展开。 */
  const builders = new Map<string, { shapes: SketchShape[]; dynamic: boolean }>()

  for (const line of lines) {
    if (line.local === true || line.packageName !== undefined) continue

    // ① `let sk = cad.beginSketch(...)`：登记 builder 变量。
    if (line.namespace === undefined && line.callee === 'beginSketch') {
      for (const out of line.outputs) builders.set(String(out), { shapes: [], dynamic: false })
      continue
    }

    const receiver = line.receiver
    if (receiver === undefined) continue
    const bucket = builders.get(String(receiver))
    if (bucket === undefined) continue

    // ② 非图元方法：`build` / `extrude` / `constraint` / 游标 / 句柄访问器都放行。
    if (BUILDER_NON_SHAPE_METHODS.has(line.callee) || BUILDER_HANDLE_METHODS.has(line.callee)) continue

    // ③ 未知方法名（`sk.rectt(60, 40)`）：check 期就点出来，而不是等执行期。
    if (!SKETCH_SHAPE_KINDS.has(line.callee)) {
      issues.push({
        message:
          `E_SKETCH_BUILDER_UNKNOWN: "${line.callee}" is not a sketch builder method ` +
          `(shapes: ${[...SKETCH_SHAPE_KINDS].join(' | ')}; also build / extrude / constraint / moveTo / lineTo / arcTo)`,
        line: line.line,
        stmtId: String(line.id),
      })
      continue
    }

    const args = callArgsOf(line)
    const kind = line.callee as SketchShape['kind']
    if (args === undefined) {
      // 参数含变量/表达式：只记一条「算不出来」的摘要，跳过校验（不猜）。
      bucket.dynamic = true
      shapes.push(`${line.callee} ?`)
      continue
    }

    let entry: Record<string, unknown>
    try {
      entry = shapeFromArgs(kind, args)
    } catch (err) {
      issues.push({ message: errorMessage(err), line: line.line, stmtId: String(line.id) })
      continue
    }
    // 字段白名单（执行期故意不查，check 期查——这正是修法能给出的地方）。
    let unknown: SketchCheckIssue | undefined
    for (const field of Object.keys(entry)) {
      if (field === 'kind') continue
      if (acceptedShapeFields(kind).includes(field)) continue
      unknown = { message: unknownFieldMessage(kind, field), line: line.line, stmtId: String(line.id) }
      break
    }
    if (unknown !== undefined) {
      issues.push(unknown)
      continue
    }

    let shape: SketchShape
    try {
      shape = normalizeShape(entry)
    } catch (err) {
      issues.push({ message: errorMessage(err), line: line.line, stmtId: String(line.id) })
      continue
    }

    bucket.shapes.push(shape)
    shapes.push(describeShape(shape))

    // 增量展开：跨图元的错（重复 tag、close 无链、句柄引用越界）落在**这一条**上。
    if (!bucket.dynamic) {
      try {
        expandShapes(bucket.shapes)
      } catch (err) {
        issues.push({ message: errorMessage(err), line: line.line, stmtId: String(line.id) })
        // 已经报过的清单不再重复展开（后面的语句会连锁报同一个错）。
        bucket.dynamic = true
      }
    }
  }

  return { shapes, issues }
}

/** 取错误文案（`SketchShapeError` 已带 `E_SKETCHC_*` 前缀）。 */
function errorMessage(err: unknown): string {
  if (err instanceof SketchShapeError) return err.message
  return err instanceof Error ? err.message : String(err)
}
