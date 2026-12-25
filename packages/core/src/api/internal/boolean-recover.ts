/**
 * boolean-recover — 布尔体检命中后的确定性恢复阶梯（两条布尔路径共用）
 *
 * ## 为什么是「固定阶梯、结果驱动」
 *
 * OCCT 的 BOP 在共面 / 仅面接触 / 微小重叠的退化接触上**不报错只给坏几何**
 * （负体积、吞输入、空壳）。`boolean-guard` 在出口用体积/包围盒/包含关系拦住它；
 * 本模块只负责「拦住之后怎么办」：
 *
 * 1. `explode-solids`  — compound/compsolid 输入拆成 solid 成员重算（discs.stl
 *    逆向盘实测有效：compound→solid 层级上稳定翻车，内层 solid 正常）；
 * 2. `unify-inputs`    — 输入做 `unifySameDomain` 后重算（共享子域的布尔产物
 *    再次布尔时，裸 cut 失败、unify 输入后成功）；
 * 3. `grouped-boolean` — 一次成组布尔：union 走 `kernel.fuseAll`（N 输入一次合并），
 *    cut/common 走 occt 原生 `booleanOp`（args 一组、tools 成组）；
 * 4. `fuzzy-*`         — 固定极小 `BOOLEAN_AUTO_FUZZY = 1e-6`（模型单位）的 occt
 *    成组布尔重算；**仅当调用方未显式给 `fuzzyValue` / `glue` 时启用**。
 *
 * 规则（为什么不做接触类型预分类）：
 * - 顺序与容差固定、无随机扰动；不做「共面/微小重叠」预判（带容差几何判定本身
 *   不可靠且成本高，误判要么不触发要么改动合法几何）；
 * - 每一级结果都过同一 `guardBooleanReport` 复检，任何一级通过 `report.ok` 即采纳
 *   并停止（与既有 P0-2 契约一致：恢复后的 isValid=false 由出口
 *   `finalizeBooleanHealth(requireValid=true)` 显式拒绝，不静默交付）；
 * - 全败时回到调用方主报告抛既有错误码，错误 `details.attempts` 记录每一级结果；
 * - 走恢复成功会发 `W_BOOLEAN_AUTO_RECOVERED`（按 op+method 去重），如实说明
 *   面演化 / roleTable 丢失。
 *
 * 「正确行为是默认，不是选项」：主路径体检通过时不进入本模块，行为逐位不变。
 */

import type { Shape } from '../../shape/types'
import type { BrepHandle } from '../../brep/engine/types'
import { brepOf, fromBrep } from '../../shape'
import { solidToShape } from '../../brep/brep-ops'
import { getOcctBrepApi } from '../../brep/handle-bridge'
import { reportRuntimeNoticeOnce } from '../../runtime-state'
import { assertBooleanGuard, guardBooleanReport, type BooleanGuardKind, type BooleanGuardReport } from './boolean-guard'
import { OpError } from './result-unwrap'

/** 自动容差级固定容差（模型单位，mm）：与既有错误提示 `fuzzyValue: 1e-6` 对齐。 */
export const BOOLEAN_AUTO_FUZZY = 1e-6

/**
 * 自动恢复的几何复杂度预算（输入面数总和）。
 *
 * 实测：高面数 NURBS 装配（如 296 面叶片 + 33 面盘体）上 `unifySameDomain` / fuzzy
 * 成组布尔可能卡住数分钟；恢复阶梯针对的共面/微小重叠 band、孔阵列都是低面数
 * 几何。超过预算的输入跳过 R2–R4 并在 attempts 记 skipped；R1 仅在单 solid 容器
 * 拆成等量输入时保留（如 nb→solid 的体检恢复），多 solid 容器拆分导致操作数增多、
 * 高面数重算会被放大，超过预算时同样记 skipped。
 */
const MAX_AUTO_RECOVERY_FACES = 128

/** 可拆的容器类型（只有它们带「壳」）。 */
const CONTAINER_TYPES = new Set(['compound', 'compsolid'])

/** 恢复阶梯的方法标识。 */
export type BooleanRecoveryMethod =
  | 'explode-solids'
  | 'unify-inputs'
  | 'grouped-boolean'
  | 'fuzzy-fuse'
  | 'fuzzy-cut'
  | 'fuzzy-common'
  | 'fix-shape'

