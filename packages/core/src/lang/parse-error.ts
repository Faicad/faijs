/**
 * parse-error — 文本层解析错误的唯一归属（L0 零依赖）
 *
 * 无 IR 双通道方案（2026-09-06）后语义层删除，MetadataExtractor /
 * SyntaxGate 复用同一 ParseError（宿主面 analyzeCode/codeToArgs 抛错契约不变：
 * 含 line 与 code 字段）。本文件是 ParseError 的唯一家。
 */

/** 解析诊断码（宿主 CadRuntime.check 透传给 CheckError，AI 可据此精确修正）。 */
export type ParseErrorCode =
  /** 语法错误（acorn 闸门） */
  | 'E_SYNTAX'
  /** 控制流语句（if/for/while/do/switch/try/throw/break/continue/labeled/with + 动态 import()） */
  | 'E_CONTROL_FLOW'
  /** 不支持的语句形态（函数/类/export/new/eval 等） */
  | 'E_STATEMENT'
  /** 参数值表达式不合法（无法静态折叠 / 不支持的表达式节点） */
  | 'E_VALUE'
  /** import 声明位置/形态违规（F2） */
  | 'E_IMPORT'
  /** 引用错误（未知变量 / 未声明 receiver） */
  | 'E_REFERENCE'
  /** 本机函数调用 ABI 违规（§3.6：位置实参超位 / args 对象键不在形参表） */
  | 'E_ARG'
  /** 安全门禁违规（SecurityScanner 命中：危险标识符 / 危险语法 / 自由标识符等） */
  | 'E_SECURITY'
  /** 免 import 安全全局（S4_SAFE_GLOBALS）被某判定点漏放行——应放行却误判为未知（A3）。
   *  与 E_REFERENCE 区分：真未知标识符仍是 E_REFERENCE；此码说明「这是 faijs 判定点缺陷，
   *  不是你的代码问题」，把错误引向正确方向（见统一入口 S4_SAFE_GLOBALS / 计划 A1）。 */
  | 'E_GLOBAL_NOT_ADMITTED'
  /** P6/D8: 有量纲位收到裸数字字面量（dimension pass）。2026-10-25 起含义收窄为
   *  「**角度**槽位缺显式单位」——length/mass/time 槽位的裸数字按基本单位读、不再报错。
   *  2026-12-04 起**只作警告码**：任何量纲槽位的裸数字都进 `dimWarnings`，不阻断执行
   *  （用户口径「裸数字全部警告」）。 */
  | 'E_DIM_BARE_NUMBER'
  /** P6/D8: 可判定量纲的两侧量纲不一致（dimension pass）。
   *  2026-10-25 起也承载算子语义违规（`**` 指数带量纲、`+`/`-` 裸数字混量纲）。 */
  | 'E_DIM_MISMATCH'
  /** P6/D8: 单位常量名不在表中（dimension pass 兖底） */
  | 'E_DIM_UNKNOWN_UNIT'
  /** 2026-12-14（算子规则 D）：`/`、`/=`、`%`、`%=` 的除数可判定带量纲。
   *  脚本面不存在 1/dim 这种量（`div` 只除纯数，见 unit-system 设计 §263），所以
   *  除一个带量纲的值必然是写错了方向：`98.5524 / RADIAN` 得到 1.72 而不是 98.55。
   *  判据只看除数；默认弧度后 RADIAN = 1，`Math.atan2(y, x) / RADIAN`（angle/angle）是合法比值；
   *  `1 / RADIAN`（裸数字除 angle）仍报，`dim/dim`（`INCH / MM`）合法。 */
  | 'E_DIM_DIVIDE_BY_UNIT'
  /** 语言级消费规则（方案 2026-11-08 §9）：变量已在消费点被消费并释放，之后
   *  再次引用即违规（消费点 = 最后一次合法引用；`keep()` 是唯一豁免）。 */
  | 'E_USE_AFTER_CONSUME'
  /** 2026-12-14（常识缺口 G4）：参数对象里出现契约不认识的键。
   *  典型是拼错（`cnt` / `spcing`）。以前静默忽略 → 阵列退回 1 个实例、
   *  参数按默认值走，用户拿到"看着对但少了一半"的模型。 */
  | 'E_ARGS_UNKNOWN_KEY'
  /** 2026-12-14（常识缺口 G4）：同一个槽被两个别名给了**不同的值**
   *  （如 `pattern: { mode: 'linear', kind: 'polar' }`）。不猜哪个优先，直接报。 */
  | 'E_ARGS_CONFLICT'
  /** 2026-12-14（常识缺口 G4）：`pattern` 的模式名不认识（或一个标签都没给）。
   *  与运行时的 `E_SKETCH_PATTERN_MODE` 同码同文案，静态/运行时一字不差。 */
  | 'E_SKETCH_PATTERN_MODE'
  /** 2026-12-21：实体阵列（cad.pattern）未知模式，与运行时同码。 */
  | 'E_PATTERN_MODE'
  /** 2026-12-16 (P1-5): cad.setUnits 参数含未知字段/未知单位/维度不匹配。 */
  | 'E_UNITS_INVALID'
  /** 2026-12-16 (P1-5): cad.setUnits 重复/非顶层/位于首条建模语句之后/参数非字面量对象。 */
  | 'E_UNITS_POSITION'
  /** Static profile segment validation (check parity with runtime E_PROFILE_SEG_*). */
  | 'E_PROFILE_SEG_FIELD'
  | 'E_PROFILE_SEG_UNKNOWN_KIND'
  /** Static all-line contour self-intersection / overlap (check parity with runtime). */
  | 'E_PROFILE_SELF_INTERSECT'
  /** Origin constraint S2: multiple persistent shape binding points with the same name in one lexical namespace. */
  | 'E_ORIGIN_MULTI_BIND'
  /** Same-name rebind rule: reassignment is only allowed when the RHS op call writes back to the same variable (first shape argument or method receiver). */
  | 'E_TOPO_ORIGIN_REBIND'

/**
 * An error raised while parsing faijs source, carrying the offending line
 * number and a diagnostic code the host can forward for precise feedback.
 */
export class ParseError extends Error {
  /** The 1-based source line at which the parse error occurred. */
  line: number
  /** 诊断码（缺省 E_SYNTAX）。宿主 check() 透传；3d_editor 可据此给 AI 精确反馈。 */
  code: ParseErrorCode
  /** SecurityScanner 规则 ID（仅 code='E_SECURITY' 时有值；见 security-scanner.ts SecurityRuleId 枚举）。 */
  ruleId?: string
  /** 结构化诊断细节（如量纲冲突两侧），供宿主/CLI 透传。 */
  readonly details?: Record<string, unknown>
  /** 可直接照做的修正提示（如禁用循环的等价写法）；CLI 与 JSON 诊断带出。 */
  readonly hint?: string

  constructor(
    message: string,
    line: number,
    code: ParseErrorCode = 'E_SYNTAX',
    cause?: unknown,
    ruleId?: string,
    details?: Record<string, unknown>,
    hint?: string,
  ) {
    super(
      `[parser] line ${line}: ${message}`,
      cause === undefined ? undefined : ({ cause } as unknown as ErrorOptions),
    )
    this.name = 'ParseError'
    this.line = line
    this.code = code
    if (ruleId !== undefined) this.ruleId = ruleId
    if (details !== undefined) this.details = details
    if (hint !== undefined) this.hint = hint
  }
}
