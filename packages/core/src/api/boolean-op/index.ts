/**
 * api boolean-op — 通用布尔族（S4 剩余，平台 op kernel: 'occt'）
 *
 * @platform occt — 原生 `booleanOp(op, args, tools, options)`（occt-wasm 5.6.0 有）
 * 直调 occt：**不在** L1 契约 `BrepEngineApi` 里（L1 只有 fuse / cut / intersect 三个
 * 逐对的成员，见 brep/engine/primitives.ts）⇒ 平台 op。
 *
 * 方案落点：docs/plans/2026-10-07-occt-wasm-op-enablement-plan.md §3.4.5。与既有 op
 * 的边界（§4.5 去重表）：脚本面 `union` / `subtract` / `intersect` / `fuse` / `cut`
 * 是**无选项**的形态，且两两 chirality 链式合流；本 op 是带 glue / fuzzy /
 * simplify 选项的**通用形态**，args 与 tools 分组、一次内核调用内完成。
 *
 * 与 `commonCells` 的边界：后者求 ≥2 输入的**重叠区域**（干涉检查语义，返回的是
 * 胞元复合体）；本 op 的 `common` 是布尔交集，返回的是实体。
 *
 * **naming 为什么是 unmodeled**：原生 `booleanOp` 返回 `EvolutionData`，其中
 * modified / generated / deleted 是**扁平的面 hash 数组**，而不是本仓
 * `faceEvolution` 需要的 `Map<输入面 hash, 结果面 hash[]>` 映射。缺这层对应关系就
 * 合成不出 roleTable，强行按 byAdjacency 声称「内核给了历史」是**伪造身份**
 * （方案 §4.2：词汇未定义就用 unmodeled + reason）。
 *
 * §9.5 降级路径：一旦 L1 契约补上带选项的通用布尔成员且两侧适配器同时落地，删掉
 * `kernel` 声明改走 getOcctBrepApi()，`booleanOp` 即从 C2 转入 C1。
 */

import type { Shape } from '../../shape/types'
import type { BrepHandle } from '../../brep/engine/types'
import { BREP_HASH_BOUND } from '../../brep/engine/types'
import { solidToShape } from '../../brep/brep-ops'
import { decodeSubShapeEvolution } from '../../brep/subshape-evolution'
import { getOcctBrepApi } from '../../brep/handle-bridge'
import { setUntrackedJournal } from '../../topology/journal/shape-journal'
import { brepOf, fromBrep, isShape } from '../../shape'
import { defineOp } from '../../sdk'
import type { Provenance } from '../../topology/naming/lineage'
import { getOcctKernel } from '../../occt-kernel/occtKernel'
import { faijsError, FaijsError } from '../faijs-error'
import { getCurrentStmt, reportRuntimeNotice, reportRuntimeNoticeOnce } from '../../runtime-state'
// OpenSCAD 语义：操作数网格闭合性校验。开关与判定实现都在 `api/boolean`，
// 本文件只复用（cad.boolean 是带选项的通用形态，与 union/subtract/intersect
// 走不同的实现，但 OpenSCAD 的丢弃语义对两者一致）。
import { getBooleanOperandValidation, isClosedOperandForBooleanOp, emptyBrepShape, debugOperand } from '../internal/boolean-closure'
// 贴面减除兼容分支（已废弃）：仅当显式传 `clearance > 0` 时按旧 bbox 外扩实现补薄壳；
// 默认 `clearance = 0`，零体积相交由正则化布尔（内核 no-op）处理。
import { coincidentCutProtect } from '../internal/coincident-cut'
import { isZeroVolumeCut, isZeroVolumeCutTool } from '../internal/zero-volume-cut'
import { collectBooleanDetails, emitBooleanDiagnoseNotice } from '../internal/boolean-diagnostics'
// 布尔产物体检（体积/包围盒不变量）与确定性恢复（compound 拆 solid 成员重算）。
// 背景与判据见这两个模块的头注（真实件实测表）。与 `api/boolean` 的链式出口
// 共用同一套「主实现 → 体检 → 恢复 → 显式报错」，避免两条布尔路径行为漂移。
import { finalizeBooleanHealth } from '../internal/boolean-guard'
import {
  runGuardedBoolean,
  kernelOptionsForRecovery,
  type RecoveryBooleanOptions,
} from '../internal/boolean-recover'
import { OpError } from '../internal/result-unwrap'
import { normalizeBooleanOpInputs } from '../internal/option-normalize'
import { stampResultRolesFromShapes } from '../internal/result-roles'
import { attachBooleanJournal } from '../internal/topo-tracking'