/** 一条尝试记录（进 notice 与失败错误 details.attempts）。 */
export interface BooleanRecoveryAttempt {
  method: 'primary' | BooleanRecoveryMethod
  outcome: 'ok' | 'throw' | 'guard-failed' | 'skipped'
  reasons?: string[]
  message?: string
}

/** 共享恢复驱动的输入上下文。 */
export interface BooleanRecoveryContext {
  /** op 标签（进 notice/错误）：`boolean/union` / `boolean/subtract` / `boolean/cut` 等。 */
  op: string
  /** 内核算子口径（体检用）。 */
  kind: BooleanGuardKind
  /** 原始输入（cut 下第一个是 base）。 */
  inputs: Shape[]
  /** 单次干净主尝试（不得内部再重试）。 */
  rerun: (shapes: Shape[]) => Shape
  /**
   * 一次成组尝试；返回 `undefined` 表示该引擎/该级不提供成组路径（记为 skipped）。
   * `fuzzyValue` 缺省 = 普通成组；给出 = 带该容差的成组布尔（仅 occt）。
   */
  grouped?: (shapes: Shape[], kind: BooleanGuardKind, fuzzyValue?: number) => Shape | undefined
  /** 是否允许自动容差级（调用方未显式给 fuzzyValue / glue 才为 true）。 */
  autoFuzzy: boolean
}

/** 共享驱动的结果。 */
export interface BooleanGuardedOutcome {
  result: Shape
  report: BooleanGuardReport | undefined
  recovered: boolean
  method?: BooleanRecoveryMethod
  attempts: BooleanRecoveryAttempt[]
}

/**
 * 把 inputs 里的 compound/compsolid 替换成其 solid 成员；其余原样保留。
 *
 * @param inputs - 布尔的输入 Shape 列表。
 * @returns 替换后的列表，以及是否真的发生了替换（`changed=false` ⇒ 调用方不必重算）。
 */
export function explodeCompoundSolids(inputs: Shape[]): { shapes: Shape[]; changed: boolean } {
  const kernel = getOcctBrepApi()
  const out: Shape[] = []
  let changed = false
  for (const s of inputs) {
    const h = brepOf(s) as BrepHandle | undefined
    if (h === undefined) {
      out.push(s)
      continue
    }
    let type = ''
    try {
      type = String(kernel.shapeType(h)).toLowerCase()
    } catch {
      // 引擎无 shapeType：不拆（不猜）。
    }
    if (!CONTAINER_TYPES.has(type)) {
      out.push(s)
      continue
    }
    let subs: BrepHandle[]
    try {
      subs = kernel.getSubShapes(h, 'solid')
    } catch {
      subs = []
    }
    if (subs.length === 0) {
      out.push(s)
      continue
    }
    changed = true
    for (const sub of subs) {
      out.push(fromBrep(solidToShape(kernel, sub), { solid: sub }))
    }
  }
  return { shapes: out, changed }
}

/**
 * 判断一个 Shape 是否 compound/compsolid（引擎不支持时视为否，不猜）。
 * @param shape - 待判定的 Shape。
 * @returns 是 compound/compsolid 时为 true，否则 false。
 */
export function isContainerShape(shape: Shape): boolean {
  const h = brepOf(shape) as BrepHandle | undefined
  if (h === undefined) return false
  try {
    return CONTAINER_TYPES.has(String(getOcctBrepApi().shapeType(h)).toLowerCase())
  } catch {
    return false
  }
}

/** 恢复重算用到的布尔选项最小结构（避免反向 import boolean-op 造成循环）。 */
export interface RecoveryBooleanOptions {
  glue?: 0 | 1 | 2
  fuzzyValue?: number
  simplifyAngularTolerance?: number
  clearance?: number
}

/**
 * 给恢复重算准备的内核选项：只留 glue / fuzzy / simplify / clearance。
 * `fuzzyValue` 传入时覆盖原选项（自动容差级专用）。
 * @param options - 调用方布尔选项（可为空）。
 * @param fuzzyValue - 自动容差级给定的容差；给出时覆盖原 fuzzyValue。
 * @returns 只含恢复重算需要的选项字段。
 */
