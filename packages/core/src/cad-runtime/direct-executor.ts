/**
 * direct-executor — 无 IR 执行器（.faijs 源码直通 JS VM）
 *
 * 核心语义：源码文本按**执行单元**（顶层语句，行号即语句边界）直接交给 JS VM
 * 执行——没有语句模型、没有 deps、没有表达式折叠、没有 outputs 投影、没有 IR
 * 编译（不 import parser.ts / compile.ts）。共享 `ctx` 是唯一持久状态。
 *
 * 每单元的文本变换（机械、语义保持，非 IR 编译）：
 * - `const/let x = <call>` / `x = <call>` → `__ctx.x = <call>`；实参里的裸标识符
 *   （已声明变量/参数）→ `__ctx.<name>`；
 * - 调用前插 `await`（与 compile 发射对每个 ns 调用 await 的语义一致；同步 op
 *   被 await 是合法 JS）；
 * - keep/keepHidden **只能独立成句**（`a.keep()` / `a.keepHidden()`）：语言层据此登记
 *   声明（metadata.keep），执行层把它变成 no-op——`Shape` 是纯数据接口，照常发射会
 *   `__ctx.a.keep is not a function`。写在 op 参数对象里的写法由语言层直接报
 *   `E_STATEMENT`，执行侧不再有任何"尾随键剥离"（那段代码从来没存在过）；
 * - 顶层函数定义提升到 `__ctx.<name>`（函数体 cad 等经命名空间绑定注入；函数体
 *   引用到的顶层变量/函数经 call-time 守卫 + `let { ... } = __ctx` 解构注入——
 *   约束 1：读顶层 call-time 取值，函数体内赋值写本地副本不落顶层）；
 * - import 行不执行（库装载在 runtime 层；`ns.<binding>` 经命名空间对象访问）。
 *
 * 错误定位：单行单元失败记 failedAt（{ index, callee, message } + lineNo）。
 *
 * 本文件是 P2 新增组件；ModuleExecutor 路径（旧）在 P6 门禁前保留双路径共存。
 */

import { parse as acornParse } from 'acorn'
import type { LibNamespace } from '../runtime-state'
import type { PartName } from '../identity'
import { asPartName } from '../identity'
import { ParseError } from '../lang/parse-error'
import { splitVariableDeclaration } from '../lang/ast-normalize'
import { matchKeepStatement } from '../lang/keep-statement'
import { traceKeep } from '../op-trace'
import { setCurrentStmt, setKeepSink, setName, nameOf, takePendingAssemblyTransforms, takePendingAssemblyKinematics, takePendingDetectedUnits, takePendingMultiPartCounts, takePendingImportModels, reportRuntimeNoticeOnce, getMeasuredNames, withExecutionContext, bindNamespacesToExecutionContext, getGlobalExecutionContext, beginHandleScope, endHandleScope, type ExecutionContext, type AssemblyKinematicsPose, type ExecutionAnchor } from '../runtime-state'
import type { ImportModel } from '../shape/import-model'
import { getBrepApi } from '../brep/handle-bridge'
import { clearOriginClaims } from '../topology/journal/origin'
import { resetRootOriginBindings } from '../topology/journal/origin-context'
import type { RootCallSite } from '../topology/journal/root-origin-call'
import { runtimeLineage } from '../topology/naming/lineage'
import { resetPmiRegistry } from '../api/pmi/registry'
import { ExecutionLimitError } from './execution-limit-error'
import { assertSecure, isSafeGlobalIdent, type SecurityPolicy } from '../lang/security-scanner'
import { BANNED_CONTROL_FLOW } from '../lang/metadata-extractor'
import { HOF_WITH_CALLBACK } from '../lang/syntax-capabilities'
import { isSimplePattern, collectPatternBindings } from '../lang/arrow-patterns'
import { PURE_SYNC_GLOBAL_FNS } from '../lang/arrow-pure-calls'
import { getSlot, ensureSlot, brepOf, isShape, isCompoundLike, inputRoleTable } from '../shape'
import { identityEvolution, identityHashEvolution } from '../brep/face-evolution'
import { propagateAllOrigins } from '../topology/naming/roles'
import { captureFaceHint } from '../topology/naming/geom-hint'
import type { RoleTable } from '../topology/naming/types'
import { volumetricOfValue } from '../shape-kind'
import { isMeshShape, BREP_TESS, type Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'
import { applyTransform } from '../shape/rigid-transform'
import { applyTransformBrep } from '../brep/brep-ops'
import type { TransformedUnit, ExecBackend, ExecBackendChoice } from './exec-backend'
import { lineConsumes } from './live-shapes'
import {
  ConsumeTracker,
  collectCtxReads,
  describeViolation,
  type ConsumeRuleOptions,
  type ConsumeViolation,
} from './consume-rule'
import { VmBackend } from './exec-backends/vm-backend'
import { InterpBackend } from './exec-backends/interp-backend'

type ASTNode = any

/**
 * 命名空间里**可调用**成员的名单（排好序；`contractVersion` 之类的常量不在内）。
 * @param ns - 已装配命名空间对象。
 * @returns 函数名数组；非对象输入返回空数组。
 */
function callableNames(ns: unknown): string[] {
  if (!ns || typeof ns !== 'object') return []
  return Object.keys(ns as Record<string, unknown>)
    .filter((k) => typeof (ns as Record<string, unknown>)[k] === 'function')
    .sort()
}

/**
 * 从失败语句的源码文本里找出 `<receiver>.<member>(` 的 receiver。
 *
 * 只在**唯一命中**时返回：同一行里出现两个同名成员调用时，猜错 receiver 比不猜更糟
 * （会给作者指错命名空间）。
 * @param body - 失败语句的源码文本（`unit.body`）。
 * @param member - 报错里的成员名。
 * @returns receiver 标识符；零命中或多命中返回 undefined。
 */
function receiverOfCall(body: string, member: string): string | undefined {
  const escaped = member.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`\\b([A-Za-z_$][\\w$]*)\\s*\\)?\\s*\\.\\s*${escaped}\\b`, 'g')
  const hits = new Set<string>()
  let m: RegExpExecArray | null
  while ((m = re.exec(body)) !== null) hits.add(m[1] as string)
  return hits.size === 1 ? [...hits][0] : undefined
}

/** 编辑距离（Levenshtein，两行滚动数组；名字都很短，不必优化）。 */
function editDistance(a: string, b: string): number {
  const prev = new Array<number>(b.length + 1)
  const cur = new Array<number>(b.length + 1)
  for (let j = 0; j <= b.length; j++) prev[j] = j
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min((prev[j] as number) + 1, (cur[j - 1] as number) + 1, (prev[j - 1] as number) + cost)
    }
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j] as number
  }
  return prev[b.length] as number
}

/**
 * 最近的候选名（拼写建议）。
 *
 * 阈值随名字长度放宽但**有上限**：短名（`box`）只容 1 处差异，避免
 * `no_such_op` 被硬塞一个毫不相干的建议；长名最多容 3 处。
 * @param name - 报错的成员名。
 * @param candidates - 命名空间里的可调用成员名。
 * @returns 最近候选；超出阈值返回 undefined。
 */
function nearestName(name: string, candidates: readonly string[]): string | undefined {
  const limit = Math.min(3, Math.max(1, Math.floor(name.length / 4)))
  let best: string | undefined
  let bestDist = Infinity
  for (const c of candidates) {
    const d = editDistance(name, c)
    if (d < bestDist) {
      bestDist = d
      best = c
    }
  }
  return bestDist <= limit ? best : undefined
}

/**
 * C1（建模实测问题整改）：运行时错误分类器。
 *
 * 将常见 JS 运行时错误映射到 faijs 错误码 + 修复建议，使 failedAt 携带
 * 可机器读取的诊断信息。仅处理 DirectExecutor catch 块中的通用错误类型；
 * op 自身抛出的 FaijsError / OpError 已有 code，不做覆盖。
 *
 * 处理的错误类型：
 * - `Identifier 'x' has already been declared` → E_VAR_REDECLARED
 * - `x is not defined` / `Cannot read properties of undefined` → E_VAR_UNDEFINED
 * - `TypeError: ... is not a function` → E_UNKNOWN_MEMBER（命名空间里确实没这个名字，
 *   附最近候选）或 E_TYPE_MISMATCH（无法定位命名空间时）
 * - 其他 → 不覆盖（原 message 透传）
 *
 * @param err - 捕获到的原始错误。
 * @param varName - 本单元写入的变量名（可静态判定时）。
 * @param lineNo - 本单元的行号。
 * @param body - 本单元的源码文本（用于还原 `<receiver>.<member>(` 的 receiver）。
 * @param resolveMembers - receiver 名 → 该命名空间的可调用成员名；非命名空间返回 undefined。
 * @returns `{ message, code? }` — code 仅在匹配到已知模式时填充。
 */