/** 内核口径的布尔算子（内部规范化后只剩这三个；映射到 occt-wasm 的 `BooleanOp` 枚举值）。 */
export type BooleanKind = 'fuse' | 'cut' | 'common'

/**
 * 脚本面**接受的算子拼写**。
 *
 * 推荐写法是三个动词 `'unite' | 'subtract' | 'intersect'`（与脚本面 op `union` /
 * `subtract` / `intersect` 同词性、同语义方向）；`'fuse' | 'cut' | 'common'` 是 OCCT
 * 原词（`BRepAlgoAPI_Fuse/Cut/Common`），作为兼容写法继续支持；`'union'` 额外接受，
 * 因为脚本面 op 就叫 `union`（见 `api/boolean.ts`）。
 *
 * 为什么允许多种拼写（faijs 设计宗旨）：只要一种写法无歧义，就不该逼人记另一个词。
 * `common` 是名词、`fuse/cut` 是动词，混在一列里词性不齐——这正是给动词别名当推荐
 * 写法的理由，而不是改掉内核词（内核词是 OCCT 的事实，改了就对不上原生 API）。
 */
export type BooleanKindInput =
  | 'unite'
  | 'union'
  | 'fuse'
  | 'subtract'
  | 'cut'
  | 'intersect'
  | 'common'

/** 拼写 → 内核算子。`KIND_ALIASES` 的键集合就是报错时要列的全集。 */
const KIND_ALIASES: Record<BooleanKindInput, BooleanKind> = {
  unite: 'fuse',
  union: 'fuse',
  fuse: 'fuse',
  subtract: 'cut',
  cut: 'cut',
  intersect: 'common',
  common: 'common',
}

/** 报错时列出的合法拼写（按推荐顺序：动词在前，OCCT 原词在后）。 */
const KIND_SPELLINGS = Object.keys(KIND_ALIASES).map((k) => `'${k}'`).join(' | ')
/** 最小可用提示：一句话说清「推荐写哪个」。 */
const KIND_HINT = "推荐 'unite' | 'subtract' | 'intersect'（兼容 OCCT 原词 'fuse' | 'cut' | 'common'）"

/**
 * 把脚本面的算子拼写规范化成内核口径。
 *
 * 容错边界（刻意的）：去首尾空白、忽略大小写（`'Intersect'` / `' UNITE '` 都收）——
 * 这两种偏差无歧义，接受比报错更有用；除此之外**不做模糊匹配**（`'union '` 收，
 * `'uni'`、`'inter'` 一律报错并列出全集），避免把拼错的意图猜成别的算子。
 *
 * @param kind - 脚本面传来的原始值（可能是任意类型，如 `undefined` / 数字）。
 * @returns 规范化后的内核算子。
 */
export function normalizeBooleanKind(kind: unknown): BooleanKind {
  const key = typeof kind === 'string' ? (kind.trim().toLowerCase() as BooleanKindInput) : undefined
  const normalized = key === undefined ? undefined : KIND_ALIASES[key]
  if (normalized === undefined) {
    throw faijsError(
      'E_BOOLEAN_BAD_KIND',
      `kind must be one of ${KIND_SPELLINGS} (got ${JSON.stringify(kind)})`,
      { hint: KIND_HINT, docsRef: '#boolean' },
    )
  }
  return normalized
}

