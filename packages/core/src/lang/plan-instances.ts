/**
 * plan-instances — `check` 期从语句摘要里数「这批草图图元各几个」（P3）。
 *
 * ── 为什么要有它 ────────────────────────────────────────────────────────────
 * `check` 只做语法 + 引用 + 量纲，实例数要等 `run` 完看名册——「这批孔是不是 4 个」
 * 这种与图纸 `count` 对账的问题，错误发现晚一步。语句摘要里**已经有**参数
 * （`positional: HostArg[]` / `args: Record<string, HostArg>`），所以不需要新解析器，
 * 只需要一个深走折叠函数。
 *
 * ── 不猜值 ─────────────────────────────────────────────────────────────────
 * 只折叠**字面量**：任一因子是 `HostRef`（变量/参数/嵌套调用/表达式）就标
 * `dynamic: true` 且**不填 count**（由 runtime 发 `W_PATTERN_COUNT_DYNAMIC` 警告）。
 * 不做表达式求值（`count: 2*2` → dynamic）、不做跨文件常量解析——编一个数字比
 * 不报更贵（会与图纸悄悄对齐）。
 *
 * 只看两类语句（白名单，其余一律不看）：
 * 1. 对象式 `cad.createSketch({ shapes: [...] })`（旧名 `cad.sketch` 是别名，同样计数）；
 * 2. 链式 builder 成员调用（`sk.rect({...})`，见 P2 `cad.beginSketch`）——按 `receiver`
 *    归并到同一个 builder，条目顺序 = 语句顺序。
 */

import type { StmtId } from '../identity'
import type { StatementSummary } from './statement-summary'
import type { HostArg } from './host-arg'
import { isHostRef } from './host-arg'
import { staticArgsOf } from './static-args'
import { shapeFromArgs } from '../sketch/shapes'
import { SKETCH_OP_NAME, SKETCH_OP_ALIASES } from '../sketch/op-names'
import { PATTERN_TAG_KEYS } from '../sketch/pattern-spec'

/** 对象式草图语句的 callee 白名单：规范名 + 旧名别名（同一可调用体，见 `sketch/op-names.ts`）。 */
const SKETCH_OBJECT_CALLEES: ReadonlySet<string> = new Set([SKETCH_OP_NAME, ...SKETCH_OP_ALIASES])

/** 一个图元种类在本次脚本里的实例数（`check` 期能算出的部分）。 */
export interface PlanInstance {
  /** 产生该条目的语句 id（对象式 = sketch 语句；链式 = 该成员调用语句）。 */
  shapeId: StmtId
  /** 图元种类（= `shapes[].kind` / builder 方法名，逐字）。 */
  kind: string
  /** 实例数；`dynamic:true` 时缺省。 */
  count?: number
  /** 数量来自变量/表达式，`check` 算不出来（不编数）。 */
  dynamic?: true
}

/** 草图的 13 个图元种类（builder 方法名与 `shapes[].kind` 同一张表）。 */
const SKETCH_KINDS: ReadonlySet<string> = new Set([
  'rect', 'roundedRect', 'circle', 'ellipse', 'polygon', 'slot', 'trapezoid',
  'line', 'polyline', 'arc', 'bspline', 'point', 'close',
])

/** 纯对象判定（数组/Null 不算）。 */
function isPlainObject(a: unknown): a is Record<string, unknown> {
  return a !== null && typeof a === 'object' && !Array.isArray(a)
}

/** 一个图元条目的折叠结果（`dynamic` 时无 count）。 */
type Folded = { kind: string; count: number } | { kind: string; dynamic: true }

/**
 * 折叠单个图元条目（对象式 `shapes[i]` 或链式参数对象）。
 *
 * @param entry - the shape entry argument (object literal, or a host reference).
 * @returns the folded kind + count, or a dynamic marker when a factor is not a literal.
 */