function enrichRuntimeError(
  err: unknown,
  varName: string | undefined,
  lineNo: number | undefined,
  body = '',
  resolveMembers?: (receiver: string) => string[] | undefined,
): { message: string; code?: string } {
  const rawMsg = err instanceof Error ? err.message : String(err)

  // Identifier 'x' has already been declared — DirectExecutor per-unit
  // compilation surfaces this as a thrown error when the VM compiles the body.
  const redeclareMatch = rawMsg.match(/Identifier ['"](\w+)['"] has already been declared/)
  if (redeclareMatch) {
    const name = redeclareMatch[1]
    return {
      message: `E_VAR_REDECLARED: variable "${name}" is declared more than once (at line ${lineNo ?? '?'}). Each variable name must be declared only once in the same scope.`,
      code: 'E_VAR_REDECLARED',
    }
  }

  // x is not defined (ReferenceError)
  const undefMatch = rawMsg.match(/^(\w+) is not defined/)
  if (undefMatch) {
    const name = undefMatch[1]
    return {
      message: `E_VAR_UNDEFINED: variable "${name}" is not defined (at line ${lineNo ?? '?'}). Check for typos or ensure the variable is declared before use.`,
      code: 'E_VAR_UNDEFINED',
    }
  }

  // Cannot read properties of undefined (reading 'x') / Cannot read properties of null
  const nullUndefMatch = rawMsg.match(/Cannot read properties of (undefined|null) \(reading '(\w+)'\)/)
  if (nullUndefMatch) {
    const kind = nullUndefMatch[1]
    const prop = nullUndefMatch[2]
    const ctx = varName ? ` (in variable "${varName}")` : ''
    return {
      message: `E_VAR_UNDEFINED: cannot read property "${prop}" of ${kind}${ctx} at line ${lineNo ?? '?'}. The variable may not have been assigned or the preceding op returned undefined.`,
      code: 'E_VAR_UNDEFINED',
    }
  }

  // TypeError: x is not a function
  const notFnMatch = rawMsg.match(/(\w+) is not a function/)
  if (notFnMatch && err instanceof TypeError) {
    const name = notFnMatch[1] as string
    // 成员拼错（`cad_mesh.fromBrepX` / `gears.spurGearr`）优先按「命名空间里没有这个
    // 名字」报：能查出该命名空间的可调用成员名单，才给得出候选与建议。
    const receiver = receiverOfCall(body, name)
    const members = receiver ? resolveMembers?.(receiver) : undefined
    if (receiver && members && !members.includes(name)) {
      const suggestion = nearestName(name, members)
      // 只给结论 + 一个候选。全量成员名单不进报错：`cad` 有上百个名字，
      // 一条错别字换来一屏清单是把噪声当信息（作者要看成员，走文档/编辑器补全）。
      const head = suggestion
        ? `E_UNKNOWN_MEMBER: ${receiver} has no "${name}" (at line ${lineNo ?? '?'}) — did you mean "${suggestion}"?`
        : `E_UNKNOWN_MEMBER: ${receiver} has no "${name}" (at line ${lineNo ?? '?'}).`
      return { message: head, code: 'E_UNKNOWN_MEMBER' }
    }
    return {
      message: `E_TYPE_MISMATCH: "${name}" is not a function (at line ${lineNo ?? '?'}). Check that the op name is correct and the namespace binding exists.`,
      code: 'E_TYPE_MISMATCH',
    }
  }

  // No match — preserve original message
  return { message: rawMsg }
}

/**
 * 几何值判定（isShape ∨ isMeshShape；与 define-op.isGeometryInput 同构）——
 * 裸调用原地写回（§3.7 规则 2）的运行时守卫：只有「返回值是几何 且 目标原值也是
 * 几何」才写回首参。projectView/volume 等返回纯数据的裸调用天然不写回。
 */
function isGeomValue(v: unknown): boolean {
  return isShape(v) || isMeshShape(v)
}

/**
 * 执行后端解析（静态选定，无运行时回退）。
 */
function resolveExecBackend(choice: ExecBackendChoice): ExecBackend {
  if (choice === 'interpreter') return new InterpBackend()
  return new VmBackend()
}

/**
 * F1（2026-10-15）：标识符提升的**保护区间**——字符串字面量 / 模板文本 / 注释。
 *
 * 根因：hoistBlockText ② 与 hoistText 用文本级 `\b<name>\b` 全局替换做标识符提升，
 * 不区分代码与字符串。for 循环体内与顶层标识符同名的字符串字面量被改写成
 * `__ctx.<name>`（`parent: 'carrier'` → `'__ctx.carrier'`），装配侧按「父级不存在」
 * 静默挂错父级——animation 钉子 `test/p2-child-ref.test.ts:83-105` 的上游根因。
 *
 * 区间来自 acorn AST（ranges 已开）：字符串 Literal 全区间、TemplateLiteral 的
 * quasis（模板**文本**部分；`${…}` 表达式是代码，不保护）、onComment 收集的注释
 * 区间。解析策略与 hoistBlockText 一致（module 直解 → `(function(){ … })` 回退，
 * 放行 break/continue/return）；回退包装的前缀长度逐区间扣减，保持原文本基准。
 * 两轮都解析失败（调用方传入的不是合法 JS 片段，如对象方法简写）时返回空数组
 * = 无保护，维持修复前行为。
 */
function collectHoistProtectedRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = []
  const comments: Array<[number, number]> = []
  const parseOpts = {
    ecmaVersion: 'latest' as const,
    sourceType: 'module' as const,
    locations: false,
    ranges: true,
    onComment: (_block: boolean, _text: string, start: number, end: number): void => {
      comments.push([start, end])
    },
  }
  let ast: ASTNode
  let shift = 0
  try {
    ast = acornParse(text, parseOpts) as unknown as ASTNode
  } catch {
    const wrapped = `(function(){ ${text} })`
    try {
      ast = acornParse(wrapped, parseOpts) as unknown as ASTNode
      shift = '(function(){ '.length
    } catch {
      return []
    }
  }
  const walk = (n: ASTNode): void => {
    if (!n || typeof n !== 'object') return
    if (n.type === 'Literal' && typeof n.value === 'string') {
      ranges.push([n.start - shift, n.end - shift])
    } else if (n.type === 'TemplateLiteral') {
      for (const q of n.quasis ?? []) {
        if (typeof q?.start === 'number' && typeof q?.end === 'number') {
          ranges.push([q.start - shift, q.end - shift])
        }
      }
    }
    for (const k of Object.keys(n)) {
      if (k === 'loc' || k === 'start' || k === 'end' || k === 'range' || k === 'parent' || k === 'type') continue
      const v = n[k]
      if (Array.isArray(v)) for (const item of v) walk(item)
      else if (v && typeof v === 'object') walk(v)
    }
  }
  walk(ast)
  for (const [s, e] of comments) ranges.push([s - shift, e - shift])
  return ranges
}

/**
 * F1：带保护区间的顺序文本替换（标识符 / 命名空间提升专用）。
 *
 * `subs` 每条 { re, emit } 依次作用于 text（后者看到前者的输出，与既有顺序替换
 * 语义一致）；匹配整体落在保护区间（字符串 / 模板文本 / 注释）内时原样保留。
 * 保护区间按**当前** text 重算（前一条 sub 会改变偏移），text 未变时复用。
 * 无保护区间（解析失败）时退化为普通替换——与修复前完全一致。
 *
 * `re` 必须带 `g` 标志；`emit(groups)` 接收捕获组（$1 起），返回替换文本。
 */
function replaceOutsideProtected(
  text: string,
  subs: ReadonlyArray<{ re: RegExp; emit: (groups: string[]) => string }>,
): string {
  let out = text
  let ranges: Array<[number, number]> = []
  let rangesFor: string | null = null
  for (const sub of subs) {
    if (!sub.re.global) throw new Error('replaceOutsideProtected: sub.re must carry the g flag')
    if (rangesFor !== out) {
      ranges = collectHoistProtectedRanges(out)
      rangesFor = out
    }
    const rr = ranges
    out = out.replace(sub.re, (...args: unknown[]) => {
      const match = args[0] as string
      const groups = args.slice(1, -2) as string[]
      const offset = args[args.length - 2] as number
      for (const [s, e] of rr) {
        if (offset >= s && offset + match.length <= e) return match
      }
      return sub.emit(groups)
    })
  }
  return out
}

// ── Namespaces ──

/**
 * 已装配的命名空间集合（标准库 `cad` + 宿主注册的库）。
 * DirectExecutor 经 ns.<binding>.<callee>() 调用——引擎不区分函数来自哪个库。
 */
export interface Namespaces {
  readonly cad: LibNamespace
  readonly [binding: string]: LibNamespace
}

// ── 结果类型 ──

/** 单条执行单元的耗时（`ExecutionStats.unitTimings` 的元素）。 */
export interface UnitTiming {
  /** 该单元起始行号（1 起）。 */
  line: number
  /** 该单元调用的 op 名（裸调用 / 赋值右值；块与纯表达式为空串）。 */
  callee: string
  /** 该单元从进入到记账完成的墙钟毫秒（含产物的身份槽同步与三角化）。 */
  ms: number
}

/**
 * 执行单元失败信息（与现状 failedAt 三字段兼容 + 新增 lineNo + 原始错误）。
 *
 * C1（建模实测问题整改）：新增 `expr`（出错表达式片段）与 `varName`（变量名）
 * 字段，使宿主/Agent 无需人工二分定位即可找到出错变量/表达式。
 */
export interface DirectExecFailedAt {
index: number
callee: string
message: string
lineNo?: number
/** 原始错误对象（runtime 层据类型决定重新抛出还是吞入 failedAt）。 */
error?: unknown
/** C1：出错表达式片段（unit.body 的前 N 字符截断，便于快速定位）。 */
expr?: string
/** C1：变量名（若可静态判定，取 unit.writes[0]；裸调用为 receiver 名）。 */
varName?: string
/** C1：分类后的错误码（E_VAR_REDECLARED / E_VAR_UNDEFINED / E_TYPE_MISMATCH）。 */
code?: string
/** 结构化诊断载荷（来自 OpError / FaijsError，如有）。 */
details?: Record<string, unknown>
/** Copy-pasteable fix hint (from ParseError/OpError/FaijsError when available). */
hint?: string
}

/** 单轮执行产出：ctx 快照 + 失败信息 + 已执行行号 + 块产出登记 + changed。 */
export interface DirectExecOutcome {
  /** 语句执行后 ctx 全部键 */
  ctxKeys: string[]
  /** 失败信息（无失败为 undefined） */
  failedAt?: DirectExecFailedAt
  /** 本轮新执行的行号（append 增量边界回显） */
  executedLines: number[]
  /**
   * 块单元产出登记（T1/A-6）：shape 名 → 块起始行号。
   * DirectExecutor 执行块单元前后对共享 ctx 做 diff，新增 shape 键
   * 登记于此——computeLiveShapes 用块起始行作 producerIdx 锚点
   * （块内产出不在 lines 里，无行级生产者）。
   */
  blockOutputs?: Map<string, number>
  /**
   * 变更登记（T2）：语句写值前后比对的产出——与 module 路径 exec.changed
   * 同语义。值变化的写入键收集于此（execute 全量重跑时旧值全 undefined →
   * 所有写入键都进 changed，与 module 路径行为一致）。
   */
  changed?: string[]
  /**
   * 原地写回登记（P25 §3.7.4 规则 2）：裸调用行 → 写回目标变量名。
   * 修改类裸调用（fai_drill(part0) 等）把结果写回首参——computeLiveShapes 用它
   * 做 producer 精确化（行号键，与 blockOutputs 同形态）。
   */
  inplaceWrites?: Map<number, string>
  /**
   * 语言级消费规则违规（方案 2026-11-08 §9）：warn 档收集的"消费后再引用"清单；
   * error 档直接抛 ParseError(`E_USE_AFTER_CONSUME`)，不会出现在这里。
   */
  consumeViolations?: ConsumeViolation[]
  /**
   * 本轮实际执行单元的耗时（同一次执行内就地计时，§9 之外的分析通道）。
   * 与 `ExecutionStats.unitTimings` 同源；执行失败时也保留已跑单元的数字。
   */
  unitTimings?: UnitTiming[]
}

/** 单次执行的参数。 */
export interface DirectExecOpts {
  /** 参数表：执行前预置到 ctx（ExecuteOptions.params 同义；参数行不执行） */
  params?: Record<string, unknown>
  /** 单元序数起始（startIndex 语义：行号之前的单元不执行，产物假定已在 ctx） */
  startLine?: number
  /**
   * 多文件 import 预置（§4.5）：顶层 import 行不执行，绑定值由 runtime 装载模块后
   * 预置进 ctx（shape 值 / 模块函数 / 命名空间对象）。先于 params 注入，参数可覆盖。
   */
  imports?: Record<string, unknown>
  /**
   * 单元执行前钩子（undo 逐单元快照；§4.10 E4）：每执行一个单元触发一次。
   * 第一参数 = 单元 id（`'s'+行号`，与 StatementSummary.id 同构——宿主按 id
   * 定位 summaries 不破裂）；第二参数 = 行号。append 只对新单元触发。
   */
  beforeStatement?: (stmtId: string, lineNo: number) => void
  /**
   * 单元执行后钩子（2026-10-23 stream preview）：每成功执行一个单元触发一次，
   * 与 beforeStatement 对称但允许返回 Promise（宿主可据此让出做背压）。
   * 第一参数 = 单元 id（`'s'+行号`）；第二参数 = 行号。
   *
   * 契约：**best-effort**——钩子抛错只记 console.error、不终止执行
   * （预览通道故障不得杀死真实执行；失败单元不触发本钩子）。
   */
  afterStatement?: (stmtId: string, lineNo: number) => void | Promise<void>
  /**
   * 整轮执行超时（§6.3 / D8，E_EXEC_LIMIT）：单元循环内逐单元检查 deadline，
   * 超时抛 {@link ExecutionLimitError}。不传则无超时（现状行为不变）。
   */
  executionTimeoutMs?: number
  /**
   * 语言级消费规则（方案 2026-11-08 §9）：每单元执行前查 `E_USE_AFTER_CONSUME`
   * （R-B），执行后按 `lineConsumes` 登记消费点（R-A）。不传 → 规则关闭，
   * 行为与改前逐字节一致。
   */
  consumeRule?: ConsumeRuleOptions
}

/** 单元行区间（P0 增量用：unitRanges 返回值）。 */
export interface UnitRange { lineNo: number; endLine: number }

/** 函数体 keep 登记（键 = 单元行号）。 */
export interface ExecKeepRecord {
  kept: Set<PartName>
  hidden: Map<PartName, boolean>
}

// ── DirectExecutor ──

/** DirectExecutor 构造选项：执行期可访问的已装配命名空间集合。 */
export interface DirectExecutorOptions {
  /** 已装配命名空间（cad + registerLib 注册库）；单元经 __ns.<binding> 访问 */
  namespaces: Namespaces
  /**
   * 身份槽 → PartName 键控缓存同步（T3；与 ModuleExecutor.setSolid 同语义）。
   * 语句执行后把 shape 身份槽里的 BREP solid 写入 runtime solidCache——
   * buildBrepTopology/directBrepSolids 依赖此缓存命中。
   * `shape` 为承载该 solid 的 Shape：其内部 BREP_TESS 槽携带**显示 mesh 的那份**
   * 三角化结果，runtime 据此写 brepChain.meshShapeCache（规则 1「一份 mesh」）。
   * 变换类 op 不传（或传的 shape 无该槽）时，runtime 会清掉该 part 的旧缓存，
   * 避免"新 solid + 旧 mesh"错配。
   */
  setSolid?: (partName: PartName, solid: BrepHandle, shape?: Shape) => void
  /** 身份槽 → faceEvolutionCache 同步（T3；与 ModuleExecutor.setFaceEvolution 同语义）。 */
  setFaceEvolution?: (partName: PartName, evo: unknown) => void
  /** 身份槽 → roleTableCache 同步（T3；与 ModuleExecutor.setRoleTable 同语义）。 */
  setRoleTable?: (partName: PartName, roleTable: unknown) => void
  /** 安全策略档位（A2 接入点：parseAndTransform 第一行过 Scanner；缺省 'strict'） */
  security?: SecurityPolicy
  /**
   * 执行后端（静态选定，无运行时回退；缺省 'vm'）。'interpreter' 在禁 eval
   * 环境（weapp / 严格 CSP）使用。
   */
  execBackend?: ExecBackendChoice
  /** Explicit per-runtime execution context (P1-4); defaults to the global context. */
  executionContext?: ExecutionContext
}

/**
 * DirectExecutor executes `.faijs` source text directly in the JS VM. Each
 * top-level statement is transformed mechanically (ctx hoisting + await
 * insertion + keep stripping) and run in an async wrapper against a shared
 * persistent `ctx`. No statement model, no deps, no folding, no IR.
 */
export class DirectExecutor {
  /** 持久变量容器（跨 execute/append/update 存活；与 ModuleExecutor.ctx 同角色） */
  readonly ctx: Record<string, unknown> = {}
  private executedLines = new Set<number>()
  private namespaces: Namespaces
  /** 安全策略档位（A2 接入点用） */
  private readonly securityPolicy: SecurityPolicy
  /** T3：身份槽同步钩子（runtime 注入） */
  private readonly setSolidHook?: (partName: PartName, solid: BrepHandle, shape?: Shape) => void
  private readonly setFaceEvolutionHook?: (partName: PartName, evo: unknown) => void
  private readonly setRoleTableHook?: (partName: PartName, roleTable: unknown) => void
  /** 当前完整源码（append 拼接用） */
  private fullCode = ''
  /** 函数体 keep 登记（exec.keep/exec.keepHidden 执行期登记；键 = 单元行号） */
  private readonly keepByLine = new Map<number, ExecKeepRecord>()
  /** 当前正在执行的单元行号（keep 登记归属锚点） */
  private activeLine: number | undefined
  /** P3：装配运动副位姿（成员名 → pose），collectDirectResult 消费。 */
  private kinematicsOut = new Map<PartName, AssemblyKinematicsPose>()
  /** 文件声明单位（load op 登记，PartName → UnitName），collectDirectResult 消费。 */
  private detectedUnitsOut = new Map<PartName, string>()
  /** 多零件降级零件数（load op 登记，PartName → count，§5.4），collectDirectResult 消费。 */
  private multiPartCountOut = new Map<PartName, number>()
  /** 导入模型结构（load op 登记，PartName → ImportModel，方案 2026-10-06 §5.5），collectDirectResult 消费。 */
  private importModelsOut = new Map<PartName, ImportModel>()
  /**
   * 当前 code **产出的 ctx 键**（= 全部单元的 writes 并集，纯由代码文本决定）。
   *
   * 为什么需要它（2026-10-19 切工程双缺陷）：`replayFrom` 只重放 `[startLine, ∞)`
   * 的单元，**没有任何一步会删掉"旧代码写过、新代码不再写"的 ctx 键**。于是切换
   * 工程后旧工程的变量还活在持久 ctx 里 —— `collectDirectResult` 扫 `listCtxKeys()`
   * 会把它们当成 outputs/terminals 带出去（旧工程的模型留在场景树上），而且
   * 这些"没有 producer 行"的变量在 live-shapes 判定里还会干扰终端的消费关系。
   *
   * 判据是代码文本而不是"上一轮执行过什么"：全量执行 = 全文 writes，重放 = 前缀
   * writes ∪ 重放 writes，两者相同 —— 增量与全量因此天然对齐（对拍口径）。
   */
  private writtenKeys = new Set<string>()
  /** 执行后端（静态选定；缺省 vm） */
  private readonly execBackend: ExecBackend
  /** Explicit execution context bound to every library call from this executor. */
  private readonly execCtx: ExecutionContext

  /** P3：读取装配运动副位姿快照（collectDirectResult 用；空 Map 表示无 joints）。 */
  get kinematicsSnapshot(): Map<PartName, AssemblyKinematicsPose> {
    return this.kinematicsOut
  }

  /** 文件声明单位快照（load op 语句执行后取走；空 Map 表示本批次无 load）。 */
  get detectedUnitsSnapshot(): Map<PartName, string> {
    return this.detectedUnitsOut
  }

  /** 多零件降级零件数快照（load op 语句执行后取走；空 Map 表示无多零件降级）。 */
  get multiPartCountSnapshot(): Map<PartName, number> {
    return this.multiPartCountOut
  }

  /** 导入模型结构快照（load op 登记；PartName → ImportModel）。 */
  get importModelsSnapshot(): Map<PartName, ImportModel> {
    return this.importModelsOut
  }

  constructor(options: DirectExecutorOptions) {
    this.execCtx = options.executionContext ?? getGlobalExecutionContext()
    this.namespaces = bindNamespacesToExecutionContext(options.namespaces, this.execCtx) as Namespaces
    this.setSolidHook = options.setSolid
    this.setFaceEvolutionHook = options.setFaceEvolution
    this.setRoleTableHook = options.setRoleTable
    this.securityPolicy = options.security ?? 'strict'
    this.execBackend = resolveExecBackend(options.execBackend ?? 'vm')
  }

  /** Run a synchronous body with this executor's execution context active. */
  private withCtx<T>(fn: () => T): T {
    return withExecutionContext(this.execCtx, fn)
  }

  /**
   * 热更新命名空间集合（registerLib 后）。
   * @param namespaces - 新的命名空间集合（含 cad 与全部注册库绑定）。
   */
  setNamespaces(namespaces: Namespaces): void {
    this.namespaces = bindNamespacesToExecutionContext(namespaces, this.execCtx) as Namespaces
  }

  /**
   * 函数体 keep 登记读（computeLiveShapes 的 KeepView.functionBody 输入；行号键）。
   * @param lineNo - 单元行号（exec.keep 执行期登记的归属锚点）。
   * @returns 该行号的函数体 keep 登记；无登记返回 undefined。
   */
  getKeepByLine(lineNo: number): ExecKeepRecord | undefined {
    return this.keepByLine.get(lineNo)
  }

  /**
   * 全部 keep 登记（调试/测试）。
   * @returns 已登记的行号列表（升序）。
   */
  listKeepLines(): number[] {
    return [...this.keepByLine.keys()].sort((a, b) => a - b)
  }

  /**
   * 读持久 ctx 变量。
   * @param name - 变量名。
   * @returns 当前值；未定义返回 undefined。
   */
  getCtxVar(name: string): unknown {
    return this.ctx[name]
  }

  /**
   * 写持久 ctx 变量（参数预置等）。
   * @param name - 变量名。
   * @param value - 待写入值。
   */
  setCtxVar(name: string, value: unknown): void {
    this.ctx[name] = value
  }

  /**
   * 持久 ctx 的全部键（append/执行结果组装扫描用）。
   * @returns 当前 ctx 键数组。
   */
  listCtxKeys(): string[] {
    return Object.keys(this.ctx)
  }

  /**
   * 已执行单元行号（append 增量边界回显）。
   * @returns 已执行行号升序数组。
   */
  get executedUnitLines(): number[] {
    return [...this.executedLines].sort((a, b) => a - b)
  }

  /**
   * 解析 code 的单元行区间与行偏移（P0 增量用：公共前缀扫描 → 单元行映射）。
   * 复用 `parseAndTransform` 的解析路径（含 `assertSecure`）。调用方据此
   * 将物理行号映射到单元起始行，再交给 `replayFrom`。
   * @param code - .faijs 源码文本。
   * @returns `{ ranges, lineOffset }`：ranges = 每个单元的闭区间 `[lineNo, endLine]`；
   *   lineOffset = parseBody 得到的行偏移（非标准解析基线时 ≠ 0）。
   */
  unitRanges(code: string): { ranges: UnitRange[]; lineOffset: number } {
    const { nodes, lineOffset, parseText } = this.parseBody(code)
    const declared = new Set<string>()
    const ranges: UnitRange[] = []
    for (const node of nodes) {
      if (node.type === 'ImportDeclaration') continue
      const rawLine = (node?.loc?.start?.line ?? 1) - lineOffset
      // 仅取行区间（lineNo/endLine），注入内容不消费——候选全集传空集即可。
      const unit = this.transformTopNode(node, parseText, declared, rawLine, lineOffset, new Set<string>())
      if (unit) ranges.push({ lineNo: unit.lineNo, endLine: unit.endLine })
    }
    return { ranges, lineOffset }
  }

  /**
   * 解析 code 的全部单元（含 writes），供增量 replayKeys 计算（P0-5）。
   * 复用 `parseAndTransform` 的解析路径（含 `assertSecure`）。
   * @param code - .faijs 源码文本。
   * @returns 每个单元的 `{ lineNo, endLine, writes }`。
   */
  unitRangesWithWrites(code: string): Array<{ lineNo: number; endLine: number; writes: string[] }> {
    const units = this.parseAndTransform(code)
    return units.map((u) => ({ lineNo: u.lineNo, endLine: u.endLine, writes: u.writes }))
  }

  /** 块单元产出登记（T1/A-6）：shape 名 → 块起始行号；execute 前后 ctx diff 生成。 */
  private blockOutputs = new Map<string, number>()

  /** 原地写回登记（P25 §3.7.4 规则 2）：裸调用行 → 写回目标变量名（行号键）。 */
  private readonly inplaceWrites = new Map<number, string>()

  /** 变更登记（T2）：语句写值前后比对的产出——与 module 路径 exec.changed 同语义。 */
  private changedSet = new Set<string>()

  /**
   * 逐单元执行耗时（本轮实际执行的单元，ms）。
   *
   * 为什么必须有：`execSpan` 只能给出「整段执行」一个数，宿主定位不到是哪一行慢。
   * 历史教训（2026-11-20 mweb perf 阶段 0）：用「前缀截断再相减」反推逐 op 成本，
   * 因 contentKey 随行号变化导致每个样本都是冷执行，增量为负——**减法不成立**。
   * 只有在同一次执行里就地计时才能得到真实的逐行成本。开销是每单元两次
   * `Date.now()`（8 个单元的脚本可忽略），故恒开、不设开关。
   */
  private readonly unitTimings: UnitTiming[] = []

  /** 语言级消费规则账本（§9）：跨单元存续；仅在 reset（全量重跑/dispose）清零。 */
  private readonly consumeTracker = new ConsumeTracker()

  /**
   * 查询变量是否已被消费及其消费行号（方案 2026-12-13 §3.4：测量快照合并用）。
   * @param name - 变量名（ctx 键）
   * @returns 消费行号；未被消费返回 undefined
   */
  getConsumedLine(name: string): number | undefined {
    return this.consumeTracker.getConsumedLine(name)
  }

  /**
   * 当前世代的消费账本快照（2026-12-14 F6：测量名册区分别名/中间件用）。
   * @returns 变量名 → 消费行号（只读副本，调用方改了也不影响执行期账本）
   */
  getConsumedSnapshot(): ReadonlyMap<string, number> {
    return this.consumeTracker.snapshot()
  }

  /** 本机函数形参表（local ABI，§3.4/§3.6）：函数名 → 形参名序。transformFunction
   *  定义时登记；emitCall 对末尾纯对象实参按名解包（splitPositionalOptions 语义）。 */
  private fnParams = new Map<string, string[]>()

  /** 清空 ctx 与状态（execute 全量 / dispose 用）。函数体 keep 登记一并清——全量重跑
   *  后行号键表只应含本场景的登记；不清理会泄漏上一场景的同行号登记（对拍红线）。 */
  reset(): void {
    for (const key of Object.keys(this.ctx)) delete this.ctx[key]
    this.executedLines.clear()
    this.fullCode = ''
    this.keepByLine.clear()
    this.kinematicsOut.clear()
    this.blockOutputs.clear()
    this.changedSet.clear()
    this.fnParams.clear()
    this.inplaceWrites.clear()
    this.writtenKeys.clear()
    this.consumeTracker.reset()
    clearOriginClaims()
    resetRootOriginBindings()
  }

  /**
   * 本代码产出的 ctx 键（全部单元 writes 的并集）。
   * @returns 只读集合；增量路径据此删除"新代码不再产出"的旧键。
   */
  get currentWrittenKeys(): ReadonlySet<string> {
    return this.writtenKeys
  }

  /**
   * 删除 ctx 变量（增量路径的 stale 键收敛用）。
   *
   * 只删"执行器自己写进去的"键；params / import seed 不在 writtenKeys 里，调用方
   * 只会传 stale 键，因此不会误删宿主预置量。函数形参表一并清 —— 同一个变量名当
   * 函数用过又消失时，残留的形参表会让下一次同名调用按旧 ABI 解包实参。
   * @param keys - 待删除的变量名。
   */
  deleteCtxVars(keys: readonly string[]): void {
    for (const key of keys) {
      delete this.ctx[key]
      this.fnParams.delete(key)
      this.writtenKeys.delete(key)
    }
  }


  /**
   * 全量执行（R3 update 语义同：清 ctx 重跑）。
   * @param code - .faijs 源码文本（扁平 op 行 / 容器体）。
   * @param opts - 参数与起始行。
   * @returns 执行产出（ctx 键快照 / failedAt / 已执行行号）。
   */
  async execute(code: string, opts?: DirectExecOpts): Promise<DirectExecOutcome> {
    this.reset()
    this.fullCode = code
    return this.runCode(code, opts)
  }

  /**
   * append 增量执行：共享 ctx 只执行新单元（行号 > 旧行集合）。
   * 前置缺失（引用不在 ctx 的变量）由调用方校验（AppendPrefixError 语义保留在 runtime）。
   * @param code - 新增语句文本。
   * @param opts - 参数与起始行（可选）。
   * @returns 执行产出（ctx 键快照 / failedAt / 本轮新执行行号）。
   */
  async append(code: string, opts?: DirectExecOpts): Promise<DirectExecOutcome> {
    const fullCode = this.fullCode === '' ? code : `${this.fullCode}\n${code}`
    this.fullCode = fullCode
    return this.runCode(fullCode, opts)
  }

  /**
   * update：参数/文本变更 → 全量重跑（R3；用户接受）。
   * @param _oldCode - 变更前文本（签名兼容保留；全量重跑不使用）。
   * @param newCode - 变更后文本。
   * @param opts - 参数与起始行（可选）。
   * @returns 执行产出（ctx 键快照 / failedAt / 已执行行号）。
   */
  async update(_oldCode: string, newCode: string, opts?: DirectExecOpts): Promise<DirectExecOutcome> {
    return this.execute(newCode, opts)
  }

  /**
   * 前缀重放（P0 增量核心）：保留 `[1, startLine)` 的 ctx 与状态不变，
   * 从 `startLine` 开始重放到末尾。调用方需先用 `unitRanges` 做行映射
   * 并通过 G0 闸门（`lineOffset === 0`）。
   *
   * 步骤（§4.3）：
   * 1. 解析全部单元（含安全扫描）；
   * 2. `replayUnits = units.filter(u => u.lineNo >= startLine)`；
   * 3. 计算待清键 `replayKeys = suffixWrites − prefixWrites`（减去前缀写入键
   *    是正确性要求——重赋值链中前缀产出不能被删）；
   * 4. 清理重放区间相关状态（executedLines / keepByLine / blockOutputs / changedSet /
   *    kinematicsOut / ctx replayKeys / fullCode）；
   * 5. `runCode(code, opts, units)`——传入已解析 units 避免重复解析与重复安全扫描。
   *
   * `ExecutionLimitError` / `ParseError` / 安全扫描异常一律原样上抛，
   * 不触发失败降级；只有 `outcome.failedAt` 才由调用方降级（§4.7）。
   * @param code - 变更后的完整 .faijs 源码文本。
   * @param startLine - 重放起始单元行号（含）。
   * @param opts - 执行参数。
   * @returns 执行产出。
   */
  async replayFrom(code: string, startLine: number, opts?: DirectExecOpts): Promise<DirectExecOutcome> {
    // 1. 解析全部单元（安全扫描对全文执行一次）
    const units = this.parseAndTransform(code)

    // 2. 区分前缀/后缀单元
    const replayUnits = units.filter((u) => u.lineNo >= startLine)

    // 3. 计算待清键
    const suffixWrites = new Set<string>()
    for (const u of replayUnits) for (const w of u.writes) suffixWrites.add(w)
    const prefixWrites = new Set<string>()
    for (const u of units) {
      if (u.lineNo < startLine) for (const w of u.writes) prefixWrites.add(w)
    }
    const replayKeys: string[] = []
    for (const w of suffixWrites) {
      if (!prefixWrites.has(w)) replayKeys.push(w)
    }

    // 4. 清理重放区间相关状态
    // 4a. executedLines 删除 >= startLine 的行
    for (const line of [...this.executedLines]) {
      if (line >= startLine) this.executedLines.delete(line)
    }
    // 4b. keepByLine 删除 >= startLine 的登记
    for (const line of [...this.keepByLine.keys()]) {
      if (line >= startLine) this.keepByLine.delete(line)
    }
    // 4c. blockOutputs 删除值 >= startLine 的条目
    for (const [key, line] of [...this.blockOutputs]) {
      if (line >= startLine) this.blockOutputs.delete(key)
    }
    // 4d. clearRoundState: changedSet + kinematicsOut
    this.clearRoundState()
    // 4e. ctx 删除 replayKeys 中的键
    for (const key of replayKeys) {
      delete this.ctx[key]
    }
    // 4f. fullCode 更新
    this.fullCode = code

    // 5. runCode（传入已解析 units 避免重复解析）
    return this.runCode(code, opts, units)
  }

  /**
   * 清空轮次状态（P0 增量用）：`changedSet` + `kinematicsOut`。
   * 在增量重放前调用，避免上一轮的 `changed` / kinematics 拗留被带入本轮结果。
   * 零变更路径（§4.6）也需调用——否则会把上一轮的 `changed` 原样带回。
   */
  clearRoundState(): void {
    this.changedSet.clear()
    this.kinematicsOut.clear()
  }

  // ── 主流程 ──

  /**
   * 语句／块产出的身份登记：整值 `setName` + 身份槽 → PartName 键控缓存同步。
   *
   * 多产物 op（`outputs: ['positive','negative']`，如 `splitByPlane`）的产物是
   * `Record<string, Shape>`：成员 Shape 必须**各自**登记 `<var>.<key>`——
   * 否则后续语句以成员（`sp.negative`）作输入时，血缘 N1 判「输入没有 PartName」
   * 而拒绝（`E_TOPO_UNTRACKED_INPUT`）。契约写法（`const { positive } = …`）走
   * 解构写入、本就有变量名；两条写法在这里收敛到同一份成员身份。
   *
   * @param value - the statement/block output value (Shape, or multi-output record).
   * @param name - the PartName derived from the written variable.
   */
  private registerOutputIdentity(value: unknown, name: PartName): void {
    if (value === null || typeof value !== 'object') return
    this.nameAndSyncSlot(value, name)
    // 非 Shape 的值：只可能是多产物 Record（成员是 Shape）或普通对象/数组。
    // 只认成员 Shape——普通对象（参数包等）不会被误命名。
    if (isShape(value)) return
    for (const [key, member] of Object.entries(value as Record<string, unknown>)) {
      if (isShape(member)) {
        this.nameAndSyncSlot(member, asPartName(`${name}.${key}`))
      } else if (Array.isArray(member)) {
        member.forEach((el, i) => {
          if (isShape(el)) this.nameAndSyncSlot(el, asPartName(`${name}.${key}.${i}`))
        })
      }
    }
  }

  /** `setName` + 身份槽 → PartName 键控缓存（solid/faceEvolution/roleTable）同步。 */
  private nameAndSyncSlot(value: object, name: PartName): void {
    setName(value, name)
    const slot = getSlot(value)
    if (slot?.solid !== undefined) this.setSolidHook?.(name, slot.solid as BrepHandle, value as Shape)
    if (slot?.faceEvolution) this.setFaceEvolutionHook?.(name, slot.faceEvolution)
    // part 键优先；多产物成员（`r.positive`）与普通赋值（`let part = r.positive`）
    // 的 part 键从未登记过，回落到 Shape 出生表（fromBrep 挂的对象键）——否则
    // splitByPlane 两半的 naming 行全是 role=null（P2-3）。
    const table = runtimeLineage.tableOfPart(name) ?? runtimeLineage.tableOfShape(value)
    if (table) this.setRoleTableHook?.(name, table)
  }

  private async runCode(code: string, opts?: DirectExecOpts, preParsedUnits?: TransformedUnit[]): Promise<DirectExecOutcome> {
    // §1.4/1.5 lineage: a fresh program execution owns a fresh blood-line graph.
    // Clearing here (not in execute/append/update individually) keeps every
    // runCode — including append/update replays of the full code — self-contained,
    // so N3 never misfires on an edited statement from a prior run.
    this.withCtx(() => {
      runtimeLineage.clear()
      // PMI 注册表与血缘图同生命周期：聚合靠回溯血缘，图清了表也必须清，
      // 否则上一轮执行的标注会挂到同名的 part 上串味。
      resetPmiRegistry()
      // R2.2: each script run owns fresh origin claims and root-binding stack.
      clearOriginClaims()
      resetRootOriginBindings()
    })
    // 逐单元耗时只描述**本轮**：上一轮的条目不能冒充这一轮的（增量执行只重放
    // 后缀，留着旧行号会让宿主把"这次没跑的行"也当成耗时来源）。
    this.unitTimings.length = 0
    // import 预置（§4.5：顶层 import 行不执行，绑定值先入 ctx），随后参数预置可覆盖
    for (const [k, v] of Object.entries(opts?.imports ?? {})) this.ctx[k] = v
    // 参数预置（ExecuteOptions.params → ctx；参数行不执行，与现状语义一致）
    for (const [k, v] of Object.entries(opts?.params ?? {})) this.ctx[k] = v

    // keep 登记 sink（函数体 exec.keep / exec.keepHidden 执行期登记 → 行号键表；
    // 替代 ModuleExecutor.internalKeep 的 StmtId 键——DirectExecutor 无语句模型）
    this.withCtx(() => setKeepSink((_stmtId, names, decl) => this.registerKeepByLine(names, decl)))
    try {
      // params/imports 预置键作为安全扫描器的 knownNames（避免 SEC_FREE_IDENT 误杀）
      const extraKnown = [
        ...Object.keys(opts?.params ?? {}),
        ...Object.keys(opts?.imports ?? {}),
        ...Object.keys(this.ctx), // append 场景：已执行产出变量名
      ]
      const units = preParsedUnits ?? this.parseAndTransform(code, extraKnown)
      // 本轮成功执行的单元行号（返回值字段；与实例 this.executedLines（累计 Set）
      // 并存——数组是 DirectExecOutcome.executedLines 的契约形态）。
      const executedLines: number[] = []
      let failedAt: DirectExecFailedAt | undefined

      // 整轮超时（§6.3 / D8，E_EXEC_LIMIT）：单元循环内逐单元检查 deadline。
      // R-7 已收口（2026-12-11 控制流收窄）：循环/switch/try 语法全位拒绝，块单元
      // （if/裸块）内不存在不可返回的原生循环，deadline 的单元间检查覆盖全部可达执行。
      const timeoutMs = opts?.executionTimeoutMs
      const deadline = timeoutMs !== undefined && timeoutMs > 0 ? Date.now() + timeoutMs : undefined

      let order = 0
      // 顶层函数声明提升（JS 语义，2026-11-02）：transformFunction 把函数定义发射为
      // `__ctx.<name> = async function ...` 赋值——顺序执行时"调用在定义之前"的语句
      // 会命中尚未注册的 `__ctx.<name>` → "__ctx.<name> is not a function"（用户
      // 场景：AI 生成的脚本把 function 定义写在调用之后）。执行主序列前先注册本批
      // 顶层函数声明单元，恢复声明提升语义；vm 函数体内由 JS 引擎原生 hoist，
      // interp 的 execBody 预扫（exec-stmt.ts），两后端可观察一致。
      for (const unit of units) {
        if (!unit.isFnDecl) continue
        if (opts?.startLine !== undefined && unit.lineNo < opts.startLine) continue
        if (this.executedLines.has(unit.lineNo)) continue
        if (deadline !== undefined && Date.now() >= deadline) {
          throw new ExecutionLimitError(timeoutMs ?? 0)
        }
        const tUnit = Date.now()
        const r = await this.runUnitTracked(unit, units.indexOf(unit), opts)
        this.unitTimings.push({ line: unit.lineNo, callee: unit.callee ?? '', ms: Date.now() - tUnit })
        if (!r.ok) {
          failedAt = r.failedAt
          break
        }
        executedLines.push(unit.lineNo)
      }
      if (!failedAt) {
        for (const unit of units) {
          const idx = order++
          if (opts?.startLine !== undefined && unit.lineNo < opts.startLine) continue
          if (this.executedLines.has(unit.lineNo)) continue
          if (deadline !== undefined && Date.now() >= deadline) {
            throw new ExecutionLimitError(timeoutMs ?? 0)
          }
          const tUnit = Date.now()
          const r = await this.runUnitTracked(unit, idx, opts)
          this.unitTimings.push({ line: unit.lineNo, callee: unit.callee ?? '', ms: Date.now() - tUnit })
          if (!r.ok) {
            failedAt = r.failedAt
            break
          }
          executedLines.push(unit.lineNo)
        }
      }
      // ctx 产出登记（writtenKeys = 本 code 的 writes 并集）：必须在返回结果前刷新，
      // 下一次 update 用它算 stale 键。按 `executedLines` 过滤而不是照抄全部单元：
      //   ① 重放路径里前缀单元"本轮"没执行，但它在上一轮执行过、ctx 里确实有产出，
      //      executedLines 里仍有它的行号 → 不会被漏算；
      //   ② 语句级失败时只算跑到的那几条，不会把没执行的单元的写键谎报成"ctx 里有"，
      //      否则下一次 update 会少删真正的 stale 键。
      this.writtenKeys.clear()
      for (const unit of units) {
        if (!this.executedLines.has(unit.lineNo)) continue
        for (const w of unit.writes) this.writtenKeys.add(w)
      }
      return {
        ctxKeys: Object.keys(this.ctx),
        failedAt,
        executedLines,
        blockOutputs: this.blockOutputs,
        inplaceWrites: this.inplaceWrites,
        changed: this.changedSet.size > 0 ? [...this.changedSet] : undefined,
        ...(this.consumeTracker.violations.length > 0
          ? { consumeViolations: [...this.consumeTracker.violations] }
          : {}),
        ...(this.unitTimings.length > 0 ? { unitTimings: [...this.unitTimings] } : {}),
      }
    } finally {
      // 任何路径（含 ExecutionLimitError / ParseError 中断）都清 sink，防泄漏到下一执行
      this.withCtx(() => setKeepSink(undefined))
    }
  }

  /**
   * Append 前缀校验（runtime 层 AppendPrefixError 语义保留，E2）：把待 append 的
   * 新语句拼到 fullCode 后解析，对「尚未执行」的单元逐个校验 refs——引用必须已由
   * 持久 ctx（先前执行产出）或本批更早单元产出。缺引用
   * → 返回首个 {unitLine, varName}。
   * @param code - 待 append 的新语句文本（runtime 传新行）。
   * @returns 首个缺失引用；无缺失返回 undefined。
   */
  missingPrefixVar(code: string): { unitLine: number; varName: string } | undefined {
    const fullCode = this.fullCode === '' ? code : `${this.fullCode}\n${code}`
    // 预检：跳过安全扫描（append 场景由 runtime 层先做 missingPrefixVar，再做 A1 安全扫描）。
    const units = this.parseAndTransform(fullCode, undefined, true)
    const available = new Set<string>(Object.keys(this.ctx))
    for (const unit of units) {
      if (!this.executedLines.has(unit.lineNo)) {
        for (const ref of unit.refs) {
          if (!available.has(ref)) return { unitLine: unit.lineNo, varName: ref }
        }
      }
      for (const w of unit.writes) available.add(w)
    }
    return undefined
  }

  /**
   * 应用待处理装配变换（R11②，P1）：取走 takePendingAssemblyTransforms 的全部登记，
   * 对 compound 成员做 mesh 顶点烘焙 + BREP 刚体变换（p' = R·(p−pivot) + pivot + translation），
   * 差异：direct 模式无 DAG → 不做 computeDownstream 下游失效重算。
   * T3/T4：变换后同步身份槽 → solidCache（setSolidHook）并登记 changedSet。
   */
  private applyPendingAssemblyTransforms(): void {
    const pending = takePendingAssemblyTransforms()
    const pendingKin = takePendingAssemblyKinematics()
    if (pending.length === 0 && pendingKin.length === 0) return
    // 引擎未初始化（纯 mesh 装配场景）→ kernel null，仅做 mesh 顶点烘焙。
    let kernel: BrepEngineApi | null = null
    try { kernel = getBrepApi() } catch { /* no engine -> mesh-only bake */ }
    for (const { compound, transforms } of pending) {
      const behavior = getSlot(compound)?.behavior as { memberNames?: string[] } | undefined
      if (!behavior?.memberNames) continue
      const children = (compound as { children?: Shape[] }).children ?? []
      const memberNames = behavior.memberNames
      for (const t of transforms) {
        const member = children[t.index]
        const name = memberNames[t.index]
        if (!member || typeof member !== 'object') continue
        // 变量名 = solidCache/faceEvolutionCache 的键（语句产出时 setName 登记，与
        // 逐单元 setSolid 同步同源）。装配 memberNames 是 CadQuery 风格的短名
        // （约束 DSL 引用用），不能当缓存键用——否则更新写空、变量名键仍指向
        // 已 release 的悬空句柄（导出阶段 buildBrepTopology → INVALID_SHAPE_ID）。
        const varName = nameOf(member) as string | undefined
        // mesh 原地变换（保留同一对象引用，ctx 与 compound.children 同步看到变更）
        Object.assign(member, applyTransform(member, t.quaternion, t.pivot, t.translation, t.rotationMatrix))
        // BREP 刚体变换（可选）：新 solid 写身份槽 + solidCache（T3）
        const solid = brepOf(member) as BrepHandle | undefined
        if (kernel && solid) {
          const transformed = applyTransformBrep(kernel, solid, t.quaternion, t.pivot, t.translation)
          // 刚体变换面序保持不变：用 identity hash 演化传播 roleTable，使装配位姿后
          // 的成员仍能用原 origin/role 解析到变换后的正确面（而非丢命名的无角色面）。
          const oldTable = inputRoleTable(member as Shape) as RoleTable | undefined
          const newTable = oldTable && oldTable.size > 0
            ? propagateAllOrigins(oldTable, identityHashEvolution(kernel, solid, transformed))
            : oldTable
          const newEvo = identityEvolution(kernel, transformed)
          const slot = ensureSlot(member)
          slot.solid = transformed
          if (newTable) runtimeLineage.attachShapeTable(member as object, newTable)
          slot.faceEvolution = newEvo
          // 刚体变换后旧 BREP_TESS 槽里的 faceGroups/三角化仍对应变换前句柄：
          // 保留会让 buildBrepTopology 用「新 solid + 旧 mesh」错配出零面积面表，
          // 进而把零质心行快照写回 slot.faceHints、毒化 EntityRef 解析。丢弃旧槽，
          // 让拓扑走 transformed solid 的完整构建（显示仍用已变换的 positions）。
          Reflect.deleteProperty(member, BREP_TESS)
          // 装配位姿改变了成员几何：slot.faceHints 是 resolveFaceGeometry 的行快照优先源，
          // 若不刷新，EntityRef 会读到变换前的质心/法向（静默错面）。按新句柄重采一次。
          try {
            const faceHandles = kernel.getSubShapes(transformed, 'face')
            slot.faceHints = faceHandles.map((h) => captureFaceHint(kernel, h))
          } catch { /* 采样失败不阻断装配求解 */ }
          // 同一 Shape 对象可能通过别名被多个 ctx 键引用（`let alias = b`）；
          // 变换必须把**所有**引用该成员的缓存键一起改写到新句柄，否则未更新的
          // 别名仍指向已释放旧句柄（后续拓扑/导出报 INVALID_SHAPE_ID）。
          const cacheKeys: string[] = []
          for (const key of Object.keys(this.ctx)) {
            if (this.ctx[key] === member) cacheKeys.push(key)
          }
          const cacheKey = varName ?? name
          if (cacheKeys.length === 0 && cacheKey) cacheKeys.push(cacheKey)
          for (const key of cacheKeys) {
            this.setSolidHook?.(asPartName(key), transformed, member as Shape)
            this.setFaceEvolutionHook?.(asPartName(key), newEvo)
            if (newTable) this.setRoleTableHook?.(asPartName(key), newTable)
          }
          if (cacheKeys.length === 0 || !this.setSolidHook) {
            try { kernel.release(solid) } catch { /* 已释放 */ }
          }
        }
        // changed 以变量名键登记（宿主按变量名刷新 statementCache/场景）；成员名
        // 不同时也保留，兼容按成员名消费位姿的宿主（P3 kinematics 语义不变）。
        if (name) this.changedSet.add(name)
        if (varName && varName !== name) this.changedSet.add(varName)
      }
    }
    // P3：装配运动副位姿（joints 驱动）——成员名 → pose，collectDirectResult 消费。
    // 与 transforms 独立收集：全部成员恒等时 transforms 为空但 kinematics 非空。
    for (const { compound, kinematics } of pendingKin) {
      const behavior = getSlot(compound)?.behavior as { memberNames?: string[] } | undefined
      if (!behavior?.memberNames) continue
      const memberNames = behavior.memberNames
      for (const name of memberNames) {
        const pose = kinematics[name]
        if (pose) this.kinematicsOut.set(asPartName(name), pose)
      }
    }
  }

  /** 单单元执行：委托注入的执行后端（锚点/keep-sink 在调用前设置）。 */
  private async runUnit(unit: TransformedUnit): Promise<void> {
    // 执行锚点：库函数体 exec.keep / primitive 命名读 getCurrentStmt()?.outputs
    // ——用 ExecutionAnchor 轻量锚点（行号 + 写键）。
    const anchor: ExecutionAnchor = {
      id: `s${unit.lineNo}`,
      outputs: unit.writes.map((w) => w as PartName),
      ...(unit.callee !== undefined ? { callee: unit.callee } : {}),
      hasAssignment: unit.writes.length > 0,
    }
    this.withCtx(() => setCurrentStmt(anchor))
    try {
      if (unit.keepDirective) {
        const { verb, target } = unit.keepDirective
        this.withCtx(() => traceKeep(verb, target, this.ctx[target]))
      }
      await this.withCtx(() => this.execBackend.runUnit(unit, {
        ctx: this.ctx,
        namespaces: this.namespaces,
        isGeom: isGeomValue,
      }))
    } finally {
      this.withCtx(() => {
        setCurrentStmt(undefined)
        // 文件声明单位（load op 登记的 pending 元数据）按本语句收编。
        const pendingUnits = takePendingDetectedUnits()
        for (const [part, unit] of pendingUnits) {
          this.detectedUnitsOut.set(part, unit)
        }
        // 多零件降级零件数（load op 登记的 pending 元数据，§5.4）按本语句收编。
        const pendingMulti = takePendingMultiPartCounts()
        for (const [part, count] of pendingMulti) {
          this.multiPartCountOut.set(part, count)
        }
        // 导入模型结构（load op 登记，方案 2026-10-06 §5.5）按本语句收编。
        for (const [part, model] of takePendingImportModels()) {
          this.importModelsOut.set(part, model)
        }
      })
    }
  }

  /**
   * 执行单个单元并完成全部记账（T2 changed / T3 身份槽 / block 产出 / keep 收编 /
   * before/afterStatement 钩子 / executedLines 落账）。主序列与顶层函数声明预注册
   * （2026-11-02 hoisting 修复）共用同一路径，两处行为保持一致。
   *
   * @returns ok=false 时携带 failedAt（DirectExecutor 吞掉全部执行错误到 failedAt
   *  的既有语义；ParseError 例外——直接抛给调用方）。
   */
  private async runUnitTracked(
    unit: TransformedUnit,
    idx: number,
    opts: DirectExecOpts | undefined,
  ): Promise<{ ok: boolean; failedAt: DirectExecFailedAt | undefined }> {
    this.withCtx(() => {
      opts?.beforeStatement?.(`s${unit.lineNo}`, unit.lineNo)
    })
    let consumed: string[] | undefined
    try {
      this.activeLine = unit.lineNo
      // R-B（消费规则 §9）：消费点之后再读 → 违规。必须在执行前查——本单元自己的
      // 读是输入，不是违规；消费由本单元产生，走 markConsume（执行后）。
      this.precheckConsume(unit, opts)
      // T2：changed 跟踪——执行前捕获写键旧值（与 module 路径 oldWrites 同语义）。
      const oldWrites = new Map<string, unknown>()
      for (const w of unit.writes) oldWrites.set(w, this.ctx[w])
      // 块单元：执行前后做 ctx diff，登记新增 shape 键 → blockOutputs
      // （块内产出不在 lines 里，computeLiveShapes 用块起始行作 producerIdx）。
      const ctxBefore = unit.isBlock ? new Set(Object.keys(this.ctx)) : null
      this.withCtx(() => beginHandleScope())
      let unitErr: unknown
      let unitFailed = false
      try {
        await this.runUnit(unit)
      } catch (e) {
        unitFailed = true
        unitErr = e
      } finally {
        this.withCtx(() => endHandleScope(unitFailed))
      }
      if (unitFailed) throw unitErr
      this.withCtx(() => {
        // T2：changed 登记——执行后比对写键值变化（与 module 路径 exec.changed.add 同语义）。
        for (const [w, old] of oldWrites) {
          if (old !== this.ctx[w]) this.changedSet.add(w)
        }
        if (ctxBefore) {
          // 块产出登记：新增键 + 块内重写键（writes 收集了所有 __ctx.<name> = 赋值）
          for (const key of Object.keys(this.ctx)) {
            if (!ctxBefore.has(key)) {
              this.blockOutputs.set(key, unit.lineNo)
              this.changedSet.add(key)
              // T3：块产出的新键也需同步身份槽 → solidCache（含多产物成员）
              this.registerOutputIdentity(this.ctx[key], asPartName(key))
            }
          }
          for (const w of unit.writes) this.blockOutputs.set(w, unit.lineNo)
        }
        for (const w of unit.writes) {
          // T3：身份槽 → PartName 键控缓存同步（与 ModuleExecutor.afterStatement
          // 的 slot→solidCache/faceEvolutionCache/roleTableCache 同步同语义）。
          // buildBrepTopology/directBrepSolids/buildNamingInput 依赖此缓存命中。
          this.registerOutputIdentity(this.ctx[w], asPartName(w))
        }
        // T3/T4: Assembly transform propagation — same semantics as
        // ModuleExecutor.applyPendingAssemblyTransforms: take pending transforms
        // from runtime-state, apply to member shapes (mesh in-place + BREP slot +
        // solidCache), record changed. Direct path has no deps graph for
        // downstream recompute, but since execution is sequential, downstream
        // statements naturally re-read the already-transformed members.
        this.applyPendingAssemblyTransforms()
        // R-A（消费规则 §9）：登记本单元的消费点。必须在执行之后、写入落定之后——
        // 消费语句自己要读输入（执行期输入必须还在）。
        consumed = this.markConsume(unit, opts)
      })
    } catch (err) {
      if (err instanceof ParseError) throw err
      // DirectExecutor swallows ALL execution errors into failedAt
      // (including TypeError for no_such_op). The runtime layer
      // (executeDirectText etc.) inspects failedAt.error to decide
      // whether to re-throw business errors (matching module path's
      // runWithFailureHandling: only OpError / BrepUnsupportedError /
      // MeshUnsupportedError stay in failedAt; others are re-thrown).
      // C1（建模实测问题整改）：enrich failedAt with expr/varName for
      // actionable diagnostics — host/Agent can locate the failing
      // variable or expression without manual bisection.
      const varName = unit.writes.length > 0 ? unit.writes[0] : undefined
      const rawExpr = unit.body
      const expr = rawExpr.length > 120 ? rawExpr.slice(0, 120) + '…' : rawExpr
      // Classify common runtime errors with specific codes + hints.
      const enriched = enrichRuntimeError(err, varName, unit.lineNo, rawExpr, (receiver) => {
        // 只有「已装配命名空间」才查：ctx 里的数组/对象（`a.map(...)`）不在其列，
        // 它们的成员由 JS 语义决定，猜候选只会指错方向。
        const ns = Object.hasOwn(this.namespaces, receiver) ? this.namespaces[receiver] : undefined
        return ns === undefined ? undefined : callableNames(ns)
      })
      const rawDetails = err && typeof err === 'object'
        ? (err as { details?: unknown }).details
        : undefined
      const details = rawDetails && typeof rawDetails === 'object' && !Array.isArray(rawDetails)
        ? rawDetails as Record<string, unknown>
        : undefined
      const rawHint = err && typeof err === 'object'
        ? (err as { hint?: unknown }).hint
        : undefined
      const hint = typeof rawHint === 'string' && rawHint.length > 0
        ? rawHint
        : (typeof (enriched as { hint?: unknown }).hint === 'string'
            ? (enriched as { hint?: string }).hint
            : undefined)
      return {
        ok: false,
        failedAt: {
          index: idx,
          callee: unit.callee ?? '',
          message: enriched.message,
          lineNo: unit.lineNo,
          error: err,
          expr,
          varName,
          ...(enriched.code ? { code: enriched.code } : {}),
          ...(details ? { details } : {}),
          ...(hint ? { hint } : {}),
        },
      }
    } finally {
      this.activeLine = undefined
    }
    // F1（2026-10-23 stream preview）：**仅在单元成功时到达**（失败 → catch 内
    // return）。executedLines 落账后触发 afterStatement；钩子 best-effort——
    // 抛错只记日志不终止执行（预览通道故障不得杀死真实执行）。
    this.executedLines.add(unit.lineNo)
    try {
      let afterHookResult: void | Promise<void> | undefined
      this.withCtx(() => {
        afterHookResult = opts?.afterStatement?.(`s${unit.lineNo}`, unit.lineNo)
      })
      await afterHookResult
    } catch (err) {
      console.error(`[faijs] afterStatement hook failed for s${unit.lineNo}`, err)
    }
    // R-C（§9.5）：释放必须排在钩子之后——预览帧读的是"本语句执行后"的 ctx。
    // 错误不吞（释放失败意味着句柄/缓存真出问题，按项目红线直接抛）。
    this.withCtx(() => this.releaseConsumed(consumed ?? [], opts))
    return { ok: true, failedAt: undefined }
  }

  /**
   * ctx 里当前是几何值的键（消费判定 R3 的输入；结构判定与 runtime 的
   * isShapeLike/isCompoundLike 同构——不要求库函数返回值挂 WeakSet 身份）。
   * @returns 几何变量名集合（每次调用按当前 ctx 现算，随写入自动更新）
   */
  private geometryVarNames(): Set<PartName> {
    const out = new Set<PartName>()
    for (const key of Object.keys(this.ctx)) {
      const v = this.ctx[key] as unknown
      if (!v || typeof v !== 'object') continue
      const o = v as Record<string, unknown>
      const structural = 'positions' in o && 'indices' in o
      if (structural || isCompoundLike(v)) out.add(asPartName(key))
    }
    return out
  }

  /**
   * 变量名 → 是否承载体积（R6/R7 的唯一输入，三处调用点共用）。
   *
   * 与 {@link geometryVarNames} 同源（ctx 现值），值 → 体积性走
   * `shape-kind.volumetricOfValue`。非几何 / 不可判定 → `undefined`（调用方按
   * 体积型保守处理）。**不缓存**：ctx 会被覆盖写（同名新值换档位），缓存会给出
   * 上一代的答案。
   *
   * @param name - ctx 变量名。
   * @returns true / false，非几何或不可判定时 undefined。
   */
  volumetricOf(name: string): boolean | undefined {
    return volumetricOfValue(this.ctx[name])
  }

  /**
   * R-B：单元执行前的"消费后再引用"检查（§9）。
   *
   * warn 档把违规交给宿主收集（onViolation）；error 档直接抛
   * `ParseError(E_USE_AFTER_CONSUME)`——runUnitTracked 的 catch 对 ParseError
   * 是原样上抛（不进 failedAt），宿主会当成语言错误而不是执行失败。
   * @param unit - 待执行单元（读引用取自变换后 body）
   * @param opts - 执行参数（consumeRule 缺省 = 规则关闭）
   */
  private precheckConsume(unit: TransformedUnit, opts: DirectExecOpts | undefined): void {
    const rule = opts?.consumeRule
    if (!rule) return
    const reads = collectCtxReads(unit.body)
    if (reads.size === 0) return
    const violations = this.consumeTracker.preCheck(reads, unit.lineNo)
    if (violations.length === 0) return
    if (rule.mode === 'error') {
      throw new ParseError(
        describeViolation(violations[0], 'error'),
        unit.lineNo,
        'E_USE_AFTER_CONSUME',
        undefined,
        undefined,
        { name: violations[0].name, producerLine: violations[0].producerLine, consumeLine: violations[0].consumeLine, useLine: violations[0].useLine },
        `add a statement '${violations[0].name}.keep()' before line ${violations[0].consumeLine}`,
      )
    }
    for (const v of violations) rule.onViolation?.(v)
  }

  /**
   * R-A：单元执行后登记消费点（§9），并返回**本单元消费掉的变量名**（供 R-C 释放）。
   *
   * 判定唯一真源是 `lineConsumes`（live-shapes.ts），这里只提供它的两个输入：
   * 候选几何名（ctx 现值结构判定）与 keep 视图。自赋值（`a = a.sub(b)`）里 a
   * 是被覆盖的写目标、b 才是被消费的输入——所以写者先开新世代、再跳过自身。
   * @param unit - 刚执行成功的单元
   * @param opts - 执行参数
   * @returns 本单元消费（且需立刻释放）的变量名
   */
  private markConsume(unit: TransformedUnit, opts: DirectExecOpts | undefined): string[] {
    const rule = opts?.consumeRule
    if (!rule) return []
    const written = new Set(unit.writes)
    for (const w of unit.writes) this.consumeTracker.commitWrite(w, unit.lineNo)
    // 块 / 函数声明单元没有语句摘要（块内语句不在 meta.lines 里）：首版不判消费，
    // 与 live-shapes 对块的处理（词法级 blockConsumes）保持一致，见方案 §9.9。
    const line = rule.lines.find((l) => l.line === unit.lineNo)
    if (!line) return []
    // 口径唯一（2026-11-08 用户规定）：lineConsumes 判真即消费。R3 在其内部按
    // "输出是否几何"结构判定——装配描述 / 板件 / 草图 / 测量结果不消费输入，
    // 派生后仍产出几何的 op（fai_drill 等）照样消费。要保留输入只能 keep()。
    const reads = collectCtxReads(unit.body)
    if (reads.size === 0) return []
    const shapeVars = this.geometryVarNames()
    const consumed: string[] = []
    for (const name of reads) {
      if (written.has(name)) continue
      const pn = asPartName(name)
      if (!shapeVars.has(pn)) continue
      if (lineConsumes(line, pn, rule.keep, shapeVars, (n) => this.volumetricOf(n))) {
        this.consumeTracker.markConsumed(name, unit.lineNo)
        consumed.push(name)
        if (getMeasuredNames().has(name)) {
          const callee = line.callee ?? unit.callee ?? ''
          reportRuntimeNoticeOnce(
            `I_CONSUMED_AFTER_MEASURE:${name}`,
            `variable "${name}" was measured before being consumed by "${callee}" at line ${unit.lineNo}; ` +
              `its measurement remains in the execution snapshot (use keep/keepHidden to retain the geometry)`,
            { code: 'I_CONSUMED_AFTER_MEASURE', severity: 'info', op: callee, lineNo: unit.lineNo },
          )
        }
      }
    }
    return consumed
  }

  /**
   * R-C：消费即释放（§9.5）。顺序固定——先让宿主释放派生缓存/句柄
   * （`releasePartCaches`，句柄所有权方），再删本执行器的 ctx 值引用。
   * 反序会把内核资源留在缓存里（与增量 stale 路径 L2887-2890 同一口径）。
   * @param names - 本单元消费掉的变量名
   * @param opts - 执行参数
   */
  private releaseConsumed(names: readonly string[], opts: DirectExecOpts | undefined): void {
    const rule = opts?.consumeRule
    if (!rule || names.length === 0) return
    // 只有 error 档释放（warn = 过渡档，只报不释放；见 ConsumeRuleOptions.onConsumed）。
    if (rule.mode !== 'error') return
    // 只释放"仍是本变量当前世代"的：同一条语句把它写回去（自赋值）时不删新值。
    const targets = names.filter((n) => this.consumeTracker.isConsumed(n))
    if (targets.length === 0) return
    rule.onConsumed?.(targets)
    this.deleteCtxVars(targets)
  }

  /** 行号 → 函数体 keep 登记（exec.keep/exec.keepHidden；与 live-shapes KeepView 对齐）。 */
  private registerKeepByLine(names: PartName[], decl: { kept: boolean; hidden: boolean }): void {
    if (this.activeLine === undefined) return
    let rec = this.keepByLine.get(this.activeLine)
    if (!rec) {
      rec = { kept: new Set(), hidden: new Map() }
      this.keepByLine.set(this.activeLine, rec)
    }
    for (const n of names) {
      // hidden 表收**所有**声明（含 hide：kept=false），kept 表只收豁免消费的那些。
      if (decl.kept) rec.kept.add(n)
      rec.hidden.set(n, decl.hidden)
    }
  }

  // ── 解析与变换 ──

  /**
   * 顶层 import/export 之外的容器体（扁平/容器归一）：优先把源码整体按 ESM module
   * 解析——顶层 `import` 声明在模块作用域合法（多文件 §4.5：import 行不执行，绑定由
   * runtime 经 opts.imports 预置 ctx）；无 export default 的扁平代码取顶层语句为单元。
   * 兼容回退：非容器旧文本（顶层 return/await 的 AI 手写体）按原封装
   * `export default async (...) => { ... }` 解析（函数作用域放行）。
   */
  private parseBody(code: string): { nodes: ASTNode[]; lineOffset: number; parseText: string } {
    const parseAs = (text: string): ASTNode => {
      return acornParse(text, { ecmaVersion: 'latest', sourceType: 'module', locations: true, ranges: true }) as unknown as ASTNode
    }
    let ast: ASTNode
    try {
      ast = parseAs(code)
    } catch (err) {
      const e = err as { message?: string; loc?: { line?: number } }
      // 容器体已在顶层 → 原样上抛；扁平旧文本走封装回退（函数作用域允许 return/await）
      if (!code.includes('export default')) {
        const parseCode = `export default async (__nsArg) => {\n${code}\n}`
        let wrappedAst: ASTNode
        try {
          wrappedAst = parseAs(parseCode)
        } catch {
          throw new ParseError(
            `SyntaxError: ${e.message ?? String(err)}`,
            (e.loc?.line ?? 1) - 1,
            'E_SYNTAX',
            err,
          )
        }
        const decl = wrappedAst.body.find((n: ASTNode) => n.type === 'ExportDefaultDeclaration')
        const arrow = decl?.declaration
        if (arrow?.type === 'ArrowFunctionExpression' && arrow.body?.type === 'BlockStatement') {
          return { nodes: arrow.body.body as ASTNode[], lineOffset: 1, parseText: parseCode }
        }
      }
      throw new ParseError(`SyntaxError: ${e.message ?? String(err)}`, (e.loc?.line ?? 1), 'E_SYNTAX', err)
    }
    const exportDecl = ast.body.find((n: ASTNode) => n.type === 'ExportDefaultDeclaration')
    if (exportDecl) {
      const arrow = exportDecl.declaration
      if (arrow?.type !== 'ArrowFunctionExpression' || arrow.body?.type !== 'BlockStatement') {
        throw new ParseError('expected async arrow container body', 1, 'E_SYNTAX')
      }
      return { nodes: arrow.body.body as ASTNode[], lineOffset: 0, parseText: code }
    }
    // 扁平 ESM：顶层语句（含 import 声明，unit 生成时跳过）即单元边界。
    return { nodes: ast.body as ASTNode[], lineOffset: 0, parseText: code }
  }

  /** 解析并变换全部顶层单元。 */
  private parseAndTransform(code: string, extraKnownNames?: string[], skipSecurity = false): TransformedUnit[] {
    // A2：安全门禁前置——在 parseBody 之前对原始 code 扫描。
    // extraKnownNames = params/imports 预置键 + ctx 已有键（append 场景）。
    // skipSecurity = true 仅用于 missingPrefixVar 预检（append 场景：先 prefix 校验，再 A1 安全扫描）。
    if (!skipSecurity) {
      const nsNames = Object.keys(this.namespaces).filter((k) => k !== 'contractVersion')
      const knownNames = extraKnownNames ? [...nsNames, ...extraKnownNames] : nsNames
      assertSecure(code, {
        policy: this.securityPolicy,
        knownNames,
        // S7 只保护命名空间名，不保护 ctx 中的普通变量（如 let bp = ...）
        nsNames,
        defaultNs: 'cad',
      })
    }
    const { nodes, lineOffset, parseText } = this.parseBody(code)
    // ── 变换期状态是"代码文本的纯函数"：解析前必须重建，不能累加 ──────────────
    // `inplaceWrites`（裸调用原地写回，行号键）与 `fnParams`（本机函数形参表）都在
    // transformTopNode/transformFunction 里 set，从不被 reset —— 唯一的清理点是
    // `reset()`（只跑在全量执行）。于是增量重放会留下**旧代码同一行号**的登记：
    //   · 旧代码第 2 行是 `cad.translate(part0, …)`（原地写回 part0），新代码第 2 行
    //     是 `let part1 = …`；残留的 inplaceWrites[2]=part0 会让 live-shapes 把
    //     part0 的 producer 认成第 2 行，与全量执行的结果不一致（对拍实测：几何错位）。
    //   · 旧代码的函数在新代码里消失后，同名调用若再出现会按旧形参表解包实参。
    // 两者都只由 code 决定，所以"先清后建"既正确又幂等（unitRanges /
    // unitRangesWithWrites / replayFrom 会反复解析同一份文本）。
    this.inplaceWrites.clear()
    this.fnParams.clear()
    const declared = new Set<string>() // 累积：参数名 + outputs + 函数名
    // 约束 1：函数体外层引用注入的候选全集（逐语句变换前一次预扫）。
    // 不能用逐语句累积的 declared——函数定义在顶层声明之前（前向引用）时该名
    // 尚未入集 → 漏注入 → vm 调用失败而 interp call-time 查 ctx 成功 → 双后端分叉。
    const allCtxNames = this.collectAllCtxNames(nodes)
    const units: TransformedUnit[] = []
    const seenLines = new Set<number>()
    for (const node of nodes) {
      if (node.type === 'ImportDeclaration') continue // import 行不执行
      const rawLine = (node?.loc?.start?.line ?? 1) - lineOffset
      if (seenLines.has(rawLine)) {
        throw new ParseError(
          `multiple statements on line ${rawLine}: faijs requires one statement per line (use newline instead of ';'; hoist repeated members into a local const array and expand with ...spread, or use cad.pattern)`,
          rawLine,
          'E_SYNTAX',
        )
      }
      seenLines.add(rawLine)
      const unit = this.transformTopNode(node, parseText, declared, rawLine, lineOffset, allCtxNames)
      if (unit) units.push(unit)
    }
    return units
  }

  /**
   * 约束 1 候选全集预扫：本脚本全部声明名（含块内声明——vm 的块单元经
   * hoistBlockText 把块内 let/const/function 提升写 ctx，interp 的 root env
   * 块级写入同样落 ctx）∪ 现有 ctx 键（params/imports 预置键 + append 场景
   * 先前执行产出）。不下潜函数体——函数局部量永不入 ctx。
   * 命名空间名从候选剔除（函数体的 ns 绑定由 transformFunction 的 binds 提供）。
   */
  private collectAllCtxNames(nodes: ASTNode[]): Set<string> {
    const names = new Set<string>(Object.keys(this.ctx))
    const walk = (n: ASTNode): void => {
      if (!n || typeof n !== 'object') return
      if (n.type === 'VariableDeclarator') {
        this.collectPatternNames(n.id, names)
      } else if (n.type === 'FunctionDeclaration') {
        if (n.id?.type === 'Identifier') names.add(n.id.name)
        return // 函数体内声明是函数局部量，不入 ctx
      } else if (n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') {
        return // 函数表达式/箭头函数体同样不下潜
      }
      for (const k of Object.keys(n)) {
        if (k === 'loc' || k === 'start' || k === 'end' || k === 'range' || k === 'parent' || k === 'type') continue
        const v = n[k]
        if (Array.isArray(v)) for (const item of v) walk(item)
        else if (v && typeof v === 'object') walk(v)
      }
    }
    for (const node of nodes) walk(node)
    for (const k of Object.keys(this.namespaces)) {
      if (k !== 'contractVersion') names.delete(k)
    }
    return names
  }

  /** 解构模式绑定名收集（Identifier / ObjectPattern / ArrayPattern / AssignmentPattern / RestElement）。 */
  private collectPatternNames(pattern: ASTNode, names: Set<string>): void {
    if (!pattern || typeof pattern !== 'object') return
    switch (pattern.type) {
      case 'Identifier':
        names.add(pattern.name)
        return
      case 'ObjectPattern':
        for (const prop of pattern.properties ?? []) {
          if (prop.type === 'Property') this.collectPatternNames(prop.value, names)
          else if (prop.type === 'RestElement') this.collectPatternNames(prop.argument, names)
        }
        return
      case 'ArrayPattern':
        for (const el of pattern.elements ?? []) this.collectPatternNames(el, names)
        return
      case 'AssignmentPattern':
        this.collectPatternNames(pattern.left, names)
        return
      default:
        return
    }
  }

  private transformTopNode(
    node: ASTNode,
    code: string,
    declared: Set<string>,
    lineNo: number,
    lineOffset: number,
    allCtxNames: Set<string>,
  ): TransformedUnit | null {
    let unit: TransformedUnit | null
    switch (node.type) {
      case 'FunctionDeclaration':
        unit = this.transformFunction(node, code, declared, lineNo, allCtxNames)
        break
      case 'VariableDeclaration':
        unit = this.transformVariable(node, code, declared, lineNo)
        break
      case 'ExpressionStatement':
        unit = this.transformExpressionStatement(node, code, declared, lineNo)
        break
      case 'ReturnStatement':
        // 容器/自由 JS 的顶层 return（AI 手写 .faijs）：return 只表达 UI meta /
        // 显式终端，不构成执行单元（几何产物都写在 ctx）。忽略执行。
        return null
      case 'IfStatement':
      case 'BlockStatement':
        unit = this.transformBlock(node, code, declared, lineNo)
        break
      default: {
        // 2026-12-11 控制流收窄：禁用控制流节点（循环/switch/try/跳转族）在
        // extractMetadata 已拒绝（唯一咽喉点）；此处防御性复检保证 DirectExecutor
        // 被直接使用（不经 runtime 入口）时 vm/interp 两后端行为一致（同为
        // E_CONTROL_FLOW 拒绝，vm 不再经块文本原生执行循环）。
        const banned = BANNED_CONTROL_FLOW[node.type]
        if (banned) {
          const isLoop = node.type === 'ForStatement' || node.type === 'ForInStatement' || node.type === 'ForOfStatement' ||
            node.type === 'WhileStatement' || node.type === 'DoWhileStatement'
          const message = isLoop
            ? `${banned[0]} are not allowed in faijs model code. ${banned[1]}`
            : `${banned[0]} are not allowed in faijs model code (2026-12-11 control-flow narrowing): ${banned[1]}`
          throw new ParseError(
            message,
            lineNo,
            'E_CONTROL_FLOW',
            undefined,
            undefined,
            undefined,
            banned[1],
          )
        }
        // 其余未知节点（ThrowStatement 等 extractMetadata 已拒绝的类型之外）
        // 按块单元处理——整段文本执行，不分析语义。
        unit = this.transformBlock(node, code, declared, lineNo)
        break
      }
    }
    // 统一填充 endLine（闭区间）——AST node.loc.end.line 是物理行号，减去
    // lineOffset 归一化到与 lineNo 相同的基准。
    if (unit) {
      const endLine = (node.loc?.end?.line ?? lineNo) - lineOffset
      unit.endLine = endLine
      // keep 声明换成 EmptyStatement：interp 后端执行 `unit.node`，而 shape 是纯数据
      // 接口（没有 keep 方法）。vm 后端执行 `unit.body`（已是注释），两后端由此同源。
      unit.node = matchKeepStatement(node?.expression) ? { type: 'EmptyStatement', loc: node.loc } : node
    }
    return unit
  }

  /**
   * 控制流块单元（T1/A-6）：for/if/while/do/switch/裸块等顶层块整块执行。
   * - 块起始行 = 单元行号；执行文本 = 原代码整段（node.start..node.end）。
   * - 块内**顶层**声明提升到 __ctx（`const p = cad.box(...)` → `__ctx.p = ...`）；
   *   块内**嵌套块与函数体跳过**（局部作用域，不提升）。
   * - 对外部变量的词法引用按 hoistText 处理（已含 ctx 键）。
   * - 块产物通过执行前后 ctx diff 登记（runCode 里处理），writes 为空（无法静态确定）。
   */
  private transformBlock(
    node: ASTNode,
    code: string,
    declared: Set<string>,
    lineNo: number,
  ): TransformedUnit {
    const rawText = code.slice(node.start, node.end)
    const body = this.hoistBlockText(rawText, declared)
    // 收集块内所有 __ctx.<name> = 赋值的写入键（块产出 + 块内重写），
    // 供 runCode 登记 blockOutputs（块内重写的变量也用块起始行作 producerIdx）。
    const writes: string[] = []
    const re = /__ctx\.(\w+)\s*=/g
    let m: RegExpExecArray | null
    while ((m = re.exec(body)) !== null) {
      if (!writes.includes(m[1])) writes.push(m[1])
    }
    return { lineNo, body, writes, refs: [], isBlock: true, endLine: 0 }
  }

  /**
   * 块文本提升（T1/v1）：对块整段文本做词法级标识符提升——
   * - `const/let x = expr` → `__ctx.x = expr`（词边界替换关键字 + LHS）；
   * - 自由标识符引用 → `__ctx.<name>`（已声明变量 + ctx 键）。
   *
   * v1 限制（R-5）：不做嵌套作用域精确区分——嵌套块/函数体内的局部变量
   * 也会被提升到 `__ctx`，在功能上等价于"块内所有变量都在 ctx 上"（多写了一些
   * ctx 键，不会导致错误）。v2 可加 AST walk 精确跳过嵌套作用域。
   *
   * 实现策略：先收集块内所有声明名（acorn 扫描 VariableDeclarator + 函数名），
   * 再做文本替换（① 声明 LHS ② 自由引用 ③ 命名空间绑定），全部经
   * replaceOutsideProtected 跳过字符串 / 模板文本 / 注释区间（F1，2026-10-15）。
   */
  private hoistBlockText(text: string, declared: Set<string>): string {
    // 收集块内所有声明名（用于引用提升与声明改写）
    const names = new Set<string>(declared)
    for (const key of Object.keys(this.ctx)) names.add(key)

    // 排除命名空间名称（cad + registerLib 注册的库绑定）——它们在 __ns 上而非 __ctx
    const nsNames = new Set<string>(Object.keys(this.namespaces).filter((k) => k !== 'contractVersion'))

    let ast: ASTNode
    try {
      ast = acornParse(text, {
        ecmaVersion: 'latest',
        sourceType: 'module',
        locations: true,
        ranges: true,
      }) as unknown as ASTNode
    } catch {
      // 块文本不是合法 module（含 break/continue/return）→ 用函数体解析
      try {
        ast = acornParse(`(function(){ ${text} })`, {
          ecmaVersion: 'latest',
          sourceType: 'module',
          locations: true,
          ranges: true,
        }) as unknown as ASTNode
      } catch {
        // 解析失败 → 原样返回（执行时会自然报错）
        return text
      }
    }

    // 扫描全部 VariableDeclarator + FunctionDeclaration 名。
    // blockDeclared 单独记账：块内自身的声明（含遮蔽）不参与本机函数调用位的
    // await 注入——块内 `const add = ...` 遮蔽顶层同名函数时，调用走块内值。
    const blockDeclared = new Set<string>()
    const walk = (n: ASTNode): void => {
      if (!n || typeof n !== 'object') return
      if (n.type === 'VariableDeclarator' && n.id?.type === 'Identifier') {
        names.add(n.id.name)
        blockDeclared.add(n.id.name)
      }
      if (n.type === 'FunctionDeclaration' && n.id?.type === 'Identifier') {
        names.add(n.id.name)
        blockDeclared.add(n.id.name)
      }
      for (const k of Object.keys(n)) {
        if (k === 'loc' || k === 'start' || k === 'end' || k === 'range' || k === 'parent' || k === 'type') continue
        const v = n[k]
        if (Array.isArray(v)) for (const item of v) walk(item)
        else if (v && typeof v === 'object') walk(v)
      }
    }
    walk(ast)

    // 从提升集合中移除命名空间名（cad 等留在 __ns）
    for (const nsName of nsNames) names.delete(nsName)

    // ① 声明 LHS 改写 + ② 自由引用提升 + ③ 命名空间绑定：
    // 统一走 replaceOutsideProtected（F1）——落在字符串 / 模板文本 / 注释区间内的
    // 匹配原样保留。修复前块体内 `parent: 'carrier'` 被改写成 `'__ctx.carrier'`，
    // 装配侧静默挂错父级（animation 钉子 test/p2-child-ref.test.ts:83-105）。
    // （旧 ⓪ for-of/in 头部改写已随 2026-12-11 控制流收窄删除——循环语法全位拒绝。）
    const subs: Array<{ re: RegExp; emit: (groups: string[]) => string }> = [
      // ① const/let x = ... → __ctx.x = ...（去关键字 + LHS 加 __ctx.）
      { re: /\b(?:const|let)\s+(\w+)\s*=/g, emit: (g) => `__ctx.${g[0]} =` },
    ]
    // ①.5 本机函数调用位（2026-12-05）：块内调用**先于本块声明**的顶层本机函数
    //     注入 await——`add(` → `await __ctx.add(`。修复前 ② 只提升名字不加
    //     await，块内每次本机函数调用都漏 Promise（赋值位泄漏、裸语句静默丢弃、
    //     嵌套调用污染算术）。fnParams 在变换循环里按源码序填充，此刻恰好是
    //     "声明在本块之前"的函数全集；块内自身声明（blockDeclared，含遮蔽）与
    //     命名空间名除外。调用位先于 ② 的自由引用提升：插入的 `__ctx.` 前缀与
    //     函数名会被 ② 再次命中，由下方双前缀修正兜底；块内已显式 await 的调用
    //     由双 await 修正兜底。嵌套函数体内同样注入（与 ③ 命名空间调用行为一致）
    //     ——嵌套 sync 函数体内 await 是 SyntaxError，宁响勿默：静默 Promise 正是
    //     本修复要消灭的缺陷。interp 后端 evalCall 原生 await（行为基准）。
    const callFns = [...this.fnParams.keys()].filter(
      (k) => !blockDeclared.has(k) && !nsNames.has(k),
    )
    if (callFns.length > 0) {
      subs.push({
        re: new RegExp(`(?<![.\\w])\\b(${callFns.join('|')})\\s*\\(`, 'g'),
        emit: (g) => `await __ctx.${g[0]}(`,
      })
    }
    // ② 自由引用提升（与 hoistText 同逻辑，但含块内声明名；排除命名空间名）。
    //    合并为单趟交替替换：插入的 `__ctx.` 前缀不会让其它名字被二次匹配
    //    （`_`/`.` 都是词边界断点），与逐名顺序替换等价。
    if (names.size > 0) {
      subs.push({
        re: new RegExp(`\\b(${[...names].join('|')})\\b`, 'g'),
        emit: (g) => `__ctx.${g[0]}`,
      })
    }
    // ③ 命名空间名 → __ns.<name> + await 调用
    if (nsNames.size > 0) {
      const alt = [...nsNames].join('|')
      // 调用形态：`cad.box(` → `await __ns.cad.box(`
      subs.push({
        re: new RegExp(`(?<![.\\w])\\b(${alt})\\s*\\.\\s*(\\w+)\\s*\\(`, 'g'),
        emit: (g) => `await __ns.${g[0]}.${g[1]}(`,
      })
      // 裸成员访问（非调用）：`cad.foo` → `__ns.cad.foo`（非调用不加 await）
      subs.push({
        re: new RegExp(`(?<![.\\w])\\b(${alt})\\s*\\.`, 'g'),
        emit: (g) => `__ns.${g[0]}.`,
      })
    }
    let out = replaceOutsideProtected(text, subs)
    // __ctx.__ctx.x → __ctx.x（双前缀修正：LHS 改写后 name 又被提升替换）
    out = out.replace(/__ctx\.__ctx\./g, '__ctx.')
    // __ns.__ns.cad → __ns.cad（命名空间双前缀修正）
    out = out.replace(/__ns\.__ns\./g, '__ns.')
    // await await __ns → await __ns（双重 await 修正：块内已有 await 的调用）
    out = out.replace(/await\s+await\s+__ns\./g, 'await __ns.')
    // await await __ctx → await __ctx（双重 await 修正：块内已显式 await 的本机函数调用，
    // ①.5 注入后 ② 再提升产生的双前缀已在上面归一，这里归一双 await）
    out = out.replace(/await\s+await\s+__ctx\./g, 'await __ctx.')
    return out
  }

  /** 顶层函数提升：`__ctx.<name> = async function <name>(...) { 命名空间绑定; 外层引用守卫+解构; 体 }`。 */
  private transformFunction(node: ASTNode, code: string, declared: Set<string>, lineNo: number, allCtxNames: Set<string>): TransformedUnit {
    const name = node.id?.name
    if (!name) throw new ParseError('function declaration must have a name', lineNo, 'E_STATEMENT')
    // 形参名单（fnParams / 遮蔽集用）；默认值等非 Identifier 形参不在此列。
    const params = (node.params ?? []).map((p: ASTNode) => p?.name).filter((x: unknown): x is string => typeof x === 'string')
    // 形参保留源文（含默认值表达式）——默认值在 call-time 求值。此前只取 p.name
    // 会把默认值静默剥离（`d = SIZE` 变成 `d`），与 interp 的 E_UNSUPPORTED_SYNTAX
    // 形成静默/报错分叉；保留原文后，默认值引用顶层变量在 call 时 ReferenceError
    // （默认值先于注入解构求值），两后端都失败（constraint 1 差分测试钉住）。
    let paramsText = (node.params ?? []).map((p: ASTNode) => code.slice(p.start, p.end)).join(', ')
    let bodyText = code.slice(node.body.start + 1, node.body.end - 1)
    const nsNames = Object.keys(this.namespaces).filter((k) => k !== 'contractVersion')
    // 约束 1 配套：函数体直接作用域内「返回 Promise 的调用」（顶层本机函数 /
    // 命名空间 op）注入 await——与 emitCall 给顶层调用行加 await 的语义一致。
    // 缺此注入时 vm 对 `fib(n-1) + fib(n-2)` 之类组合运算拿到 Promise（既有缺陷，
    // 旧测试只断言不失败未暴露）；interp 的 evalExpr 原生 await 无此问题。
    // 编辑点分两区：参数默认值（签名区）与函数体（体区），右→左插入保持偏移有效。
    // R2.3: inject one-shot root origin frames on statement-level RHS root
    // calls inside user function bodies (including `const b = cad.box(...)`).
    // Nested calls in argument positions are emitted without rootBindings.
    const rootCallEdits = this.collectFnRootCallEdits(node, code, declared, lineNo, params)
    const awaitCalls = this.collectFnAwaitEdits(node, allCtxNames, nsNames)
      .filter((c) => !rootCallEdits.some((e) => c.start >= e.start && c.start < e.end))
    awaitCalls.sort((a, b) => b.start - a.start)
    rootCallEdits.sort((a, b) => b.start - a.start)
    const bodyStart = node.body.start + 1
    const paramsStart = (node.params?.[0]?.start ?? bodyStart)
    for (const c of awaitCalls) {
      if (c.start < bodyStart) {
        const rel = c.start - paramsStart
        paramsText = `${paramsText.slice(0, rel)}await ${paramsText.slice(rel)}`
      } else {
        const rel = c.start - bodyStart
        bodyText = `${bodyText.slice(0, rel)}await ${bodyText.slice(rel)}`
      }
    }
    for (const e of rootCallEdits) {
      const rel = e.start - bodyStart
      bodyText = `${bodyText.slice(0, rel)}${e.text}${bodyText.slice(rel + (e.end - e.start))}`
    }
    const binds = nsNames.map((n) => `  const ${n} = __ns.${n}`).join('\n')
    // 约束 1：函数体读顶层变量——把函数体引用到的顶层名注入 call-time 守卫 + let 解构。
    // 读：call-time 取当前值（与 interp 的 ctx 查找同语义，含前向引用）；
    // 写：解构用 let，函数体内赋值写本地副本，不落顶层（与 interp 的 function env
    // assign 写本地 vars 同语义）。
    const outerVars = this.collectFnBodyOuterRefs(node, allCtxNames, params, nsNames)
    const guards = outerVars.map(
      (v) => `  if (!Object.prototype.hasOwnProperty.call(__ctx, '${v}')) throw new ReferenceError('${v} is not defined')`,
    )
    const body = [
      `__ctx.${name} = async function ${name}(${paramsText}) {`,
      binds,
      ...guards,
      ...(outerVars.length > 0 ? [`  let { ${outerVars.join(', ')} } = __ctx`] : []),
      bodyText,
      '}',
    ].join('\n')
    // 本机函数体引用其它本机函数/变量走外层引用注入（call-time 读 __ctx，与顶层一致）
    declared.add(name)
    this.fnParams.set(name, params)
    return { lineNo, body, writes: [name], refs: [], callee: name, endLine: 0, isFnDecl: true }
  }

  /** Stable per-call AST binding-site coordinates. */
  private rootSiteFor(node: ASTNode | undefined, code: string, lineNo: number): RootCallSite {
    return {
      scriptSourceId: `src:${code.length.toString(36)}:${node?.start ?? lineNo}`,
      bindingSiteId: `site:${node?.start ?? lineNo}`,
    }
  }

  /**
   * R2.3: collect source edits that wrap statement-level RHS root calls inside
   * a user function body with `__rootCall(..., bindings, site)`. The site key is
   * the AST node offset, so different functions' same-named locals never collide.
   */
  private collectFnRootCallEdits(
    fnNode: ASTNode,
    code: string,
    declared: Set<string>,
    lineNo: number,
    params: readonly string[],
  ): Array<{ start: number; end: number; text: string }> {
    const locals = new Set<string>(params)
    const collectLocalNames = (n: unknown): void => {
      if (!n || typeof n !== 'object') return
      if (Array.isArray(n)) { for (const item of n) collectLocalNames(item); return }
      const node = n as ASTNode
      if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') return
      if (node.type === 'VariableDeclarator' && node.id?.type === 'Identifier') locals.add(node.id.name)
      for (const k of Object.keys(node)) {
        if (k === 'loc' || k === 'start' || k === 'end' || k === 'range' || k === 'parent' || k === 'type') continue
        collectLocalNames(node[k])
      }
    }
    collectLocalNames(fnNode.body)
    const sourceId = `src:${code.length.toString(36)}:${fnNode.start ?? 0}`
    const edits: Array<{ start: number; end: number; text: string }> = []
    const visit = (stmt: ASTNode | undefined): void => {
      if (!stmt || typeof stmt !== 'object') return
      if (stmt.type === 'BlockStatement') {
        for (const s of stmt.body ?? []) visit(s as ASTNode)
        return
      }
      if (stmt.type === 'IfStatement') {
        visit(stmt.consequent as ASTNode | undefined)
        visit(stmt.alternate as ASTNode | undefined)
        return
      }
      const emitRoot = (call: ASTNode, bindings: string | Readonly<Record<string, string>>): string =>
        this.emitCall(call, code, declared, lineNo, locals, bindings, {
          scriptSourceId: sourceId,
          bindingSiteId: `site:${call.start ?? lineNo}`,
        })
      if (stmt.type === 'VariableDeclaration') {
        const decls = (stmt.declarations ?? []) as ASTNode[]
        if (decls.length !== 1) return
        const d = decls[0]!
        let init = d.init
        if (init?.type === 'AwaitExpression') init = init.argument
        if (init?.type !== 'CallExpression' || !d.id) return
        let bindings: string | Readonly<Record<string, string>>
        if (d.id.type === 'Identifier') {
          bindings = d.id.name
        } else if (d.id.type === 'ObjectPattern') {
          const map: Record<string, string> = {}
          for (const p of d.id.properties ?? []) {
            if (p?.type === 'Property' && p.value?.type === 'Identifier') {
              const key = p.key?.type === 'Identifier' ? p.key.name : p.key?.type === 'Literal' ? String(p.key.value) : undefined
              if (key !== undefined) map[key] = p.value.name
            }
          }
          bindings = map
        } else {
          return
        }
        const idText = code.slice(d.id.start, d.id.end)
        edits.push({ start: stmt.start!, end: stmt.end!, text: `${stmt.kind} ${idText} = ${emitRoot(init, bindings)}` })
        return
      }
      if (stmt.type === 'ExpressionStatement' && stmt.expression?.type === 'AssignmentExpression'
        && stmt.expression.operator === '=' && stmt.expression.left?.type === 'Identifier') {
        let init = stmt.expression.right
        if (init?.type === 'AwaitExpression') init = init.argument
        if (init?.type !== 'CallExpression') return
        const name = stmt.expression.left.name as string
        edits.push({ start: stmt.start!, end: stmt.end!, text: `${name} = ${emitRoot(init, name)}` })
      }
    }
    for (const s of fnNode.body?.body ?? []) visit(s as ASTNode)
    return edits
  }

  /**
   * 约束 1 配套：收集函数体直接作用域内需要注入 await 的调用节点。
   * 资格：callee 是 Identifier 且属于候选全集（顶层本机函数），或 callee 是
   * MemberExpression 且 object 是命名空间名（cad.box 等）。已显式 await 的调用
   * 不重复注入（其参数里的调用仍递归处理）。不下潜嵌套函数——嵌套 sync function
   * 体内 await 是 SyntaxError，维持既有行为。参数默认值表达式同样覆盖
   * （默认值在 async 函数作用域求值，await 合法）。
   */
  private collectFnAwaitEdits(fnNode: ASTNode, allCtxNames: Set<string>, nsNames: string[]): ASTNode[] {
    const edits: ASTNode[] = []
    const ns = new Set<string>(nsNames)
    const qualifies = (call: ASTNode): boolean => {
      const callee = call.callee
      if (callee?.type === 'Identifier') return allCtxNames.has(callee.name)
      if (callee?.type === 'MemberExpression' && callee.object?.type === 'Identifier') {
        return ns.has(callee.object.name)
      }
      return false
    }
    const walk = (n: ASTNode): void => {
      if (!n || typeof n !== 'object') return
      if (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') {
        return
      }
      if (n.type === 'AwaitExpression') {
        // 已显式 await：调用本身不重复注入；实参/实参表达式里的调用仍递归处理
        const arg = n.argument
        if (arg?.type === 'CallExpression') {
          this.walkChildNodes(arg.callee, walk)
          for (const a of arg.arguments ?? []) walk(a)
        } else {
          walk(arg)
        }
        return
      }
      if (n.type === 'CallExpression') {
        if (qualifies(n)) edits.push(n)
        this.walkChildNodes(n.callee, walk)
        for (const a of n.arguments ?? []) walk(a)
        return
      }
      this.walkChildNodes(n, walk)
    }
    const stmts: ASTNode[] = fnNode.body?.type === 'BlockStatement' ? (fnNode.body.body ?? []) : []
    for (const s of stmts) walk(s)
    for (const p of fnNode.params ?? []) walk(p) // 参数默认值表达式（call-time 求值）
    return edits
  }  /** 遍历节点全部子节点（跳过元数据键），逐个交给 walk。 */
  private walkChildNodes(n: ASTNode, walk: (c: ASTNode) => void): void {
    if (!n || typeof n !== 'object') return
    for (const k of Object.keys(n)) {
      if (k === 'loc' || k === 'start' || k === 'end' || k === 'range' || k === 'parent' || k === 'type') continue
      const v = n[k]
      if (Array.isArray(v)) for (const item of v) walk(item)
      else if (v && typeof v === 'object') walk(v)
    }
  }

  /**
   * 约束 1：函数体引用到的顶层名（注入候选）= 候选全集 ∩ 函数体引用集
   * − 本函数作用域遮蔽集 − 命名空间名。
   */
  private collectFnBodyOuterRefs(
    node: ASTNode,
    allCtxNames: Set<string>,
    params: string[],
    nsNames: string[],
  ): string[] {
    const shadow = new Set<string>(params)
    this.collectFnShadowNames(node.body, shadow)
    const referenced = new Set<string>()
    this.collectFnReferences(node.body, referenced)
    const ns = new Set<string>(nsNames)
    return [...referenced]
      .filter((v) => allCtxNames.has(v) && !shadow.has(v) && !ns.has(v))
      .sort()
  }

  /**
   * 本函数「函数作用域」遮蔽集：决定哪些名不注入（函数体内的同名绑定优先于
   * 注入的顶层解构）。收集规则：
   * - 函数体**顶层语句列表**直接声明的 let/const/function 名（函数级作用域）；
   * - 任意块深的 `var` 声明名（var 是函数级；若块内 var 与注入解构同名会
   *   SyntaxError，必须让位）；
   * - 任意块深的 function 声明名（vm 的 new Function 体是 sloppy 模式，块内
   *   function 声明经 Annex B 提升到函数级）；
   * - **不下潜嵌套函数体**：嵌套函数自己的声明只遮蔽它内部，不应阻止外层注入
   *   （否则嵌套函数本地遮蔽会让外层同名顶层引用解析失败）。
   * 块级 let/const 不入遮蔽集：它们是块作用域，与注入的函数级 `let { ... }`
   * 并存是合法遮蔽，语义正确。
   */
  private collectFnShadowNames(body: ASTNode, shadow: Set<string>): void {
    const stmts: ASTNode[] = body?.type === 'BlockStatement' ? (body.body ?? []) : []
    for (const stmt of stmts) {
      if (stmt.type === 'FunctionDeclaration') {
        if (stmt.id?.type === 'Identifier') shadow.add(stmt.id.name)
      } else if (stmt.type === 'VariableDeclaration' && (stmt.kind === 'let' || stmt.kind === 'const')) {
        for (const d of stmt.declarations ?? []) this.collectPatternNames(d.id, shadow)
      }
    }
    const walk = (n: ASTNode): void => {
      if (!n || typeof n !== 'object') return
      if (n.type === 'FunctionDeclaration') {
        if (n.id?.type === 'Identifier') shadow.add(n.id.name)
        return // 不下潜嵌套函数体
      }
      if (n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') return
      if (n.type === 'VariableDeclaration' && n.kind === 'var') {
        for (const d of n.declarations ?? []) this.collectPatternNames(d.id, shadow)
      }
      for (const k of Object.keys(n)) {
        if (k === 'loc' || k === 'start' || k === 'end' || k === 'range' || k === 'parent' || k === 'type') continue
        const v = n[k]
        if (Array.isArray(v)) for (const item of v) walk(item)
        else if (v && typeof v === 'object') walk(v)
      }
    }
    for (const stmt of stmts) walk(stmt)
  }

  /**
   * 函数体引用位置标识符收集（含嵌套函数体——嵌套函数引用的顶层名注入到外层
   * 函数作用域后经闭包可见）。排除声明/绑定位置与非 computed 成员属性、
   * 非 shorthand 对象键、label。
   */
  private collectFnReferences(n: ASTNode | null | undefined, refs: Set<string>): void {
    if (!n || typeof n !== 'object') return
    switch (n.type) {
      case 'Identifier':
        refs.add(n.name)
        return
      case 'MemberExpression':
        this.collectFnReferences(n.object, refs)
        if (n.computed) this.collectFnReferences(n.property, refs)
        return
      case 'Property':
        // shorthand `{ SIZE }`：key 同时是引用；computed `{ [SIZE]: 1 }`：key 是引用；
        // 普通键 `{ SIZE: 1 }`：key 不是引用。
        if (n.shorthand || n.computed) this.collectFnReferences(n.key, refs)
        this.collectFnReferences(n.value, refs)
        return
      case 'VariableDeclaration':
        for (const d of n.declarations ?? []) {
          this.walkFnPattern(d.id, refs) // 绑定名跳过；模式内默认值是引用
          this.collectFnReferences(d.init, refs)
        }
        return
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        for (const p of n.params ?? []) this.walkFnPattern(p, refs)
        this.collectFnReferences(n.body, refs)
        return
      case 'CatchClause':
        this.walkFnPattern(n.param, refs)
        this.collectFnReferences(n.body, refs)
        return
      // 2026-12-11 控制流收窄：For/ForIn/ForOf/Labeled/Break/Continue 的专用 case
      // 已删除（extractMetadata 的 assertNoBannedControlFlow 全位拒绝循环/跳转）；
      // 可达节点（If/Block 等）落 default 泛化遍历。
      default:
        for (const k of Object.keys(n)) {
          if (k === 'loc' || k === 'start' || k === 'end' || k === 'range' || k === 'parent' || k === 'type') continue
          const v = n[k]
          if (Array.isArray(v)) for (const item of v) this.collectFnReferences(item, refs)
          else if (v && typeof v === 'object') this.collectFnReferences(v, refs)
        }
    }
  }

  /** 绑定模式遍历：绑定名跳过；模式内默认值表达式（AssignmentPattern.right）按引用收集。 */
  private walkFnPattern(n: ASTNode | null | undefined, refs: Set<string>): void {
    if (!n || typeof n !== 'object') return
    switch (n.type) {
      case 'Identifier':
        return // 绑定名，不是引用
      case 'AssignmentPattern':
        this.collectFnReferences(n.right, refs)
        this.walkFnPattern(n.left, refs)
        return
      case 'ObjectPattern':
        for (const prop of n.properties ?? []) {
          if (prop.type === 'Property') {
            if (prop.computed) this.collectFnReferences(prop.key, refs)
            this.walkFnPattern(prop.value, refs)
          } else if (prop.type === 'RestElement') {
            this.walkFnPattern(prop.argument, refs)
          }
        }
        return
      case 'ArrayPattern':
        for (const el of n.elements ?? []) this.walkFnPattern(el, refs)
        return
      case 'RestElement':
        this.walkFnPattern(n.argument, refs)
        return
      default:
        this.collectFnReferences(n, refs)
    }
  }

  /** const/let 行：参数（字面量）直接进 ctx；op 行变换调用；派生常量求值。 */
  private transformVariable(node: ASTNode, code: string, declared: Set<string>, lineNo: number): TransformedUnit {
    if (node.kind !== 'const' && node.kind !== 'let') {
      throw new ParseError(`only 'const' or 'let' declarations allowed, got '${node.kind}'`, lineNo, 'E_STATEMENT')
    }
    if (node.declarations.length !== 1) {
      // 同一语句内的多个声明符合并为单个执行单元（保持“一行一单元”约束，
      // 且按声明符顺序求值、更新 declared）；逐声明符复用单声明变换逻辑。
      const parts = splitVariableDeclaration(node)
      const bodies: string[] = []
      const writes: string[] = []
      const refs: string[] = []
      let callee: string | undefined
      for (const part of parts) {
        const u = this.transformVariable(part, code, declared, lineNo)
        bodies.push(u.body)
        for (const w of u.writes) if (!writes.includes(w)) writes.push(w)
        for (const r of u.refs) if (!refs.includes(r)) refs.push(r)
        if (u.callee !== undefined) callee = u.callee
      }
      return { lineNo, body: bodies.join('\n'), writes, refs, callee, endLine: 0 }
    }
    const d = node.declarations[0]
    const dLine = (d?.loc?.start?.line ?? lineNo)
    if (d?.init === undefined || d?.init === null) {
      throw new ParseError(
        'every declarator must have an initializer; split into separate declarations if needed',
        dLine,
        'E_STATEMENT',
      )
    }
    // 解构 op 行：const { front: a } = cad.fai_split(...)
    if (d?.id?.type === 'ObjectPattern') {
      const props = d.id.properties as ASTNode[]
      const keys: string[] = []
      const binds: string[] = []
      for (const prop of props) {
        if (prop.type !== 'Property') throw new ParseError('unsupported destructuring property', dLine, 'E_STATEMENT')
        keys.push(String(prop.key?.name ?? prop.key?.value))
        binds.push(String(prop.value?.name))
      }
      let init = d.init
      if (init?.type === 'AwaitExpression') init = init.argument
      // 2026-11-30：解构只接受 <ns>.<op>(...) / 本机函数调用（与 metadata-extractor
      // classifyOpCall 的 gate 对齐）。emitCall 放宽了非裸名 receiver 后，这里若不
      // gate，`const { a } = Array.from(x).concat(...)` 会执行面过、check 面拒，
      // 形成接受面反向分叉。
      const initCallee = init?.type === 'CallExpression' ? init.callee : undefined
      const isSimpleCallee = !!initCallee && (
        (initCallee.type === 'MemberExpression' && initCallee.object?.type === 'Identifier' && initCallee.property?.type === 'Identifier') ||
        initCallee.type === 'Identifier'
      )
      if (!isSimpleCallee) {
        throw new ParseError('destructuring is only allowed for <ns>.<op>(...) or local function calls', dLine, 'E_STATEMENT')
      }
      const destructBindings = Object.fromEntries([
        ...keys.map((k, i) => [k, binds[i]!]),
        ...binds.map((b, i) => [String(i), b]),
      ])
      const call = this.emitCall(init, code, declared, dLine, undefined, destructBindings, {
        scriptSourceId: `src:${code.length.toString(36)}:${init.start ?? lineNo}`,
        bindingSiteId: `site:${init.start ?? lineNo}`,
      })
      const writes = binds.map((b) => `__ctx.${b} = ${b}`)
      const pair = keys.map((k, i) => `${k}: ${binds[i]}`).join(', ')
      const body = [`const { ${pair} } = ${call}`, ...writes].join('\n')
      for (const b of binds) declared.add(b)
      return {
        lineNo,
        body,
        writes: binds,
        refs: this.collectRefs(init),
        callee: this.calleeOf(init),
        endLine: 0,
        rootCall: init,
        rootOriginBindings: destructBindings,
        rootBindingSite: this.rootSiteFor(init, code, lineNo),
      }
    }
    if (d?.id?.type !== 'Identifier') {
      throw new ParseError('expected identifier on left side of const declaration', dLine, 'E_STATEMENT')
    }
    const name = d.id.name
    let init = d.init
    if (init?.type === 'AwaitExpression') init = init.argument

    if (init?.type === 'CallExpression') {
      const call = this.emitCall(init, code, declared, dLine, undefined, name, {
        scriptSourceId: `src:${code.length.toString(36)}:${init.start ?? lineNo}`,
        bindingSiteId: `site:${init.start ?? lineNo}`,
      })
      declared.add(name)
      return {
        lineNo,
        body: `__ctx.${name} = ${call}`,
        writes: [name],
        refs: this.collectRefs(init),
        callee: this.calleeOf(init),
        endLine: 0,
        rootCall: init,
        rootOriginBindings: name,
        rootBindingSite: this.rootSiteFor(init, code, lineNo),
      }
    }
    if (init) {
      // 参数行（字面量/数组/对象）或派生常量：AST 变换后写入 ctx。
      // 用 transformArg 而非整段 hoistText——数组/对象/成员/条件/二元里的命名空间
      // 调用与 ctx 引用才能正确发射（约束 2：顶层值表达式不得绕过 AST 变换走上
      // 「文本同构」快路径）。
      const exprText = this.transformArg(init, code, declared, lineNo)
      declared.add(name)
      return { lineNo, body: `__ctx.${name} = ${exprText}`, writes: [name], refs: [], callee: undefined, endLine: 0 }
    }
    throw new ParseError('unsupported const declaration', dLine, 'E_STATEMENT')
  }

  /** 表达式语句：裸重赋值 / 命名空间裸调用 / 成员方法调用。 */
  private transformExpressionStatement(
    node: ASTNode,
    code: string,
    declared: Set<string>,
    lineNo: number,
  ): TransformedUnit {
    const expr = node.expression
    // keep 独立声明（`a.keep()` / `a.keepHidden()`）：编译期指令，执行期必须是 no-op。
    // 语言层已登记声明（metadata.keep），这里什么都不做——不发射调用、不登记写回。
    const keepMatched = matchKeepStatement(expr)
    if (keepMatched) {
      return {
        lineNo,
        body: '/* keep directive */',
        writes: [],
        refs: [],
        callee: undefined,
        endLine: 0,
        keepDirective: { verb: keepMatched.verb, target: keepMatched.target },
      }
    }
    if (expr?.type === 'AssignmentExpression' && expr.operator === '=' && expr.left?.type === 'Identifier') {
      const varName = expr.left.name
      if (!declared.has(varName)) throw new ParseError(`unknown variable "${varName}" in re-assignment`, lineNo, 'E_REFERENCE')
      let init = expr.right
      if (init?.type === 'AwaitExpression') init = init.argument
      if (init?.type === 'CallExpression') {
        const call = this.emitCall(init, code, declared, lineNo, undefined, varName, {
          scriptSourceId: `src:${code.length.toString(36)}:${init.start ?? lineNo}`,
          bindingSiteId: `site:${init.start ?? lineNo}`,
        })
        return {
          lineNo,
          body: `__ctx.${varName} = ${call}`,
          writes: [varName],
          refs: this.collectRefs(init),
          callee: this.calleeOf(init),
          endLine: 0,
          rootCall: init,
          rootOriginBindings: varName,
          rootBindingSite: this.rootSiteFor(init, code, lineNo),
        }
      }
      // 变量→变量重赋值 / 表达式重赋值（`bp = bp2` / `x = a + b`）：合法 JS，
      // 走 AST 变换提升自由标识符写回 ctx（A-15 最后写者语义）。
      const rhsText = this.transformArg(expr.right, code, declared, lineNo)
      return { lineNo, body: `__ctx.${varName} = ${rhsText}`, writes: [varName], refs: [], callee: undefined, endLine: 0 }
    }
    if (expr?.type === 'CallExpression') {
      // P25 §3.7 规则 2（双语义）：裸调用按返回值区分——只读查询（返回纯数据）
      // 放行不写回；修改类 op（返回几何 且 首位置实参/receiver 是几何变量）写回
      // 第一个 shape 位置实参（或成员 receiver）。静态选出候选写回目标，运行时
      // 双条件守卫兜底（__isGeom(__r) && __isGeom(__ctx.<target>)）——projectView/
      // volume 等返回非几何的调用永不写回。
      const target = this.writebackTarget(expr, declared)
      const call = this.emitCall(expr, code, declared, lineNo, undefined, target, target !== undefined ? {
        scriptSourceId: `src:${code.length.toString(36)}:${expr.start ?? lineNo}`,
        bindingSiteId: `site:${expr.start ?? lineNo}`,
      } : undefined)
      if (target !== undefined) {
        const body =
          `const __r = await ${call}; ` +
          `if (__isGeom(__r) && __isGeom(__ctx.${target})) __ctx.${target} = __r`
        this.inplaceWrites.set(lineNo, target)
        return {
          lineNo,
          body,
          writes: [target],
          refs: this.collectRefs(expr),
          callee: this.calleeOf(expr),
          endLine: 0,
          rootCall: expr,
          rootOriginBindings: target,
          rootBindingSite: this.rootSiteFor(expr, code, lineNo),
        }
      }
      // 命名空间裸调用 / 成员方法 / 本机函数副作用调用：都 await（无写入）
      return { lineNo, body: `await ${call}`, writes: [], refs: this.collectRefs(expr), callee: this.calleeOf(expr), endLine: 0 }
    }
    throw new ParseError('bare expression statements not allowed', lineNo, 'E_STATEMENT')
  }

  /** 判断 AST 子树里是否出现对已装配命名空间（cad/注册库）的调用。 */
  private containsNamespaceCall(node: ASTNode | null | undefined): boolean {
    if (!node || typeof node !== 'object') return false
    if (node.type === 'CallExpression') {
      const callee = (node as { callee?: ASTNode }).callee
      if (callee?.type === 'MemberExpression') {
        const obj = (callee as { object?: ASTNode }).object
        if (obj?.type === 'Identifier' && Object.hasOwn(this.namespaces, obj.name)) return true
      }
    }
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end') continue
      const value = (node as Record<string, unknown>)[key]
      if (Array.isArray(value)) {
        for (const v of value) if (v && typeof v === 'object' && this.containsNamespaceCall(v as ASTNode)) return true
      } else if (value && typeof value === 'object' && this.containsNamespaceCall(value as ASTNode)) {
        return true
      }
    }
    return false
  }

  /** 调用发射：<ns>.<fn>(args) / <receiver>.<method>(args) / <localFn>(args) → await 形态。 */
  private emitCall(
    callNode: ASTNode,
    code: string,
    declared: Set<string>,
    lineNo: number,
    locals?: ReadonlySet<string>,
    rootBindings?: string | Readonly<Record<string, string>>,
    rootSite?: RootCallSite,
  ): string {
    if (callNode?.type !== 'CallExpression') {
      throw new ParseError('expected call expression', lineNo, 'E_STATEMENT')
    }
    const callee = callNode.callee
    let head: string
    if (callee?.type === 'MemberExpression' && callee.object?.type === 'Identifier' && callee.property?.type === 'Identifier') {
      const objName = callee.object.name
      // 优先 __ctx：本机 shape/模块产物（含 import 预置的 shape 与模块命名空间）都是
      // ctx 键（isMemberOnCtx）或 declared；注册库绑定（cad/第三方 ns）不在 ctx → __ns。
      // 既非 declared/ctx 也非已装配命名空间的成员对象（如 Math）→ 保留裸全局调用，
      // 不误重写为 __ns.<name>（S4 白名单在 vm 包装内自然解析）。
      if (!declared.has(objName) && !this.ctxHas(objName) && !Object.hasOwn(this.namespaces, objName)) {
        const args = this.emitCallArgs(callNode, code, declared, lineNo, locals)
        return `${code.slice(callee.start, callee.end)}(${args.join(', ')})`
      }
      head = declared.has(objName) || this.ctxHas(objName)
        ? `await __ctx.${objName}.${callee.property.name}`
        : `await __ns.${objName}.${callee.property.name}`
    } else if (callee?.type === 'Identifier') {
      if (declared.has(callee.name) || this.hasCtxFn(callee.name)) {
        head = `await __ctx.${callee.name}`
      } else if (isSafeGlobalIdent(callee.name)) {
        // 2026-10-06：免 import 安全全局**函数**（Number / parseInt / parseFloat /
        // isNaN / isFinite / String / Boolean / …）从 globalThis 解析，必须保持裸名调用。
        // 否则会发射成 `await __ctx.Number(...)` → 运行时 "`__ctx.Number` is not a function"。
        // 受控块体箭头（locals 非空）内只允许白名单同步纯调用，且箭头非 async：
        // `DEGREE(30)` / `toRadians(30)` 等绝不能加 `await`（会直接 SyntaxError）。
        const pureSyncInArrow = locals !== undefined && PURE_SYNC_GLOBAL_FNS.has(callee.name)
        head = pureSyncInArrow ? `${callee.name}` : `await ${callee.name}`
      } else {
        // 本机函数尚未在 declared（append 前缀场景由调用方校验）→ 仍按 ctx 函数调用
        head = `await __ctx.${callee.name}`
      }
    } else if (callee?.type === 'MemberExpression' && !callee.computed && callee.property?.type === 'Identifier') {
      const methodName = callee.property.name
      const hasCallback = (callNode.arguments ?? []).some((a: ASTNode) =>
        a?.type === 'ArrowFunctionExpression' || a?.type === 'FunctionExpression')
      if (hasCallback && HOF_WITH_CALLBACK.includes(methodName)) {
        const callsNs = (callNode.arguments ?? []).some((a: ASTNode) => this.containsNamespaceCall(a))
        if (callsNs) {
          throw new ParseError(
            `.${methodName}(...) callback cannot call cad.* (implicit control flow is not supported): ` +
            `expand the repeated members explicitly on separate lines, hoist them into a local const array and use ...spread, or use cad.pattern`,
            lineNo,
            'E_CONTROL_FLOW',
          )
        }
      }
      // 2026-11-30：非裸名 receiver 的成员调用（`Array.from(x).concat(y)`、
      // `[a, b].map(f)`、`cad.box(x).faces()`）此前在此被拒（E_STATEMENT），
      // 而 InterpBackend 的 evalCall 本就按任意 receiver 递归求值（eval-expr.ts），
      // vm 变换管线是唯一拒绝点。此分支把 vm 拉平到 interp 既有语义：
      // 递归发射 receiver 表达式（transformArg 内部解析嵌套 ns 调用与 ctx 引用），
      // 再对求值结果调用方法。写回不适用——writebackTarget 对非裸名 receiver
      // 返回 undefined（无候选），interp 侧经 unit.writes 镜像同一判定，
      // 双后端可观察行为保持一致。computed 成员（`x[k](...)`）仍拒绝。
      const recv = this.transformArg(callee.object, code, declared, lineNo, locals)
      const args = this.emitCallArgs(callNode, code, declared, lineNo, locals)
      if (rootBindings !== undefined) {
        // Evaluate the receiver expression exactly once, then invoke the method
        // with one-shot root origin bindings so chained calls (`cad.box(...).shell(...)`)
        // resolve the assignment binding just like the nested functional form.
        return `await (async (__r) => __rootCall(__r.${callee.property.name}, __r, [${args.join(', ')}], ${JSON.stringify(rootBindings)}, ${JSON.stringify(rootSite ?? null)}))(${recv})`
      }
      return `await (${recv}).${callee.property.name}(${args.join(', ')})`
    } else {
      throw new ParseError('expected <ns>.<op>(...) or local function call', lineNo, 'E_STATEMENT')
    }
    const args = this.emitCallArgs(callNode, code, declared, lineNo, locals)
    if (rootBindings !== undefined && callee?.type === 'Identifier') {
      const fnGuard = (target: string, labelText: string): string =>
        `(function (v) { if (typeof v !== 'function') throw new TypeError(${JSON.stringify(labelText)} + ' is not a function'); return v })(${target})`
      return `await __rootCall(${fnGuard(head.replace(/^await\s+/, ''), callee.name)}, undefined, [${args.join(', ')}], ${JSON.stringify(rootBindings)}, ${JSON.stringify(rootSite ?? null)})`
    }
    if (rootBindings !== undefined && callee?.type === 'MemberExpression'
      && callee.object?.type === 'Identifier' && callee.property?.type === 'Identifier') {
      const objName = callee.object.name
      const memberName = callee.property.name
      const fnGuard = (target: string, labelText: string): string =>
        `(function (v) { if (typeof v !== 'function') throw new TypeError(${JSON.stringify(labelText)} + ' is not a function'); return v })(${target})`
      if (declared.has(objName) || this.ctxHas(objName)) {
        return `await __rootCall(${fnGuard(`(__ctx.${objName}).${memberName}`, `__ctx.${objName}.${memberName}`)}, __ctx.${objName}, [${args.join(', ')}], ${JSON.stringify(rootBindings)}, ${JSON.stringify(rootSite ?? null)})`
      }
      if (Object.hasOwn(this.namespaces, objName)) {
        return `await __rootCall(${fnGuard(`__ns.${objName}.${memberName}`, `${objName}.${memberName}`)}, undefined, [${args.join(', ')}], ${JSON.stringify(rootBindings)}, ${JSON.stringify(rootSite ?? null)})`
      }
    }
    return `${head}(${args.join(', ')})`
  }

  /**
   * 裸调用写回候选目标（P25 §3.7 规则 2 静态选择）：
   * - 成员方法调用 `obj.method(...)`：receiver 是 ctx 对象（declared 或 ctx 键）→ 写回 receiver；
   * - 命名空间/本机函数调用 `cad.op(a0, ...)`：首位置实参是已声明/ctx 标识符 → 写回 a0
   *   （多 shape 参数写回第一个——方案 §3.7.3）；
   * - 其他（首参非简单标识符、receiver 是 __ns 命名空间）→ 无候选（放行不写回）。
   *
   * 静态选择只定「候选」，写回是否真正发生由运行时双条件守卫决定
   * （__isGeom(__r) && __isGeom(__ctx.<target>)）——返回值非几何（projectView/volume）
   * 或目标原值非几何（模块命名空间 receiver）都不写回。
   *
   * @param callNode - 裸调用表达式。
   * @param declared - 已声明变量集（参数名 + 产出 + 函数名）。
   * @returns 写回目标变量名；无候选返回 undefined。
   */
  private writebackTarget(callNode: ASTNode, declared: Set<string>): string | undefined {
    if (callNode?.type !== 'CallExpression') return undefined
    const callee = callNode.callee
    if (callee?.type === 'MemberExpression' && callee.object?.type === 'Identifier') {
      const obj = callee.object.name
      // 成员方法调用（receiver 是 ctx/declared 对象）→ 写回 receiver；命名空间调用
      // （cad.op → __ns）走首位置实参候选（emitCall 同判定：ctx 对象走 __ctx，否则 __ns）。
      if (declared.has(obj) || this.ctxHas(obj)) return obj
    }
    const first = callNode.arguments?.[0]
    if (first?.type === 'Identifier') {
      const name = first.name
      return declared.has(name) || this.ctxHas(name) ? name : undefined
    }
    return undefined
  }

  /** 实参发射：本机函数调用（裸 Identifier 且已在 fnParams 登记）应用 §3.4/§3.6 的
   *  「位置 + 按名」ABI（splitPositionalOptions 语义：末尾纯对象实参的键按形参名映射剩余
   *  形参，位置实参占前 M 位）；命名空间/成员调用保持对象实参原样传递。 */
  private emitCallArgs(callNode: ASTNode, code: string, declared: Set<string>, lineNo: number, locals?: ReadonlySet<string>): string[] {
    const callee = callNode.callee
    const fnName = callee?.type === 'Identifier' ? callee.name : undefined
    if (fnName && this.fnParams.has(fnName)) {
      return this.emitLocalCallArgs(callNode, fnName, code, declared, lineNo, locals)
    }
    return (callNode.arguments ?? []).map((a: ASTNode) => this.transformArg(a, code, declared, lineNo, locals))
  }

  /** 本机函数调用 ABI 解包：位置实参原样占前 M 位；末尾纯对象（无 spread）的键按形参名
   *  补到剩余位，缺失形参补 undefined；多余位置实参原样保留（JS 宽松实参语义）。 */
  private emitLocalCallArgs(callNode: ASTNode, fnName: string, code: string, declared: Set<string>, lineNo: number, locals?: ReadonlySet<string>): string[] {
    const params = this.fnParams.get(fnName) ?? []
    const rawArgs = callNode.arguments ?? []
    const last = rawArgs[rawArgs.length - 1]
    const canSplit = !!last && last.type === 'ObjectExpression'
      && (last.properties ?? []).every((p: ASTNode) => p.type === 'Property')
    const values = canSplit ? rawArgs.slice(0, -1) : rawArgs
    const named = new Map<string, ASTNode>()
    if (canSplit) {
      for (const prop of (last as { properties: ASTNode[] }).properties as ASTNode[]) {
        const key = prop.key?.type === 'Identifier' ? prop.key.name
          : prop.key?.type === 'Literal' ? String(prop.key.value)
          : null
        if (key === null) throw new ParseError('invalid object key', lineNo, 'E_VALUE')
        named.set(key, prop.shorthand ? { type: 'Identifier', name: key } as ASTNode : (prop as { value: ASTNode }).value)
      }
    }
    const out: string[] = values.map((v: ASTNode) => this.transformArg(v, code, declared, lineNo, locals))
    for (let i = values.length; i < params.length; i++) {
      const p = params[i]
      const v = named.get(p)
      out.push(v !== undefined ? this.transformArg(v, code, declared, lineNo, locals) : 'undefined')
    }
    return out
  }

  private hasCtxFn(name: string): boolean {
    return typeof this.ctx[name] === 'function'
  }

  private ctxHas(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.ctx, name)
  }

  /** 实参变换：Literal → JSON；Identifier → __ctx.name；调用递归；对象/数组递归；
   *  表达式 → 自由标识符提升（文本级，词边界替换已声明名）。
   *  `locals` 是受控块体/箭头形参引入的词法局部名集合：其中名字一律保持裸名，
   *  绝不提升为 `__ctx.<name>`（在 Identifier 分支最优先判定）。 */
  private transformArg(node: ASTNode, code: string, declared: Set<string>, lineNo: number, locals?: ReadonlySet<string>): string {
    if (!node) return 'undefined'
    switch (node.type) {
      case 'Literal':
        return JSON.stringify(node.value)
      case 'Identifier': {
        // 词法局部名（受控块内 const/let、箭头形参）优先于一切提升：否则
        // `const q = 5; return q` 会被发射成 `const q = 5; return __ctx.q`。
        if (locals?.has(node.name)) return node.name
        // P6/D7 + 2026-10-06：免 import 安全全局（单位常量 MM / INCH / DEGREE / … 以及
        // Math / JSON / Number / Infinity / …）从 globalThis 解析，保持裸名发射；否则会被
        // 写成 `__ctx.Math`（undefined），求值结果静默变错。
        // 已声明变量优先提升为 __ctx.<name>，使同名遮蔽（如 `let Math = 5`）仍按用户变量解析。
        if (declared.has(node.name)) return `__ctx.${node.name}`
        // ctx 键（import 预置 / append 跨文件产出）优先于命名空间——与 emitCall 的
        // `declared || ctxHas ? __ctx : __ns` 判定同序（约束 2：命名空间绑定不是顶层标识符）。
        if (this.ctxHas(node.name)) return `__ctx.${node.name}`
        if (node.name !== 'contractVersion' && Object.hasOwn(this.namespaces, node.name)) {
          return `__ns.${node.name}`
        }
        if (isSafeGlobalIdent(node.name)) return node.name
        return `__ctx.${node.name}`
      }
      case 'CallExpression':
        return this.emitCall(node, code, declared, lineNo, locals)
      case 'ArrayExpression': {
        const items = (node.elements ?? []).map((el: ASTNode) =>
          el === null ? 'null' : el?.type === 'SpreadElement'
            ? `...${this.transformArg(el.argument, code, declared, lineNo, locals)}`
            : this.transformArg(el, code, declared, lineNo, locals))
        return `[${items.join(', ')}]`
      }
      case 'ObjectExpression': {
        const parts: string[] = []
        for (const prop of node.properties ?? []) {
          if (prop.type === 'SpreadElement') {
            parts.push(`...${this.transformArg(prop.argument, code, declared, lineNo, locals)}`)
            continue
          }
          if (prop.method === true || (prop.kind && prop.kind !== 'init')) {
            // 方法简写 / getter / setter：AST 没有「属性名: 函数值」的对等再现形态，
            // 保留原文本片段（内部 ctx/ns 引用仍走 hoistText 提升）。
            parts.push(this.hoistText(code.slice(prop.start, prop.end), declared, locals))
            continue
          }
          const key = prop.key?.type === 'Identifier' ? prop.key.name
            : prop.key?.type === 'Literal' ? JSON.stringify(String(prop.key.value))
            : null
          if (key === null) throw new ParseError('invalid object key', lineNo, 'E_VALUE')
          parts.push(prop.shorthand
            ? `${key}: ${this.transformArg(prop.key, code, declared, lineNo, locals)}`
            : `${key}: ${this.transformArg(prop.value, code, declared, lineNo, locals)}`)
        }
        return `{ ${parts.join(', ')} }`
      }
      case 'UnaryExpression':
        // 外层括号：AST 发射丢弃了源括号，一元运算符紧邻 `**` 左操作数时 JS 要求
        // 显式括号（`(-a) ** 2` 合法，`-a ** 2` 抛 SyntaxError）。
        return `(${node.operator}(${this.transformArg(node.argument, code, declared, lineNo, locals)}))`
      case 'BinaryExpression':
      case 'LogicalExpression':
        // Parenthesize both operands: the AST emission drops the source's
        // parentheses, so without explicit parens JS operator precedence
        // reinterprets nested arithmetic (e.g. -((a+b)/2+c) → -a+b/2+c).
        return `(${this.transformArg(node.left, code, declared, lineNo, locals)} ${node.operator} ${this.transformArg(node.right, code, declared, lineNo, locals)})`
      case 'ConditionalExpression':
        return `(${this.transformArg(node.test, code, declared, lineNo, locals)} ? ${this.transformArg(node.consequent, code, declared, lineNo, locals)} : ${this.transformArg(node.alternate, code, declared, lineNo, locals)})`
      case 'TemplateLiteral': {
        // AST 重建模板：默认分支的 hoistText 会把模板「文本部分」里的标识符也做词边界
        // 替换（`n=${n}` 的文本 n 与变量 n 同名 → `__ctx.n=${__ctx.n}`，求值错）。
        const quasis = node.quasis ?? []
        const exprs = node.expressions ?? []
        let out = '`'
        for (let i = 0; i < quasis.length; i++) {
          out += quasis[i].value.raw ?? quasis[i].value.cooked ?? ''
          if (i < exprs.length) out += '${' + this.transformArg(exprs[i], code, declared, lineNo, locals) + '}'
        }
        return out + '`'
      }
      case 'SequenceExpression':
        // AST 序号表达式丢弃了源括号（node.start 不含 `(`），必须补回，
        // 否则 `x = (1, 2)` 被发射成 `x = 1, 2` → 只赋 1（两后端不一致）。
        return `(${(node.expressions ?? [])
          .map((e: ASTNode) => this.transformArg(e, code, declared, lineNo, locals))
          .join(', ')})`
      case 'MemberExpression': {
        // 可选链保持文本兜底（递归会丢 `?.`）。
        if (node.optional) return this.hoistText(code.slice(node.start, node.end), declared, locals)
        // 递归 object（而非整段 hoistText）：object 可能是命名空间调用（cad.box(…).x）
        // 或 ctx 成员链。始终给 object 加括号，保证 await/调用/二元结果的成员访问优先级
        // 正确——`await __ns.cad.box(x).y` 会先取 `.y` 再 await（错），
        // 必须 `(await __ns.cad.box(x)).y`（约束 2 的链式形态）。
        const objText = this.transformArg(node.object, code, declared, lineNo, locals)
        if (node.computed) {
          return `(${objText})[${this.transformArg(node.property, code, declared, lineNo, locals)}]`
        }
        return `(${objText}).${node.property.name}`
      }
      case 'ArrowFunctionExpression': {
        // 箭头作值（方案 2026-12-15 §5.1 / 2026-12-25 阶段 1/2/3）：
        // 文本发射会把形参也当自由标识符提升成 `__ctx.p`（`secs.map(p => p.x)` →
        // `p => __ctx.p.x`），所以体部提升必须**排除形参绑定名**。形参源文本原样发射，
        // 保留 `({ x, y })` / `({ x: a })` / `([a, b])` 等解构形态。
        const nodeParams = (node.params ?? []) as ASTNode[]
        if (node.async || !nodeParams.every(isSimplePattern)) {
          throw new ParseError('unsupported arrow parameters in args', lineNo, 'E_VALUE')
        }
        const paramsText = nodeParams.map((p) => code.slice(p.start, p.end)).join(', ')
        const boundNames = new Set<string>(locals ?? [])
        for (const p of nodeParams) collectPatternBindings(p, boundNames)
        const body = node.body as ASTNode
        if (body?.type === 'BlockStatement') {
          return this.emitControlledBlock(body, code, declared, lineNo, boundNames, paramsText)
        }
        const bodyText = this.hoistText(code.slice(body.start, body.end), declared, boundNames)
        // 体包一层括号：对象字面量体（`p => ({ x: p.x })`）不加括号会被解析成语句块
        // （`Unexpected token ':'`）；括号对其它表达式无副作用。
        return `((${paramsText}) => (${bodyText}))`
      }
      default:
        return this.hoistText(code.slice(node.start, node.end), declared, locals)
    }
  }

  /** 受控块体箭头发射：逐语句发射，块内局部名经 `locals` 词法集合保持裸名。 */
  private emitControlledBlock(
    blockNode: ASTNode, code: string, declared: Set<string>, lineNo: number,
    outerLocals: ReadonlySet<string>, paramsText: string,
  ): string {
    const stmts = this.emitControlledStmts(blockNode.body ?? [], code, declared, lineNo, outerLocals)
    return `((${paramsText}) => {\n${stmts}\n})`
  }

  private emitControlledStmts(
    stmts: ASTNode[], code: string, declared: Set<string>, lineNo: number,
    outerLocals: ReadonlySet<string>,
  ): string {
    const locals = new Set(outerLocals)
    const out: string[] = []
    for (const stmt of stmts) {
      switch (stmt?.type) {
        case 'VariableDeclaration': {
          for (const d of stmt.declarations ?? []) {
            // init 用加入声明名之前的 locals 发射（对齐 JS 词法作用域）
            const init = this.transformArg(d.init, code, declared, lineNo, locals)
            out.push(`${stmt.kind} ${String(d.id.name)} = ${init};`)
            locals.add(String(d.id.name))
          }
          break
        }
        case 'ReturnStatement':
          out.push(stmt.argument
            ? `return ${this.transformArg(stmt.argument, code, declared, lineNo, locals)};`
            : 'return;')
          break
        case 'ExpressionStatement':
          out.push(`${this.transformArg(stmt.expression, code, declared, lineNo, locals)};`)
          break
        case 'IfStatement':
          out.push(this.emitControlledIf(stmt, code, declared, lineNo, locals))
          break
        default:
          throw new ParseError(`unsupported statement in controlled arrow: ${String(stmt?.type)}`, lineNo, 'E_VALUE')
      }
    }
    return out.join('\n')
  }

  private emitControlledIf(
    stmt: ASTNode, code: string, declared: Set<string>, lineNo: number,
    locals: ReadonlySet<string>,
  ): string {
    const test = this.transformArg(stmt.test, code, declared, lineNo, locals)
    const cons = this.emitControlledBranch(stmt.consequent, code, declared, lineNo, locals)
    let alt = ''
    if (stmt.alternate) {
      alt = stmt.alternate.type === 'IfStatement'
        ? ` else ${this.emitControlledIf(stmt.alternate, code, declared, lineNo, locals)}`
        : ` else ${this.emitControlledBranch(stmt.alternate, code, declared, lineNo, locals)}`
    }
    return `if (${test}) ${cons}${alt}`
  }

  private emitControlledBranch(
    branch: ASTNode, code: string, declared: Set<string>, lineNo: number,
    locals: ReadonlySet<string>,
  ): string {
    if (branch?.type !== 'BlockStatement') {
      throw new ParseError('controlled arrow requires block branches', lineNo, 'E_VALUE')
    }
    const stmts = this.emitControlledStmts(branch.body ?? [], code, declared, lineNo, new Set(locals))
    return `{\n${stmts}\n}`
  }

  /** 文本级自由标识符提升：把已声明变量名 + 当前 ctx 键（import 预置/先前执行产出）
   *  替换为 __ctx.<name>（词边界）；命名空间绑定（cad + registerLib 注册库）替换为
   *  __ns.<binding>（调用形态前置 await），与 hoistBlockText 步骤 ③ 同语义。
   *
   *  含 ctx 键 → append 跨文件引用（D6）与模块命名空间成员（cfg.OUTX）在实参文本中
   *  同样可解析。命名空间分支不可省：该函数服务顶层**值表达式**（数组/对象/成员/条件/
   *  二元等非调用 RHS）与 transformArg 的 MemberExpression/default 兜底，这些位置不经过
   *  emitCall，若不在此发射 __ns.<binding>，裸名在 vm 包装（只注入 __ctx/__ns/__isGeom）
   *  内即是自由标识符 → ReferenceError（`cad is not defined`）；而执行同段文本的
   *  interpreter 后端靠 env 的 ns 查找能解析，形成两后端差分（约束 2）。 */
  private hoistText(text: string, declared: Set<string>, skip?: ReadonlySet<string>): string {
    const names = new Set<string>(declared)
    for (const key of Object.keys(this.ctx)) names.add(key)
    // 箭头形参是**局部绑定**：它们在体内必须保持裸名，否则 `p => p.x` 被提升成
    // `p => __ctx.p.x`（求值到脚本里同名变量的属性，或直接 TypeError）。
    if (skip) for (const n of skip) names.delete(n)
    // 命名空间绑定（排除 contractVersion / 已声明同名遮蔽 / 已由 import 预置进 ctx 的绑定）
    const nsNames = Object.keys(this.namespaces).filter((k) => k !== 'contractVersion' && !names.has(k))
    // 标识符 + 命名空间提升统一走 replaceOutsideProtected（F1）：字符串 / 模板文本 /
    // 注释区间内的匹配原样保留（修复前实参文本里的 `'carrier'` 会被改写成
    // `'__ctx.carrier'`，与 hoistBlockText 同根因）。
    const subs: Array<{ re: RegExp; emit: (groups: string[]) => string }> = []
    if (names.size > 0) {
      subs.push({
        re: new RegExp(`\\b(${[...names].join('|')})\\b`, 'g'),
        emit: (g) => `__ctx.${g[0]}`,
      })
    }
    if (nsNames.length > 0) {
      const alt = nsNames.join('|')
      // 调用形态：`cad.box(` → `await __ns.cad.box(`
      subs.push({
        re: new RegExp(`(?<![.\\w])\\b(${alt})\\s*\\.\\s*(\\w+)\\s*\\(`, 'g'),
        emit: (g) => `await __ns.${g[0]}.${g[1]}(`,
      })
      // 裸成员访问（非调用）：`cad.foo` → `__ns.cad.foo`（非调用不加 await）
      subs.push({
        re: new RegExp(`(?<![.\\w])\\b(${alt})\\s*\\.`, 'g'),
        emit: (g) => `__ns.${g[0]}.`,
      })
    }
    const out = replaceOutsideProtected(text, subs)
    // 双前缀修正（与 hoistBlockText 尾部一致）
    return out.replace(/__ns\.__ns\./g, '__ns.').replace(/await\s+await\s+__ns\./g, 'await __ns.')
  }

  private calleeOf(callNode: ASTNode | undefined): string | undefined {
    if (!callNode || callNode.type !== 'CallExpression') return undefined
    const c = callNode.callee
    if (c?.type === 'MemberExpression' && c.property?.type === 'Identifier') return c.property.name
    if (c?.type === 'Identifier') return c.name
    return undefined
  }

  /**
   * 返回块产出登记（T1）：shape 名 → 块起始行号。
   * runtime 的 collectDirectResult 用此传给 computeLiveShapes 的 blockOutputs。
   * @returns 块产出登记的只读视图（Map 迭代序 = 插入序）。
   */
  getBlockOutputs(): Map<string, number> {
    return new Map(this.blockOutputs)
  }

  /**
   * 返回原地写回登记（P25 §3.7.4）：裸调用行 → 写回目标变量名。
   * runtime 的 collectDirectResult 用此传给 computeLiveShapes 的 inplaceWrites
   * （producer 精确化）。
   * @returns 原地写回登记的只读视图。
   */
  getInplaceWrites(): Map<number, string> {
    return new Map(this.inplaceWrites)
  }

  /**
   * 返回变更登记（T2）：写键值变化的产出。
   * runtime 的 collectDirectResult 用此填充 ExecutionResult.changed。
   * @returns 变更键名数组（undefined 表示无变更）。
   */
  getChanged(): string[] | undefined {
    return this.changedSet.size > 0 ? [...this.changedSet] : undefined
  }

  /**
   * 返回本轮逐单元耗时（`ExecutionStats.unitTimings` 的数据源）。
   * 执行失败时也返回（含失败单元那一条），宿主可据此判断"慢在哪一行"。
   * @returns 单元耗时数组（无单元执行时为空数组）。
   */
  getUnitTimings(): UnitTiming[] {
    return [...this.unitTimings]
  }

  /** 收集调用实参里的裸标识符（append 前缀校验输入）。 */
  private collectRefs(callNode: ASTNode | undefined): string[] {
    const refs = new Set<string>()
    if (!callNode || callNode.type !== 'CallExpression') return []
    const walk = (n: ASTNode): void => {
      if (!n || typeof n !== 'object') return
      if (n.type === 'Identifier') {
        // 2026-10-06：免 import 安全全局（Math / JSON / console / Infinity / undefined /
        // NaN / parseInt / … 以及单位常量 MM / INCH / …）由 globalThis 提供，不是 ctx 变量。
        // 原先只硬编码排除了 undefined/NaN/Infinity，导致 `cad.box(Math.PI, 1, 1)` 与
        // `cad.box(console, 1, 1)`（以及单位常量 `cad.box(MM, 1, 1)`）在 append 前缀校验里
        // 被误报为「缺失引用」→ AppendPrefixError。这里统一走 isSafeGlobalIdent。
        if (!isSafeGlobalIdent(n.name)) refs.add(n.name)
        return
      }
      if (n.type === 'MemberExpression') {
        walk(n.object)
        if (n.computed) walk(n.property)
        return
      }
      if (n.type === 'CallExpression') {
        // 嵌套调用内不视为本语句 input 引用（只读查询），与现状 collectStatementRefs 语义对齐——
        // 但 keep/依赖仍需要……现状是递归含 call args；这里保守按参数收集：
        for (const a of n.arguments ?? []) walk(a)
        return
      }
      if (n.type === 'Property') {
        walk(n.value)
        return
      }
      for (const k of Object.keys(n)) {
        if (k === 'loc' || k === 'start' || k === 'end' || k === 'range' || k === 'parent' || k === 'type') continue
        const v = n[k]
        if (Array.isArray(v)) for (const item of v) walk(item)
        else if (v && typeof v === 'object') walk(v)
      }
    }
    for (const a of callNode.arguments ?? []) walk(a)
    return [...refs]
  }
}