/** `boolean` 的选项（与 occt-wasm 的 `BooleanOpOptions` 子集一致）。 */
export interface BooleanOptions {
  /** 粘连 coplanar 处理：0=off（默认，完全求交）/ 1=shift（部分共面）/ 2=full（整面共享）。 */
  glue?: 0 | 1 | 2
  /** 模糊容差（模型单位）：在此范围内的近乎重合几何会被合并。 */
  fuzzyValue?: number
  /** 结果内同域面/边的合并角阈值（弧度）。脚本面按度写用 `DEGREE(1)`（`1 * DEGREE` 为已废弃兼容写法）。 */
  simplifyAngularTolerance?: number
  /** 贴面减除兼容分支（已废弃）：`cut` 时按旧 bbox 外扩实现给贴近 base 面的 tool
   * 加薄壳的余量（mm）。默认 `0`（不启用；零体积相交由正则化布尔处理）；
   * 仅显式传 `> 0` 时走旧实现并输出 deprecated 诊断。新代码请自行给 tool 留余量。 */
  clearance?: number
  /** 可选结构化诊断：true 时成功也产出 `I_BOOLEAN_DIAGNOSTICS` info（默认 false）。 */
  diagnose?: boolean
  /** 合并共面冗余细分面：`true` 时在布尔完成后自动追加一次 `unifySameDomain`，
   * 适合 STEP 逆向重建等只要求几何等价的场景。默认 `false`（不合并）——合并会丢失面演化/roleTable
   * （内核 unify 不产历史）。仅 BREP 路径生效。 */
  unify?: boolean
  /** 期望 solid 数：N 不符抛 `E_BOOLEAN_SOLID_COUNT_MISMATCH`；`'any'` 关闭多 solid 警告；
   * 不传时结果分裂成多个 solid 发一次 `W_BOOLEAN_MULTI_SOLID`。 */
  expectSolids?: number | 'any'
}

const KIND_CODE: Record<BooleanKind, number> = { fuse: 0, cut: 1, common: 2 }

/** 输入 Shape → 内核句柄（无 BREP 槽报错）。句柄判空用 undefined 比较：
 *  BrepHandle 是 number，引擎句柄可从 0 开始，truthiness 会把 0 误判为无句柄。 */
function handleOf(shape: Shape, op: string, which: string): BrepHandle {
  const h = brepOf(shape) as BrepHandle | undefined
  if (h === undefined) {
    throw new FaijsError(`E_${op}_NO_BREP`, `E_${op}_NO_BREP: ${which} requires a BREP handle (mesh-only shape has none)`, { hint: '布尔运算需要 BREP 句柄：输入必须是 cad 面生成的实体/面，不能是纯网格形状。' })
  }
  return h
}

/**
 * BREP 路径：occt 原生 booleanOp（EvolutionData.result 即结果句柄）。
 *
 * @param args - the argument shapes (≥1, first is the base).
 * @param tools - the tool shapes (≥1).
 * @param kindInput - the boolean kind. 推荐 `'unite'` | `'subtract'` | `'intersect'`；
 *   兼容 OCCT 原词 `'fuse'` | `'cut'` | `'common'`；`'union'` 也接受。
 *   去首尾空白、忽略大小写。非法值报 `E_BOOLEAN_BAD_KIND`（列出全部拼写）。
 * @param options - optional boolean options (glue/fuzzyValue/simplifyAngularTolerance/clearance).
 * @param operationName - calling op name used in failure diagnostics (default `'boolean'`).
 * @returns the boolean result as a new BREP Shape.
 */
export function booleanBrep(
  args: Shape[],
  tools: Shape[],
  kindInput: BooleanKindInput,
  options?: BooleanOptions,
  operationName?: string,
): Shape {
  const operation = operationName ?? 'boolean'
  try {
    return booleanBrepCore(args, tools, kindInput, options)
  } catch (err) {
    // OpError 是语句级失败载体（带 code/hint/docsRef）——原样上抛，
    // 不包成 FaijsError 丢掉结构化诊断（体检命中走的就是这条路）。
    if (err instanceof OpError) throw err
    if (err instanceof FaijsError) throw err
    const inputs = [
      ...(Array.isArray(args) ? args : []),
      ...(Array.isArray(tools) ? tools : []),
    ]
    const message = err instanceof Error ? err.message : String(err)
    const code = (() => {
      const raw = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined
      if (typeof raw === 'string' && raw.startsWith('E_')) return raw
      const m = /(E_[A-Z0-9_]+)/.exec(message)
      return m ? m[1]! : 'E_BOOLEAN_FAILED'
    })()
    throw new FaijsError(code, message, { hint: '布尔运算失败：检查两个实体是否有有效重叠、是否共面或相切退化；可先轻微偏移或修复几何（validateSolid/fixSelfIntersection）再重试。',
      cause: err,
      details: { boolean: collectBooleanDetails(operation, inputs, true) },
    })
  }
}