function foldEntry(entry: HostArg): Folded {
  // 注意顺序：HostRef（`{kind:'var-ref'}` 等）本身也是 plain object，必须先判引用形态，
  // 否则会把 `kind:'var-ref'` 当成图元种类、把数量当成 1。
  if (isHostRef(entry) || !isPlainObject(entry)) {
    // 引用变量（`shapes:[s]`）或嵌套调用：种类与数量都不可知（不猜）。
    return { kind: typeof entry === 'string' ? entry : 'shape', dynamic: true }
  }
  const rawKind = entry.kind
  const kind = typeof rawKind === 'string' && rawKind !== '' ? rawKind : 'shape'

  // 1) 实例排布（pattern）：linear/polar → count；grid → x.count*y.count。
  //    字段形状以 `sketch/shapes.ts#planInstances` 为准（`mode` + `x/y` 子对象）；
  //    标签槽的三个别名（`mode` / `kind` / `type`）同义（G4），check 期必须与运行时
  //    同判，否则同一段代码"跑出来 6 个圆、算出来 1 个"。
  let count = 1
  const pattern = entry.pattern
  if (pattern !== undefined) {
    if (isHostRef(pattern) || !isPlainObject(pattern)) return { kind, dynamic: true }
    const tagValue = PATTERN_TAG_KEYS
      .map((k) => pattern[k])
      .find((v) => v !== undefined)
    const mode = typeof tagValue === 'string' ? tagValue.toLowerCase() : tagValue
    if (mode === 'linear' || mode === 'polar') {
      const n = pattern.count
      if (isHostRef(n) || typeof n !== 'number') return { kind, dynamic: true }
      count = n
    } else if (mode === 'grid') {
      const x = pattern.x
      const y = pattern.y
      if (!isPlainObject(x) || !isPlainObject(y)) return { kind, dynamic: true }
      const cx = x.count
      const cy = y.count
      if (isHostRef(cx) || isHostRef(cy) || typeof cx !== 'number' || typeof cy !== 'number') {
        return { kind, dynamic: true }
      }
      count = cx * cy
    } else {
      // 未知 mode（含 `mode` 缺失）：不猜（数量不可知）。
      return { kind, dynamic: true }
    }
  }

  // 1b) 位置表（sites）：`[[x,y], …]` 的**长度**即实例数；条目内容不影响计数。
  const sites = entry.sites
  if (sites !== undefined) {
    if (isHostRef(sites) || !Array.isArray(sites)) return { kind, dynamic: true }
    count = sites.length
  }

  // 2) overrides：`[{ index, skip: true }, …]` 里的字面量跳过项从总数里扣（下标不回收）。
  const overrides = entry.overrides
  if (overrides !== undefined) {
    if (isHostRef(overrides) || !Array.isArray(overrides)) return { kind, dynamic: true }
    let skipped = 0
    for (const value of overrides as HostArg[]) {
      if (isHostRef(value) || !isPlainObject(value)) return { kind, dynamic: true }
      const skip = value.skip
      if (skip === undefined || skip === false) continue
      if (isHostRef(skip) || typeof skip !== 'boolean') return { kind, dynamic: true }
      skipped++
    }
    count = Math.max(0, count - skipped)
  }

  return { kind, count }
}

/**
 * 把一条链式成员调用的实参装成图元条目（逐个字段折叠字面量）。
 *
 * 位置参数与尾随选项对象交给 `shapeFromArgs`（与执行期同一张顺序表，唯一声明），
 * 因此 `sk.rect(60, 40)` 与 `sk.rect({ w: 60, d: 40 })` 折叠出同一个条目。只有**决定个数**
 * 的字段算不出来时才放弃：位置参数本身是引用，或 `sites` / `pattern` 是引用
 * （`{ at: r.corner(2) }` 这种只影响位置的引用不影响个数，摘掉即可）。
 * 装配不起来（参数本身不合法）也返回 undefined——不猜。
 *
 * @param line - the builder member-call statement summary.
 * @param kind - shape kind (= method name).
 * @returns the shape entry when the count is statically known, otherwise undefined.
 */