export function kernelOptionsForRecovery(
  options: RecoveryBooleanOptions | undefined,
  fuzzyValue?: number,
): RecoveryBooleanOptions {
  const out: RecoveryBooleanOptions = {}
  if (options?.glue !== undefined) out.glue = options.glue
  if (options?.simplifyAngularTolerance !== undefined) {
    out.simplifyAngularTolerance = options.simplifyAngularTolerance
  }
  if (options?.clearance !== undefined) out.clearance = options.clearance
  const fuzzy = fuzzyValue ?? options?.fuzzyValue
  if (fuzzy !== undefined) out.fuzzyValue = fuzzy
  return out
}

/** 输入总面数（无法统计时返回 undefined，按「不超预算」处理）。 */
function totalInputFaces(kernel: ReturnType<typeof getOcctBrepApi>, shapes: Shape[]): number | undefined {
  let total = 0
  for (const s of shapes) {
    const h = brepOf(s) as BrepHandle | undefined
    if (h === undefined) continue
    try {
      total += kernel.subShapeCount(h, 'face')
    } catch {
      try {
        total += kernel.getSubShapes(h, 'face').length
      } catch {
        return undefined
      }
    }
  }
  return total
}

/** 恢复方法标识（fuzzy 按 kind 分名）。 */
function fuzzyMethod(kind: BooleanGuardKind): BooleanRecoveryMethod {
  return kind === 'fuse' ? 'fuzzy-fuse' : kind === 'cut' ? 'fuzzy-cut' : 'fuzzy-common'
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 统一恢复成功告警（op + method 去重，避免阵列/循环刷屏）。 */
function notifyRecovered(op: string, method: BooleanRecoveryMethod): void {
  const fuzzy = method.startsWith('fuzzy-')
  reportRuntimeNoticeOnce(
    `boolean:auto-recovered:${op}:${method}`,
    `[faijs] ${op}: 主布尔结果未通过体检，已用「${method}」重算成功` +
      `（丢失面演化/roleTable${fuzzy ? `，fuzzyValue=${BOOLEAN_AUTO_FUZZY}` : ''}）`,
    { code: 'W_BOOLEAN_AUTO_RECOVERED', op, details: { method } },
  )
}

/** 对输入做 unifySameDomain，返回包好的 Shape 与需要释放的临时句柄。 */
function unifyInputShapes(inputs: Shape[]): { shapes: Shape[]; temps: BrepHandle[] } {
  const kernel = getOcctBrepApi()
  const shapes: Shape[] = []
  const temps: BrepHandle[] = []
  try {
    for (const s of inputs) {
      const h = brepOf(s) as BrepHandle | undefined
      if (h === undefined) {
        // 无句柄（非 BREP）不猜：保留原样交给 rerun。
        shapes.push(s)
        continue
      }
      const u = kernel.unifySameDomain(h) as BrepHandle
      temps.push(u)
      shapes.push(fromBrep(solidToShape(kernel, u), { solid: u }))
    }
  } catch (err) {
    for (const t of temps) {
      try { kernel.release(t) } catch { /* 已释放 */ }
    }
    throw err
  }
  return { shapes, temps }
}

/**
 * 共享布尔出口驱动：主尝试 → 体检 → （抛错或体检未过）固定恢复阶梯 → 复检 → 全败抛错。
 *
 * 返回的 `recovered=true` 时调用方须以 `finalizeBooleanHealth(..., requireValid=true)`
 * 收口（与既有恢复契约一致）。
 *
 * @param ctx - 恢复上下文（主尝试 / 成组回调 / 容差权限）。
 * @returns 采纳的结果与体检报告（recovered=false 表示主路径直接通过）。
 */
export function runGuardedBoolean(ctx: BooleanRecoveryContext): BooleanGuardedOutcome {
  const attempts: BooleanRecoveryAttempt[] = []
  const kernel = getOcctBrepApi()

  const guardOf = (shapes: Shape[], result: Shape): BooleanGuardReport | undefined => {
    const handles: BrepHandle[] = []
    for (const s of shapes) {
      const h = brepOf(s) as BrepHandle | undefined
      if (h === undefined) return undefined
      handles.push(h)
    }
    const rh = brepOf(result) as BrepHandle | undefined
    if (handles.length < 2 || rh === undefined) return undefined
    return guardBooleanReport(kernel, ctx.kind, handles, rh)
  }

  // ── primary 单次干净尝试 ────────────────────────────────────────────────
  let primaryResult: Shape | undefined
  let primaryReport: BooleanGuardReport | undefined
  let primaryError: unknown
  try {
    primaryResult = ctx.rerun(ctx.inputs)
    primaryReport = guardOf(ctx.inputs, primaryResult)
    if (primaryReport === undefined || primaryReport.ok) {
      attempts.push({ method: 'primary', outcome: 'ok' })
      // Conditional fixShape rung: only when the guard passed but BRepCheck flagged
      // isValid=false. Keeps volume/solid-count invariants; adopts only a fully
      // valid repaired shape, otherwise the primary result is returned untouched.
      if (primaryReport !== undefined && primaryReport.valid === false) {
        const fixed = tryFixShape(primaryResult, primaryReport)
        if (fixed !== undefined) {
          return { result: fixed.result, report: fixed.report, recovered: true, method: 'fix-shape', attempts }
        }
      }
      return { result: primaryResult, report: primaryReport, recovered: false, attempts }
    }
    attempts.push({ method: 'primary', outcome: 'guard-failed', reasons: primaryReport.reasons })
  } catch (err) {
    primaryError = err
    attempts.push({ method: 'primary', outcome: 'throw', message: errorMessage(err) })
  }

  /**
   * 跑一级候选：抛错/返回 undefined 的 skipped 分别记录；结果复检通过才采纳。
   */
  const tryRung = (
    method: BooleanRecoveryMethod,
    shapes: Shape[],
    run: () => Shape | undefined,
  ): BooleanGuardedOutcome | undefined => {
    let candidate: Shape | undefined
    try {
      candidate = run()
    } catch (err) {
      attempts.push({ method, outcome: 'throw', message: errorMessage(err) })
      return undefined
    }
    if (candidate === undefined) {
      attempts.push({ method, outcome: 'skipped', message: 'not supported on this engine/kind' })
      return undefined
    }
    const releaseRejected = (): void => {
      const ch = brepOf(candidate as Shape) as BrepHandle | undefined
      if (ch === undefined) return
      for (const s of shapes) {
        if (brepOf(s) === ch) return
      }
      try { kernel.release(ch) } catch { /* 已释放 */ }
    }
    const report = guardOf(shapes, candidate)
    if (report === undefined) {
      attempts.push({ method, outcome: 'guard-failed', reasons: ['guard unavailable: missing BREP handles'] })
      releaseRejected()
      return undefined
    }
    if (!report.ok) {
      attempts.push({ method, outcome: 'guard-failed', reasons: report.reasons })
      releaseRejected()
      return undefined
    }
    attempts.push({ method, outcome: 'ok' })
    notifyRecovered(ctx.op, method)
    return { result: candidate, report, recovered: true, method, attempts }
  }

  /**
   * fix-shape 级（仅当主结果体检通过但 `isValid=false` 时尝试）：
   * 用内核 `fixShape` 修一次，只有修复后 `isValid===true`、solid 数不变、体积相对
   * 变化 ≤1e-4、体检仍通过时才采纳；否则丢弃并保持主结果不变。
   */
  function tryFixShape(
    primary: Shape,
    report0: BooleanGuardReport,
  ): { result: Shape; report: BooleanGuardReport } | undefined {
    const rh = brepOf(primary) as BrepHandle | undefined
    if (rh === undefined) return undefined
    if (typeof (kernel as { fixShape?: unknown }).fixShape !== 'function') {
      attempts.push({ method: 'fix-shape', outcome: 'skipped', message: 'engine has no fixShape' })
      return undefined
    }
    let fixedHandle: BrepHandle
    try {
      fixedHandle = kernel.fixShape(rh)
    } catch (err) {
      attempts.push({ method: 'fix-shape', outcome: 'throw', message: errorMessage(err) })
      return undefined
    }
    if (fixedHandle === undefined) {
      attempts.push({ method: 'fix-shape', outcome: 'skipped', message: 'fixShape returned no handle' })
      return undefined
    }
    const sameHandle = fixedHandle === rh
    let adopted = false
    try {
      if (kernel.isValid(fixedHandle) !== true) {
        attempts.push({ method: 'fix-shape', outcome: 'guard-failed', reasons: ['isValid still false after fixShape'] })
        return undefined
      }
      const fixedShape = fromBrep(solidToShape(kernel, fixedHandle), { solid: fixedHandle })
      const report = guardOf(ctx.inputs, fixedShape)
      if (report === undefined) {
        attempts.push({ method: 'fix-shape', outcome: 'guard-failed', reasons: ['guard unavailable: missing BREP handles'] })
        return undefined
      }
      const reasons: string[] = []
      if (!report.ok) reasons.push(...report.reasons)
      if (report.solidCount !== report0.solidCount) {
        reasons.push(`solid count changed: ${report0.solidCount} -> ${report.solidCount}`)
      }
      const v0 = report0.resultVolume
      const v1 = report.resultVolume
      if (v0 === undefined || v1 === undefined || Math.abs(v1 - v0) > 1e-4 * Math.max(1, Math.abs(v0))) {
        reasons.push(`volume changed: ${v0} -> ${v1}`)
      }
      if (reasons.length > 0) {
        attempts.push({ method: 'fix-shape', outcome: 'guard-failed', reasons })
        return undefined
      }
      // Adopt: drop the unfixed primary handle unless fixShape operated in place.
      if (!sameHandle) {
        try { kernel.release(rh) } catch { /* 已释放 */ }
      }
      adopted = true
      attempts.push({ method: 'fix-shape', outcome: 'ok' })
      notifyRecovered(ctx.op, 'fix-shape')
      return { result: fixedShape, report }
    } finally {
      if (!adopted && !sameHandle) {
        try { kernel.release(fixedHandle) } catch { /* 已释放 */ }
      }
    }
  }

  // 输入复杂度预算：高面数输入上重算本身很贵，用于限制后续各级及多 solid 拆分的重算。
  const inputFaces = totalInputFaces(kernel, ctx.inputs)
  const overBudget = inputFaces !== undefined && inputFaces > MAX_AUTO_RECOVERY_FACES
  const budgetSkip = `input faces ${inputFaces} exceed auto-recovery budget ${MAX_AUTO_RECOVERY_FACES}`

  // ── R1：compound 拆 solid 成员重算 ───────────────────────────────────────
  const exploded = explodeCompoundSolids(ctx.inputs)
  if (!exploded.changed) {
    attempts.push({ method: 'explode-solids', outcome: 'skipped', message: 'no compound/compsolid input' })
  } else if (overBudget && exploded.shapes.length > ctx.inputs.length) {
    // 单 solid 容器拆成 1 份输入（如 nb→solid）仍走 R1；多 solid 容器会扩出更多
    // 操作数、把高面数重算放大成多次 NURBS 布尔（叶片回归案例 C 实测 >50min），
    // 超过预算时跳过（与 R2–R4 同一预算口径）。
    attempts.push({
      method: 'explode-solids',
      outcome: 'skipped',
      message: `${budgetSkip}; exploded inputs ${exploded.shapes.length} > ${ctx.inputs.length}`,
    })
  } else {
    const hit = tryRung('explode-solids', exploded.shapes, () => ctx.rerun(exploded.shapes))
    if (hit !== undefined) return hit
  }

  // ── R2：输入 unifySameDomain 后重算（临时句柄用后释放） ─────────────────
  let unifyTemps: BrepHandle[] = []
  let rerunResult: Shape | undefined
  let unified: { shapes: Shape[]; temps: BrepHandle[] } | undefined
  if (overBudget) {
    attempts.push({ method: 'unify-inputs', outcome: 'skipped', message: budgetSkip })
  }
  try {
    if (!overBudget) {
      try {
        unified = unifyInputShapes(ctx.inputs)
      } catch (err) {
        attempts.push({ method: 'unify-inputs', outcome: 'throw', message: errorMessage(err) })
      }
      if (unified !== undefined) {
        unifyTemps = unified.temps
        const hit = tryRung('unify-inputs', unified.shapes, () => {
          rerunResult = ctx.rerun(unified!.shapes)
          return rerunResult
        })
        if (hit !== undefined) return hit
      }
    }
  } finally {
    const resultHandle = rerunResult !== undefined ? (brepOf(rerunResult) as BrepHandle | undefined) : undefined
    for (const t of unifyTemps) {
      if (t !== resultHandle) {
        try { kernel.release(t) } catch { /* 已释放 */ }
      }
    }
  }

  // ── R3：一次成组布尔 ────────────────────────────────────────────────────
  if (overBudget) {
    attempts.push({ method: 'grouped-boolean', outcome: 'skipped', message: budgetSkip })
  } else if (ctx.grouped === undefined) {
    attempts.push({ method: 'grouped-boolean', outcome: 'skipped', message: 'no grouped callback' })
  } else {
    const hit = tryRung('grouped-boolean', ctx.inputs, () => ctx.grouped!(ctx.inputs, ctx.kind))
    if (hit !== undefined) return hit
  }

  // ── R4：固定极小 fuzzyValue 的成组布尔（仅调用方未显式给容差/glue） ──────
  const fuzzy = fuzzyMethod(ctx.kind)
  if (overBudget) {
    attempts.push({ method: fuzzy, outcome: 'skipped', message: budgetSkip })
  } else if (ctx.grouped === undefined) {
    attempts.push({ method: fuzzy, outcome: 'skipped', message: 'no grouped callback' })
  } else if (!ctx.autoFuzzy) {
    attempts.push({ method: fuzzy, outcome: 'skipped', message: 'caller supplied explicit fuzzyValue/glue' })
  } else {
    const hit = tryRung(fuzzy, ctx.inputs, () => ctx.grouped!(ctx.inputs, ctx.kind, BOOLEAN_AUTO_FUZZY))
    if (hit !== undefined) return hit
  }

  // ── 全败：主路径抛错则原样上抛（附 attempts）；体检失败则走既有显式失败码 ──
  if (primaryError !== undefined) {
    if (primaryError instanceof OpError) {
      throw new OpError(primaryError.op, primaryError.code, primaryError.message, {
        cause: (primaryError as { cause?: unknown }).cause ?? primaryError,
        ...(primaryError.hint !== undefined ? { hint: primaryError.hint } : {}),
        ...(primaryError.docsRef !== undefined ? { docsRef: primaryError.docsRef } : {}),
        details: { ...(primaryError.details ?? {}), attempts },
      })
    }
    const err = primaryError instanceof Error ? primaryError : new Error(String(primaryError))
    ;(err as Error & { attempts?: BooleanRecoveryAttempt[] }).attempts = attempts
    throw err
  }
  try {
    assertBooleanGuard(ctx.op, primaryReport!)
  } catch (err) {
    if (err instanceof OpError) {
      throw new OpError(err.op, err.code, err.message, {
        cause: (err as { cause?: unknown }).cause ?? err,
        ...(err.hint !== undefined ? { hint: err.hint } : {}),
        ...(err.docsRef !== undefined ? { docsRef: err.docsRef } : {}),
        details: { ...(err.details ?? {}), attempts },
      })
    }
    throw err
  }
}

/**
 * 旧导出（保留兼容）：只做「拆 compound → 重算 → 复检」单级恢复。
 * 新代码统一走 {@link runGuardedBoolean}。
 * @param inputs - 原始布尔输入。
 * @param kind - 内核算子口径（fuse/cut/common）。
 * @param rerun - 拆容器后的单次重算回调。
 * @returns 通过体检的恢复结果；不适用或未通过时 undefined。
 */
export function recoverWithExplodedSolids(
  inputs: Shape[],
  kind: BooleanGuardKind,
  rerun: (shapes: Shape[]) => Shape,
): Shape | undefined {
  const exploded = explodeCompoundSolids(inputs)
  if (!exploded.changed) return undefined
  const op = `boolean/${kind}`
  const ctx: BooleanRecoveryContext = {
    op,
    kind,
    inputs,
    rerun,
    autoFuzzy: false,
  }
  // 只跑 R1：把 single-rung 逻辑直接内联，避免触发其他级。
  let recovered: Shape
  try {
    recovered = ctx.rerun(exploded.shapes)
  } catch {
    return undefined
  }
  const handles: BrepHandle[] = []
  for (const s of exploded.shapes) {
    const h = brepOf(s) as BrepHandle | undefined
    if (h === undefined) return undefined
    handles.push(h)
  }
  const rh = brepOf(recovered) as BrepHandle | undefined
  if (handles.length < 2 || rh === undefined) return undefined
  const report = guardBooleanReport(getOcctBrepApi(), kind, handles, rh)
  if (!report.ok) return undefined
  notifyRecovered(op, 'explode-solids')
  return recovered
}