function booleanBrepCore(
  args: Shape[],
  tools: Shape[],
  kindInput: BooleanKindInput,
  options?: BooleanOptions,
): Shape {
  if (!Array.isArray(args) || args.length === 0) {
    throw faijsError('E_BOOLEAN_NO_ARGS', 'boolean requires at least one argument shape', { hint: '布尔运算至少需要一个操作对象形状。' })
  }
  if (!Array.isArray(tools) || tools.length === 0) {
    throw faijsError('E_BOOLEAN_NO_TOOLS', 'boolean requires at least one tool shape', { hint: '布尔运算至少需要一个工具体形状。' })
  }
  // 拼写规范化只在入口做一次：下面全用内核算子，避免每个分支各自比字符串。
  const kind = normalizeBooleanKind(kindInput)
  if (options !== undefined) {
    if (options.glue !== undefined && ![0, 1, 2].includes(options.glue)) {
      throw faijsError('E_BOOLEAN_BAD_GLUE', `glue must be 0|1|2 (got ${String(options.glue)})`, { hint: '布尔选项 glue 只能是 0、1 或 2。' })
    }
    if (options.fuzzyValue !== undefined && (typeof options.fuzzyValue !== 'number' || options.fuzzyValue < 0)) {
      throw faijsError('E_BOOLEAN_BAD_FUZZY', 'fuzzyValue must be a non-negative number', { hint: '布尔选项 fuzzyValue 必须是非负有限数（毫米）。' })
    }
    if (
      options.simplifyAngularTolerance !== undefined &&
      (typeof options.simplifyAngularTolerance !== 'number' || options.simplifyAngularTolerance < 0)
    ) {
      throw faijsError('E_BOOLEAN_BAD_SIMPLIFY', 'simplifyAngularTolerance must be a non-negative number', { hint: '布尔选项 simplifyAngularTolerance 必须是非负数（弧度）。' })
    }
    if (options.clearance !== undefined && (typeof options.clearance !== 'number' || options.clearance < 0)) {
      throw faijsError('E_BOOLEAN_BAD_CLEARANCE', 'clearance must be a non-negative number', { hint: '布尔选项 clearance 必须是非负数（毫米）。' })
    }
  }
  // 多刀 `common` 的语义与变参 `intersect` **不同**，两条路都合法、都静默：
  //   · cad.boolean([a], [b, c], 'common') → a ∩ (b ∪ c)（tools 一次成组下发内核）
  //   · cad.intersect(a, b, c)            → (a ∩ b) ∩ c（api/boolean 的链式）
  // 实测（2026-12-14）：a=10³ 居中、b/c 是两根不连通的穿体圆柱，前者 62.83、后者 0。
  // 语义不改（成组是内核原生、也是"这一组刀切到的所有区域"的真实需求），
  // 只把"你选了哪一种"说出来（同一次运行只报一条）。
  if (kind === 'common' && tools.length > 1) {
    reportRuntimeNoticeOnce(
      'boolean:common-multi-tools',
      `[faijs] boolean common: ${tools.length} 个 tools 按「并集成组」参与 —— ` +
      `结果 = args ∩ (∪tools)。链式交集请写 cad.intersect(a, b, c)（= a∩b∩c）。`,
      { code: 'W_BOOLEAN_TOOLS_GROUPED', op: 'boolean' },
    )
  }
  // OpenSCAD 语义：操作数网格闭合性校验（默认关，仅 OpenSCAD 翻译文件开启）。
  // 与 `api/boolean` 共用同一判据与开关；`cad.boolean` 的 args/tools 分组不改变
  // OpenSCAD 的丢弃语义（fuse 丢坏操作数、cut 的 base 被丢⇒空、common 任一⇒空）。
  if (getBooleanOperandValidation()) {
    const kernel = getOcctBrepApi()
    const check = (s: Shape, i: number): boolean => {
      const r = isClosedOperandForBooleanOp(kernel, brepOf(s), s)
      if (process.env.BOOL_DEBUG) debugOperand(kind, i, r)
      return r.closed
    }
    const argClosed = args.map(check)
    const toolClosed = tools.map((s, i) => check(s, args.length + i))
    // fuse：args 与 tools 全部参与并集，逐丢非闭合；剩下的 <2 个时无需调内核。
    const keep = [...args.filter((_, i) => argClosed[i]!), ...tools.filter((_, i) => toolClosed[i]!)]
    if (kind === 'fuse') {
      if (keep.length === 0) return emptyBrepShape(kernel)
      if (keep.length === 1) return keep[0]!
    } else if (kind === 'cut') {
      // base = args[0]（其余 args 同属被减体一侧，任一非闭合 ⇒ 空）
      if (argClosed.some((c) => !c)) return emptyBrepShape(kernel)
      const keepTools = tools.filter((_, i) => toolClosed[i]!)
      if (keepTools.length === 0) return args[0]!
      return callBooleanOp(keep, 'cut', options)
    } else {
      // common：任一非闭合 ⇒ 空
      if (argClosed.some((c) => !c) || toolClosed.some((c) => !c)) return emptyBrepShape(kernel)
      return callBooleanOp(keep, 'common', options)
    }
    return callBooleanOp(keep, 'fuse', options)
  }
  return callBooleanOp([...args, ...tools], kind, options)
}