function entryOfCall(line: StatementSummary, kind: string): HostArg | undefined {
  const { args, dynamicFields, opaque } = staticArgsOf(line)
  if (opaque) return undefined
  if (dynamicFields.includes('sites') || dynamicFields.includes('pattern')) return undefined
  try {
    return shapeFromArgs(kind as Parameters<typeof shapeFromArgs>[0], args) as unknown as HostArg
  } catch {
    return undefined
  }
}

/**
 * 从语句摘要数出草图实例（形状种类 → 个数）。
 *
 * 白名单：对象式 `createSketch` 调用（含旧名 `sketch` 别名）、13 个 builder 成员调用
 * （`receiver` 非空）。其余语句一律不看（别的 op 的实例数不是「图纸上的孔」）。
 *
 * @param lines - statement summaries from metadata extraction (statement order).
 * @returns per-entry instance counts in statement order (empty when no sketch statements).
 */
export function planInstances(lines: readonly StatementSummary[]): PlanInstance[] {
  const out: PlanInstance[] = []
  // 链式 builder 的归并桶：receiver → 该 builder 已折叠的条目（条目内保持语句顺序）。
  const builders = new Map<string, PlanInstance[]>()
  const builderOrder: string[] = []

  for (const line of lines) {
    if (line.local === true || line.packageName !== undefined) continue
    const isDefaultNs = line.namespace === undefined

    // ① 对象式：cad.createSketch({ shapes: [...] })（旧名 cad.sketch 是别名）
    if (isDefaultNs && SKETCH_OBJECT_CALLEES.has(line.callee)) {
      const shapes = line.args.shapes
      if (shapes === undefined) continue
      if (isHostRef(shapes) || !Array.isArray(shapes)) {
        out.push({ shapeId: line.id, kind: 'sketch', dynamic: true })
        continue
      }
      for (const entry of shapes as HostArg[]) {
        const folded = foldEntry(entry)
        out.push(
          'dynamic' in folded
            ? { shapeId: line.id, kind: folded.kind, dynamic: true }
            : { shapeId: line.id, kind: folded.kind, count: folded.count },
        )
      }
      continue
    }

    // ② 链式：sk.rect({ w, d })，按 receiver 归并到该 builder。
    if (line.receiver !== undefined && SKETCH_KINDS.has(line.callee)) {
      // A1（2026-12-05）之后位置参数是主写法：`sk.rect(60, 40)` 的 `positional[0]` 是
      // 数字而不是对象，直接 fold 会退化成 `?`。先用与执行期同一张顺序表
      // (`shapeFromArgs`) 把实参装成条目，装配不了（含变量/表达式）才标 dynamic。
      const entry = entryOfCall(line, line.callee)
      const folded: Folded = entry === undefined
        ? { kind: line.callee, dynamic: true }
        : foldEntry(entry)
      // 方法名即种类（参数对象里的 kind 只是兜底），逐字以 callee 为准。
      const instance: PlanInstance = 'dynamic' in folded
        ? { shapeId: line.id, kind: line.callee, dynamic: true }
        : { shapeId: line.id, kind: line.callee, count: folded.count }
      const key = String(line.receiver)
      const bucket = builders.get(key)
      if (bucket) bucket.push(instance)
      else {
        builders.set(key, [instance])
        builderOrder.push(key)
      }
      continue
    }
  }

  // builder 的条目按「该 builder 首次出现的语句顺序」追加，块内保持语句顺序。
  for (const key of builderOrder) out.push(...builders.get(key)!)

  return out
}

/**
 * 动态数量的警告文案（runtime 在 `CheckResult.warnings` 里发）。
 *
 * @param line - 语句的源码行号（1 基）。
 * @returns the stable warning line.
 */
export function dynamicCountWarning(line: number): string {
  return (
    `W_PATTERN_COUNT_DYNAMIC: instance count is dynamic (sketch line ${line}: ` +
    `pattern count comes from a variable) — check cannot count it`
  )
}