/**
 * Collect the real boolean operands from `cad.boolean(args, tools, kind, options)`
 * (and the `{ base, tools }` bundle form) in kernel input order: args then tools.
 * Used by defineOp for lineage/evolution input attribution.
 */
function collectBooleanInputs(callArgs: readonly unknown[]): Shape[] {
  const out: Shape[] = []
  const add = (v: unknown): void => {
    if (isShape(v)) {
      out.push(v)
      return
    }
    if (Array.isArray(v)) {
      for (const item of v) add(item)
      return
    }
    if (v !== null && typeof v === 'object') {
      const o = v as Record<string, unknown>
      if ('base' in o) add(o.base)
      if (Array.isArray(o.tools)) add(o.tools)
      if (Array.isArray(o.shapes)) add(o.shapes)
    }
  }
  for (const a of callArgs) add(a)
  return out
}

/**
 * 实际下发 occt 原生 booleanOp（args[0] 作 arg，其余作 tool）——**无体检**。
 *
 * 单独拆出是为了让「恢复重算」走同一条路径（含贴面减除防护）：恢复不是另写一份
 * 简化版布尔，而是拿拆解后的输入原样再算一次。
 *
 * `withEvolution`：仅主尝试开启（恢复重算传入的 shapes 已是变换后的中间输入，
 * 与语句级 inputs 不再一一对应，按既有纪律降级为无演化，既不伪造身份也不误导）。
 */
function runBooleanOpOnce(shapes: Shape[], kind: BooleanKind, options?: BooleanOptions, withEvolution = true): Shape {
  const handles = shapes.map((s, i) => {
    if (!s) throw faijsError('E_BOOLEAN_MISSING_ARG', `input[${i}] is empty`, { hint: '布尔输入数组里存在空元素，检查每个操作对象/工具是否有效。' })
    return handleOf(s, 'BOOLEAN', `input[${i}]`)
  })
  // 贴面减除兼容分支（已废弃）：默认 clearance = 0（不走旧 bbox 外扩，零体积相交由内核
  // 正则化布尔按 no-op 处理）；仅显式 clearance > 0 时保留旧外扩实现并输出 deprecated 诊断。
  const clearance = kind === 'cut' ? (options?.clearance ?? 0) : 0
  const { clearance: _clearance, ...kernelOptions } = options ?? {}
  let effectiveHandles = handles
  const owned: BrepHandle[] = []
  if (kind === 'cut' && clearance > 0) {
    const kernel = getOcctBrepApi()
    const base = handles[0]!
    const guarded: BrepHandle[] = [base]
    for (let i = 1; i < handles.length; i++) {
      const g = coincidentCutProtect(kernel, base, handles[i]!, clearance)
      if (g !== undefined) {
        guarded.push(g)
        owned.push(g)
      } else {
        guarded.push(handles[i]!)
      }
    }
    effectiveHandles = guarded
    if (owned.length > 0) {
      const stmtId = getCurrentStmt()?.id ?? ''
      reportRuntimeNotice(
        `[faijs] coincident-cut guard（deprecated clearance 兼容分支）: boolean('cut') 检测到 tool 与 base 贴面` +
        `（旧 bbox 外扩），已外扩 ${clearance}mm` +
        (stmtId !== '' ? `（语句 #${stmtId}）` : ''),
        { code: 'W_COINCIDENT_CUT_GUARD', op: 'boolean/cut' },
      )
    }
  }
  if (kind === 'cut' && clearance === 0) {
    // 正则化布尔 cut（faijs 层组合内核原语判定，见 internal/zero-volume-cut.ts）：
    // 零体积相交的 tool 不送内核 cut；全部 tool 零体积时返回 base 原样。
    const kernel = getOcctBrepApi()
    const base = effectiveHandles[0]!
    const kept = effectiveHandles
      .slice(1)
      .filter((tool) => !(isZeroVolumeCutTool(kernel, tool) && isZeroVolumeCut(kernel, base, tool)))
    if (kept.length === 0) return shapes[0]!
    effectiveHandles = [base, ...kept]
  }
  // Evolution: unchanged handles (no clearance guard, no skipped zero-volume
  // tools) map 1:1 to shapes in kernel input order (args then tools).
  let evolutionInputs: BrepHandle[] | undefined
  const inputFaceHashes: number[] = []
  if (
    withEvolution &&
    owned.length === 0 &&
    effectiveHandles.length === shapes.length &&
    effectiveHandles.every((h, i) => h === handles[i])
  ) {
    const api = getOcctBrepApi()
    try {
      for (const h of effectiveHandles) {
        inputFaceHashes.push(...api.subShapeHashes(h, 'face', BREP_HASH_BOUND))
      }
      evolutionInputs = effectiveHandles
    } catch {
      evolutionInputs = undefined
    }
  }
  const kernelOptionsWithHashes = evolutionInputs !== undefined
    ? { ...kernelOptions, inputFaceHashes, hashUpperBound: BREP_HASH_BOUND }
    : kernelOptions
  try {
    const data = getOcctKernel().booleanOp(
      KIND_CODE[kind] as never,
      [effectiveHandles[0]!] as never[],
      effectiveHandles.slice(1) as never[],
      kernelOptionsWithHashes as never,
    )
    const handle = data.result as unknown as BrepHandle
    let evolutionSource: { hash: ReturnType<typeof decodeSubShapeEvolution>['hash']; edges: ReturnType<typeof decodeSubShapeEvolution>['edges'] } | undefined
    if (evolutionInputs !== undefined) {
      try {
        const decoded = decodeSubShapeEvolution(
          getOcctBrepApi(),
          data as never,
          evolutionInputs.map((h, i) => ({ shape: h, inputIndex: i })),
        )
        evolutionSource = { hash: decoded.hash, edges: decoded.edges }
      } catch {
        evolutionSource = undefined
      }
    }
    // P2-3：booleanOp 的扁平 hash 列表解不出 输入面→结果面 历史，按几何对账补角色表
    // （幸存面继承原语义 role，布尔新面挂 gen:boolean:<i>），ownership 不清空既有 role。
    const outStmt = String(getCurrentStmt()?.id ?? 'boolean')
    const roleTable = stampResultRolesFromShapes('boolean', shapes, handle, outStmt)
    return fromBrep(solidToShape(getOcctBrepApi(), handle), {
      solid: handle,
      ...(evolutionSource !== undefined ? { evolutionSource } : {}),
      roleTable,
    })
  } finally {
    for (const h of owned) {
      try { getOcctBrepApi().release(h) } catch { /* 已释放 */ }
    }
  }
}

/**
 * 对布尔结果追加 `unifySameDomain`，合并共面冗余细分面并报告前后三角面（face）数。
 *
 * 布尔（尤其 STEP 逆向重建）会把同一平面切成多个面；需要几何等价但不在意面演化时
 * 可开启 `unify: true`。此步骤不产生历史，会丢失 faceEvolution/roleTable。
 *
 * @param result - 布尔结果 Shape（需带 BREP 句柄；无句柄时原样返回）。
 * @returns 合并同域面后的 Shape。
 */
export function unifyBooleanResult(result: Shape): Shape {
  const kernel = getOcctBrepApi()
  const handle = brepOf(result) as BrepHandle | undefined
  if (handle === undefined) {
    setUntrackedJournal(result)
    return result
  }
  const countFaces = (h: BrepHandle): number | undefined => {
    try {
      return kernel.subShapeCount(h, 'face')
    } catch {
      try {
        return kernel.getSubShapes(h, 'face').length
      } catch {
        return undefined
      }
    }
  }
  const before = countFaces(handle)
  const unified = kernel.unifySameDomain(handle)
  const after = countFaces(unified)
  if (before !== undefined && after !== undefined) {
    reportRuntimeNotice(
      `[faijs] boolean unifySameDomain: faces ${before} -> ${after}`,
      { code: 'I_BOOLEAN_UNIFIED', severity: 'info', op: 'boolean' },
    )
  }
  const out = fromBrep(solidToShape(kernel, unified), { solid: unified })
  // R1.3: unifySameDomain merges faces without an authoritative ordinal map;
  // never carry the pre-unify journal forward.
  setUntrackedJournal(out)
  return out
}

/**
 * 供 `api/boolean` 的恢复阶梯调用的成组入口：与 `runBooleanOpOnce` 同一实现，
 * 只做选项净化（去掉 unify/diagnose/expectSolids 等非内核字段）+ fuzzy 覆盖。
 * 不做体检（体检由调用方的恢复驱动负责）。
 * @param shapes - 布尔输入（cut/common 下第一个为 base）。
 * @param kind - 内核算子口径（fuse/cut/common）。
 * @param options - 内核选项（可只含 glue/fuzzy/simplify/clearance）。
 * @returns 单次内核布尔结果 Shape（未体检）。
 */
export function runBooleanOpOnceForRecovery(
  shapes: Shape[],
  kind: BooleanKind,
  options?: BooleanOptions,
): Shape {
  return runBooleanOpOnce(shapes, kind, kernelOptionsForRecovery(options) as BooleanOptions, false)
}

/**
 * 布尔出口 driver：原生调用 → 体检 → （抛错或未过）固定恢复阶梯 → 复检 → 显式报错。
 *
 * 与 `api/boolean` 的链式出口共用 `internal/boolean-recover` 的同一套阶梯
 * （explode-solids → unify-inputs → grouped-boolean → fuzzy-*），避免两条布尔
 * 路径行为漂移。绝不把坏壳静默交回脚本面。
 */
function callBooleanOp(shapes: Shape[], kind: BooleanKind, options?: BooleanOptions): Shape {
  const outcome = runGuardedBoolean({
    op: `boolean/${kind}`,
    kind,
    inputs: shapes,
    rerun: (s) => runBooleanOpOnce(s, kind, options, s === shapes),
    grouped: (s, k, fuzzyValue) =>
      runBooleanOpOnce(
        s,
        k,
        kernelOptionsForRecovery(options as RecoveryBooleanOptions | undefined, fuzzyValue) as BooleanOptions,
        false,
      ),
    autoFuzzy: options?.fuzzyValue === undefined && options?.glue === undefined,
  })
  finalizeBooleanHealth(outcome.result, options, `boolean/${kind}`, outcome.recovered)
  return outcome.result
}

/**
 * 通用布尔运算：一次调用对 args / tools 两组形状做布尔，并支持粘连、模糊容差与
 * 结果简化选项（脚本面的 union/subtract/intersect 同样支持尾参选项对象）。
 * @group 特征
 * @inputs 2
 * @async false
 * @qual ok
 * @name boolean
 * @note 平台 op：仅 occt 引擎（原生 booleanOp，L1 契约无对应成员）。
 *       非 occt 引擎执行前报错；brep_mock 不拦截。
 *       血缘：原生只回扁平的面 hash 列表（modified/generated/deleted），不是
 *       输入面→结果面的映射，无法构造 faceEvolution，故 naming 为 unmodeled。
 *       默认鲁棒：出口体检失败/抛错时自动走固定恢复阶梯（explode-solids →
 *       unify-inputs → grouped-boolean → fuzzy-*，自动 fuzzy 仅在未显式给
 *       fuzzyValue/glue 时），成功后发 `W_BOOLEAN_AUTO_RECOVERED`；全败仍抛既有
 *       错误码，`details.attempts` 记录每一级结果。阵列刀体一次差集写法：
 *       `cad.pattern(tool, rule, { as: 'shapes' })` + `cad.boolean([base], tools, 'subtract')`。
 * @returns Shape 布尔结果。
 * @param args - 参与运算的形状（≥1）。type:Shape[] required:true
 * @param tools - 工具形状组（≥1，**成组**参与：一次内核调用，`∪tools` 作为一侧）。type:Shape[] required:true
 * @param kind - 算子，推荐动词 `'unite'` | `'subtract'` | `'intersect'`（兼容 OCCT 原词 `'fuse'` | `'cut'` | `'common'`，另接受 `'union'`；去空白、忽略大小写）。type:string required:true
 * @param options.glue - 共面粘连模式 0|1|2。type:number required:false
 * @param options.fuzzyValue - 模糊容差（模型单位）。type:number required:false
 * @param options.simplifyAngularTolerance - 同域合并角阈值（弧度；按度写 `DEGREE(1)`）。type:number required:false
 * @param options.diagnose - true 时成功也输出 `I_BOOLEAN_DIAGNOSTICS` 诊断。type:boolean required:false
 * @param options.unify - true 时布尔后追加 `unifySameDomain` 合并共面冗余细分面（默认 false，会丢失面演化/roleTable）。type:boolean required:false
 * @example
 * // 两盒相减（第二个盒作为工具）
 * const hollow = cad.boolean([boxA], [boxB], 'subtract')
 * // STEP 逆向重建只关心几何等价：布尔后合并共面冗余面
 * const cleaned = cad.boolean([boxA], [boxB], 'subtract', { unify: true })
 * // 带容差的并集（近乎重合的面会被合并）
 * const joined = cad.boolean([p1, p2], [p3], 'unite', { fuzzyValue: 1e-4 })
 * // 注意语义：tools 成组 ⇒ 结果 = args ∩ (∪tools)
 * const hit = cad.boolean([blank], [hole1, hole2], 'intersect')
 * // 链式交集请用变参形态： (blank ∩ hole1) ∩ hole2
 * const chain = blank.intersect(hole1, hole2)
 * // 阵列刀体一次差集
 * const holes = cad.pattern(hole, { mode: 'polar', axis: [0, 0, 1], count: 8 }, { as: 'shapes' })
 * const drilled = cad.boolean([plate], holes, 'subtract')
 */
export const boolean = defineOp({
  name: 'boolean',
  brep(rawArgs: Shape[] | Record<string, unknown>, rawTools: Shape[] | undefined, rawKind: BooleanKindInput | undefined, rawOptions?: BooleanOptions) {
    const norm = normalizeBooleanOpInputs(
      rawArgs,
      rawTools,
      rawKind,
      'cad.boolean([base], tools, "subtract") 或 cad.boolean({ base, tools, kind: "subtract" })',
    )
    const opts = { ...(norm.bundleOptions ?? {}), ...(rawOptions ?? {}) } as BooleanOptions
    // 2026-12-18: simplifyAngularTolerance 已是弧度，直接透传。
    const args = norm.args
    const tools = norm.tools
    const kind = norm.kind as BooleanKindInput
    const result = booleanBrep(args, tools, kind, opts)
    try {
      // Journal propagation mirrors `api/boolean` (union/subtract/intersect); the
      // public op name is `boolean`, which is what the evolution snapshot records.
      attachBooleanJournal(getOcctBrepApi(), [...args, ...tools], result, 'boolean')
    } catch { /* optional journal propagation must not break boolean */ }
    const out = opts.unify === true ? unifyBooleanResult(result) : result
    emitBooleanDiagnoseNotice('boolean', [...args, ...tools], opts, out)
    return out
  },
  kernel: 'occt',
  collectInputs: collectBooleanInputs,
  naming: {
    kind: 'unmodeled',
    reason: 'booleanOp returns flat face-hash lists, not an input-face to result-face map',
  } as Provenance,

  paramDims: {
    glue: 'plain',
    fuzzyValue: 'length',
    // 2026-12-18: 角度统一弧度，直接下发。
    simplifyAngularTolerance: 'angle',
  },
})
