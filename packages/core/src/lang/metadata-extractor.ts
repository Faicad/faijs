/**
 * metadata-extractor — 无 IR 元数据提取器（UI 通道语义源）
 *
 * 定位：从 .faijs 源码（任意合法 JS）提取 **UI 通道需要的全部元数据**。
 * 输入 = 源码文本；输出 = UiMetadata。不生成可执行代码、不求值、不参与执行、
 * 不建执行中介 IR（已删除，只产宿主面类型）。
 *
 * lines 面 = StatementSummary[]（与现状 analyzeCode 产出逐字相等，A-16 对拍
 * 锁定；唯一语义差异：id = `'s' + lineNo`，append 场景稳定）。行分类：
 * op 行 → lines；param 行 → params；import 行 → imports；function 行 →
 * functions；if/未知块 → blocks（只读节点，不分析内部语义，R8；循环/switch/try
 * 已随 2026-12-11 控制流收窄删除，见 assertNoBannedControlFlow）。
 *
 * 本文件不 import parser.ts/compile.ts（P6 删除 IR 后唯一存活解析侧）。
 */

import { parse as acornParse } from 'acorn'
import type { StatementSummary } from './statement-summary'
import type { ScriptMetaIR, TerminalShape } from './types'
import { asStmtId, asPartName, type PartName, type StmtId } from '../identity'
import type { HostArg, HostCallRef, HostRef } from './host-arg'
import { matchKeepCall, matchMisplacedKeepCall } from './keep-statement'
import { isHostVarRef, isHostParamRef, isHostCallRef, isHostExprRef } from './host-arg'
import { ParseError } from './parse-error'
import { findOriginMultiBindings, formatOriginMultiBindMessage, type OriginBindingScope, type OriginBindingSite } from './origin-rules'
import { HOF_WITH_CALLBACK } from './syntax-capabilities'
import { isSimplePattern, collectPatternBindings } from './arrow-patterns'
import { pureCallGlobalRoot } from './arrow-pure-calls'
import { fnv1a32 } from './fnv-hash'
import { scanSource, isSafeGlobalIdent, type SecurityPolicy, type SecurityViolation } from './security-scanner'
import { checkProfileSegmentShape, checkLineLoopSelfIntersection } from './profile-seg-schema'
import type { OpArgKeySpec, OpTaggedArgKeySpec } from './arg-key-spec'
import type { DimName, DimDecl, DimSpec, UnitName } from '../units'
import { SCRIPT_UNIT_NAMES, UNIT_DIM, UNIT_SCALE, SCRIPT_UNIT_TO_NAME, scriptUnitCtorOf, type ScriptUnitCtorDescriptor } from '../units'
import { PATTERN_MODE_KEYS, PATTERN_MODES, PATTERN_TAG_KEYS } from '../sketch/pattern-spec'
import {
  validateScriptUnitsObject,
  unitWrapConstant,
  describeDefaultUnits,
  type ScriptUnitDecls,
  type ScriptUnitDim,
} from './script-units'

// ── UiMetadata 类型（§4.1） ──

/** 参数表条目（参数面板：const X = <字面量> → 名字/值/是否计算表达式） */
export interface ParamEntry {
  name: string
  lineNo: number
  /** RHS 是纯字面量时为其值；表达式/引用（computed=true）时 value 缺省 */
  value?: unknown
  type: 'number' | 'vec3' | 'bool' | 'enum'
  /** RHS 是表达式/参数引用 → 面板只读 */
  computed: boolean
}

/**
 * 单个参数槽的源码来源信息（UI 通道新增，非 IR）。
 *
 * Timeline 参数表达式编辑：
 * 每个参数槽携带自己的源码区间，编辑 = 精确替换该区间（`editArgSource`），
 * 不重印整行。path 对宿主是不透明标识符——宿主只能从本记录读取后原样回传。
 */
export interface ArgSource {
  /** 所属语句 id（'s' + lineNo）；参数行的 rhs 槽同样使用 's' + lineNo */
  stmtId: StmtId
  /** 槽位路径（见 plans 文档 §4.2.1 的路径命名表；对宿主不透明） */
  path: string
  /** 该槽的源码原文（字面量 → `40`；表达式 → `w * 2`；引用 → `w`） */
  text: string
  /** 字符区间 [start, end)，相对 extractMetadata 的入参 code（含 codeOffset 归一化） */
  start: number
  end: number
  /** 依赖的参数名（命中 paramNames；表达式里的参数引用） */
  params: string[]
  /** 依赖的其它变量名（命中 declared，含 op 产出 / 派生常量） */
  refs: string[]
  /** 非平凡表达式（非字面量，负字面量视为字面量）→ UI 显示 fx 徽标 */
  isExpression: boolean
}

/** import 表条目（相对 specifier → moduleKey，裸 specifier → libLoader） */
export interface ImportEntry {
  lineNo: number
  specifier: string
  kind: 'named' | 'namespace' | 'default'
  bindings: string[]
  localName?: string
  packageName?: string
  moduleKey?: string
}

/** 函数表条目（本机函数） */
export interface FunctionEntry {
  name: string
  lineNo: number
  params: string[]
  /** 函数体原文区间（只读显示用；坐标相对原始 code 文本） */
  bodyRange: { start: number; end: number }
  /** 函数体原文（花括号内） */
  body: string
  bodyHash: string
}

/** 块结构条目（只读节点，R8；2026-12-11 收窄后仅 if/未知块） */
export interface BlockEntry {
  lineNo: number
  kind: 'condition' | 'other'
  astKind: string
  /** 块源码原文（含闭合括号的整段） */
  source: string
  range: { start: number; end: number }
}

/**
 * 脚本级保留/隐藏声明（独立语句 `a.keep()` / `a.keepHidden()` / `a.hide()`）。
 *
 * 两个正交位（2026-12-14 拆分，见 `docs/plans/2026-12-14-consume-rule-2d-hidden.md`）：
 * - `kept`：该变量**永不**被任何语句消费（与声明位置无关——写在消费语句之后同样
 *   生效）。只有 `keep` / `keepHidden` 置真。
 * - `hidden`：该变量不在默认画布/导出里出现。`hide()` 只动这一位，**不豁免消费**。
 *
 * 合并成一个消息是对的：用户说的是"这个对象怎么处理"，而不是"给引擎两个开关"
 * （"多个消息合并成一个"原则）。但我们不把两者**互推**：`hidden` 推不出 `kept`。
 *
 * 与库函数体的 `exec.keep` 是两条不同通道（后者按"当前执行语句"行号登记）。
 */
export interface KeepDeclaration {
  /** 被声明的变量名。 */
  target: string
  /** true = 豁免消费（`a.keep()` / `a.keepHidden()`）；`a.hide()` 为 false。 */
  kept: boolean
  /** true = 保留但隐藏（`a.keepHidden()` / `a.hide()`）。 */
  hidden: boolean
  /** 声明原语（诊断消息用）。 */
  verb: 'keep' | 'keepHidden' | 'hide'
  /** 声明所在源码行（诊断/高亮用；不参与判定）。 */
  line: number
}

/** setUnits 显式默认单位换算的源改写区间（相对 extractMetadata 入参 code；见 `lang/unit-wrap.ts`）。 */
export interface UnitWrapRange {
  start: number
  end: number
  /** 乘的脚本常量名；缺省 'RADIAN'。setUnits 默认单位换算用 'INCH'/'CM' 等。 */
  unit?: string
}

/** 元数据提取器输出：UI 通道的完整元数据面（§4.1）。 */
export interface UiMetadata {
  lines: StatementSummary[]
  params: ParamEntry[]
  imports: ImportEntry[]
  functions: FunctionEntry[]
  blocks: BlockEntry[]
  /** 脚本级 keep 声明（`a.keep()` / `a.keepHidden()`；与行号无关）。 */
  keep: KeepDeclaration[]
  meta?: ScriptMetaIR
  terminalShapes?: TerminalShape[]
  /**
   * 全语句参数槽的源码来源（按语句顺序；参数行的 RHS 槽 path 以 'rhs' 开头）。
   * 新增字段：P0-B（见 plans/2026-09-08-timeline-param-expression-editing.md）。
   */
  argSources: ArgSource[]
  /**
   * 本脚本内可被表达式引用的名字（词典序去重）：
   * paramNames ∪ declared ∪ nsBindings ∪ localFnParams ∪ 单位常量。
   * `validateExpression` / `editArgSource` 用它做 E_REFERENCE 判定。
   *
   * 注意：S4 免 import 安全全局（Math / JSON / Number / console / Infinity / …）**不**入此表——
   * 它们不属于脚本作用域，`collectExprIdentifiers` 已借 `isSafeGlobalIdent` 无条件放行；
   * 列进来反而会让宿主把它们当成脚本变量（联想/重命名都会误伤）。
   */
  names: string[]
  /** P6/D8+: dimension 校验警告（dimCheck='warn' 的 op；不阻断执行）。 */
  dimWarnings?: ParseError[]

  /** setUnits 默认单位换算的源码改写区间（`* INCH` / `* RADIAN` 等）。 */
  unitWraps?: UnitWrapRange[]
  /** 脚本 cad.setUnits 显式声明的默认单位（未调用时为空对象）。 */
  scriptUnits?: ScriptUnitDecls
}

// ── AST 辅助 ──

type ASTNode = any

const CONTROL_FLOW_TYPES = new Set([
  'IfStatement', 'ForStatement', 'ForInStatement', 'ForOfStatement',
  'WhileStatement', 'DoWhileStatement', 'SwitchStatement', 'TryStatement',
  'ThrowStatement', 'BreakStatement', 'ContinueStatement', 'LabeledStatement',
  'WithStatement', 'BlockStatement',
])

function lineOf(node: ASTNode): number {
  return node?.loc?.start?.line ?? 1
}

/**
 * 用户面行号：acorn 跑的是**封装后**的文本（扁平代码会被包进
 * `export default async (ns) => {`），所以 acorn 行号要扣掉封装头占的行数。
 * 量纲 pass 的两条判据（槽位级 / 算子级）都走这里，保证同一条错误在
 * check() 与 execute() 上报同一个行号、且与用户编辑器一致。
 */
function userLineOf(node: ASTNode, lineOffset = 0): number {
  return Math.max(1, lineOf(node) - lineOffset)
}

function derivePackageName(specifier: string): string {
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/')
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier
  }
  return specifier.split('/')[0]
}

// ── 提取器符号表 ──

/**
 * 提取器符号表：声明过的名字与绑定关系（参数、变量、命名空间、函数形参、keep 指令），
 * 供解析过程中判定标识符归属并做常量折叠。
 */
export interface SymbolTable {
  /** 参数名（const X = <literal>） */
  paramNames: Set<string>
  /** 参数名 → 字面量值（折叠依据） */
  paramValues: Map<string, unknown>
  /** 同文件局部 const 数组（元素可为已声明的 Shape 变量引用）→ 编译期展开依据 */
  constArrayValues: Map<string, unknown[]>
  /** 已声明变量名（参数 + op outputs + 函数名；含宽松透传名） */
  declared: Set<string>
  /** 命名空间绑定名 → packageName（import * as ns） */
  nsBindings: Map<string, string>
  /** 本机函数名 → 形参 */
  localFnParams: Map<string, string[]>
  /** 缺省命名空间绑定名（'cad'） */
  defaultNsName: string
  /** 脚本级 keep 声明（`a.keep()` / `a.keepHidden()`；与行号无关） */
  keep: KeepDeclaration[]
}

// ── 常量折叠（与现状 parser.tryFoldConstExpr 同构；仅字面量 + 参数） ──

type FoldResult =
| { ok: true; value: unknown; usedParam: boolean; usedUnit: boolean }
| { ok: false }

function numFold(v: number, usedParam = false, usedUnit = false): FoldResult {
return Number.isFinite(v) ? { ok: true, value: v, usedParam, usedUnit } : { ok: false }
}

/** Local const array spread is static only when every element is a declared reference or literal data (no runtime calls/expr). */
function isStaticConstArrayElement(v: unknown): boolean {
  if (v === null || typeof v !== 'object') return true
  const kind = (v as { kind?: unknown }).kind
  if (kind === 'var-ref' || kind === 'param-ref') return true
  // Only internal HostArg reference wrappers are non-static; plain data
  // objects with their own `kind` discriminator (profile segments!) are fine.
  if (kind === 'call-ref' || kind === 'expr-ref') return false
  if (Array.isArray(v)) return v.every(isStaticConstArrayElement)
  return Object.values(v as Record<string, unknown>).every(isStaticConstArrayElement)
}

function isStaticConstArray(v: readonly unknown[]): boolean {
  return v.every(isStaticConstArrayElement)
}

function looseEq(a: unknown, b: unknown): boolean {
  let x: unknown = a
  let y: unknown = b
  if (typeof x === 'boolean') x = x ? 1 : 0
  if (typeof y === 'boolean') y = y ? 1 : 0
  if (typeof x === 'number' && typeof y === 'string') return x === Number(y)
  if (typeof x === 'string' && typeof y === 'number') return Number(x) === y
  if (x === null || y === null) return x === null && y === null
  return x === y
}

/**
 * 引用解析失败时的错误分类（A3）：裸标识符既非参数也非已声明变量。
 *
 * - 若它是免 import 安全全局（`isSafeGlobalIdent`，即 `S4_SAFE_GLOBALS` 成员），给出独立错误码
 *   `E_GLOBAL_NOT_ADMITTED` 与诚实文案，指明「这是 faijs 的判定点缺陷，不是你的代码问题」，
 *   并指向统一入口（`S4_SAFE_GLOBALS` / 计划 A1）——错误信息不再把调用方引向「这语言没有 Math」
 *   的相反结论。
 * - 真未知标识符仍给 `E_REFERENCE`，语义不变。
 *
 * 各判定点（collectExprIdentifiers / parseValueExpr / shorthand / 位置实参）已优先放行安全全局；
 * 本函数是其兜底：若某个判定点漏放行，错误也必须是诚实的，而非误导性的「unknown identifier」。
 *
 * @param name 被拒绝的裸标识符名。
 * @param line 行号。
 * @param where 出错位置描述（拼进 E_REFERENCE 文案；安全全局分支忽略）。
 * @returns 永不返回（总是抛 ParseError）。
 */
export function throwReferenceError(name: string, line: number, where: string): never {
  if (isSafeGlobalIdent(name)) {
    throw new ParseError(
      `"${name}" 是免 import 安全全局（见统一入口 S4_SAFE_GLOBALS / 计划 A1），但本判定点未放行它——这是 faijs 判定点的缺陷，不是你的代码问题`,
      line,
      'E_GLOBAL_NOT_ADMITTED',
    )
  }
  throw new ParseError(`unknown identifier "${name}" ${where}`, line, 'E_REFERENCE')
}

function tryFoldConstExpr(node: ASTNode, symbols: SymbolTable): FoldResult {
  switch (node.type) {
    case 'Literal':
      return { ok: true, value: node.value, usedParam: false, usedUnit: false }

    case 'Identifier': {
      // P7/D10.4: unit constants (MM, INCH, DEGREE, …) are recognized as
      // foldable constants. Their values come from UNIT_SCALE (the single
      // source of truth). The `usedUnit` flag is set so that `parseValueExpr`
      // can mark the line as computed (host read-only downgrade), preventing
      // the folded base value (e.g. 254) from being written back to source.
      if (SCRIPT_UNIT_NAMES.has(node.name)) {
        const unitName = SCRIPT_UNIT_TO_NAME[node.name]
        if (unitName) {
          return { ok: true, value: UNIT_SCALE[unitName], usedParam: false, usedUnit: true }
        }
      }
      const localArray = symbols.constArrayValues.get(node.name)
      if (localArray !== undefined) {
        return { ok: true, value: localArray, usedParam: true, usedUnit: false }
      }
      if (!symbols.paramNames.has(node.name)) return { ok: false }
      const v = symbols.paramValues.get(node.name)
      return v === undefined ? { ok: false } : { ok: true, value: v, usedParam: true, usedUnit: false }
    }

    case 'UnaryExpression': {
      const operand = tryFoldConstExpr(node.argument, symbols)
      if (!operand.ok) return { ok: false }
      const v = operand.value
      switch (node.operator) {
        case '-': return typeof v === 'number' ? numFold(-v, operand.usedParam, operand.usedUnit) : { ok: false }
        case '+': return typeof v === 'number' ? numFold(+v, operand.usedParam, operand.usedUnit) : { ok: false }
        case '!': return { ok: true, value: !v, usedParam: operand.usedParam, usedUnit: operand.usedUnit }
        case '~': return typeof v === 'number' ? { ok: true, value: ~v, usedParam: operand.usedParam, usedUnit: operand.usedUnit } : { ok: false }
        case 'typeof': return { ok: true, value: typeof v, usedParam: operand.usedParam, usedUnit: operand.usedUnit }
        default: return { ok: false }
      }
    }

    case 'BinaryExpression': {
      const left = tryFoldConstExpr(node.left, symbols)
      if (!left.ok) return { ok: false }
      const right = tryFoldConstExpr(node.right, symbols)
      if (!right.ok) return { ok: false }
      const a = left.value
      const b = right.value
      const usedParam = left.usedParam || right.usedParam
      const usedUnit = left.usedUnit || right.usedUnit
      const numBin = (op: (x: number, y: number) => number): FoldResult =>
        typeof a === 'number' && typeof b === 'number' ? numFold(op(a, b), usedParam, usedUnit) : { ok: false }
      const cmpBin = (op: (x: number | string, y: number | string) => boolean): FoldResult => {
        if (typeof a === 'number' && typeof b === 'number') return { ok: true, value: op(a, b), usedParam, usedUnit }
        if (typeof a === 'string' && typeof b === 'string') return { ok: true, value: op(a, b), usedParam, usedUnit }
        return { ok: false }
      }
      switch (node.operator) {
        case '+': {
          if (typeof a === 'number' && typeof b === 'number') return numFold(a + b, usedParam, usedUnit)
          if (typeof a === 'string' || typeof b === 'string') return { ok: true, value: String(a) + String(b), usedParam, usedUnit }
          return { ok: false }
        }
        case '-': return numBin((x, y) => x - y)
        case '*': return numBin((x, y) => x * y)
        case '/': return numBin((x, y) => x / y)
        case '%': return numBin((x, y) => x % y)
        case '**': return numBin((x, y) => x ** y)
        case '<': return cmpBin((x, y) => x < y)
        case '<=': return cmpBin((x, y) => x <= y)
        case '>': return cmpBin((x, y) => x > y)
        case '>=': return cmpBin((x, y) => x >= y)
        case '==': return { ok: true, value: looseEq(a, b), usedParam, usedUnit }
        case '!=': return { ok: true, value: !looseEq(a, b), usedParam, usedUnit }
        case '===': return { ok: true, value: a === b, usedParam, usedUnit }
        case '!==': return { ok: true, value: a !== b, usedParam, usedUnit }
        default: return { ok: false }
      }
    }

    case 'LogicalExpression': {
      const left = tryFoldConstExpr(node.left, symbols)
      if (!left.ok) return { ok: false }
      const right = tryFoldConstExpr(node.right, symbols)
      if (!right.ok) return { ok: false }
      const a = left.value
      const usedParam = left.usedParam || right.usedParam
      const usedUnit = left.usedUnit || right.usedUnit
      switch (node.operator) {
        case '&&': return { ok: true, value: a ? right.value : left.value, usedParam, usedUnit }
        case '||': return { ok: true, value: a ? left.value : right.value, usedParam, usedUnit }
        case '??': return { ok: true, value: a === null ? right.value : left.value, usedParam, usedUnit }
        default: return { ok: false }
      }
    }

    case 'ArrayExpression': {
      const out: unknown[] = []
      let usedParam = false
      let usedUnit = false
      for (const el of (node.elements ?? []) as ASTNode[]) {
        if (!el) return { ok: false } // holes are not statically foldable
        if (el.type === 'SpreadElement') {
          const inner = tryFoldConstExpr(el.argument, symbols)
          if (!inner.ok || !Array.isArray(inner.value)) return { ok: false }
          out.push(...inner.value)
          usedParam = usedParam || inner.usedParam
          usedUnit = usedUnit || inner.usedUnit
          continue
        }
        const r = tryFoldConstExpr(el, symbols)
        if (!r.ok) return { ok: false }
        out.push(r.value)
        usedParam = usedParam || r.usedParam
        usedUnit = usedUnit || r.usedUnit
      }
      return { ok: true, value: out, usedParam, usedUnit }
    }

    case 'TemplateLiteral': {
      const parts: string[] = []
      const quasis = node.quasis as ASTNode[]
      const exprs = node.expressions as ASTNode[]
      let usedParam = false
      let usedUnit = false
      for (let i = 0; i < quasis.length; i++) {
        const cooked = quasis[i].value?.cooked
        parts.push(cooked ?? '')
        if (i < exprs.length) {
          const r = tryFoldConstExpr(exprs[i], symbols)
          if (!r.ok) return { ok: false }
          usedParam = usedParam || r.usedParam
          usedUnit = usedUnit || r.usedUnit
          parts.push(String(r.value))
        }
      }
      return { ok: true, value: parts.join(''), usedParam, usedUnit }
    }

    case 'ConditionalExpression': {
      const test = tryFoldConstExpr(node.test, symbols)
      if (!test.ok) return { ok: false }
      const chosen = tryFoldConstExpr(test.value ? node.consequent : node.alternate, symbols)
      if (!chosen.ok) return { ok: false }
      return { ok: true, value: chosen.value, usedParam: test.usedParam || chosen.usedParam, usedUnit: test.usedUnit || chosen.usedUnit }
    }

    default:
      return { ok: false }
  }
}

// ── Expr 白名单（与现状 parser.isExprWhitelist 同构） ──
//
// 本函数与 collectExprIdentifiers 是「唯一实现」——供外部单参直呼复用，不复制。

/** 白名单根全局名不得被箭头形参或顶层声明遮蔽——否则不再是那个确定性全局函数。 */
function isPureGlobalUnshadowed(name: string, bound: ReadonlySet<string>, symbols?: SymbolTable): boolean {
  if (bound.has(name)) return false
  if (symbols && (symbols.paramNames.has(name) || symbols.declared.has(name))) return false
  return true
}

/**
 * 否定式判据：子树内是否含「非白名单调用 / 被遮蔽的全局 callee / spread 实参 / optional 调用」。
 * 返回 true = 必须拒绝。结构层面的其它约束（禁 Await/New/Assignment/optional chain 等）
 * 由紧随其后的 isExprWhitelistInner(body, symbols) 负责，两者串联。
 */
function containsDisallowedCall(
  node: ASTNode,
  bound: ReadonlySet<string>,
  symbols?: SymbolTable,
): boolean {
  if (!node || typeof node !== 'object') return false
  if (node.type === 'CallExpression') {
    if (node.optional) return true
    const root = pureCallGlobalRoot(node.callee)
    if (root === null || !isPureGlobalUnshadowed(root, bound, symbols)) return true
    for (const a of node.arguments as ASTNode[]) {
      if (!a || a.type === 'SpreadElement' || containsDisallowedCall(a, bound, symbols)) return true
    }
    return false
  }
  if (node.type === 'ArrowFunctionExpression') {
    if (node.async || !node.body || node.body.type === 'BlockStatement') return true
    const innerBound = new Set(bound)
    for (const p of node.params as ASTNode[]) {
      if (isSimplePattern(p)) collectPatternBindings(p, innerBound)
    }
    return containsDisallowedCall(node.body, innerBound, symbols)
  }
  // 其余节点：通用 AST 子节点遍历（跳过非子树字段）
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'range' || key === 'start' || key === 'end' || key === 'parent') continue
    const v = (node as Record<string, unknown>)[key]
    if (Array.isArray(v)) {
      if (v.some((c) => c && typeof c === 'object' && containsDisallowedCall(c as ASTNode, bound, symbols))) return true
    } else if (v && typeof v === 'object') {
      if (containsDisallowedCall(v as ASTNode, bound, symbols)) return true
    }
  }
  return false
}

/** 纯数据箭头违约时的统一可自纠文案（保留 `pure data arrow` 子串兼容既有断言）。 */
const PURE_DATA_ARROW_HINT =
  'arrow in args must be a pure data arrow: expression or controlled block body, ' +
  'identifier or simple destructuring params only, only pure Math / angle-unit calls ' +
  '(DEGREE, RADIAN, toRadians, parseInt, etc.) allowed inside; ' +
  'no namespace, user-function or method calls (hoist the call to its own statement first)'

/** 受控块体内的表达式：结构白名单 + 无禁用调用（叠加堵住 f()/Math.random()/原生方法调用）。 */
function isControlledExpr(node: ASTNode, bound: ReadonlySet<string>, symbols?: SymbolTable): boolean {
  return isExprWhitelistInner(node, symbols) && !containsDisallowedCall(node, bound, symbols)
}

/** 受控块语句：仅 const/let 声明、return、纯表达式语句、if/else（禁 var 与一切循环/异常/赋值）。 */
function isControlledStmt(stmt: ASTNode, bound: ReadonlySet<string>, symbols?: SymbolTable): boolean {
  switch (stmt?.type) {
    case 'VariableDeclaration':
      return (stmt.kind === 'const' || stmt.kind === 'let') &&
        (stmt.declarations ?? []).every(
          (d: ASTNode) =>
            d?.id?.type === 'Identifier' &&
            d.init != null &&
            isControlledExpr(d.init, bound, symbols),
        )
    case 'ReturnStatement':
      return stmt.argument == null || isControlledExpr(stmt.argument, bound, symbols)
    case 'ExpressionStatement':
      return isControlledExpr(stmt.expression, bound, symbols)
    case 'IfStatement':
      return isControlledExpr(stmt.test, bound, symbols) &&
        isControlledBlock(stmt.consequent, bound, symbols) &&
        (stmt.alternate == null ||
          isControlledBlock(stmt.alternate, bound, symbols) ||
          (stmt.alternate.type === 'IfStatement' && isControlledStmt(stmt.alternate, bound, symbols)))
    default:
      return false
  }
}

/** 受控块体：顺序维护块内声明名到 bound，保证后续语句可引用先声明的 const/let。 */
function isControlledBlock(node: ASTNode, bound: ReadonlySet<string>, symbols?: SymbolTable): boolean {
  if (node?.type !== 'BlockStatement') return false
  const innerBound = new Set(bound)
  for (const stmt of node.body ?? []) {
    if (!isControlledStmt(stmt, innerBound, symbols)) return false
    if (stmt.type === 'VariableDeclaration') {
      for (const d of stmt.declarations ?? []) innerBound.add(String(d.id.name))
    }
  }
  return true
}

/** AST 子树里是否出现任意箭头函数（用于外层调用失败时给出可自纠的箭头文案）。 */
function containsArrowFunction(node: ASTNode): boolean {
  if (!node || typeof node !== 'object') return false
  if (node.type === 'ArrowFunctionExpression') return true
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'range' || key === 'start' || key === 'end' || key === 'parent') continue
    const v = (node as Record<string, unknown>)[key]
    if (Array.isArray(v)) {
      if (v.some((c) => c && typeof c === 'object' && containsArrowFunction(c as ASTNode))) return true
    } else if (v && typeof v === 'object') {
      if (containsArrowFunction(v as ASTNode)) return true
    }
  }
  return false
}

/**
 * <Ns>.fn(...) 等「白名单表达式」结构判定（无可选链、无 spread、成员非计算）。
 * 公开签名保持单参；symbols 缺省时只校验「形参遮蔽」，执行/check 咽喉点走
 * isExprWhitelistInner(node, ctx.symbols) 以获得顶层声明遮蔽判据。
 * @param node 待判定的表达式 AST 节点；nil 或非法输入按非白名单处理。
 * @returns 节点自身及其全部子表达式均在白名单结构内 → true，否则 false。
 */
export function isExprWhitelist(node: ASTNode): boolean {
  return isExprWhitelistInner(node, undefined)
}

/** 内部白名单实现：symbols 透传顶层符号表以判定安全全局遮蔽。 */
function isExprWhitelistInner(node: ASTNode, symbols?: SymbolTable): boolean {
  if (!node || typeof node !== 'object') return false
  switch (node.type) {
    case 'Literal':
    case 'Identifier':
      return true
    case 'UnaryExpression':
      return isExprWhitelistInner(node.argument, symbols)
    case 'BinaryExpression':
    case 'LogicalExpression':
      return isExprWhitelistInner(node.left, symbols) && isExprWhitelistInner(node.right, symbols)
    case 'ConditionalExpression':
      return isExprWhitelistInner(node.test, symbols) &&
        isExprWhitelistInner(node.consequent, symbols) &&
        isExprWhitelistInner(node.alternate, symbols)
    case 'ArrayExpression':
      return node.elements.every((el: ASTNode) => el !== null && el !== undefined && isExprWhitelistInner(el, symbols))
    case 'ObjectExpression':
      // 对象字面量作**嵌套**表达式（箭头体 `p => ({ x: p.x })`、数组元素、条件分支）。
      // 顶层对象实参不走这里（`parseValueExpr` 的 ObjectExpression 分支先接住，走
      // parseObjectValue 的参数槽记账），所以放开这里不会改变顶层对象实参的语义。
      return (node.properties as ASTNode[]).every(
        (p) =>
          p?.type === 'Property' &&
          !p.computed &&
          (p.key?.type === 'Identifier' || p.key?.type === 'Literal') &&
          isExprWhitelistInner(p.value, symbols),
      )
    case 'MemberExpression':
      if (node.optional) return false
      if (!isExprWhitelistInner(node.object, symbols)) return false
      return node.computed ? isExprWhitelistInner(node.property, symbols) : true
    case 'CallExpression': {
      if (node.optional) return false
      if (!isExprWhitelistInner(node.callee, symbols)) return false
      return (node.arguments as ASTNode[]).every((a) => a.type !== 'SpreadElement' && isExprWhitelistInner(a, symbols))
    }
    case 'ArrowFunctionExpression': {
      // 箭头作值：表达式体、!async、简单形参、体内仅有白名单同步纯调用。
      // vm 后端把 `<ns>.<fn>(` 发射成 `await __ns…`，箭头不是 async，故体内绝不能
      // 出现命名空间/用户函数/原生方法调用；真要调函数就提成单独语句。
      const body = node.body
      if (node.async) return false
      if (!body) return false
      const params = node.params as ASTNode[]
      if (!params.every(isSimplePattern)) return false
      const paramBound = new Set<string>()
      for (const p of params) collectPatternBindings(p, paramBound)
      if (body.type === 'BlockStatement') return isControlledBlock(body, paramBound, symbols)
      if (containsDisallowedCall(body, paramBound, symbols)) return false
      return isExprWhitelistInner(body, symbols)
    }
    default:
      return false
  }
}

/**
 * 递归收集表达式引用：参数 → params；已声明变量 → refs；
 * 免 import 安全全局/单位常量 → 只放行、不记入（见下方分支注释）；未知 → E_REFERENCE。
 *
 * opts（可选扩展；缺省时行为与历史完全一致）：
 * - `lenient: true`：未知标识符不抛错（静默跳过）——ArgSource 记录路径用，
 *   保证提取本身绝不抛新错；
 * - `defaultNs`：把默认命名空间（'cad'）视同 nsBindings 成员——`cad.faceNormal(p)`
 *   作为参数槽整条记录时，不会把 'cad' 当作未知标识符。
 *
 * 本函数与 isExprWhitelist 是「唯一实现」——供外部单参直呼复用，不复制。
 *
 * @param node 表达式的 AST 根节点；nil 或非对象直接返回。
 * @param symbols 提取器符号表（判定 Identifier 是参数/已声明/未知）。
 * @param line 当前语句行号（未知标识符报错时的行号）。
 * @param params 收集命中参数名的输出集合。
 * @param refs 收集命中已声明变量的输出集合。
 * @param opts 可选扩展；`lenient` 静默跳过未知标识符，`defaultNs` 把默认命名空间视同绑定成员。
 */
export function collectExprIdentifiers(
  node: ASTNode,
  symbols: SymbolTable,
  line: number,
  params: Set<string>,
  refs: Set<string>,
  opts?: { lenient?: boolean; defaultNs?: string; bound?: ReadonlySet<string> },
): void {
  if (!node || typeof node !== 'object') return
  switch (node.type) {
    case 'Identifier': {
      const name = node.name
      if (opts?.bound?.has(name)) {
        // 箭头参数：作用域内绑定，既不是脚本参数也不是外部引用（记入会产生幻影依赖）
        return
      }
      if (symbols.paramNames.has(name)) {
        params.add(name)
      } else if (symbols.declared.has(name)) {
        refs.add(name)
      } else if (SCRIPT_UNIT_NAMES.has(name)) {
        // P6/D7: unit constants (MM, INCH, DEGREE, …) are global read-only constants.
        // Treat as a known reference — do not throw E_REFERENCE.
        refs.add(name)
      } else if (isSafeGlobalIdent(name)) {
        // 2026-10-06 修复：先前的白名单只内联了单位常量，漏掉 S4_SAFE_GLOBALS 的其余
        // 免 import 安全全局（Math / JSON / Number / console / Infinity / undefined / …），
        // 导致 `cad.box(Math.max(x, 20), 1, 1)` 在提取阶段就抛 E_REFERENCE —— 与 S4 门禁
        // 「Math 合法」直接矛盾，整个脚本连执行都进不去。
        // 这里只判定「合法」，**不**记入 params/refs：它们是 JS 全局，不是脚本作用域变量，
        // 记入会让宿主依赖分析（summary.refs / ArgSource.refs）产生幻影依赖。
      } else if (opts?.lenient === true) {
        // lenient：未知标识符跳过（ArgSource 记录路径，保证提取不抛新错）
      } else {
        throw throwReferenceError(name, line, 'in expression')
      }
      return
    }
    case 'UnaryExpression':
      collectExprIdentifiers(node.argument, symbols, line, params, refs, opts)
      return
    case 'BinaryExpression':
    case 'LogicalExpression':
      collectExprIdentifiers(node.left, symbols, line, params, refs, opts)
      collectExprIdentifiers(node.right, symbols, line, params, refs, opts)
      return
    case 'ConditionalExpression':
      collectExprIdentifiers(node.test, symbols, line, params, refs, opts)
      collectExprIdentifiers(node.consequent, symbols, line, params, refs, opts)
      collectExprIdentifiers(node.alternate, symbols, line, params, refs, opts)
      return
    case 'ArrayExpression':
      for (const el of node.elements) collectExprIdentifiers(el, symbols, line, params, refs, opts)
      return
    case 'ObjectExpression':
      for (const prop of node.properties) {
        if (prop?.type !== 'Property') continue
        collectExprIdentifiers(prop.value, symbols, line, params, refs, opts)
      }
      return
    case 'TemplateLiteral':
      for (const expr of node.expressions) collectExprIdentifiers(expr, symbols, line, params, refs, opts)
      return
    case 'MemberExpression': {
      // 命名空间绑定（import * as cfg / 模块命名空间）的成员 cfg.OutX：对象名是外部
      // 命名空间，不收集为变量引用（§4.1 HostArg 引用形态；求值在内部 ctx.cfg 侧）。
      // opts.defaultNs（缺省命名空间 'cad'）同样跳过——cad.faceNormal(p) 整条作为
      // 参数槽记录时不会把 'cad' 当未知标识符。
      const obj = node.object
      if (obj?.type === 'Identifier' && (symbols.nsBindings.has(obj.name) || obj.name === opts?.defaultNs)) {
        if (node.computed) collectExprIdentifiers(node.property, symbols, line, params, refs, opts)
        return
      }
      collectExprIdentifiers(node.object, symbols, line, params, refs, opts)
      if (node.computed) collectExprIdentifiers(node.property, symbols, line, params, refs, opts)
      return
    }
    case 'CallExpression':
      collectExprIdentifiers(node.callee, symbols, line, params, refs, opts)
      for (const a of node.arguments as ASTNode[]) {
        collectExprIdentifiers(a.type === 'SpreadElement' ? a.argument : a, symbols, line, params, refs, opts)
      }
      return
    case 'ArrowFunctionExpression': {
      // 箭头参数进 bound：体内同名标识符不再被当成外部引用（`p => p.x` 的 p 是形参）。
      const bound = new Set(opts?.bound ?? [])
      for (const p of node.params as ASTNode[]) {
        if (isSimplePattern(p)) collectPatternBindings(p, bound)
      }
      if (node.body) {
        collectExprIdentifiers(node.body, symbols, line, params, refs, { ...opts, bound })
      }
      return
    }
    case 'BlockStatement': {
      // 块级词法作用域：拷贝当前 bound，const/let 声明名在声明之后才进入后续语句的 bound。
      const bound = new Set(opts?.bound ?? [])
      const innerOpts = { ...opts, bound }
      for (const stmt of node.body ?? []) {
        collectExprIdentifiers(stmt, symbols, line, params, refs, innerOpts)
        if (stmt?.type === 'VariableDeclaration') {
          for (const d of stmt.declarations ?? []) {
            if (d?.id?.type === 'Identifier') bound.add(String(d.id.name))
          }
        }
      }
      return
    }
    case 'VariableDeclaration':
      for (const d of node.declarations ?? []) {
        if (d?.init) collectExprIdentifiers(d.init, symbols, line, params, refs, opts)
      }
      return
    case 'IfStatement':
      collectExprIdentifiers(node.test, symbols, line, params, refs, opts)
      collectExprIdentifiers(node.consequent, symbols, line, params, refs, opts)
      if (node.alternate) collectExprIdentifiers(node.alternate, symbols, line, params, refs, opts)
      return
    case 'ReturnStatement':
      if (node.argument) collectExprIdentifiers(node.argument, symbols, line, params, refs, opts)
      return
    case 'ExpressionStatement':
      collectExprIdentifiers(node.expression, symbols, line, params, refs, opts)
      return
    default:
      return
  }
}

// ── 值解析 → HostArg（与现状 parseValueExpr/parsePositionalArgs 语义同构） ──

interface ValueParseCtx {
  symbols: SymbolTable
  /** 宽松模式（append 单行提取/引用前段变量）：未知标识符透传为外部名 */
  looseVars: boolean
  /** 宽松本机调用（codeToArgs）：裸 callee 不在函数集也放行 */
  looseLocalCalls: boolean
  sourceText: string
  /** 折叠/computed 累积标记：本语句是否引用了参数表达式/spread（hasComputedArgs） */
  computed: { value: boolean }
  /** P0-B：当前语句 id（'s' + 归一化行号；argSources 记录的 stmtId） */
  stmtId: StmtId
  /** P0-B：parseCode 的 codeOffset（ArgSource.start/end 归一化到原 code 坐标） */
  codeOffset: number
  /** P0-B：参数槽源码记录累积（语句顺序追加） */
  argSources: ArgSource[]
  /** P6/D8: callee → 量纲声明（dimension pass 用） */
  opDims?: OpDimMap
  /** P6/D8: dimension 校验错误累积 */
  dimErrors: ParseError[]
  /** P6/D8+: dimension 校验警告累积（dimCheck='warn' 的 op） */
  dimWarnings: ParseError[]
  /** 弧度实参改写区间累积（角度槽里含 `Math.PI` 的实参 → 运行时包 `* RADIAN`） */
  /** setUnits 默认单位换算改写区间（裸数字按非基本默认单位读 → 运行时包 `* INCH` 等） */
  unitWraps: UnitWrapRange[]
  /** 脚本级默认单位声明（cad.setUnits）；未声明的维度参与一次性裸数字警告 */
  scriptUnits: ScriptUnitDecls
  /** 未显式声明默认单位的裸数字出现点（汇总成一次 E_DIM_BARE_NUMBER 警告） */
  bareNumberSites: Array<{ line: number; dim: DimName; src: string; kind?: 'slot' | 'operator'; unit?: string }>
  /** 扁平代码封装头占用行数（容器代码为 0）。报错行号必须扣掉它，见 userLineOf */
  lineOffset?: number
  /**
   * 变量量纲环境（阶段 2）：变量名 → **可判定**的量纲。
   *
   * 按声明顺序在主循环里填充（与脚本执行顺序一致），只记确定性结论 —— `null`（R5
   * 不可知，如 op 输出的返回值、函数形参）**不写**，因为"不可知"和"无量纲"是两回事，
   * 写进去会让后续引用被误判成 bare。
   */
  dimEnv: DimEnv
}

/** 变量名 → 可判定的量纲（`DimName` 或 `'bare'`）。跨语句共享。 */
type DimEnv = Map<string, DimName | 'bare'>

/** 是否非平凡表达式：非 Literal（负字面量视为字面量）→ UI 显示 fx 徽标 */
function isExpressionNode(node: ASTNode): boolean {
  if (!node || node.type === 'Literal') return false
  if (node.type === 'UnaryExpression' && node.operator === '-' && node.argument?.type === 'Literal') return false
  return true
}

// ── P6/D8: 静态量纲校验（dimension pass） ──

/**
 * P6/D8 R4: Determine the dimension of an AST expression node.
 *
 * Returns the DimName if the expression can be statically determined to carry
 * a dimension, `'bare'` for a bare number literal, or `null` if it cannot be
 * determined (R5: pass through).
 *
 * `env` is the declared-variable dimension environment (阶段 2): an `Identifier`
 * that is not a unit constant resolves through it, so `const a = 10 * MM`
 * followed by `angle: a` is judged instead of waved through. Omitting `env`
 * keeps the pre-阶段 2 behaviour (every variable → `null`).
 */
function inferDim(node: ASTNode, env?: DimEnv): DimName | 'bare' | null {
  if (!node) return null

  switch (node.type) {
    case 'Literal':
      if (typeof node.value === 'number') return 'bare'
      return null

    case 'UnaryExpression':
      if (node.operator === '-' || node.operator === '+' || node.operator === '~') {
        return inferDim(node.argument, env)
      }
      return null

    case 'Identifier': {
      // Unit constant? → its dimension
      if (SCRIPT_UNIT_NAMES.has(node.name)) {
        const unitName = SCRIPT_UNIT_TO_NAME[node.name]
        return unitName ? (UNIT_DIM[unitName] ?? null) : null
      }
      // 阶段 2：经变量中转的量纲。环境按声明顺序填充，所以这里读到的是「此前已
      // 声明且可判定」的量纲；读不到 ⇒ 不可知（R5 放行），不是无量纲。
      const fromEnv = env?.get(node.name)
      if (fromEnv) return fromEnv
      // Declared variable or parameter → cannot determine (R5: pass through)
      return null
    }

    case 'BinaryExpression': {
      const left = inferDim(node.left, env)
      const right = inferDim(node.right, env)

      switch (node.operator) {
        // 比较运算的结果是布尔值，量纲上恒为无量纲（方案 R6：设计文档 R3 一直把它
        // 和 `+`/`-` 并列，实现却落 default → null，结果被当成"不可知"）。
        // 只补返回值，**不**顺带校验两侧一致性：`10 * MM < 20` 里那个 20 按 mm 读，
        // 是合法比较；两侧量纲冲突属另一条规则，本阶段不动。
        case '==':
        case '===':
        case '!=':
        case '!==':
        case '<':
        case '<=':
        case '>':
        case '>=':
          return 'bare'

        case '*': {
          // number * unitConst → unit's dim; unitConst * number → same
          if (left === 'bare' && right && right !== 'bare') return right
          if (right === 'bare' && left && left !== 'bare') return left
          // both bare → bare (dimensionless multiply)
          if (left === 'bare' && right === 'bare') return 'bare'
          // both have dims → compound (length * length → area); pass through
          return null
        }
        case '/': {
          // same dim / same dim → dimensionless (bare)
          if (left && right && left === right && left !== 'bare') return 'bare'
          // dim / bare → dim
          if (left && left !== 'bare' && right === 'bare') return left
          // bare / dim → 1/dim (not a simple dim); pass through
          if (left === 'bare' && right && right !== 'bare') return null
          if (left === 'bare' && right === 'bare') return 'bare'
          return null
        }
        case '+':
        case '-': {
          // Both sides must have the same dimension (R3)
          if (left === right) return left
          // R3: if both sides are determinable but differ → mismatch.
          // But inferDim can't report errors — it returns the dim or null.
          // We return a special sentinel 'mismatch' to signal checkDim.
          if (left && right && left !== 'bare' && right !== 'bare' && left !== right) {
            return 'mismatch' as unknown as DimName
          }
          // If one is bare and the other has a dim → the result has that dim
          if (left === 'bare' && right && right !== 'bare') return right
          if (right === 'bare' && left && left !== 'bare') return left
          // If either is null (unknown), pass through (R5)
          return null
        }
        default:
          return null
      }
    }

    case 'CallExpression': {
      // 2026-12-30: 脚本单位构造器（长度 MM(x)/INCH(x)/…，角度 DEGREE(x)/RADIAN(x)）
      // 统一返回其量纲；其余角度相关调用保持原有规则。
      const unitCtor = unitCtorOf(node)
      if (unitCtor) return unitCtor.desc.dim
      const fn = angleConversionOf(node)
      if (fn === 'toRadians') return 'angle'
      if (fn === 'toDegrees') return DEGREE_VALUE as unknown as DimName
      if (mathRadianFnOf(node) !== null) return 'angle'
      return inferMathCallDim(node, env)
    }

    case 'MemberExpression': {
      // `Math.PI` / `Math.E` / ... are plain dimensionless constants.
      if (!node.computed && node.object?.type === 'Identifier' && node.object.name === 'Math'
        && node.property?.type === 'Identifier' && MATH_BARE_CONSTANTS.has(node.property.name)) {
        return 'bare'
      }
      return null
    }

    case 'ParenthesizedExpression':
      return inferDim(node.expression, env)

    case 'ArrayExpression':
      // vec3 — check first element for dimensionality
      if (node.elements && node.elements.length > 0 && node.elements[0]) {
        return inferDim(node.elements[0], env)
      }
      return null

    default:
      return null
  }
}

/**
 * P6/D8: Check if an argument expression has the required dimension.
 *
 * - 0 例外（2026-10-25 拍板：所有度量里的 0 都放行）→ 折叠后是数值 0 ⇒ 任何槽位放行
 * - R2（2026-12-18 默认弧度版）: 任何量纲槽位上的裸数字 → **警告**（解析进
 *   `dimWarnings`，不阻断执行）。按槽位基本单位读：length=mm / angle=radian /
 *   mass=g / time=s / temperature=K
 * - R2b（2026-12-18）: 角度槽基准已是弧度，不做任何数值启发式猜测；
 *   `DEGREE(x)`、`RADIAN(x)`、`toRadians(x)`、`Math.atan2(...)`
 *   直接是合法角度表达式；`toDegrees(x)` 产物是度，入角度槽报 E_DIM_MISMATCH
 * - R3: mismatched dimensions → E_DIM_MISMATCH
 * - R5: cannot determine → pass (no error)
 *
 * Appends warnings to ctx.dimWarnings / errors to ctx.dimErrors (does not throw — extraction
 * continues).
 */
/** 量纲 → 脚本面基本单位名（裸数字提示文案用）。 */
const BASE_UNIT_OF_DIM: Partial<Record<string, string>> = {
  length: 'mm',
  angle: 'radian',
  mass: 'g',
  time: 's',
  temperature: 'K',
}

/** 节点在**原 code** 坐标中的源码片段（acorn 的 start/end 含封装头偏移）。 */
function sliceSource(node: ASTNode, ctx: ValueParseCtx): string {
  return ctx.sourceText.slice(node.start, node.end)
}

/**
 * 脚本单位构造器识别（长度 MM(x)/INCH(x)/… + 角度 DEGREE(x)/RADIAN(x)）。
 * 描述表单一事实源在 `units.ts#SCRIPT_UNIT_CTORS`。
 */
function unitCtorOf(node: ASTNode): { name: string; desc: ScriptUnitCtorDescriptor } | null {
  if (!node || node.type !== 'CallExpression') return null
  const callee = node.callee
  if (!callee || callee.type !== 'Identifier') return null
  const desc = scriptUnitCtorOf(callee.name)
  return desc ? { name: callee.name, desc } : null
}


/**
 * `toDegrees(...)` 返回值的内部哨兵（2026-12-18）。
 *
 * 角度槽基准是弧度；`toDegrees(x)` 的产物是**度**，放行会被当弧度读（差 57.3 倍）。
 * 只作 `inferDim` → `checkDim` 的内部标记：不写进 `dimEnv`，也不参与算子规则
 * （{@link concreteDim} 把它当"不是量纲"）。
 */
const DEGREE_VALUE = 'degree-value'

/** 显式角度换算函数名（脚本面全局，见 `units.ts#SCRIPT_ANGLE_CONVERSIONS`）。 */
const ANGLE_CONVERSION_FNS: ReadonlySet<string> = new Set(['toDegrees', 'toRadians'])

/** 节点是否是一次显式换算调用；是则返回函数名，否则 `null`。 */
function angleConversionOf(node: ASTNode): string | null {
  if (!node || node.type !== 'CallExpression') return null
  const callee = node.callee
  if (!callee || callee.type !== 'Identifier') return null
  return ANGLE_CONVERSION_FNS.has(callee.name) ? callee.name : null
}

/** JS 原生返回弧度的 Math 函数名（`Math.atan2` 等）；非此类调用返回 `null`。 */
const MATH_RADIAN_FNS: ReadonlySet<string> = new Set(['atan2', 'atan', 'asin', 'acos'])

/** 节点是否是一次 `Math.atan2` / `atan` / `asin` / `acos` 调用；是则返回函数名，否则 `null`。 */
function mathRadianFnOf(node: ASTNode): string | null {
  if (!node || node.type !== 'CallExpression') return null
  const callee = node.callee
  if (!callee || callee.type !== 'MemberExpression' || callee.computed) return null
  if (callee.object?.type !== 'Identifier' || callee.object.name !== 'Math') return null
  const prop = callee.property
  if (!prop || prop.type !== 'Identifier') return null
  return MATH_RADIAN_FNS.has(prop.name) ? prop.name : null
}


/** Dimensionless `Math.*` constants (MemberExpression `Math.PI` etc.). */
const MATH_BARE_CONSTANTS: ReadonlySet<string> = new Set([
  'PI', 'E', 'SQRT2', 'SQRT1_2', 'LN2', 'LN10', 'LOG2E', 'LOG10E',
])

/** Pure-number `Math.*` calls: dimensionless args → dimensionless result. */
const MATH_PURE_FNS: ReadonlySet<string> = new Set([
  'exp', 'log', 'log10', 'log2', 'cbrt', 'sign',
])

/** `Math.*` calls that keep a single concrete dimension through unchanged. */
const MATH_DIM_PRESERVING_FNS: ReadonlySet<string> = new Set([
  'abs', 'floor', 'ceil', 'round', 'trunc',
])

/** `Math.*` calls whose result keeps the dimension when all args agree (or are bare). */
const MATH_DIM_AGREE_FNS: ReadonlySet<string> = new Set(['min', 'max'])

/**
 * Return the `Math.<fn>` call name when node is a non-computed Math member call,
 * otherwise null.
 */
function mathCallName(node: ASTNode): string | null {
  if (!node || node.type !== 'CallExpression') return null
  const callee = node.callee
  if (!callee || callee.type !== 'MemberExpression' || callee.computed) return null
  if (callee.object?.type !== 'Identifier' || callee.object.name !== 'Math') return null
  const prop = callee.property
  if (!prop || prop.type !== 'Identifier') return null
  return prop.name
}

/**
 * Dimension rule for `Math.*` calls beyond the radian-returning group:
 * - `sin/cos/tan`: argument angle or dimensionless (bare/null) → `'bare'`
 * - `sqrt`, `exp/log/log10/log2/cbrt/sign`: argument bare/null → `'bare'`; dimensioned → null
 * - `abs/floor/ceil/round/trunc`: keep the argument's concrete dimension, bare/null → `'bare'`
 * - `min/max`: keep the common concrete dimension; all bare/null → `'bare'`
 * - anything else → null (R5 pass-through)
 */
function inferMathCallDim(node: ASTNode, env?: DimEnv): DimName | 'bare' | null {
  const fn = mathCallName(node)
  if (fn === null) return null
  const args: ASTNode[] = node.arguments ?? []
  if (fn === 'sin' || fn === 'cos' || fn === 'tan') {
    if (args.length === 0) return 'bare'
    const d = inferDim(args[0], env)
    return d === 'angle' || d === 'bare' || d === null ? 'bare' : null
  }
  if (fn === 'sqrt' || MATH_PURE_FNS.has(fn)) {
    if (args.length === 0) return 'bare'
    const d = inferDim(args[0], env)
    return d === null || d === 'bare' ? 'bare' : null
  }
  if (MATH_DIM_PRESERVING_FNS.has(fn)) {
    if (args.length === 0) return null
    const d = inferDim(args[0], env)
    if (d === null || d === 'bare') return 'bare'
    return concreteDim(d)
  }
  if (MATH_DIM_AGREE_FNS.has(fn)) {
    if (args.length === 0) return null
    let concrete: DimName | null = null
    for (const a of args) {
      const d = inferDim(a, env)
      if (d === null || d === 'bare') continue
      const c = concreteDim(d)
      if (!c) return null
      if (concrete && concrete !== c) return null
      concrete = c
    }
    return concrete ?? 'bare'
  }
  return null
}

/**
 * Record a source rewrite range that multiplies node by the script's declared
 * default unit constant (`* INCH`, `* DEGREE`, ...). No-op for base units whose
 * wrap constant is null.
 */
function pushUnitWrap(node: ASTNode, scriptDimUnit: UnitName, ctx: ValueParseCtx): void {
  const unitConst = unitWrapConstant(scriptDimUnit)
  if (unitConst === null) return
  ctx.unitWraps.push({
    start: node.start - ctx.codeOffset,
    end: node.end - ctx.codeOffset,
    unit: unitConst,
  })
}

/** True when an expression mentions `Math.PI` (an explicit radian-valued angle). */
function containsMathPi(node: ASTNode | null | undefined): boolean {
  if (!node || typeof node !== 'object') return false
  if (node.type === 'MemberExpression' && !node.computed
    && node.object?.type === 'Identifier' && node.object.name === 'Math'
    && node.property?.type === 'Identifier' && node.property.name === 'PI') {
    return true
  }
  if (Array.isArray(node)) return node.some((n) => containsMathPi(n as ASTNode))
  for (const key of Object.keys(node)) {
    if (key === 'start' || key === 'end' || key === 'loc' || key === 'parent') continue
    const v = Reflect.get(node, key) as unknown
    if (Array.isArray(v)) {
      if (v.some((item) => item && typeof item === 'object' && containsMathPi(item as ASTNode))) return true
    } else if (v && typeof v === 'object') {
      if (containsMathPi(v as ASTNode)) return true
    }
  }
  return false
}

function checkDim(node: ASTNode, expectedDim: DimName, ctx: ValueParseCtx): void {
  // 0 例外：折叠后是 0 的值在任何量纲槽位都放行。0 在度/弧度、各长度单位下同一个数，
  // 不存在二义性；而 `angles: [tilt, 0, 0]` 这类最常见的单轴旋转要求写成 `0 * DEGREE`
  // 只是噪音。
  // 必须按"折叠后是 0"判、不能只认 `Literal(0)`：`inferDim(ArrayExpression)` 只看首元素，
  // 于是 `angles: [0, 0, 0]` 的数组节点是 ArrayExpression（不是字面量）、
  // `angles: [-tilt, 0, 0]` 的数组层直接是 null —— 只认字面量会给这两种常见形态误报。
  if (foldsToZero(node, ctx.symbols)) return

  // 数组：**逐元素**判，不用 `inferDim` 的"只看首元素"。
  // 只看首元素会给出两个都错的结论：
  //   `angles: [0, 0, 45 * DEGREE]` → 首元素 0 判 bare → 误报（语义上完全合规）
  //   `angles: [45, 0, 0]` → 报错文案引用整个数组，定位不到真正出问题的那个元素
  // 逐元素后每条元素各自走 0 例外与自己的判据，报错文案也就指向真正违反的那个值。
  // **必须在弧度判据之前**：数组整体含 `Math.PI` 也满足弧度特征，先判数组会把整只
  // 数组包成 `([...]) * RADIAN`（NaN），逐元素才能只包真正那个元素。
  if (node.type === 'ArrayExpression' && (node.elements?.length ?? 0) > 0) {
    for (const el of node.elements as ASTNode[]) {
      if (el) checkDim(el, expectedDim, ctx)
    }
    return
  }

  // P1-5：脚本显式声明了该维度默认单位时，裸数字按声明单位读（非基准单位包 `* UNIT_CONST`）。
  const scriptDimUnit = (expectedDim === 'length' || expectedDim === 'angle')
    ? ctx.scriptUnits[expectedDim as ScriptUnitDim]
    : undefined

  const actualDim = inferDim(node, ctx.dimEnv)

  // R5: cannot determine → pass through. When the script declared a default unit
  // for this dimension via `cad.setUnits`, an expression of unknown dimension
  // (function parameter, helper call, Math.min(...), ternary, ...) is read in that
  // declared unit, exactly like a bare literal: wrap it with `* UNIT_CONST`.
  if (actualDim === null) {
    if (scriptDimUnit !== undefined) pushUnitWrap(node, scriptDimUnit, ctx)
    return
  }

  // R3: mismatched dimensions within the expression (e.g. mm + degree)
  if (actualDim === 'mismatch' as unknown as string) {
    const fullExpr = sliceSource(node, ctx)
    const conflict = findDimConflict(node, ctx.dimEnv, ctx.sourceText)
    if (conflict) {
      const message =
        `dimension mismatch in "${fullExpr}": left of "${conflict.operator}" is ${conflict.leftDim} ` +
        `("${conflict.leftExpr}"), right is ${conflict.rightDim} ("${conflict.rightExpr}"); ` +
        `both sides must have the same dimension`
      ctx.dimErrors.push(new ParseError(
        message,
        userLineOf(node, ctx.lineOffset),
        'E_DIM_MISMATCH',
        undefined,
        undefined,
        { conflict },
      ))
    } else {
      ctx.dimErrors.push(new ParseError(
        `dimension mismatch in expression: "${fullExpr}"`,
        userLineOf(node, ctx.lineOffset),
        'E_DIM_MISMATCH',
      ))
    }
    return
  }

  // `toDegrees(...)`：产物是**度数值**，而角度槽基准是弧度。
  // 直接拒绝，提示回到原始弧度值或显式用 `DEGREE(...)`。
  if ((actualDim as string) === DEGREE_VALUE) {
    const src = sliceSource(node, ctx)
    const message = expectedDim === 'angle'
      ? `${src} is a DEGREE number, but angle slots take RADIANS: ` +
        `use the original radian value directly (drop \`toDegrees(...)\`), ` +
        `or pass \`DEGREE(${src})\` if you really mean that many degrees`
      : `${src} is a DEGREE number and cannot fill a ${expectedDim} slot`
    ctx.dimErrors.push(new ParseError(message, userLineOf(node, ctx.lineOffset), 'E_DIM_MISMATCH'))
    return
  }

  // R2: bare number on a dimensioned slot —— **一律警告，不再报错**（2026-12-04 用户口径：
  // 裸数字全部警告）。length / mass / time 的裸数字按基本单位读（mm / g / s），角度按弧度读；
  // 缺单位是风格与可读性问题，不该阻断执行；但角度仍提醒：弧度数字不易读，建议写 DEGREE(x)。
  if (actualDim === 'bare') {
    const src = ctx.sourceText.slice(node.start, node.end)
    if (expectedDim === 'angle') {
      // Angle base unit is the radian (dimensionless numeric space): a bare value
      // read as radians (no cad.setUnits angle decl, or an explicit 'radian') is
      // exact — never wrapped and never warned.
      if (scriptDimUnit === undefined || unitWrapConstant(scriptDimUnit) === null) return
      // Declared non-base default angle unit (degree): wrap the bare value like
      // any other bare number (`* DEGREE`). Only a bare Math.PI expression is
      // reported: PI is almost always meant in radians, so reading it in the
      // default degree unit is likely a mistake.
      pushUnitWrap(node, scriptDimUnit, ctx)
      if (containsMathPi(node)) {
        ctx.bareNumberSites.push({
          line: userLineOf(node, ctx.lineOffset),
          dim: 'angle',
          src,
          kind: 'slot',
          unit: scriptDimUnit,
        })
      }
      return
    }
    // P1-5: script explicitly declared a default unit for this dimension ⇒
    // no warning; wrap source range with the unit constant (inch → * INCH).
    if (scriptDimUnit !== undefined) {
      pushUnitWrap(node, scriptDimUnit, ctx)
      return
    }
    // Undeclared dimension: accumulate; one aggregated warning per execution.
    ctx.bareNumberSites.push({ line: userLineOf(node, ctx.lineOffset), dim: expectedDim, src })
    return
  }

  // R3: dimension mismatch with expected
  if (actualDim !== expectedDim) {
    ctx.dimErrors.push(new ParseError(
      `dimension mismatch: expected ${expectedDim}, got ${actualDim} in "${sliceSource(node, ctx)}" ` +
        `(basic units: length uses mm, angle uses radian)`,
      userLineOf(node, ctx.lineOffset),
      'E_DIM_MISMATCH',
      undefined,
      undefined,
      { expectedDim, actualDim },
    ))
    return
  }
}

/**
 * 静态判定节点是否**必然**折叠为数值 0（量纲判据的 0 例外用）。
 *
 * 保守：拿不准就返回 false（宁可报错，不放行）。覆盖的形态：
 * - `Literal(0)` / `-0` / `+0`
 * - `0 * x`、`0 / x`（x 不是 0）
 * - `0 + 0`、`0 - 0`
 * - 全 0 数组（`[0, 0, 0]`；元素逐个判）
 * - 能折叠到 0 的常量表达式与字面量参数（`const ZERO = 0` 后写 `ZERO`），复用 tryFoldConstExpr
 */
function foldsToZero(node: ASTNode, symbols: SymbolTable): boolean {
  if (!node || typeof node !== 'object') return false

  // 数组：逐元素（空数组不算 0）
  if (node.type === 'ArrayExpression') {
    const elements = node.elements ?? []
    if (elements.length === 0) return false
    return elements.every((el: ASTNode) => !!el && foldsToZero(el, symbols))
  }

  const folded = tryFoldConstExpr(node, symbols)
  if (folded.ok && typeof folded.value === 'number' && folded.value === 0) return true

  switch (node.type) {
    case 'UnaryExpression':
      return (node.operator === '-' || node.operator === '+') && foldsToZero(node.argument, symbols)
    case 'BinaryExpression':
      switch (node.operator) {
        case '*':
          return foldsToZero(node.left, symbols) || foldsToZero(node.right, symbols)
        case '/':
          // 0 / x ⇒ 0；x / 0 不是 0（Infinity/NaN），所以只认左零且右非零
          return foldsToZero(node.left, symbols) && !foldsToZero(node.right, symbols)
        case '+':
        case '-':
          return foldsToZero(node.left, symbols) && foldsToZero(node.right, symbols)
        default:
          return false
      }
    default:
      return false
  }
}

/** `inferDim` 结果 → 具体量纲名（剔除 `'bare'` 与内部 `'mismatch'` 哨兵）。 */
function concreteDim(dim: DimName | 'bare' | null): DimName | null {
  if (!dim || dim === 'bare') return null
  if ((dim as string) === 'mismatch') return null
  // 度数值不是量纲：算子规则（除数量纲、混合加减）不该把它当成"带量纲的值"。
  if ((dim as string) === DEGREE_VALUE) return null
  return dim
}

/** 量纲冲突定位（FA-5）：`+`/`-` 两侧具体量纲不一致时的最小冲突信息。 */
export interface DimConflict {
  leftDim: DimName
  rightDim: DimName
  leftExpr: string
  rightExpr: string
  operator: '+' | '-'
}

/**
 * 查找 AST 中第一处 `+`/`-` 两侧具体量纲冲突。
 * 递归顺序固定：先左子树、再右子树、最后当前节点（源文本最靠左的最深冲突）。
 */
function findDimConflict(node: ASTNode | null | undefined, env: DimEnv | undefined, sourceText: string): DimConflict | null {
  if (!node || typeof node !== 'object') return null
  if (node.type === 'ParenthesizedExpression' && node.expression) {
    return findDimConflict(node.expression, env, sourceText)
  }
  if (node.type === 'UnaryExpression' && node.argument) {
    return findDimConflict(node.argument, env, sourceText)
  }
  if (node.type !== 'BinaryExpression') return null
  const fromLeft = findDimConflict(node.left, env, sourceText)
  if (fromLeft) return fromLeft
  const fromRight = findDimConflict(node.right, env, sourceText)
  if (fromRight) return fromRight
  if (node.operator !== '+' && node.operator !== '-') return null
  if (!node.left || !node.right) return null
  const leftDim = concreteDim(inferDim(node.left, env))
  const rightDim = concreteDim(inferDim(node.right, env))
  if (!leftDim || !rightDim || leftDim === rightDim) return null
  return {
    leftDim,
    rightDim,
    leftExpr: sourceText.slice(node.left.start, node.left.end),
    rightExpr: sourceText.slice(node.right.start, node.right.end),
    operator: node.operator,
  }
}

/**
 * P6/D8+（2026-10-25）：算子级量纲语义——**常开** pass，不依赖 `opDims`。
 *
 * 为什么常开、且走整棵 AST（而不是像 {@link checkDim} 挂在 op 实参槽）：
 * - 槽位级判据要 opDims，而 `execute()` / `update()` 都不传 ⇒ `const zz = …` 这类声明
 *   rhs、`if` 条件、`return` 表达式永远没人看。`extractMetadata` 结尾的
 *   `throw allDimErrors[0]` 是无条件的，所以把错误推进 `dimErrors` 即让 check 与 execute
 *   两条路径同时生效——这也是本 pass 不用碰 2026-10-21 那个 opDims 悬置决策的原因。
 * - 整棵 AST 单遍遍历覆盖所有位置，每个节点只判一次。
 *
 * 只判三条规则，且都**不改 inferDim 的返回值** ⇒ 不会与 checkDim 重复报同一条：
 * 规则 B 只在"恰好一侧 bare"时报，而 inferDim 仍把 `10 + MM` 判成 length，
 * 因此 checkDim 认为它符合期望量纲、不会二次报。
 *
 * - 规则 P：`**` 的指数必须无量纲。
 * - 规则 B：`+` / `-` 两侧不得一侧裸数字、另侧带量纲 —— except for `angle`: faijs's
 *   default angle unit is the radian (a dimensionless unit, 1 rad = 1), so in
 *   `angle ± bare` the bare side is read in the default angle unit and never
 *   errors. There is no Math.PI / identifier special case: every bare value
 *   (literal, variable, or Math.PI expression) is treated the same way. A bare
 *   value read as radians is recorded as a non-blocking E_DIM_BARE_NUMBER
 *   warning; when cad.setUnits({ angle: 'degree' }) is declared, a non-π bare
 *   side is wrapped as `* DEGREE` like a slot, while a Math.PI expression stays
 *   radians (never wrapped) and still warns.
 * - 规则 D（2026-12-14）：`/`（含 `/=`、`%`、`%=`）的除数不得带量纲 —— 脚本面不存在
 *   1/dim 这种量（`div` 只除纯数，见 unit-system 设计 §263）。`98.5524 / RADIAN`
 *   得到的是 1.72 而不是 98.55，且此前完全静默（`inferDim('/')` 把 `bare/dim` 当
 *   不可知 → R5 放行）。判据**只看除数**：被除数不需要可判定，所以
 *   `Math.atan2(y, x) / RADIAN` 这种最常见的形态也能拦；`dim/dim`（`INCH / MM`、
 *   `(60 * DEGREE) / RADIAN`）是合法比值，放行。
 *
 * 已知限制（不修）：`dimCheck:'warn'` 的 op 目前 0 处使用。将来启用 warn 时，warn 槽位里
 * 的 `**` 仍会被本 pass 阻断（本 pass 不看 op 声明），启用前需把 walker 纳入 warn 分流。
 */
function checkOperatorDimSemantics(
  root: ASTNode,
  ctx: {
    dimErrors: ParseError[]
    sourceText: string
    lineOffset: number
    symbols: SymbolTable
    dimEnv: DimEnv
    /** Bare-number warning accumulator (shared with the slot pass, aggregated into one E_DIM_BARE_NUMBER). */
    bareNumberSites?: Array<{ line: number; dim: DimName; src: string; kind?: 'slot' | 'operator'; unit?: string }>
    /** Unit-wrap ranges (only used when cad.setUnits declared a non-base default angle unit). */
    unitWraps?: UnitWrapRange[]
    /** Declared script-level default units (cad.setUnits). */
    scriptUnits?: ScriptUnitDecls
    /** Wrapper header offset, same coordinate normalization as pushUnitWrap. */
    codeOffset?: number
  },
): void {
  /**
   * `dim ± bare`: the bare side is read in the declared default unit of that
   * dimension (length mm unless declared; angle radian unless declared).
   *
   * - angle: reading as radian is silent; only a bare Math.PI expression read
   *   in the declared non-radian default angle unit warns (PI is almost always
   *   meant in radians — likely a mistake);
   * - length (and any other dimension with a declared default unit): bare side
   *   is legal and silent, wrapped with the declared unit when non-base; there
   *   is no Math.PI special case for length.
   */
  const acceptBareInDimArithmetic = (bareNode: ASTNode, dim: 'length' | 'angle'): void => {
    const decl = ctx.scriptUnits?.[dim]
    const unitConst = decl !== undefined ? unitWrapConstant(decl) : null
    if (dim === 'angle') {
      // Default radian (no decl) or explicit 'radian': the bare value is already
      // radians — exact, silent, never wrapped.
      if (unitConst === null) return
      // Declared non-base default angle unit (degree): wrap like any bare number.
      if (ctx.unitWraps && ctx.codeOffset !== undefined) {
        ctx.unitWraps.push({
          start: bareNode.start - ctx.codeOffset,
          end: bareNode.end - ctx.codeOffset,
          unit: unitConst,
        })
      }
      // Only a bare Math.PI expression being read in the default degree unit
      // warns (PI is almost always radians — likely a mistake).
      if (containsMathPi(bareNode)) {
        ctx.bareNumberSites?.push({
          line: userLineOf(bareNode, ctx.lineOffset),
          dim: 'angle',
          src: ctx.sourceText.slice(bareNode.start, bareNode.end),
          kind: 'operator',
          unit: decl ?? 'degree',
        })
      }
      return
    }
    // length: only called when the dimension has a declared default unit.
    if (decl === undefined) return
    if (unitConst !== null && ctx.unitWraps && ctx.codeOffset !== undefined) {
      ctx.unitWraps.push({
        start: bareNode.start - ctx.codeOffset,
        end: bareNode.end - ctx.codeOffset,
        unit: unitConst,
      })
    }
    // No Math.PI special case for length: declared-length bare numbers are silent.
  }

  /** 判单个节点；违规时压错误并返回 true。 */
  const checkNode = (node: ASTNode): boolean => {
    // 单位构造器入参必须是无量纲数值：`MM(10 * MM)` / `DEGREE(DEGREE(30))`
    // 会二次换算，静态可判定时直接拒绝。
    if (node.type === 'CallExpression') {
      const ctor = unitCtorOf(node)
      if (ctor) {
        const arg = (node.arguments as ASTNode[] | undefined)?.[0]
        if (arg) {
          const argDimRaw = inferDim(arg, ctx.dimEnv)
          if ((argDimRaw as string) === 'mismatch') return false
          const argDim = concreteDim(argDimRaw)
          if (argDim || (argDimRaw as string) === DEGREE_VALUE) {
            const srcCall = ctx.sourceText.slice(node.start, node.end)
            ctx.dimErrors.push(new ParseError(
              `unit constructor ${ctor.name}(x) expects a dimensionless number, got ${argDim ?? 'degree-value'} in "${srcCall}"; ` +
                `write the numeric magnitude directly (e.g. \`${ctor.name}(10)\`) instead of passing a dimensioned value`,
              userLineOf(node, ctx.lineOffset),
              'E_DIM_MISMATCH',
            ))
            return true
          }
        }
        return false
      }
    }
    // 覆盖范围：`BinaryExpression` 全覆盖；`AssignmentExpression` 只认 `/=`、`%=`
    // （`let a = 98.55; a /= RADIAN` 与 `98.55 / RADIAN` 是同一个错误，此前整条
    // 复合赋值不在本 pass 的判定范围里）。
    const isAssign = node.type === 'AssignmentExpression'
    if (!isAssign && node.type !== 'BinaryExpression') return false
    const rawOp: string = node.operator
    const op = isAssign ? rawOp.replace(/=$/, '') : rawOp
    if (isAssign && op !== '/' && op !== '%') return false
    const src = ctx.sourceText.slice(node.start, node.end)
    const report = (
      message: string,
      code: 'E_DIM_MISMATCH' | 'E_DIM_DIVIDE_BY_UNIT' = 'E_DIM_MISMATCH',
    ): boolean => {
      ctx.dimErrors.push(new ParseError(message, userLineOf(node, ctx.lineOffset), code))
      return true
    }

    // 规则 D：除数量纲必须为纯数。
    // 判据只看**除数**：被除数可判定带量纲 ⇒ 无量纲比值（dim/dim，合法）；
    // 其余（bare/dim、不可知/dim）结果都是 1/dim，脚本面无法表示 ⇒ 报错。
    if (op === '/' || op === '%') {
      // 0 例外：`0 / RADIAN` 恒为 0，与既有判据（任何槽位放行 0）保持同一口径。
      if (foldsToZero(node.left, ctx.symbols)) return false
      const rightDim = concreteDim(inferDim(node.right, ctx.dimEnv))
      if (!rightDim) return false
      // 只拒确证「裸数 / 带量纲」：dim/dim 是合法无量纲比值，量纲不可知（null）
      // 遵循 R5 放行（合法数学式常经由 Math.* / 自定义函数中转，不能误杀）。
      const leftRaw = inferDim(node.left, ctx.dimEnv)
      if (leftRaw !== 'bare') return false
      const action = op === '%' ? 'modulo by' : 'division by'
      return report(
        `${action} a value carrying ${rightDim} is not a unit conversion: "${src}". ` +
        `The left operand was inferred as a bare number while the divisor carries ${rightDim}; ` +
        `if both operands are ${rightDim} in base units, keep the unit on the dividend (e.g. \`MM(a)\`) ` +
        `or compute the ratio from two ${rightDim}-typed variables. This yields 1/${rightDim}, not a scale factor. ` +
        `To express degrees as radians use \`DEGREE(x)\`; a unit ratio divides two dimensioned values (\`INCH / MM\`)`,
        'E_DIM_DIVIDE_BY_UNIT',
      )
    }

    // 规则 P：`**` 的指数必须无量纲。
    // `26.0 ** MM` 在运行时就是 `26 ** 1 = 26`：数量级碰巧正确、量纲被悄悄丢掉，
    // 是最典型的"手误被静默通过"。指数是次方数，不是量，不能按 dimOfBinary 取一侧。
    if (op === '**') {
      if (foldsToZero(node.right, ctx.symbols)) return false
      const expDim = concreteDim(inferDim(node.right, ctx.dimEnv))
      if (!expDim) return false
      return report(`exponent of "**" must be dimensionless, got ${expDim}: "${src}"`)
    }

    // 规则 B：`+` / `-` 两侧不得一侧裸数字、另侧带量纲（`10 + MM` 语义上无意义）。
    // 只有"恰好一侧 bare"才报：bare+bare、同量纲相加都合法；两侧都带量纲但不同
    // （length + angle）由 checkDim 的 mismatch 路径管，本规则不重复报。
    // angle 例外：角度基准弧度是无量纲单位，bare 侧按默认角度单位读（见 acceptBareInAngleArithmetic）。
    if (op !== '+' && op !== '-') return false
    const left = inferDim(node.left, ctx.dimEnv)
    const right = inferDim(node.right, ctx.dimEnv)
    if (left === 'bare' && concreteDim(right)) {
      if (foldsToZero(node.left, ctx.symbols)) return false
      const rightDim = concreteDim(right)!
      // Angle is dimensionless in its base unit (radian): bare side is read in the default angle unit.
      if (rightDim === 'angle') {
        acceptBareInDimArithmetic(node.left, 'angle')
        return false
      }
      // Declared length default unit makes the bare side legal, read in that unit.
      if (rightDim === 'length' && ctx.scriptUnits?.length !== undefined) {
        acceptBareInDimArithmetic(node.left, 'length')
        return false
      }
      return report(`"${op}" mixes a bare number with a ${concreteDim(right)}: "${src}"`)
    }
    if (right === 'bare' && concreteDim(left)) {
      if (foldsToZero(node.right, ctx.symbols)) return false
      const leftDim = concreteDim(left)!
      if (leftDim === 'angle') {
        acceptBareInDimArithmetic(node.right, 'angle')
        return false
      }
      if (leftDim === 'length' && ctx.scriptUnits?.length !== undefined) {
        acceptBareInDimArithmetic(node.right, 'length')
        return false
      }
      return report(`"${op}" mixes a bare number with a ${concreteDim(left)}: "${src}"`)
    }
    // 规则 B2（P1-3）：裸表达式里两侧带不同具体量纲（如 `10 * MM + 5 * DEGREE`）
    // 过去 checkDim 只看 op 实参槽、不覆盖 `const a = ...`，双端均静默放行。
    // 本 pass 常开且走整棵 AST，故补此规则让 check 与 execute 同步报 E_DIM_MISMATCH。
    const leftConcrete = concreteDim(left)
    const rightConcrete = concreteDim(right)
    if (leftConcrete && rightConcrete && leftConcrete !== rightConcrete) {
      if (foldsToZero(node.left, ctx.symbols) || foldsToZero(node.right, ctx.symbols)) return false
      const conflict = findDimConflict(node, ctx.dimEnv, ctx.sourceText)
      return report(
        conflict
          ? `dimension mismatch in "${src}": left of "${conflict.operator}" is ${conflict.leftDim} ("${conflict.leftExpr}"), right is ${conflict.rightDim} ("${conflict.rightExpr}"); both sides must have the same dimension`
          : `dimension mismatch in "${src}": left is ${leftConcrete}, right is ${rightConcrete}; both sides must have the same dimension`,
        'E_DIM_MISMATCH',
      )
    }
    return false
  }

  // 后序遍历：子节点先判；子树里已报错则外层不再重复报（`10 + MM + 5` 只报内层的 `10 + MM`）。
  const visit = (node: ASTNode): boolean => {
    if (!node || typeof node !== 'object') return false
    if (Array.isArray(node)) {
      let reported = false
      for (const child of node) {
        if (visit(child)) reported = true
      }
      return reported
    }
    if (typeof node.type !== 'string') return false
    let childReported = false
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'range') continue
      const child = node[key]
      if (child && typeof child === 'object' && visit(child)) childReported = true
    }
    if (childReported) return true
    return checkNode(node)
  }

  visit(root)
}

/**
 * D8+: Recursively check an AST value against a structured {@link DimSpec}.
 *
 * Mirrors `fmtValueWithSpec` in codegen.ts but at the AST level: descends into
 * nested arrays/objects and dispatches `tagged` specs by a discriminator field.
 * Unlisted fields and unknown discriminator values are skipped (bare passthrough).
 */
function checkValueWithSpec(node: ASTNode, spec: DimSpec, ctx: ValueParseCtx): void {
  if (!node) return
  switch (spec.kind) {
    case 'plain':
      return
    case 'dim': {
      // `'plain'` in a `dim` spec = no dimension check (passthrough).
      if (spec.dim === 'plain') return
      checkDim(node, spec.dim, ctx)
      // Array (vec/point) → element-wise
      if (node.type === 'ArrayExpression') {
        for (const el of node.elements ?? []) {
          if (el) checkDim(el, spec.dim, ctx)
        }
      }
      return
    }
    case 'array': {
      if (node.type === 'ArrayExpression') {
        for (const el of node.elements ?? []) {
          if (el) checkValueWithSpec(el, spec.item, ctx)
        }
      }
      return
    }
    case 'object': {
      if (node.type === 'ObjectExpression') {
        for (const prop of node.properties) {
          if (prop?.type !== 'Property') continue
          const keyNode = prop.key
          if (keyNode?.type !== 'Identifier') continue
          const fieldSpec = spec.fields[keyNode.name]
          if (fieldSpec) checkValueWithSpec(prop.value, fieldSpec, ctx)
        }
      }
      return
    }
    case 'tagged': {
      if (node.type === 'ObjectExpression') {
        // `pattern` 的标签是 `mode`，但它有 `kind` / `type` 两个别名（G4）。
        // 别名与未知键必须在**写代码时**就报：运行时报错要等一次求解，
        // 而键名打错的典型后果（阵列静默退回 1 个实例）在运行时也不容易看出来。
        if (spec.key === 'mode') {
          checkPatternTagStatics(node, spec, ctx)
          return
        }
        for (const prop of node.properties) {
          if (prop?.type !== 'Property') continue
          const keyNode = prop.key
          if (keyNode?.type !== 'Identifier' || keyNode.name !== spec.key) continue
          if (prop.value?.type === 'Literal' && typeof prop.value.value === 'string') {
            const caseSpec = spec.cases[prop.value.value]
            if (caseSpec) checkValueWithSpec(node, caseSpec, ctx)
          }
          return
        }
      }
      return
    }
  }
}

/**
 * 静态检查 `pattern` 对象的标签别名与键名（G4，方案 2026-12-14-common-sense-gaps §5.4）。
 *
 * 与运行时同判据、同一张表（`sketch/pattern-spec.ts`）：
 * - `mode` / `kind` / `type` 都是标签；只给一个就用它，给多个且值不同 → `E_ARGS_CONFLICT`；
 * - 标签值是字符串字面量且不是已知模式 → `E_SKETCH_PATTERN_MODE`（列出合法集合）；
 * - 命中的模式的合法键之外出现任何键 → `E_ARGS_UNKNOWN_KEY`。
 *
 * 标签值是变量/表达式时**不猜**：跳过静态判据，交给运行时（静态面拿不到值）。
 *
 * @param node - `pattern` 的对象字面量
 * @param spec - `pattern` 的 `tagged` DimSpec（用于按模式下钻字段的量纲）
 * @param ctx - 值解析上下文（错误入 `dimErrors`，与其他静态判据同一出口）
 */
function checkPatternTagStatics(node: ASTNode, spec: DimSpec, ctx: ValueParseCtx): void {
  if (spec.kind !== 'tagged') return // 调用点只对 `tagged` 规格分派进来
  interface TagHit { key: string; value: string; raw: string }
  const props: ASTNode[] = (node.properties ?? []).filter((p: ASTNode) => p?.type === 'Property')
  const tagProps = props.filter((p: ASTNode) => PATTERN_TAG_KEYS.includes(
    (p.key?.type === 'Identifier' ? p.key.name : '') as never,
  ))
  const literalTags: TagHit[] = tagProps
    .filter((p: ASTNode) => p.value?.type === 'Literal' && typeof p.value.value === 'string')
    .map((p: ASTNode): TagHit => ({
      key: p.key.name as string,
      value: String(p.value.value),
      raw: p.value.value as string,
    }))
  const distinct = new Set(literalTags.map((t: TagHit) => t.value.toLowerCase()))
  const line = userLineOf(node, ctx.lineOffset)
  if (distinct.size > 1) {
    ctx.dimErrors.push(new ParseError(
      `pattern: ${literalTags.map((t: TagHit) => `${t.key}=${JSON.stringify(t.raw)}`).join(' / ')} disagree — ` +
        'mode / kind / type are the same slot; give one of them (or the same value twice)',
      line,
      'E_ARGS_CONFLICT',
    ))
    return
  }
  const mode = literalTags[0]?.value.toLowerCase()
  if (mode === undefined) return // 标签不是字面量（变量/表达式）→ 交给运行时判
  if (!(mode in PATTERN_MODE_KEYS)) {
    ctx.dimErrors.push(new ParseError(
      `unknown pattern mode ${JSON.stringify(mode)} — use one of: ${PATTERN_MODES.join(' | ')} ` +
        '(e.g. pattern: { mode: "polar", count: 6 }); mode / kind / type are the same slot',
      line,
      'E_SKETCH_PATTERN_MODE',
    ))
    return
  }
  const allowed = new Set<string>([...PATTERN_TAG_KEYS, ...(PATTERN_MODE_KEYS[mode] ?? [])])
  const unknown = props
    .map((p: ASTNode) => (p.key?.type === 'Identifier' ? (p.key.name as string) : undefined))
    .filter((k: string | undefined): k is string => k !== undefined && !allowed.has(k))
  if (unknown.length > 0) {
    ctx.dimErrors.push(new ParseError(
      `pattern.${unknown.join(', pattern.')} is not a key of a ${mode} pattern — ` +
        `allowed keys: ${[...allowed].join(', ')}. Fix the spelling, or drop the key.`,
      line,
      'E_ARGS_UNKNOWN_KEY',
    ))
    return
  }
  const caseSpec = spec.cases[mode]
  if (caseSpec) checkValueWithSpec(node, caseSpec, ctx)
}

/**
 * 在折叠之前记录一条参数槽（ArgSource）。
 *
 * - start/end 相对 extractMetadata 的入参 code（减 codeOffset，含封装归一化）；
 * - text = parseCode 原文切片（E_RANGE_STALE 用 `code.slice(start,end) === text` 断言）；
 * - params/refs 用 collectExprIdentifiers 的 lenient 模式（未知标识符跳过，
 *   保证提取不抛新错——与 main parse 的 E_REFERENCE 例外保持解耦）。
 */
function recordArgSource(node: ASTNode, ctx: ValueParseCtx, path: string): void {
  if (!node || typeof node !== 'object' || node.start == null || node.end == null || node.end < node.start) return
  const isExpr = isExpressionNode(node)
  const params = new Set<string>()
  const refs = new Set<string>()
  if (isExpr) {
    collectExprIdentifiers(node, ctx.symbols, lineOf(node), params, refs, {
      lenient: true,
      defaultNs: ctx.symbols.defaultNsName,
    })
  }
  ctx.argSources.push({
    stmtId: ctx.stmtId,
    path,
    text: ctx.sourceText.slice(node.start, node.end),
    start: node.start - ctx.codeOffset,
    end: node.end - ctx.codeOffset,
    params: [...params],
    refs: [...refs],
    isExpression: isExpr,
  })
}

/**
 * 裸全局标识符实参解析（单位常量 + S4 免 import 安全全局）。
 *
 * 分别收口 `parseValueExpr` 与 `parsePositionalArgs` 的 Identifier 分支：两者此前
 * 都把「不在 paramNames/declared 里」的裸标识符直接判为未声明变量（E_REFERENCE），
 * 于是连 `cad.box(MM, 1, 1)` 这种合法写法也被拒。
 *
 * 返回 undefined 表示「不是全局名字」，交由调用方按变量引用/报错处理。
 *
 * 单位常量（MM/INCH/DEGREE/…）走静态折叠（与 `10 * MM` 同一路径，得折叠字面量 +
 * computed 标记，源文本不回写，见 P7/D10.4）；其余安全全局（Math/JSON/console/
 * Infinity/…）保留原文交给运行时求值（expr-ref），两个执行后端都能从 globalThis 解析。
 * @param name 标识符名（须已判定为全局名字）。
 * @param node 该标识符的 AST 节点（取源码区间做 expr-ref 文本）。
 * @param ctx 值解析上下文（符号表 / computed 累积 / 源文本）。
 * @returns 对应的 HostArg。
 */
function parseGlobalIdentArg(name: string, node: ASTNode, ctx: ValueParseCtx): HostArg | undefined {
  if (!isSafeGlobalIdent(name)) return undefined
  if (SCRIPT_UNIT_NAMES.has(name)) {
    const r = tryFoldConstExpr(node, ctx.symbols)
    if (r.ok) {
      ctx.computed.value = true
      return r.value as HostArg
    }
  }
  ctx.computed.value = true
  return {
    kind: 'expr-ref',
    text: ctx.sourceText.slice(node.start, node.end),
    refs: [],
    params: [],
  } as unknown as HostArg
}

function parseValueExpr(node: ASTNode, ctx: ValueParseCtx, path: string | null): HostArg {
  if (!node) throw new ParseError('missing value expression', 1, 'E_VALUE')
  const line = lineOf(node)

  // P0-B：在折叠之前记录一条 ArgSource（path === null 忽略——参数行 RHS 由
  // recordArgSource 显式记录，不再双记）。
  if (path !== null) recordArgSource(node, ctx, path)

  // 折叠优先：Unary/Binary/Logical/Template/Conditional 可静态折叠（字面量 + 参数）
  if (
    node.type === 'UnaryExpression' ||
    node.type === 'BinaryExpression' ||
    node.type === 'LogicalExpression' ||
    node.type === 'TemplateLiteral' ||
    node.type === 'ConditionalExpression'
  ) {
    const r = tryFoldConstExpr(node, ctx.symbols)
    if (r.ok) {
      // F1-E1：仅折叠表达式引用参数才标 computed；纯字面量（负字面量）不标
      // P7/D10.4: unit constants (usedUnit) also mark computed — the folded
      // base value (e.g. 254 for `10 * INCH`) must NOT be written back to
      // source code (would lose the unit and change geometry in non-base contexts).
      if (r.usedParam || r.usedUnit) ctx.computed.value = true
      return r.value as unknown as HostArg
    }
    // 折叠失败且 ∈ 白名单 → expr-ref（运行时求值）
    if (isExprWhitelistInner(node, ctx.symbols)) {
      const params = new Set<string>()
      const refs = new Set<string>()
      collectExprIdentifiers(node, ctx.symbols, line, params, refs)
      ctx.computed.value = true
      return {
        kind: 'expr-ref',
        text: ctx.sourceText.slice(node.start, node.end),
        refs: [...refs],
        params: [...params],
      } as unknown as HostArg
    }
    throw new ParseError(
      `cannot statically evaluate ${node.type} in args (must reference declared params or literals)`,
      line,
      'E_VALUE',
    )
  }

  switch (node.type) {
    case 'Literal':
      return node.value as HostArg

    case 'Identifier': {
      const name = node.name
      if (ctx.symbols.paramNames.has(name)) {
        return { kind: 'param-ref', name } as unknown as HostArg
      }
      if (ctx.symbols.declared.has(name)) {
        return { kind: 'var-ref', name } as unknown as HostArg
      }
      const globalArg = parseGlobalIdentArg(name, node, ctx)
      if (globalArg !== undefined) return globalArg
      if (ctx.looseVars) {
        ctx.symbols.declared.add(name)
        return { kind: 'var-ref', name } as unknown as HostArg
      }
      throw throwReferenceError(name, line, 'in args value (not a declared param or variable)')
    }

    case 'ArrayExpression': {
      const out: HostArg[] = []
      for (let i = 0; i < node.elements.length; i++) {
        const el = node.elements[i]
        if (el === null || el === undefined) {
          throw new ParseError('array holes are not supported in args', line, 'E_VALUE')
        }
        const childPath = path === null ? null : `${path}[${i}]`
        if (el.type === 'SpreadElement') {
          if (childPath !== null) recordArgSource(el.argument, ctx, childPath)
          const r = tryFoldConstExpr(el.argument, ctx.symbols)
          if (!r.ok || !Array.isArray(r.value)) {
            throw new ParseError(
              'cannot statically evaluate spread in args (expected an array param or a local const array declared earlier on its own line, e.g. `const legs = [leg0, leg1]` then `cad.union(...legs)`; ' +
              'for a profile segments array use a plain spread of declared segment arrays (`const segs = [...bottomSegs, ...upperSegs]`) or a pure-expression `.map((p) => ({...}))`; for...of loops are not expanded — write the elements explicitly or use cad.pattern)',
              line,
              'E_VALUE',
            )
          }
          ctx.computed.value = true
          out.push(...(r.value as HostArg[]))
          continue
        }
        out.push(parseValueExpr(el, ctx, childPath))
      }
      return out as unknown as HostArg
    }

    case 'ObjectExpression':
      return parseObjectValue(node, ctx, path)

    case 'CallExpression': {
      const callee = node.callee
      // <ns>.<fn>(...) → call-ref（只读查询）
      if (
        callee?.type === 'MemberExpression' &&
        callee.object?.type === 'Identifier' &&
        (ctx.symbols.nsBindings.has(callee.object.name) ||
          callee.object.name === ctx.symbols.defaultNsName) &&
        callee.property?.type === 'Identifier'
      ) {
        const nsName = callee.object.name
        const args = (node.arguments as ASTNode[]).map((a, i) =>
          parseValueExpr(a, ctx, path === null ? null : `${path}[${i}]`))
        const callRef: HostCallRef = {
          kind: 'call-ref',
          callee: callee.property.name,
          args,
          ...(nsName !== ctx.symbols.defaultNsName ? { namespace: nsName } : {}),
        }
        return callRef as unknown as HostArg
      }
      if (isExprWhitelistInner(node, ctx.symbols)) {
        const params = new Set<string>()
        const refs = new Set<string>()
        collectExprIdentifiers(node, ctx.symbols, line, params, refs)
        ctx.computed.value = true
        return {
          kind: 'expr-ref',
          text: ctx.sourceText.slice(node.start, node.end),
          refs: [...refs],
          params: [...params],
        } as unknown as HostArg
      }
      throw new ParseError(
        containsArrowFunction(node)
          ? PURE_DATA_ARROW_HINT
          : 'nested calls in args must be <ns>.<ident>(...) or a whitelisted expression',
        line,
        'E_VALUE',
      )
    }

    case 'MemberExpression': {
      if (isExprWhitelistInner(node, ctx.symbols)) {
        const params = new Set<string>()
        const refs = new Set<string>()
        collectExprIdentifiers(node, ctx.symbols, line, params, refs)
        ctx.computed.value = true
        return {
          kind: 'expr-ref',
          text: ctx.sourceText.slice(node.start, node.end),
          refs: [...refs],
          params: [...params],
        } as unknown as HostArg
      }
      throw new ParseError(
        containsArrowFunction(node) ? PURE_DATA_ARROW_HINT : 'unsupported member expression in args: optional chaining is not allowed',
        line,
        'E_VALUE',
      )
    }

    case 'ArrowFunctionExpression': {
      // 箭头作值（见 isExprWhitelistInner 的同名分支）：纯数据映射，以 expr-ref 记录原文。
      // 参数不进 refs/params——它们是箭头内绑定的局部名，记进依赖会让宿主以为脚本依赖了
      // 一个不存在的变量。
      if (!isExprWhitelistInner(node, ctx.symbols)) {
        throw new ParseError(PURE_DATA_ARROW_HINT, line, 'E_VALUE')
      }
      const params = new Set<string>()
      const refs = new Set<string>()
      collectExprIdentifiers(node, ctx.symbols, line, params, refs)
      ctx.computed.value = true
      return {
        kind: 'expr-ref',
        text: ctx.sourceText.slice(node.start, node.end),
        refs: [...refs],
        params: [...params],
      } as unknown as HostArg
    }

    default:
      throw new ParseError(`unsupported value expression: ${node.type}`, line, 'E_VALUE')
  }
}

/** 对象字面量参数解析 + 参数槽记录（属性值路径 = `<base>.<key>`；shorthand 以来源名为 text 记一条）。 */
function parseObjectValue(node: ASTNode, ctx: ValueParseCtx, path: string | null): HostArg {
  const line = lineOf(node)
  const obj: Record<string, HostArg> = {}
  for (const prop of node.properties) {
    if (prop.type === 'SpreadElement') {
      const r = tryFoldConstExpr(prop.argument, ctx.symbols)
      if (!r.ok || typeof r.value !== 'object' || r.value === null || Array.isArray(r.value)) {
        throw new ParseError('cannot statically evaluate object spread in args', userLineOf(node, ctx.lineOffset ?? 0), 'E_VALUE')
      }
      ctx.computed.value = true
      Object.assign(obj, r.value as Record<string, unknown>)
      continue
    }
    const key = prop.key?.type === 'Identifier' ? prop.key.name
      : prop.key?.type === 'Literal' ? String(prop.key.value)
      : null
    if (key === null) throw new ParseError('invalid object key', line, 'E_VALUE')
    if (prop.shorthand) {
      // shorthand { size } → { size: param-ref }；已声明变量与 longhand 同口径放行
      const name = key
      let slotParams: string[] = []
      let slotRefs: string[] = []
      if (ctx.symbols.paramNames.has(name)) {
        obj[key] = { kind: 'param-ref', name } as unknown as HostArg
        slotParams = [name]
      } else if (isSafeGlobalIdent(name)) {
        // 与 longhand `{ q: Math }`（parseValueExpr → parseGlobalIdentArg）一致：免 import 安全全局放行，
        // 不再误报 E_REFERENCE / E_GLOBAL_NOT_ADMITTED（A3：同值 Math 在 longhand 已放行）。
        obj[key] = parseGlobalIdentArg(name, prop.key, ctx) as unknown as HostArg
      } else if (ctx.looseVars) {
        ctx.symbols.declared.add(name)
        obj[key] = { kind: 'var-ref', name } as unknown as HostArg
        slotRefs = [name]
      } else if (ctx.symbols.declared.has(name)) {
        obj[key] = { kind: 'var-ref', name } as unknown as HostArg
        slotRefs = [name]
      } else {
        throw throwReferenceError(name, line, 'in shorthand object key (not a declared param)')
      }
      // P0-B：shorthand 槽（以属性名 == 变量名作 text，path = <base>.<key>，isExpression=false）
      if (path !== null) {
        ctx.argSources.push({
          stmtId: ctx.stmtId,
          path: `${path}.${key}`,
          text: ctx.sourceText.slice(prop.start, prop.end),
          start: prop.start - ctx.codeOffset,
          end: prop.end - ctx.codeOffset,
          params: slotParams,
          refs: slotRefs,
          isExpression: false,
        })
      }
    } else {
      obj[key] = parseValueExpr(prop.value, ctx, path === null ? null : `${path}.${key}`)
    }
  }
  return obj as unknown as HostArg
}

/** 位置实参解析（与现状 parsePositionalArgs 同构）；P0-B 附带参数槽记录（pathBase 缺省 'positional'）。 */
function parsePositionalArgs(
  argNodes: ASTNode[],
  ctx: ValueParseCtx,
  line: number,
  pathBase = 'positional',
): HostArg[] {
  const out: HostArg[] = []
  for (let i = 0; i < argNodes.length; i++) {
    const argNode = argNodes[i]
    const isLast = i === argNodes.length - 1
    const isTrailingOptions = isLast && argNode?.type === 'ObjectExpression'
    if (isTrailingOptions) {
      // 尾随选项对象：只按 'args.<key>' 记录属性值，不把整对象再记一个 positional 槽
      out.push(parseObjectValue(argNode, ctx, 'args'))
      continue
    }
    const slotPath = `${pathBase}[${i}]`
    if (argNode.type === 'Identifier') {
      recordArgSource(argNode, ctx, slotPath)
      const name = argNode.name
      if (ctx.symbols.declared.has(name)) {
        out.push({ kind: 'var-ref', name } as unknown as HostArg)
        continue
      }
      const globalArg = parseGlobalIdentArg(name, argNode, ctx)
      if (globalArg !== undefined) {
        out.push(globalArg)
        continue
      }
      if (ctx.looseVars) {
        ctx.symbols.declared.add(name)
        out.push({ kind: 'var-ref', name } as unknown as HostArg)
        continue
      }
      throw throwReferenceError(name, lineOf(argNode), 'in inputs')
    }
    if (argNode.type === 'SpreadElement') {
      recordArgSource(argNode.argument, ctx, slotPath)
      const r = tryFoldConstExpr(argNode.argument, ctx.symbols)
      if (!r.ok || !Array.isArray(r.value)) {
        throw new ParseError(
          'cannot statically evaluate spread in arguments (must reference an array param or a local const array declared earlier on its own line, e.g. `const segs = [...bottomSegs, ...upperSegs]` or `const legs = [leg0, leg1]`; ' +
          'for computed points use a pure-expression `.map((p) => ({ ... }))`; for...of loops are not expanded — write the elements explicitly or use cad.pattern)',
          line,
          'E_VALUE',
        )
      }
      ctx.computed.value = true
      out.push(...(r.value as HostArg[]))
      continue
    }
    out.push(parseValueExpr(argNode, ctx, slotPath))
  }
  return out
}

// ── 行摘要组装 ──

/** 位置实参末位是否为纯数据对象（非引用形态）→ args 投影真源。
 *  与现状 splitPositionalOptions 同构：引用形态 = var-ref/param-ref/call-ref/expr-ref
 *  （kind 值 ∈ HOST_REF_KINDS 且完整匹配变体形状）；字面量对象的 kind 字段是普通数据。 */
function isPlainDataObject(v: unknown): v is Record<string, HostArg> {
  return (
    v !== null &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    !isHostVarRef(v as HostRef) &&
    !isHostParamRef(v as HostRef) &&
    !isHostCallRef(v as HostRef) &&
    !isHostExprRef(v as HostRef)
  )
}

interface LineSummarySpec {
  callee: string
  line: number
  ctx: ValueParseCtx
  /** 位置实参槽（含尾随对象；positional 与 HostArg 面同构） */
  positional: HostArg[]
  namespace?: string
  local?: boolean
  receiver?: string
  outputs: string[]
  outputKeys?: string[]
  hasAssignment: boolean
}

/**
 * 从单条调用组装 StatementSummary：
 * - positional = 全量位置实参（末位纯对象保留，与现状一致）
 * - args = 末位纯对象的投影（`keep` / `keepHidden` 键在 {@link rejectInlineKeep}
 *   处已被拒，不会出现在这里）
 */
/** True when a parsed HostArg value is a reference wrapper rather than plain data. */
function isHostArgRefValue(v: unknown): boolean {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const kind = (v as { kind?: unknown }).kind
  return kind === 'var-ref' || kind === 'param-ref' || kind === 'call-ref' || kind === 'expr-ref'
}

/**
 * Static parity for `cad.profile(...)`: validate literal segment objects against
 * the shared field rules and reject self-intersecting all-line contours at
 * `check` time (same codes the runtime raises). Dynamic / reference-bearing
 * arguments are skipped here and validated at run time.
 */
function staticCheckProfileCall(spec: LineSummarySpec): void {
  if (spec.callee !== 'profile') return
  if (spec.namespace !== undefined && spec.namespace !== 'cad') return
  const first = spec.positional[0]
  if (!first || typeof first !== 'object' || Array.isArray(first) || isHostArgRefValue(first)) return
  const contoursRaw = (first as Record<string, unknown>).contours
  if (!Array.isArray(contoursRaw)) return
  for (let li = 0; li < contoursRaw.length; li++) {
    const loop = contoursRaw[li]
    if (!loop || typeof loop !== 'object' || Array.isArray(loop) || isHostArgRefValue(loop)) continue
    const segsRaw = (loop as Record<string, unknown>).segments
    if (!Array.isArray(segsRaw)) continue
    const lineSegs: Array<{ x1: number; y1: number; x2: number; y2: number }> = []
    let allLineNumeric = true
    for (let si = 0; si < segsRaw.length; si++) {
      const seg = segsRaw[si]
      if (!seg || typeof seg !== 'object' || Array.isArray(seg) || isHostArgRefValue(seg)) { allLineNumeric = false; continue }
      const rec = seg as Record<string, unknown>
      const hasRef = Object.values(rec).some((v) =>
        isHostArgRefValue(v) || (v !== null && typeof v === 'object' && !Array.isArray(v) && Object.values(v as Record<string, unknown>).some(isHostArgRefValue)))
      if (hasRef) { allLineNumeric = false; continue }
      const issue = checkProfileSegmentShape(rec, li, si)
      if (issue !== null) {
        spec.ctx.dimErrors.push(new ParseError(issue.message, spec.line, issue.code, undefined, undefined, undefined, issue.hint))
        allLineNumeric = false
        continue
      }
      if (rec.kind === 'line' && typeof rec.x1 === 'number' && typeof rec.y1 === 'number'
        && typeof rec.x2 === 'number' && typeof rec.y2 === 'number') {
        lineSegs.push({ x1: rec.x1, y1: rec.y1, x2: rec.x2, y2: rec.y2 })
      } else {
        allLineNumeric = false
      }
    }
    if (allLineNumeric && lineSegs.length === segsRaw.length && lineSegs.length >= 3) {
      const firstSeg = lineSegs[0]!
      const lastSeg = lineSegs[lineSegs.length - 1]!
      const closed = Math.hypot(lastSeg.x2 - firstSeg.x1, lastSeg.y2 - firstSeg.y1) <= 1e-5
      if (closed) {
        const issue = checkLineLoopSelfIntersection(lineSegs)
        if (issue !== null) {
          const pointText = issue.point !== undefined ? ` near [${issue.point[0]}, ${issue.point[1]}]` : ''
          const message = issue.overlap
            ? `profile: contour ${li} has duplicate/overlapping segments ${issue.segA} and ${issue.segB}${pointText}`
            : `profile: contour ${li} self-intersects between segment ${issue.segA} and segment ${issue.segB}${pointText}`
          const hint = issue.overlap
            ? `remove the duplicated segment (contour ${li} segments ${issue.segA} and ${issue.segB}) so the contour visits each edge once`
            : 'For arcs, check ccw/direction or the threePointArc midpoint side (a midpoint on the wrong side sweeps the major arc); for lines, check for a duplicated edge or reversed sign.'
          spec.ctx.dimErrors.push(new ParseError(
            message,
            spec.line,
            'E_PROFILE_SELF_INTERSECT',
            undefined,
            undefined,
            { contourIndex: li, segA: issue.segA, segB: issue.segB, overlap: issue.overlap, ...(issue.point !== undefined ? { point: issue.point } : {}) },
            hint,
          ))
        }
      }
    }
  }
}

function buildLineSummary(spec: LineSummarySpec): StatementSummary {
  const last = spec.positional[spec.positional.length - 1]
  staticCheckProfileCall(spec)
  const args: Record<string, HostArg> =
    isPlainDataObject(last) ? { ...(last as Record<string, HostArg>) } : {}

  const refs = new Set<string>()
  for (const a of spec.positional) collectRefsFromHostArg(a, refs)
  if (spec.receiver !== undefined) refs.add(spec.receiver)

  const summary: StatementSummary = {
    id: asStmtId(`s${spec.line}`),
    callee: spec.callee,
    ...(spec.local
      ? { local: true }
      : spec.namespace !== undefined
        ? {
            namespace: spec.namespace,
            ...(spec.ctx.symbols.nsBindings.get(spec.namespace) !== undefined
              ? { packageName: spec.ctx.symbols.nsBindings.get(spec.namespace) }
              : {}),
          }
        : {}),
    ...(spec.receiver !== undefined ? { receiver: asPartName(spec.receiver) } : {}),
    positional: spec.positional,
    args,
    outputs: spec.outputs.map((o) => asPartName(o)),
    ...(spec.outputKeys !== undefined ? { outputKeys: spec.outputKeys } : {}),
    hasAssignment: spec.hasAssignment,
    hasComputedArgs: spec.ctx.computed.value,
    line: spec.line,
  }
  if (refs.size > 0) summary.refs = [...refs]
  else summary.refs = []
  return summary
}

function collectRefsFromHostArg(value: HostArg, out: Set<string>): void {
  if (value === null || value === undefined) return
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return
  const kind = (value as { kind?: string }).kind
  if (kind === 'var-ref') {
    out.add((value as { name: string }).name)
    return
  }
  if (kind === 'param-ref') {
    out.add((value as { name: string }).name)
    return
  }
  if (kind === 'call-ref') {
    for (const a of (value as HostCallRef).args) collectRefsFromHostArg(a, out)
    return
  }
  if (kind === 'expr-ref') {
    const e = value as { params: string[]; refs: string[] }
    for (const p of e.params) out.add(p)
    for (const r of e.refs) out.add(r)
    return
  }
  if (Array.isArray(value)) {
    for (const v of value) collectRefsFromHostArg(v as HostArg, out)
    return
  }
  if (typeof value === 'object') {
    for (const v of Object.values(value as Record<string, HostArg>)) collectRefsFromHostArg(v, out)
  }
}

// ── return / meta 解析 ──

function parseReturnStatement(
  node: ASTNode,
  ctx: ValueParseCtx,
): { meta?: ScriptMetaIR; terminalShapes?: TerminalShape[] } {
  const line = lineOf(node)
  const arg = node.argument
  if (!arg) return {}

  const resolveVar = (idNode: ASTNode): PartName => {
    if (idNode?.type !== 'Identifier') throw new ParseError('unknown variable in return', line)
    const name = idNode.name
    if (!ctx.symbols.declared.has(name) && !ctx.symbols.paramNames.has(name)) {
      throw new ParseError(`unknown variable "${name}" in return`, line)
    }
    return asPartName(name)
  }

  const parseOne = (objNode: ASTNode): { id: PartName | null; meta?: ScriptMetaIR } => {
    let id: PartName | null = null
    const meta: ScriptMetaIR = {}
    for (const prop of objNode.properties) {
      const key = prop.key?.type === 'Identifier' ? prop.key.name
        : prop.key?.type === 'Literal' ? String(prop.key.value)
        : null
      if (!key) continue
      if (key === 'shape') {
        if (prop.value?.type === 'Identifier') id = resolveVar(prop.value)
      } else if (key === 'name') {
        if (prop.value?.type === 'Literal') meta.name = prop.value.value as string
      }
      // 其余 key（含旧死特性 color/metalness/roughness，2026-10-05 v2 已删除）
      // 静默忽略：return 对象不是 op 参数，未知 key 不做参数校验（宽容语义）。
    }
    return { id, meta: Object.keys(meta).length > 0 ? meta : undefined }
  }

  if (arg.type === 'Identifier') return { terminalShapes: [{ id: resolveVar(arg) }] }
  if (arg.type === 'ObjectExpression') {
    const r = parseOne(arg)
    return { meta: r.meta, terminalShapes: r.id !== null ? [{ id: r.id, meta: r.meta }] : undefined }
  }
  if (arg.type === 'ArrayExpression') {
    const terminalShapes: TerminalShape[] = []
    for (const elem of arg.elements) {
      if (elem?.type !== 'ObjectExpression') {
        throw new ParseError('return array elements must be objects { shape, ... }', line)
      }
      const r = parseOne(elem)
      if (r.id) terminalShapes.push({ id: r.id, meta: r.meta })
    }
    if (terminalShapes.length === 0) throw new ParseError('return array must have at least one element', line)
    return { terminalShapes }
  }
  throw new ParseError(`unsupported return expression: ${arg.type}`, line)
}

// ── 参数位 keep 的拒绝（2026-10-22：keep 只能独立成句） ──

/**
 * 拒绝"把 keep 写在 op 参数里"的写法。
 *
 * 旧版这里做的是**提取**（`{ keep: [...] }` / `{ keepHidden: true }` → 行级 keep 表），
 * 但那条通道半残：`cad.subtract(a, b, { keep: ['a'] })` 的尾随对象会被 op 当成第 3 个
 * 形状（`E_BREP_UNSUPPORTED`），而 `cad.assembly({ …, keep: [...] })` 的键 op 根本不读。
 * 现在是**报错**：任何实参末尾的纯对象里出现 `keep` / `keepHidden` / `hide` 键即视为
 * 写错位置，引导到独立语句 `a.keep()` / `a.hide()`。
 *
 * 只认键名、不认 op——语言层不需要维护"哪些 op 有 options 对象"这张表。
 *
 * @param positional - 位置实参（已解析为 HostArg）。
 * @param line - 语句行号（报错定位）。
 * @throws ParseError `E_STATEMENT` —— 含 `keep` / `keepHidden` / `hide` 键时。
 */
function rejectInlineKeep(positional: HostArg[], line: number): void {
  const last = positional[positional.length - 1]
  if (!isPlainDataObject(last)) return
  const hasKeep = Object.prototype.hasOwnProperty.call(last, 'keep')
  const hasKeepHidden = Object.prototype.hasOwnProperty.call(last, 'keepHidden')
  const hasHide = Object.prototype.hasOwnProperty.call(last, 'hide')
  if (!hasKeep && !hasKeepHidden && !hasHide) return
  const key = hasKeep ? 'keep' : hasKeepHidden ? 'keepHidden' : 'hide'
  const statement = key === 'hide' ? 'a.hide()' : key === 'keep' ? 'a.keep()' : 'a.keepHidden()'
  throw new ParseError(
    `"${key}" is not an op option: declare it as its own statement ` +
      `(${statement}) instead of passing it in the argument object`,
    line,
    'E_STATEMENT',
  )
}

// ── 主入口 ──

/** extractMetadata 的选项（全部可选；影响宽松引用与缺省命名空间解析）。 */
export interface ExtractMetadataOptions {
  /** 缺省命名空间绑定名（默认 'cad'；registerLib default 绑定改名时传入） */
  defaultNs?: string
  /** 宽松变量（append：未知引用按外部变量透传，由调用方对 ctx 校验） */
  looseVars?: boolean
  /** 宽松本机函数调用（codeToArgs 单行提取：裸 callee 不在函数集也放行） */
  looseLocalCalls?: boolean
  /** 顶层 import 绑定名（单行提取时宿主从脚本 imports 提供） */
  namespaces?: string[]
  /** 安全策略档位（缺省 'strict'；A1 接入点：extractMetadata 第一行过 Scanner） */
  security?: SecurityPolicy
  /** S7 命名空间保护名（缺省 = namespaces；append 场景可指定更小集合仅命名空间名） */
  nsNames?: string[]
  /**
   * P4/P6 (unit-system D8): callee → 量纲声明的映射，供 dimension pass 做静态
   * 量纲校验。调用方从 op 注册表取出透传（lang 不碰 op 注册表铁律）。
   */
  opDims?: OpDimMap
}

/**
 * P4/P6 (unit-system D8): 一个 op 的脚本面量纲声明，供静态 dimension 检查使用。
 * 由调用方（CadRuntime/CLI/codeToArgs）从 op 注册表取出透传，`lang/` 本身不碰
 * op 注册表（铁律：lang 不得依赖 op 注册表）。
 */
export interface OpDimDecl {
  /** 参数名 → 量纲；`'plain'` 为纯数字（design doc §3.1）；缺省键视为无量纲。 */
  paramDims?: Record<string, DimDecl>
  /** 函数调用结果的量纲。 */
  retDim?: DimName
  /** D11 slot-map（positional→object 装箱表）；位置形态校验用。 */
  slotMap?: { keys: string[]; vec3Keys?: string[]; shapeArity?: number; trailingVec3Key?: string }
  /** 位置参数名顺序（无 slotMap 的生成 op 用）；仅静态量纲校验使用，不参与装箱。 */
  argNames?: string[]
  /** D8+: 递归 DimSpec（结构化参数，如 cad.createSketch 的 shapes[]/constraints[]）。 */
  spec?: DimSpec
  /** D8+: 量纲校验模式：'error'（缺省，阻断）或 'warn'（警告不阻断）。 */
  dimCheck?: 'error' | 'warn'
  /** 声明参数键闭集（对象形态/尾随选项对象；未声明的键 → E_ARGS_UNKNOWN_KEY）。 */
  argKeys?: readonly string[]
  /** 结构化键契约（按位置校验嵌套对象，如 cad.pattern 的规则对象）。 */
  argKeySpec?: OpArgKeySpec
}

/** P4/P6: callee 名 → 量纲声明（供 extractMetadata 的 dimension pass 消费）。 */
export type OpDimMap = Record<string, OpDimDecl>

/**
 * 从源码文本提取 UI 通道元数据（UiMetadata）。
 *
 * 兼容面：analyzeCode/codeToArgs 实现建立在本函数之上（statement-summary.ts /
 * code-to-args.ts），lines 面与 MetadataExtractor 投影逐字相等（A-16 对拍，
 * id 兼容 's'+lineNo 规则：其余字段逐字相等）。不参与执行、不生成可执行代码。
 *
 * 行号语义与 MetadataExtractor 完全一致：
 * - 容器代码（含 export default）→ 取容器箭头函数体，行号 = 原文行号；
 * - 扁平代码 → 按 MetadataExtractor 同款封装（import 段提升到 export default 之外，
 *   `export default async (ns) => {\n...` 包裹），行号扣封装偏移后 = analyzeCode
 *   报告的 line。
 *
 * @param code - the .faijs source text.
 * @param options - optional extraction options.
 * @returns the full UI metadata surface.
 * @throws ParseError — 含行号（analyzeCode 抛错契约不变）。
 */
function isCadSetUnitsCall(node: ASTNode, nsNames: Set<string>): boolean {
  if (!node || node.type !== 'CallExpression') return false
  const callee = node.callee
  if (!callee || callee.type !== 'MemberExpression' || callee.computed) return false
  if (callee.property?.type !== 'Identifier' || callee.property.name !== 'setUnits') return false
  if (callee.object?.type !== 'Identifier') return false
  return nsNames.has(callee.object.name)
}

function findSetUnitsCalls(node: ASTNode, nsNames: Set<string>, out: ASTNode[]): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) findSetUnitsCalls(item, nsNames, out)
    return
  }
  if (isCadSetUnitsCall(node, nsNames)) out.push(node)
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'range' || key === 'start' || key === 'end') continue
    const v = node[key]
    if (v && typeof v === 'object') findSetUnitsCalls(v, nsNames, out)
  }
}

function parseSetUnitsCall(call: ASTNode, line: number): ScriptUnitDecls {
  const args = call.arguments ?? []
  if (args.length !== 1) {
    throw new ParseError(
      'cad.setUnits expects exactly one literal object argument, e.g. cad.setUnits({ length: "inch" })',
      line,
      'E_UNITS_POSITION',
      undefined,
      undefined,
      undefined,
      '把 cad.setUnits 放在脚本第一条建模语句之前，并只传一个字面量对象：cad.setUnits({ length: "mm", angle: "degree" })',
    )
  }
  const arg = args[0]
  if (!arg || arg.type !== 'ObjectExpression') {
    throw new ParseError(
      'cad.setUnits argument must be an object literal (variable/dynamic expressions are not allowed)',
      line,
      'E_UNITS_POSITION',
      undefined,
      undefined,
      undefined,
      'cad.setUnits({ length: "mm", angle: "degree" })，字段仅支持 length / angle。',
    )
  }
  const obj: Record<string, unknown> = {}
  for (const prop of arg.properties ?? []) {
    if (prop.type !== 'Property' || prop.computed || prop.kind !== 'init' || prop.method || prop.shorthand) {
      throw new ParseError(
        'cad.setUnits object must be a plain literal object with static keys/values',
        line,
        'E_UNITS_POSITION',
      )
    }
    const keyNode = prop.key
    const key = keyNode?.type === 'Identifier'
      ? keyNode.name
      : (keyNode?.type === 'Literal' && typeof keyNode.value === 'string' ? keyNode.value : null)
    if (key === null) {
      throw new ParseError('cad.setUnits keys must be static identifiers/strings', line, 'E_UNITS_POSITION')
    }
    const valueNode = prop.value
    if (!valueNode || valueNode.type !== 'Literal') {
      throw new ParseError(
        `cad.setUnits value for "${key}" must be a string literal unit name`,
        line,
        'E_UNITS_POSITION',
      )
    }
    obj[key] = valueNode.value
  }
  const validated = validateScriptUnitsObject(obj)
  if (!validated.ok) {
    throw new ParseError(
      validated.message,
      line,
      validated.code,
      undefined,
      undefined,
      undefined,
      'length 可取 mm/cm/m/micron/inch/foot/yard；angle 可取 degree/radian。',
    )
  }
  return validated.decls
}

/**
 * P1-5: scan top-level `cad.setUnits` calls (single, first configuration call,
 * literal object); any nested/repeated/late call is E_UNITS_POSITION.
 */
function extractSetUnitsDeclaration(
  bodyNodes: ASTNode[],
  nsNames: Set<string>,
  lineOffset: number,
): { stmt: ASTNode | undefined; decls: ScriptUnitDecls } {
  const topCalls: Array<{ call: ASTNode; stmt: ASTNode; index: number }> = []
  for (let i = 0; i < bodyNodes.length; i++) {
    const stmt = bodyNodes[i]
    if (stmt.type === 'ExpressionStatement' && isCadSetUnitsCall(stmt.expression, nsNames)) {
      topCalls.push({ call: stmt.expression, stmt, index: i })
      continue
    }
    const nested: ASTNode[] = []
    findSetUnitsCalls(stmt, nsNames, nested)
    if (nested.length > 0) {
      throw new ParseError(
        'cad.setUnits(...) must be a top-level configuration call (not inside a block/function/expression)',
        userLineOf(nested[0], lineOffset),
        'E_UNITS_POSITION',
        undefined,
        undefined,
        undefined,
        '把 cad.setUnits({ length: "mm", angle: "degree" }) 单独写在脚本顶部、第一条建模语句之前。',
      )
    }
  }
  if (topCalls.length > 1) {
    throw new ParseError(
      'cad.setUnits(...) may only be called once per script',
      userLineOf(topCalls[1]!.stmt, lineOffset),
      'E_UNITS_POSITION',
      undefined,
      undefined,
      undefined,
      '合并为一次 cad.setUnits({ length: ..., angle: ... }) 调用。',
    )
  }
  if (topCalls.length === 0) return { stmt: undefined, decls: {} }
  const { call, stmt, index } = topCalls[0]!
  for (let i = 0; i < index; i++) {
    const prev = bodyNodes[i]
    if (prev.type === 'FunctionDeclaration' || prev.type === 'EmptyStatement' || prev.type === 'ImportDeclaration') {
      continue
    }
    throw new ParseError(
      'cad.setUnits(...) must appear before the first modeling statement',
      userLineOf(stmt, lineOffset),
      'E_UNITS_POSITION',
      undefined,
      undefined,
      undefined,
      '把 cad.setUnits 移到第一条建模语句之前（可在 import 之后、const/几何调用之前）。',
    )
  }
  const decls = parseSetUnitsCall(call, userLineOf(stmt, lineOffset))
  return { stmt, decls }
}

/** True when `name` appears as a bare call callee (`name(...)`, not `obj.name(...)`). */
function isBareCallIdentifier(code: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`\\b${escaped}\\s*\\(`, 'g')
  let m: RegExpExecArray | null
  while ((m = re.exec(code)) !== null) {
    const before = code.slice(0, m.index).trimEnd()
    if (!before.endsWith('.')) return true
  }
  return false
}

/**
 * Security gate with language-contract precedence.
 *
 * The scanner answers the security question; `docs/language-design.md` §2.1 assigns
 * specific language codes to a few of the same constructs. In the extraction pipeline
 * those language diagnostics must win so authors/hosts branch on the contract code,
 * while the scanner's own SEC_* contract (direct scanSource/assertSecure callers) is
 * unchanged:
 *   - dynamic import() → E_IMPORT
 *   - eval / new Function → E_SYNTAX
 *   - undeclared bare function call → E_REFERENCE (other free identifiers stay SEC_FREE_IDENT)
 */
function throwLanguageAwareSecurity(v: SecurityViolation, code: string): never {
  if (v.ruleId === 'SEC_SYNTAX' && v.name === 'ImportExpression') {
    throw new ParseError(
      'dynamic import() is not allowed in faijs — use a static top-level import instead',
      v.lineNo,
      'E_IMPORT',
    )
  }
  if (v.ruleId === 'SEC_IDENT' && v.name && ['eval', 'Function', 'AsyncFunction', 'GeneratorFunction'].includes(v.name)) {
    throw new ParseError(
      `"${v.name}" is not allowed in faijs (eval / new Function / new are a safety red line) — remove it and compute the value directly`,
      v.lineNo,
      'E_SYNTAX',
    )
  }
  if (v.ruleId === 'SEC_FREE_IDENT' && v.name && isBareCallIdentifier(code, v.name)) {
    throw new ParseError(
      `function "${v.name}" does not exist in this script — define it at top level or call a registered namespace function`,
      v.lineNo,
      'E_REFERENCE',
    )
  }
  throw new ParseError(v.message, v.lineNo, 'E_SECURITY', undefined, v.ruleId)
}

/**
 * Extract script UI metadata (symbols, graph, units, diagnostics).
 * @param code - faijs source text.
 * @param options - extraction options.
 * @returns extracted UI metadata.
 */
/**
 * R2.5 S2: collect persistent shape binding sites per lexical scope.
 * Query functions (declared retDim) and `cad.topo` (pure TopoKey data) are
 * excluded; each function body is its own scope so independent helpers' local
 * names do not collide statically.
 * @param bodyNodes - top-level statement nodes.
 * @param lineOffset - wrapper header line offset.
 * @param symbols - script symbol table.
 * @param options - extractMetadata options.
 * @returns one scope entry per lexical block that declares shape bindings.
 */
function collectOriginBindingScopes(
  bodyNodes: readonly ASTNode[],
  lineOffset: number,
  symbols: SymbolTable,
  options?: ExtractMetadataOptions,
): readonly OriginBindingScope[] {
  const scopes: OriginBindingScope[] = []
  const vctx: ValueParseCtx = {
    symbols,
    looseVars: options?.looseVars === true,
    looseLocalCalls: options?.looseLocalCalls === true,
    sourceText: '',
    computed: { value: false },
    stmtId: asStmtId('s1'),
    codeOffset: 0,
    argSources: [],
    opDims: options?.opDims,
    dimErrors: [],
    dimWarnings: [],
    unitWraps: [],
    scriptUnits: {},
    bareNumberSites: [],
    lineOffset,
    dimEnv: new Map(),
  }
  const shapeBindingNames = (id: ASTNode | undefined): string[] => {
    if (id?.type === 'Identifier') return [id.name]
    const names: string[] = []
    if (id?.type === 'ObjectPattern') {
      for (const p of id.properties ?? []) if (p?.type === 'Property' && p.key?.type === 'Identifier') names.push(p.key.name)
    } else if (id?.type === 'ArrayPattern') {
      for (const el of id.elements ?? []) if (el?.type === 'Identifier') names.push(el.name)
    }
    return names
  }
  const isShapeRhs = (init: ASTNode | undefined, knownShapes: ReadonlySet<string>): boolean => {
    if (init?.type === 'AwaitExpression') return isShapeRhs(init.argument, knownShapes)
    if (init?.type === 'Identifier') return knownShapes.has(init.name)
    if (init?.type !== 'CallExpression') return false
    const callee = init.callee
    if (callee?.type === 'MemberExpression' && callee.property?.type === 'Identifier' && callee.property.name === 'topo') {
      return false
    }
    let calleeKey: string | undefined
    if (callee?.type === 'MemberExpression' && callee.object?.type === 'Identifier' && callee.property?.type === 'Identifier') {
      calleeKey = `${callee.object.name}.${callee.property.name}`
    } else if (callee?.type === 'Identifier') {
      calleeKey = callee.name
    }
    if (calleeKey !== undefined && vctx.opDims?.[calleeKey]?.retDim !== undefined) return false
    return isOpCallCallee(init, vctx)
  }
  const visit = (nodes: readonly ASTNode[], inheritedShapes: ReadonlySet<string>): void => {
    const sites: OriginBindingSite[] = []
    const known = new Set(inheritedShapes)
    for (const stmt of nodes) {
      if (stmt.type === 'FunctionDeclaration') {
        visit(stmt.body?.body ?? [], known)
        continue
      }
      if (stmt.type !== 'VariableDeclaration') continue
      for (const decl of stmt.declarations ?? []) {
        if (!isShapeRhs(decl.init, known)) continue
        const line = userLineOf(decl, lineOffset)
        for (const name of shapeBindingNames(decl.id)) {
          sites.push({ name, line })
          known.add(name)
        }
      }
    }
    if (sites.length > 0) scopes.push({ sites })
  }
  visit(bodyNodes, new Set())
  return scopes
}

/**
 * Extract script UI metadata (symbols, graph, units, diagnostics).
 * @param code - faijs source text.
 * @param options - extraction options.
 * @returns extracted UI metadata.
 */
export function extractMetadata(code: string, options?: ExtractMetadataOptions): UiMetadata {
  // A1：安全门禁前置——在 acornParse 之前对原始 code 扫描，行号与用户编辑器一致。
  // security 与 looseVars 正交：安全规则不受 looseVars 影响。
  const securityOpts = {
    policy: options?.security ?? 'strict',
    knownNames: [options?.defaultNs ?? 'cad', ...(options?.namespaces ?? [])],
    ...(options?.nsNames ? { nsNames: options.nsNames } : {}),
    defaultNs: options?.defaultNs,
  }
  const securityResult = scanSource(code, securityOpts)
  if (securityResult.violations.length > 0) {
    throwLanguageAwareSecurity(securityResult.violations[0], code)
  }

  const defaultNsName = options?.defaultNs ?? 'cad'

  // 符号表（每行提取共享：参数名/值、已声明变量、命名空间绑定、函数集、keep 表）
  const symbols: SymbolTable = {
    paramNames: new Set<string>(),
    paramValues: new Map<string, unknown>(),
    constArrayValues: new Map<string, unknown[]>(),
    declared: new Set<string>(),
    nsBindings: new Map<string, string>(),
    localFnParams: new Map<string, string[]>(),
    defaultNsName,
    keep: [],
  }

  // ── 0. 顶层 import 预扫描（与 MetadataExtractor 同构；容器/扁平都允许头部 import） ──
  let importBlock: { start: number; end: number } | null = null
  // 预扫描失败原因：放行顶层 return（见下）之后仍失败，必然是真语法错误。留住错误对象，
  // 供主解析在报出误导文案时改抛（原文坐标 + 真实文案）。
  let prescanError: { message?: string; loc?: { line: number } } | null = null
  {
    const seen: ASTNode[] = []
    try {
      // allowReturnOutsideFunction：顶层 return 是合法的终端声明机制，封装后才落在函数
      // 体内。预扫描先放行它，否则「头部 import + 顶层 return」拿不到 importBlock、掉进
      // 兜底封装（import 被关进箭头体）→ 必然报误导性的 import/export 顶层错误。
      const prescan = acornParse(code, {
        ecmaVersion: 'latest',
        sourceType: 'module',
        locations: true,
        ranges: true,
        allowReturnOutsideFunction: true,
      })
      for (const n of prescan.body) {
        if (n.type === 'ImportDeclaration') seen.push(n)
      }
    } catch (err) {
      // 非合法 module 且非顶层 return：真语法错误，由 §1 主解析路径择优上报。
      prescanError = err as { message?: string; loc?: { line: number } }
    }
    if (seen.length > 0) {
      const first = seen[0]
      if (!onlyWhitespaceAndComments(code.slice(0, first.start))) {
        throw new ParseError('import statements must appear as a contiguous block at the top of the file', lineOf(first) ?? 1, 'E_IMPORT')
      }
      for (let i = 1; i < seen.length; i++) {
        const gap = code.slice(seen[i - 1].end, seen[i].start)
        if (!onlyWhitespaceAndComments(gap)) {
          throw new ParseError('import statements must be contiguous (no statements between imports)', lineOf(seen[i]) ?? 1, 'E_IMPORT')
        }
      }
      importBlock = { start: seen[0].start, end: seen[seen.length - 1].end }
    }
  }

  // ── 0.5 扁平代码封装（与 MetadataExtractor 逐字同款；容器零封装） ──
  // lineOffset：封装头占用的行数（语句行号 = acorn loc 行号 − lineOffset）。
  // codeOffset：封装头字符长度（函数体原文区间坐标换算；容器格式为 0）。
  let parseCode = code
  let lineOffset = code.includes('export default') ? 0 : 1
  let codeOffset = 0
  if (lineOffset) {
    if (importBlock) {
      const prefix = code.slice(0, importBlock.start)
      const importText = code.slice(importBlock.start, importBlock.end)
      const rest = code.slice(importBlock.end)
      parseCode = `${prefix}${importText}\nexport default async (${defaultNsName}) => {\n${rest}\n}`
      // 封装插入 2 行：importText 之后的 `\n` + `export default async (… ) => {` 这一行。
      // prefix 与 importText 仍原样位于 parseCode 开头、占的正是它们在原文里的行数，
      // 因此**只扣这 2 行**。旧实现扣 `countLines(prefix+importText)+1`（重复扣前缀），
      // banner 越长行号偏前越多 → 按行号查找语句摘要的调用方（consume 规则 / 帧 / keep）
      // 全部静默落空。
      lineOffset = 2
      // 字符偏移 = 注入的 '\n'（importText 后）+ 封装头长度。原实现 29+len 少算 1
      //（未计入 importText 与封装间的换行），导致 import 场景的区间坐标错位——
      // bodyRange/ArgSource.start/end 等归一化要落到原 code 坐标。
      codeOffset = 1 + `export default async (${defaultNsName}) => {\n`.length
    } else {
      parseCode = `export default async (${defaultNsName}) => {\n${code}\n}`
      lineOffset = 1
      codeOffset = `export default async (${defaultNsName}) => {\n`.length
    }
  }

  // ── 1. 主解析（acorn module） ──
  let ast: ASTNode
  try {
    ast = acornParse(parseCode, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      locations: true,
      ranges: true,
    })
  } catch (err) {
    const syntaxErr = err as { message?: string; loc?: { line: number } }
    // 兜底封装把头部 import 关进箭头体时，acorn 固定报 "'import' and 'export' may only
    // appear at the top level"——那是封装方式的次生现象，不是根因。此时若预扫描留有真实
    // 错误（在原文坐标系），改抛它：文案与行号都指向真正出错的那一行。
    const misleadingImportExport = /'import' and 'export' may only appear at the top level/.test(
      String(syntaxErr.message),
    )
    if (prescanError && misleadingImportExport) {
      const errLine = prescanError.loc?.line ?? 1
      const sourceLine = code.split(/\r?\n/)[errLine - 1] ?? ''
      if (/^\s*import\b/.test(sourceLine)) {
        throw new ParseError(
          `import declarations are only allowed at the top level — move the import to the top of the file (E_IMPORT line ${errLine})`,
          errLine,
          'E_IMPORT',
        )
      }
      throw new ParseError(
        `SyntaxError: ${prescanError.message ?? String(prescanError)}`,
        errLine,
        'E_SYNTAX',
      )
    }
    // acorn 的 raise 会把 " (line:column)" 追加到消息尾部，坐标取自被解析文本。扁平封装
    // 下这个后缀同样偏移了 lineOffset，会与修正后的行号互相矛盾（如前缀 line 3、后缀
    // (4:4)），故仅在扁平路径剥掉后缀，把位置信息统一交给 ParseError.line。
    const rawMessage = String(syntaxErr.message ?? err)
    const loc = Math.max(1, (syntaxErr.loc?.line ?? 1) - lineOffset)
    const message = lineOffset > 0 ? rawMessage.replace(/\s*\(\d+:\d+\)$/, '') : rawMessage
    // Top-level break/continue is an early SyntaxError in JS; the language contract
    // classifies it as forbidden control flow (E_CONTROL_FLOW), not generic syntax.
    const jumpMatch = /\bUnsyntactic (break|continue)\b/i.exec(rawMessage)
    if (jumpMatch) {
      const kw = jumpMatch[1].toLowerCase()
      throw new ParseError(
        `${kw} is not allowed in faijs (no control flow) — use array methods or if/else instead`,
        loc,
        'E_CONTROL_FLOW',
      )
    }
    throw new ParseError(`SyntaxError: ${message}`, loc, 'E_SYNTAX')
  }

  // 控制流收窄（2026-12-11）：主解析成功后、一切分类之前，全 AST 无条件扫描禁用构造。
  // 这是语言面门禁（与 security policy 无关）：check / execute / append / 模块 import
  // 四入口都经 extractMetadata，此处是唯一咽喉点。
  assertNoBannedControlFlow(
    ast,
    lineOffset,
    new Set([...securityOpts.knownNames, ...(options?.nsNames ?? [])]),
  )

  // 顶层 import（模块级，封装外）→ ImportEntry 表
  const imports: ImportEntry[] = []
  for (const n of ast.body) {
    if (n.type !== 'ImportDeclaration') continue
    const imp = classifyImport(n)
    imports.push(imp)
    if (imp.kind === 'namespace' && imp.localName) {
      symbols.nsBindings.set(imp.localName, imp.packageName ?? imp.localName)
    }
    if (imp.kind === 'named') {
      for (const b of imp.bindings) symbols.declared.add(b)
    }
  }
  // 宿主显式提供的命名空间绑定（codeToArgs 单行提取场景）
  for (const n of options?.namespaces ?? []) symbols.nsBindings.set(n, n)

  // 顶层 export default → 容器箭头函数体（封装文本下必存在）
  const exportDecl = ast.body.find((n: ASTNode) => n.type === 'ExportDefaultDeclaration')
  if (!exportDecl) {
    throw new ParseError('missing `export default`', 1)
  }
  const arrowFn = exportDecl.declaration
  if (
    arrowFn?.type !== 'ArrowFunctionExpression' ||
    !arrowFn.async ||
    arrowFn.params.length !== 1 ||
    arrowFn.params[0]?.type !== 'Identifier' ||
    arrowFn.params[0].name !== defaultNsName
  ) {
    throw new ParseError(`expected \`export default async (${defaultNsName}) => { ... }\``, lineOf(exportDecl))
  }
  const body = arrowFn.body
  if (body?.type !== 'BlockStatement') {
    throw new ParseError('expected arrow function body to be a block statement { ... }', lineOf(arrowFn))
  }
  const bodyNodes = body.body

  // P1-5: cad.setUnits 顶层配置调用（重复/非顶层/首条建模语句之后 → E_UNITS_POSITION）。
  const setUnitsNsNames = new Set<string>([defaultNsName, 'cad', ...symbols.nsBindings.keys()])
  const setUnitsDecl = extractSetUnitsDeclaration(bodyNodes, setUnitsNsNames, lineOffset)
  const setUnitsStmtNode = setUnitsDecl.stmt
  const scriptUnits: ScriptUnitDecls = setUnitsDecl.decls

  // 顶层函数预扫描（本机函数集）
  const topFunctions: ASTNode[] = []
  for (const n of bodyNodes) {
    if (n.type === 'FunctionDeclaration' && n.id?.type === 'Identifier') {
      const fnLine = userLineOf(n, lineOffset)
      const fnName = n.id.name
      if (symbols.localFnParams.has(fnName)) {
        throw new ParseError(
          `duplicate function name "${fnName}" — each top-level function must have a unique name (rename one of them)`,
          fnLine,
          'E_STATEMENT',
        )
      }
      const fparams: string[] = []
      for (const p of n.params ?? []) {
        if (p?.type === 'Identifier') fparams.push(p.name)
        else throw new ParseError('function params must be plain identifiers', fnLine, 'E_STATEMENT')
      }
      symbols.localFnParams.set(fnName, fparams)
      symbols.declared.add(fnName)
      topFunctions.push(n)
    }
  }
  // 函数体不得调用本地函数（v1：函数是纯表达式变换，不能再入脚本函数调用图）。
  if (topFunctions.length > 0) {
    const localNames = symbols.localFnParams
    const visitBody = (node: ASTNode): void => {
      if (!node || typeof node !== 'object') return
      if (Array.isArray(node)) {
        for (const child of node) visitBody(child as ASTNode)
        return
      }
      if (
        node.type === 'CallExpression' &&
        node.callee?.type === 'Identifier' &&
        localNames.has(node.callee.name)
      ) {
        throw new ParseError(
          `calling local function "${node.callee.name}" inside a function body is not allowed — ` +
            'keep functions as pure value transforms, or move the call to a top-level statement',
          userLineOf(node, lineOffset),
          'E_STATEMENT',
        )
      }
      if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
        // 只有嵌套函数体时也继续下探（仍属于该顶层函数体）
      }
      for (const key of Object.keys(node)) {
        if (key === 'loc' || key === 'range') continue
        const child = node[key]
        if (child && typeof child === 'object') visitBody(child as ASTNode)
      }
    }
    for (const fn of topFunctions) {
      const fnBody = fn.body
      if (fnBody) visitBody(fnBody)
    }
  }

  const lines: StatementSummary[] = []
  const params: ParamEntry[] = []
  const functions: FunctionEntry[] = []
  const blocks: BlockEntry[] = []
  let meta: ScriptMetaIR | undefined
  let terminalShapes: TerminalShape[] | undefined
  // P0-B：参数槽记录累积（跨语句共享，语句顺序追加）
  const argSources: ArgSource[] = []
  // P6/D8: dimension 校验错误累积（跨语句共享）
  const allDimErrors: ParseError[] = []
  // P6/D8+: dimension 校验警告累积（dimCheck='warn' 的 op；不阻断）
  const allDimWarnings: ParseError[] = []
  // setUnits 显式默认单位换算改写区间 + 裸数字汇总点
  const allUnitWraps: UnitWrapRange[] = []
  const allBareNumberSites: Array<{ line: number; dim: DimName; src: string; kind?: 'slot' | 'operator'; unit?: string }> = []
  // 阶段 2：变量量纲环境（跨语句共享，按声明顺序填充）——见 ValueParseCtx.dimEnv
  const dimEnv: DimEnv = new Map()

  // ── 逐顶层语句分类 ──
  for (const stmtNode of bodyNodes) {
    if (stmtNode === setUnitsStmtNode) continue // cad.setUnits 是配置声明，不是建模语句/块
    const rawLine = lineOf(stmtNode)
    const line = lineOffset ? rawLine - lineOffset : rawLine
    const vctx: ValueParseCtx = {
      symbols,
      looseVars: options?.looseVars === true,
      looseLocalCalls: options?.looseLocalCalls === true,
      sourceText: parseCode,
      computed: { value: false },
      stmtId: asStmtId(`s${line}`),
      codeOffset,
      argSources,
      opDims: options?.opDims,
      dimErrors: allDimErrors,
      dimWarnings: allDimWarnings,

      unitWraps: allUnitWraps,
      scriptUnits,
      bareNumberSites: allBareNumberSites,
      lineOffset,
      dimEnv,
    }

    switch (stmtNode.type) {
      case 'ImportDeclaration':
        break // 已在顶部收集（封装文本下 import 不在此层）

      case 'FunctionDeclaration': {
        const name = stmtNode.id?.name
        const fparams: string[] = symbols.localFnParams.get(name) ?? []
        const bodyStart = stmtNode.body.start + 1 - codeOffset
        const bodyEnd = stmtNode.body.end - 1 - codeOffset
        const bodyText = parseCode.slice(stmtNode.body.start + 1, stmtNode.body.end - 1)
        functions.push({
          name,
          lineNo: line,
          params: fparams,
          bodyRange: { start: bodyStart, end: bodyEnd },
          body: bodyText,
          bodyHash: fnv1a32(bodyText),
        })
        break
      }

      case 'VariableDeclaration': {
        if (stmtNode.kind !== 'const' && stmtNode.kind !== 'let') {
          throw new ParseError(`only 'const' or 'let' declarations allowed, got '${stmtNode.kind}'`, line, 'E_STATEMENT')
        }
        for (const decl of stmtNode.declarations) {
          const dline = lineOf(decl)
          const dlineSrc = lineOffset ? dline - lineOffset : dline

          // 解构 op 行
          if (decl.id?.type === 'ObjectPattern') {
            const summary = classifyDestructure(decl, dlineSrc, vctx)
            lines.push(summary)
            for (const out of summary.outputs) symbols.declared.add(String(out))
            continue
          }
          if (decl.id?.type !== 'Identifier') {
            throw new ParseError('expected identifier on left side of const declaration', dlineSrc, 'E_STATEMENT')
          }
          const name = decl.id.name
          let init = decl.init
          if (init?.type === 'AwaitExpression') init = init.argument
          if (init?.type === 'ImportExpression') {
            throw new ParseError(
              'dynamic import() is not allowed in faijs — use a static top-level import instead',
              dlineSrc,
              'E_IMPORT',
            )
          }
          if (init?.type === 'NewExpression') {
            throw new ParseError(
              '"new" expressions are not allowed in faijs — remove `new` and use declared constructors / cad ops instead',
              dlineSrc,
              'E_SYNTAX',
            )
          }
          if (
            init?.type === 'CallExpression' &&
            init.callee?.type === 'Identifier' &&
            !symbols.declared.has(init.callee.name) &&
            !isOpCallCallee(init, vctx) &&
            !isSafeGlobalIdent(init.callee.name)
          ) {
            throw new ParseError(
              `function "${init.callee.name}" does not exist in this script — define it at top level or call a registered namespace function`,
              dlineSrc,
              'E_REFERENCE',
            )
          }

          // 阶段 2：变量量纲环境——按声明顺序记录 rhs 的量纲，供后续引用判定
          // （`const a = 10 * MM` 之后再写 `angle: a` 就能判出角度槽收到了长度）。
          // 只记**可判定**的量纲：null 是 R5"不可知"（op 输出等 retDim，阶段 4），
          // 'mismatch' 说明该表达式自身已被判据报错，写进去只会污染同名变量。
          if (
            init &&
            (init.type !== 'CallExpression' ||
              mathRadianFnOf(init) !== null ||
              unitCtorOf(init) !== null ||
              angleConversionOf(init) !== null)
          ) {
            const declaredDim = inferDim(init, dimEnv)
            if (declaredDim && (declaredDim as string) !== 'mismatch') dimEnv.set(name, declaredDim)
          }

          // op 行：const x = <ns>.<op>(...) / <localFn>(...)
          if (init?.type === 'CallExpression' && isOpCallCallee(init, vctx)) {
            const summary = classifyOpCall(init, dlineSrc, vctx, { output: name, hasAssignment: true })
            lines.push(summary)
            symbols.declared.add(name)
            continue
          }

          // P0-B：参数行 RHS 槽——整条 init 源码区间记一条
          //（path：单声明行 'rhs'；一行多参声明行 'rhs:<name>' 区分）。
          if (init) {
            const rhsPath = stmtNode.declarations.length > 1 ? `rhs:${name}` : 'rhs'
            recordArgSource(init, vctx, rhsPath)
          }

          // 参数行：const x = <literal> / <纯字面量折叠>（值已知）
          const isLiteral =
            init?.type === 'Literal' ||
            init?.type === 'ArrayExpression' ||
            init?.type === 'ObjectExpression'
          const isNegLiteral =
            init?.type === 'UnaryExpression' && init.operator === '-' && init.argument?.type === 'Literal'
          if (isLiteral || isNegLiteral) {
            const value = isNegLiteral
              ? -init.argument.value as number
              : isLiteralValue(init)
                ? parseLiteralValue(init)
                : parseValueExpr(init, vctx, null) as unknown
            const literalLike = isNegLiteral || init.type === 'Literal'
            params.push({
              name,
              lineNo: dlineSrc,
              value,
              type: typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'bool' : 'vec3',
              computed: !literalLike,
            })
            symbols.paramNames.add(name)
            symbols.declared.add(name)
            if (literalLike) symbols.paramValues.set(name, value)
            else if (init.type === 'ArrayExpression' && Array.isArray(value) && isStaticConstArray(value)) {
              symbols.constArrayValues.set(name, value as unknown[])
            }
            continue
          }

          // 其余 const 形态：computed 参数（派生常量 / 引用表达式）——A-11 语法自由
          if (init) {
            params.push({ name, lineNo: dlineSrc, value: undefined, type: 'vec3', computed: true })
            symbols.declared.add(name)
            continue
          }
          throw new ParseError(`unsupported const declaration: init type = ${init?.type ?? 'null'}`, line, 'E_STATEMENT')
        }
        break
      }

      case 'ExpressionStatement': {
        classifyExpression(stmtNode.expression, line, vctx, lines)
        break
      }

      case 'ReturnStatement': {
        const r = parseReturnStatement(stmtNode, vctx)
        meta = r.meta
        terminalShapes = r.terminalShapes
        break
      }

      default: {
        // 控制流/块 → 只读块节点（R8；收窄后仅 if/裸块可到达——其余在
        // assertNoBannedControlFlow 已拒绝）
        if (CONTROL_FLOW_TYPES.has(stmtNode.type)) {
          blocks.push({
            lineNo: line,
            kind: blockKind(stmtNode.type),
            astKind: stmtNode.type,
            source: parseCode.slice(stmtNode.start, stmtNode.end),
            range: { start: stmtNode.start - codeOffset, end: stmtNode.end - codeOffset },
          })
          break
        }
        if (stmtNode.type === 'ClassDeclaration') {
          throw new ParseError('class declarations are not allowed in faijs', line, 'E_STATEMENT')
        }
        if (stmtNode.type === 'NewExpression') {
          throw new ParseError(
            '"new" expressions are not allowed in faijs — remove `new` and use declared constructors / cad ops instead',
            line,
            'E_SYNTAX',
          )
        }
        if (stmtNode.type === 'WithStatement') {
          throw new ParseError('"with" statements are not allowed in faijs (strict mode)', line, 'E_CONTROL_FLOW')
        }
        // 其余未知顶层语句 → 只读块
        blocks.push({
          lineNo: line,
          kind: 'other',
          astKind: stmtNode.type,
          source: parseCode.slice(stmtNode.start, stmtNode.end),
          range: { start: stmtNode.start - codeOffset, end: stmtNode.end - codeOffset },
        })
        break
      }
    }
  }

  // P0-B：名称集合 = 参数 ∪ 已声明变量 ∪ 命名空间绑定 ∪ 本地函数名 ∪ 单位常量（字典序去重）。
  // 宿主把「参数表达式」中的未知标识符当作参数名（期望名）处理时用它做联想。
  // P6/D7：单位常量名（MM, INCH, DEGREE, …）加入 knownNames，使表达式实时校验通过。
  // 2026-10-06：其余 S4 安全全局（Math / JSON / console / …）不入此表——引用合法性由
  // collectExprIdentifiers + isSafeGlobalIdent 判定，与 knownNames 无关（见 names 字段注释）。
  const names = [
    ...new Set([
      ...symbols.paramNames,
      ...symbols.declared,
      ...symbols.nsBindings.keys(),
      ...symbols.localFnParams.keys(),
      ...SCRIPT_UNIT_NAMES,
    ]),
  ].sort()

  // P6/D8+（2026-10-25）：算子级量纲语义——常开 pass（`**` 指数必须无量纲；`+`/`-` 不得
  // 裸数字混量纲，angle 例外）。不依赖 opDims ⇒ check() 与 execute() 同时生效。
  // 放在裸数字警告汇总之前：算子侧的 angle 裸数字警告并入同一条 E_DIM_BARE_NUMBER；
  // 放在结尾统一抛错之前：两条路径都只认 allDimErrors[0]。
  checkOperatorDimSemantics(ast, {
    dimErrors: allDimErrors,
    sourceText: parseCode,
    lineOffset,
    symbols,
    dimEnv,
    bareNumberSites: allBareNumberSites,
    unitWraps: allUnitWraps,
    scriptUnits,
    codeOffset,
  })

  // P1-5: 未显式声明默认单位的裸数字汇总为一条 E_DIM_BARE_NUMBER 警告（不阻断）。
  // 已用 cad.setUnits 声明的维度不会进入 allBareNumberSites（checkDim 直接返回）。
  if (allBareNumberSites.length > 0) {
    const firstLine = Math.min(...allBareNumberSites.map((s) => s.line))
    const count = allBareNumberSites.length
    const defaults = describeDefaultUnits(scriptUnits)
    const dims = [...new Set(allBareNumberSites.map((s) => s.dim))]
    const dimDesc = dims.map((d) => `${d} defaults to ${(defaults as Record<string, string>)[d as string] ?? BASE_UNIT_OF_DIM[d as DimName] ?? 'base'}`).join(', ')
    // 保留每个维度的槽位/算子标签、默认读法与代表性字面量，旧诊断文案（read in degree / (angle slot) / "20"）仍可检索。
    // Sites are grouped by (dimension, kind, unit): angle arithmetic bare operands and
    // Math.PI-derived angle expressions report their own read unit.
    const groupOrder: string[] = []
    const groups = new Map<string, typeof allBareNumberSites>()
    for (const s of allBareNumberSites) {
      const key = `${s.dim}|${s.kind ?? 'slot'}|${s.unit ?? ''}`
      const bucket = groups.get(key)
      if (bucket) bucket.push(s)
      else {
        groups.set(key, [s])
        groupOrder.push(key)
      }
    }
    const siteSummary = groupOrder.map((key) => {
      const sites = groups.get(key)!
      const d = sites[0].dim
      const kind = sites[0].kind ?? 'slot'
      const unit = sites[0].unit ?? (defaults as Record<string, string>)[d as string] ?? BASE_UNIT_OF_DIM[d as DimName] ?? 'the base unit'
      const vals = [...new Set(sites.map((s) => `"${s.src}"`))]
      const shown = vals.slice(0, 8).join(', ') + (vals.length > 8 ? `, … (+${vals.length - 8} more)` : '')
      const where = kind === 'operator' ? `${d} arithmetic` : `${d} slot`
      return `(${where}) is read in ${unit} by default: ${shown}`
    }).join('; ')
    const radianHint = dims.includes('angle')
      ? `; a bare Math.PI / Math.PI-derived angle is almost always meant in radians — write \`RADIAN(Math.PI)\` if you meant radians`
      : ''
    allDimWarnings.push(new ParseError(
      `bare number without a unit: ${count} occurrence${count === 1 ? '' : 's'} (first at line ${firstLine}); ` +
        `default units: ${dimDesc}; ${siteSummary}. Write units explicitly (e.g. \`MM(20)\`, \`DEGREE(45)\`${radianHint}) ` +
        `or declare script defaults with cad.setUnits({ length: '...', angle: '...' })`,
      firstLine,
      'E_DIM_BARE_NUMBER',
      undefined,
      undefined,
      {
        count,
        firstLine,
        defaults,
        sites: allBareNumberSites.slice(0, 20),
      },
      `在脚本顶部写 cad.setUnits({ length: 'mm', angle: 'degree' }) 可声明默认单位，` +
        `或给裸数字补显式单位（MM(20) / DEGREE(45)）。`,
    ))
  }

  // P6/D8: dimension 校验——如果有错误，抛出第一个（用 stage='dimension' 包装）
  if (allDimErrors.length > 0) {
    throw allDimErrors[0]
  }

  // R2.5 S2 (E_ORIGIN_MULTI_BIND): last gate so E_CONTROL_FLOW / E_STATEMENT /
  // E_REFERENCE / E_VAR_REDECLARED / E_TOPO_ORIGIN_REBIND keep their priority.
  const multiBind = findOriginMultiBindings(
    collectOriginBindingScopes(bodyNodes, lineOffset, symbols, options),
  )
  if (multiBind.length > 0) {
    const diag = multiBind[0]!
    throw new ParseError(formatOriginMultiBindMessage(diag), diag.secondLine, diag.code)
  }

  return { lines, params, imports, functions, blocks, keep: symbols.keep, meta, terminalShapes, argSources, names, dimWarnings: allDimWarnings, unitWraps: allUnitWraps, scriptUnits }
}

function isLiteralValue(init: ASTNode): boolean {
  return init.type === 'Literal'
}

/** 字面量（非数组/对象）直接取值。 */
function parseLiteralValue(init: ASTNode): unknown {
  return init.value
}

function onlyWhitespaceAndComments(text: string): boolean {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '')
    .trim() === ''
}

// ── 控制流收窄（2026-12-11，docs/plans/2026-12-11-model-language-control-flow-narrowing.md） ──

/**
 * 禁用控制流构造表：键 = AST 节点类型，值 = [构造名, 可自纠替代]。
 * 模型语言只保留 `if`；循环族 / switch / 异常族 / 跳转族在全 AST 位置
 * （顶层、函数体、箭头块体）拒绝。动机：循环语法无法被安全执行——静态只
 * 告警不拒绝、运行期无迭代上限、deadline 管不到块内原生死循环（R-7）。
 */
/** 禁用循环的统一改写示例（2026-12-16 P1-6；2026-12-24 修正为可执行写法）。 */
export const LOOP_REWRITE_HINT =
  'Use flat statements for geometry arrays (array callbacks cannot call cad.*):\n' +
  '  const b0 = cad.box(10, 10, 10, { pnt: [0, 0, 0] });\n' +
  '  const b1 = cad.box(10, 10, 10, { pnt: [12, 0, 0] });\n' +
  '  const parts = [b0, b1];\n' +
  'Alternatively hoist a const array of geometry results, use ...spread, or use cad.pattern.\n' +
  'For pure data arrays use map/filter/flatMap with expression-body arrows.'

const LOOP_NODE_TYPES = new Set([
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
])

/** Banned control-flow AST node types mapped to [label, rewrite hint]. */
export const BANNED_CONTROL_FLOW: Record<string, [string, string]> = {
  ForStatement: ['for loops', LOOP_REWRITE_HINT],
  ForInStatement: ['for-in loops', LOOP_REWRITE_HINT],
  ForOfStatement: ['for-of loops', LOOP_REWRITE_HINT],
  WhileStatement: ['while loops', LOOP_REWRITE_HINT],
  DoWhileStatement: ['do-while loops', LOOP_REWRITE_HINT],
  SwitchStatement: ['switch statements', 'use if/else chains'],
  TryStatement: ['try/catch', 'errors surface through failedAt — remove the try/catch'],
  ThrowStatement: ['throw statements', 'return a value instead of throwing'],
  LabeledStatement: ['labeled statements', 'loops and switch are not part of the faijs model language'],
  BreakStatement: ['break statements', 'loops and switch are not part of the faijs model language'],
  ContinueStatement: ['continue statements', 'loops and switch are not part of the faijs model language'],
}

/** AST 子树内是否出现对已装配命名空间（cad / 第三方库）的调用。 */
function callsRegisteredNamespace(node: ASTNode, namespaces: ReadonlySet<string>): boolean {
  if (!node || typeof node !== 'object') return false
  if (node.type === 'CallExpression') {
    const callee = node.callee
    if (callee?.type === 'MemberExpression') {
      const obj = callee.object
      if (obj?.type === 'Identifier' && namespaces.has(String(obj.name))) return true
    }
  }
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'range' || key === 'start' || key === 'end') continue
    const value = node[key]
    if (Array.isArray(value)) {
      for (const v of value) {
        if (v && typeof v === 'object' && callsRegisteredNamespace(v as ASTNode, namespaces)) return true
      }
    } else if (value && typeof value === 'object' && callsRegisteredNamespace(value as ASTNode, namespaces)) {
      return true
    }
  }
  return false
}

/**
 * 主解析成功后的全 AST 无条件扫描（extractMetadata 内调用，四入口唯一咽喉点）。
 * 命中禁用构造即抛 `E_CONTROL_FLOW`；与 security policy 无关（'off' 档同样拒绝）
 * ——这是语言面变更，不是安全策略。行号经 userLineOf 归一到用户编辑器行号。
 *
 * 同时静态拒绝数组高阶方法回调内调用已装配命名空间（`cad.*` 等）：该构造在
 * `direct-executor` 的 vm 变换中因 `await __ns.*` 无法进入非 async 原生回调而报
 * `E_CONTROL_FLOW`，因此在 `check` 期提前以同码同位置拒绝，保证「静态承诺 = 执行事实」。
 */
function assertNoBannedControlFlow(
  root: ASTNode,
  lineOffset: number,
  namespaces: ReadonlySet<string>,
): void {
  const visit = (n: ASTNode): void => {
    if (!n || typeof n !== 'object') return
    if (Array.isArray(n)) {
      for (const child of n) visit(child)
      return
    }
    if (typeof n.type !== 'string') return
    const banned = BANNED_CONTROL_FLOW[n.type]
    if (banned) {
      const isLoop = LOOP_NODE_TYPES.has(n.type)
      const message = isLoop
        ? `${banned[0]} are not allowed in faijs model code. ${banned[1]}`
        : `${banned[0]} are not allowed in faijs model code (2026-12-11 control-flow narrowing): ${banned[1]}`
      throw new ParseError(
        message,
        userLineOf(n, lineOffset),
        'E_CONTROL_FLOW',
        undefined,
        undefined,
        undefined,
        banned[1],
      )
    }
    if (n.type === 'CallExpression') {
      const callee = n.callee
      if (callee?.type === 'MemberExpression' && !callee.computed && callee.property?.type === 'Identifier') {
        const methodName = String(callee.property.name)
        const args = (n.arguments ?? []) as ASTNode[]
        if (
          HOF_WITH_CALLBACK.includes(methodName) &&
          args.some((a) => a?.type === 'ArrowFunctionExpression' || a?.type === 'FunctionExpression') &&
          args.some((a) => callsRegisteredNamespace(a, namespaces))
        ) {
          throw new ParseError(
            `.${methodName}(...) callback cannot call a registered namespace (implicit control flow is not supported): ` +
            LOOP_REWRITE_HINT,
            userLineOf(n, lineOffset),
            'E_CONTROL_FLOW',
            undefined,
            undefined,
            undefined,
            LOOP_REWRITE_HINT,
          )
        }
      }
    }
    for (const key of Object.keys(n)) {
      if (key === 'loc' || key === 'range') continue
      const child = n[key]
      if (child && typeof child === 'object') visit(child)
    }
  }
  visit(root)
}

function blockKind(type: string): BlockEntry['kind'] {
  if (type === 'IfStatement') return 'condition'
  return 'other'
}

function classifyImport(decl: ASTNode): ImportEntry {
  const line = lineOf(decl)
  const specifier = decl.source?.value
  if (typeof specifier !== 'string' || specifier === '') {
    throw new ParseError('import must have a string specifier', line, 'E_IMPORT')
  }
  const packageName = derivePackageName(specifier)
  const specs = decl.specifiers ?? []
  if (specs.length === 0) {
    throw new ParseError('side-effect imports are not supported (use import * as ns from "pkg")', line, 'E_IMPORT')
  }
  const first = specs[0]
  if (first.type === 'ImportNamespaceSpecifier') {
    return { lineNo: line, specifier, kind: 'namespace', bindings: [first.local?.name], localName: first.local?.name, packageName }
  }
  if (first.type === 'ImportDefaultSpecifier') {
    return { lineNo: line, specifier, kind: 'default', bindings: [first.local?.name], localName: first.local?.name, packageName }
  }
  const bindings: string[] = specs.map((s: ASTNode) => s.local?.name as string)
  return { lineNo: line, specifier, kind: 'named', bindings, localName: bindings[0], packageName }
}

/**
 * Computes the variable name an op call writes back to, matching the runtime
 * writeback target rule: a member call on a declared (non-namespace) variable
 * targets its receiver; otherwise the first Identifier argument is the target.
 * @param call - CallExpression node (await already stripped).
 * @param ctx - value parse context.
 * @returns writeback target variable name, or undefined when none.
 */
function rebindWritebackTarget(call: ASTNode, ctx: ValueParseCtx): string | undefined {
  const callee = call.callee
  if (callee?.type === 'MemberExpression' && callee.object?.type === 'Identifier') {
    const objName = callee.object.name as string
    if (ctx.symbols.declared.has(objName) && !ctx.symbols.nsBindings.has(objName) && objName !== ctx.symbols.defaultNsName) {
      return objName
    }
  }
  const first = call.arguments?.[0]
  if (first?.type === 'Identifier') return first.name as string
  return undefined
}

/** init 是否为 op 调用 callee（<ns>.<op> / 裸本机函数）。 */
function isOpCallCallee(init: ASTNode, ctx: ValueParseCtx): boolean {
  const callee = init.callee
  if (callee?.type === 'MemberExpression') {
    return (
      callee.object?.type === 'Identifier' &&
      callee.property?.type === 'Identifier' &&
      (ctx.symbols.nsBindings.has(callee.object.name) ||
        callee.object.name === ctx.symbols.defaultNsName ||
        ctx.symbols.declared.has(callee.object.name) ||
        ctx.looseVars)
    )
  }
  if (callee?.type === 'Identifier') {
    return ctx.symbols.localFnParams.has(callee.name) || ctx.looseLocalCalls
  }
  return false
}

/** 从调用表达式构造 op 行（output 单输出 / 副作用无输出）。 */
function classifyOpCall(
  call: ASTNode,
  line: number,
  vctx: ValueParseCtx,
  opts: { output?: string; hasAssignment: boolean },
): StatementSummary {
  const calleeNode = call.callee
  let callee: string
  let namespace: string | undefined
  let local: boolean | undefined
  let receiver: string | undefined

  if (calleeNode?.type === 'MemberExpression' && calleeNode.object?.type === 'Identifier' && calleeNode.property?.type === 'Identifier') {
    const objName = calleeNode.object.name
    if (vctx.symbols.nsBindings.has(objName) || objName === vctx.symbols.defaultNsName) {
      namespace = objName === vctx.symbols.defaultNsName ? undefined : objName
      callee = calleeNode.property.name
    } else {
      receiver = objName
      callee = calleeNode.property.name
    }
  } else if (calleeNode?.type === 'Identifier') {
    local = true
    callee = calleeNode.name
  } else {
    throw new ParseError('expected <ns>.<op>(...) or local function call', line, 'E_STATEMENT')
  }

  const positional = parsePositionalArgs(call.arguments ?? [], vctx, line)

  // P6/D8: dimension pass — check each argument against declared paramDims
  if (vctx.opDims && call.arguments) {
    // Build the full callee key for opDims lookup: 'cad.box' for default ns,
    // 'otherNs.box' for non-default ns, or just 'box' for local fn.
    const dimKey = namespace !== undefined ? `${namespace}.${callee}` : `${vctx.symbols.defaultNsName}.${callee}`
    const localKey = local ? callee : dimKey
    checkOpCallDims(call, local ? localKey : dimKey, vctx)
  }

  const summary = buildLineSummary({
    callee,
    line,
    ctx: vctx,
    positional,
    namespace,
    local,
    receiver,
    outputs: opts.output !== undefined ? [opts.output] : [],
    hasAssignment: opts.hasAssignment,
  })
  rejectInlineKeep(positional, line)
  attachAssemblySummary(summary)
  return summary
}

/**
 * P6/D8: Check dimension constraints on op call arguments.
 *
 * Handles both object-form (`cad.box({ width: 10 * MM })`) and positional-form
 * (`cad.box(10 * MM, 10 * MM, 10 * MM)`). For positional form, uses slotMap
 * to map positional args to parameter names. For vec3 params, checks each element.
 *
 * Errors are accumulated in `ctx.dimErrors` (does not throw).
 */
/** Object-literal property key name (Identifier or string Literal), else undefined. */
function staticPropKey(prop: ASTNode): string | undefined {
  if (!prop || prop.type !== 'Property') return undefined
  if (prop.key?.type === 'Identifier') return prop.key.name
  if (prop.key?.type === 'Literal' && typeof prop.key.value === 'string') return prop.key.value
  return undefined
}

function checkClosedObjectKeys(
  objNode: ASTNode,
  allowed: readonly string[],
  label: string,
  ctx: ValueParseCtx,
): void {
  const allowedSet = new Set(allowed)
  const props = (objNode.properties ?? []).filter((p: ASTNode) => p?.type === 'Property')
  const unknown: string[] = props
    .map((p: ASTNode) => staticPropKey(p))
    .filter((k: string | undefined): k is string => k !== undefined && !allowedSet.has(k))
  if (unknown.length === 0) return
  const suggestions = unknown.map((k: string) => {
    const near = closestKeyName(k, allowed)
    return near !== undefined ? `did you mean "${near}"?` : ''
  }).filter((s: string) => s !== '')
  ctx.dimErrors.push(new ParseError(
    `${label}.${unknown.join(`, ${label}.`)} is not a declared key — allowed keys: ${allowed.join(', ')}. ` +
    `${suggestions.length > 0 ? suggestions.join(' ') + ' ' : ''}Fix the spelling, or drop the key.`,
    userLineOf(objNode, ctx.lineOffset),
    'E_ARGS_UNKNOWN_KEY',
    undefined,
    undefined,
    undefined,
    suggestions.join(' ') || undefined,
  ))
}

/** Closest allowed key name within edit distance 3 (for "did you mean" hints). */
function closestKeyName(key: string, allowed: readonly string[]): string | undefined {
  let best: string | undefined
  let bestDist = 4
  const dist = (a: string, b: string): number => {
    const m = a.length
    const n = b.length
    const d: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
    for (let i = 0; i <= m; i++) d[i]![0] = i
    for (let j = 0; j <= n; j++) d[0]![j] = j
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
      }
    }
    return d[m]![n]!
  }
  for (const cand of allowed) {
    const dd = dist(key.toLowerCase(), cand.toLowerCase())
    if (dd < bestDist) { bestDist = dd; best = cand }
  }
  // Common option-name confusions that edit distance misses.
  if (best === undefined) {
    const known: Record<string, string> = { amount: 'length', cnt: 'count', spcing: 'spacing', radious: 'radius', hieght: 'height' }
    const mapped = known[key.toLowerCase()]
    if (mapped !== undefined && allowed.includes(mapped)) return mapped
  }
  return best
}

function checkTaggedArgKeys(
  objNode: ASTNode,
  spec: OpTaggedArgKeySpec,
  label: string,
  ctx: ValueParseCtx,
): void {
  const line = userLineOf(objNode, ctx.lineOffset)
  const props = (objNode.properties ?? []).filter((p: ASTNode) => p?.type === 'Property')
  const tagSet = new Set(spec.tagKeys)
  const tagProps = props.filter((p: ASTNode) => {
    const k = staticPropKey(p)
    return k !== undefined && tagSet.has(k)
  })
  const literalTags: Array<{ key: string; value: string; raw: string }> = tagProps
    .filter((p: ASTNode) => p.value?.type === 'Literal' && typeof p.value.value === 'string')
    .map((p: ASTNode) => ({ key: staticPropKey(p) ?? '', value: String(p.value.value).toLowerCase(), raw: String(p.value.value) }))
  if (new Set(literalTags.map((t) => t.value)).size > 1) {
    ctx.dimErrors.push(new ParseError(
      `${label} mode alias conflict: ${literalTags.map((t) => `${t.key}=${JSON.stringify(t.raw)}`).join(' / ')} disagree — ` +
        `${spec.tagKeys.join(' / ')} are the same slot; use one of them (or the same value twice)`,
      line,
      'E_ARGS_CONFLICT',
    ))
    return
  }
  let mode = literalTags[0]?.value
  if (mode === undefined) {
    for (const [taglessMode, rule] of Object.entries(spec.taglessModes ?? {})) {
      if (props.some((p: ASTNode) => staticPropKey(p) === rule.whenKey)) {
        mode = taglessMode
        break
      }
    }
    if (mode === undefined) return // dynamic mode → runtime decides
  }
  const modeKeys = spec.modes[mode]
  if (!modeKeys) {
    ctx.dimErrors.push(new ParseError(
      `unsupported pattern mode ${JSON.stringify(mode)} — use one of: ${Object.keys(spec.modes).join(' | ')} ` +
        `(e.g. ${label}: { mode: "linear", count: 2, spacing: 10 }); ${spec.tagKeys.join(' / ')} are the same slot`,
      line,
      'E_PATTERN_MODE',
    ))
    return
  }
  const allowed = [...new Set<string>([
    ...spec.tagKeys,
    ...modeKeys,
    // `sites` is a recognized rule field; pairing it with a non-sites mode is a
    // dedicated conflict (E_PATTERN_CONFLICT at runtime), not an unknown key.
    ...(mode !== 'sites' && spec.modes.sites ? ['sites'] : []),
  ])]
  checkClosedObjectKeys(objNode, allowed, label, ctx)
}

function checkOpArgKeyContracts(
  call: ASTNode,
  decl: OpDimDecl,
  ctx: ValueParseCtx,
): void {
  const args = call.arguments ?? []
  if (decl.argKeys) {
    for (let i = 0; i < args.length; i++) {
      const arg = args[i]
      if (arg?.type !== 'ObjectExpression') continue
      // Legacy object-form `box({ size, pnt })` is tolerated by check() and
      // rejected by the runtime with E_ARGS_FORM; do not steal that diagnostic.
      if (
        i === 0 &&
        args.length === 1 &&
        (arg.properties ?? []).some((p: ASTNode) => staticPropKey(p) === 'size')
      ) continue
      checkClosedObjectKeys(arg, decl.argKeys, 'argument', ctx)
    }
  }
  const spec: OpArgKeySpec | undefined = decl.argKeySpec
  if (!spec) return
  if (spec.objectKeys) {
    for (const arg of args) {
      if (arg?.type === 'ObjectExpression') checkClosedObjectKeys(arg, spec.objectKeys, 'argument', ctx)
    }
  }
  for (const [idxStr, rule] of Object.entries(spec.positional ?? {})) {
    const arg = args[Number(idxStr)]
    if (arg?.type !== 'ObjectExpression') continue
    if (rule.tagged) checkTaggedArgKeys(arg, rule.tagged, 'pattern', ctx)
    if (rule.keys) checkClosedObjectKeys(arg, rule.keys, 'options', ctx)
  }
}

function checkOpCallDims(call: ASTNode, calleeKey: string, ctx: ValueParseCtx): void {
  const decl = ctx.opDims?.[calleeKey]
  if (!decl) return

  const args = call.arguments ?? []
  if (args.length === 0) return

  checkOpArgKeyContracts(call, decl, ctx)

  // D8+: redirect dim errors to warnings for ops in 'warn' mode
  const savedTarget = ctx.dimErrors
  if (decl.dimCheck === 'warn') {
    ctx.dimErrors = ctx.dimWarnings
  }
  try {
    // D8+: recursive spec check (e.g. cad.createSketch's shapes[]/constraints[])
    if (decl.spec) {
      for (const arg of args) {
        if (arg?.type === 'ObjectExpression') {
          checkValueWithSpec(arg, decl.spec, ctx)
          break
        }
      }
    }

    if (!decl.paramDims) return

    const slotMap = decl.slotMap
    const shapeArity = slotMap?.shapeArity ?? 0

    // ── Object form ──
    // Look for an ObjectExpression arg that contains keys matching paramDims.
    // It could be at position `shapeArity` (with slotMap) or at any position
    // (without slotMap — e.g. fai_extrude(shape, { length: 5 })).
    if (slotMap) {
      const firstNonShape = args[shapeArity]
      if (firstNonShape?.type === 'ObjectExpression') {
        const hasDimKeys = firstNonShape.properties.some(
          (p: ASTNode) => p?.type === 'Property' && p.key?.type === 'Identifier' && p.key.name in decl.paramDims!,
        )
        if (hasDimKeys) {
          for (const prop of firstNonShape.properties) {
            if (prop?.type !== 'Property') continue
            const keyNode = prop.key
            if (keyNode?.type !== 'Identifier') continue
            const paramName = keyNode.name
            const dim = decl.paramDims[paramName]
            if (!dim || dim === 'plain') continue

            checkDim(prop.value, dim, ctx)

            if (slotMap.vec3Keys?.includes(paramName) && prop.value?.type === 'ArrayExpression') {
              for (const el of prop.value.elements ?? []) {
                if (el) checkDim(el, dim, ctx)
              }
            }
          }
          return
        }
      }
    } else {
      // No slotMap — scan all args for ObjectExpression with dim keys
      for (const arg of args) {
        if (arg?.type !== 'ObjectExpression') continue
        const hasDimKeys = arg.properties.some(
          (p: ASTNode) => p?.type === 'Property' && p.key?.type === 'Identifier' && p.key.name in decl.paramDims!,
        )
        if (!hasDimKeys) continue
        for (const prop of arg.properties) {
          if (prop?.type !== 'Property') continue
          const keyNode = prop.key
          if (keyNode?.type !== 'Identifier') continue
          const paramName = keyNode.name
          const dim = decl.paramDims[paramName]
          if (!dim || dim === 'plain') continue

          checkDim(prop.value, dim, ctx)
        }
        return
      }
    }

    // ── Positional form ──
    if (!slotMap) {
      if (decl.argNames) {
        const n = Math.min(args.length, decl.argNames.length)
        for (let i = 0; i < n; i++) {
          const arg = args[i]
          const paramName = decl.argNames[i]
          if (!paramName) continue
          const dim = decl.paramDims[paramName]
          if (!dim || dim === 'plain') continue
          if (arg?.type === 'ObjectExpression') continue
          if (arg) checkDim(arg, dim, ctx)
        }
      }
      return
    }
    const keys = slotMap.keys
    const vec3Keys = new Set(slotMap.vec3Keys ?? [])
    let keyIdx = 0
    let i = shapeArity
    for (; i < args.length && keyIdx < keys.length; i++) {
      const arg = args[i]
      if (arg?.type === 'ObjectExpression') break // trailing options object

      const paramName = keys[keyIdx]
      const dim = decl.paramDims[paramName]
      keyIdx++

      if (!dim || dim === 'plain') continue

      if (vec3Keys.has(paramName) && arg?.type === 'ArrayExpression') {
        for (const el of arg.elements ?? []) {
          if (el) checkDim(el, dim, ctx)
        }
      } else if (arg) {
        checkDim(arg, dim, ctx)
      }
    }
    // 尾随裸数组兼容兜底（如 `box(10, 20, 30, [x, y, z])`）：运行时装箱为
    // `trailingVec3Key`（`pnt`），这里让坐标元素照常参与单位/裸数字检查。
    if (slotMap.trailingVec3Key && keyIdx >= keys.length && i < args.length) {
      const trailing = args[i]
      const trailingDim = decl.paramDims[slotMap.trailingVec3Key]
      if (
        trailing?.type === 'ArrayExpression' &&
        trailingDim &&
        trailingDim !== 'plain'
      ) {
        for (const el of trailing.elements ?? []) {
          if (el) checkDim(el, trailingDim, ctx)
        }
      }
    }
  } finally {
    ctx.dimErrors = savedTarget
  }
}

/**
 * P2-f4：装配语句摘要附加（cad.assembly / asmN.do_assemble / asmN.solve）。
 *
 * - `cad.assembly`（缺省命名空间，namespace===undefined）→ isAssembly + assembly 摘要。
 *   摘要只含 {name?, memberCount, constraintTypes}；约束全文不提取（宿主 args 通道
 *   保留，model-store.ts:973 继续从 structuralStmtArgs(stmt).constraints 取）。
 * - `asmN.do_assemble` / `asmN.solve`（receiver 调用）→ isAssembly（装配行为语句）。
 */
function attachAssemblySummary(summary: StatementSummary): void {
  if (summary.callee === 'assembly' && summary.namespace === undefined) {
    const members = summary.args.members
    const constraints = summary.args.constraints
    if (!Array.isArray(members) || !Array.isArray(constraints)) return
    const constraintTypes: string[] = []
    for (const c of constraints) {
      if (c && typeof c === 'object' && typeof (c as { type?: unknown }).type === 'string') {
        constraintTypes.push((c as { type: string }).type)
      }
    }
    const name = summary.args.name
    summary.isAssembly = true
    summary.assembly = {
      ...(typeof name === 'string' ? { name } : {}),
      memberCount: members.length,
      constraintTypes,
    }
    return
  }
  if ((summary.callee === 'do_assemble' || summary.callee === 'solve') && summary.receiver !== undefined) {
    summary.isAssembly = true
  }
}

/** 从解构调用构造 op 行（const { k1: v1, k2 } = <ns>.<op>(...)）。 */
function classifyDestructure(decl: ASTNode, line: number, vctx: ValueParseCtx): StatementSummary {
  const props = decl.id.properties
  if (props.length === 0) {
    throw new ParseError('destructuring must have at least one property', line, 'E_STATEMENT')
  }
  const keys: string[] = []
  const valueNames: string[] = []
  for (const prop of props) {
    if (prop.type !== 'Property' || prop.key?.type !== 'Identifier') {
      throw new ParseError('destructuring properties must be identifiers', line, 'E_STATEMENT')
    }
    if (prop.value?.type !== 'Identifier') {
      throw new ParseError(`destructuring value for "${prop.key.name}" must be an identifier`, line, 'E_STATEMENT')
    }
    keys.push(prop.key.name)
    valueNames.push(prop.value.name)
  }
  let init = decl.init
  if (init?.type === 'AwaitExpression') init = init.argument
  if (init?.type !== 'CallExpression') {
    throw new ParseError(`expected <ns>.<op>(...) or local function call in destructuring, got ${init?.type ?? 'null'}`, line, 'E_STATEMENT')
  }

  const calleeNode = init.callee
  let callee: string
  let namespace: string | undefined
  let local: boolean | undefined
  let receiver: string | undefined
  if (calleeNode?.type === 'MemberExpression' && calleeNode.object?.type === 'Identifier' && calleeNode.property?.type === 'Identifier') {
    const objName = calleeNode.object.name
    if (vctx.symbols.nsBindings.has(objName) || objName === vctx.symbols.defaultNsName) {
      namespace = objName === vctx.symbols.defaultNsName ? undefined : objName
      callee = calleeNode.property.name
    } else {
      receiver = objName
      callee = calleeNode.property.name
    }
  } else if (calleeNode?.type === 'Identifier') {
    local = true
    callee = calleeNode.name
  } else {
    throw new ParseError('destructuring is only allowed for <ns>.<op>(...) or local function calls', line, 'E_STATEMENT')
  }

  const positional = parsePositionalArgs(init.arguments ?? [], vctx, line)
  const summary = buildLineSummary({
    callee,
    line,
    ctx: vctx,
    positional,
    namespace,
    local,
    receiver,
    outputs: valueNames,
    outputKeys: keys,
    hasAssignment: true,
  })
  rejectInlineKeep(positional, line)
  return summary
}

/** ExpressionStatement 分类（重赋值 / 本机副作用调用 / 成员方法 / 命名空间裸调用）。 */
function classifyExpression(
  expr: ASTNode,
  line: number,
  vctx: ValueParseCtx,
  lines: StatementSummary[],
): void {
  if (expr?.type === 'ImportExpression') {
    throw new ParseError(
      'dynamic import() is not allowed in faijs — use a static top-level import instead',
      line,
      'E_IMPORT',
    )
  }
  if (expr?.type === 'CallExpression' && expr.callee?.type === 'Identifier' && expr.callee.name === 'eval') {
    throw new ParseError(
      'eval is not allowed in faijs — remove eval and compute the value directly',
      line,
      'E_SYNTAX',
    )
  }
  if (expr?.type === 'NewExpression') {
    throw new ParseError(
      '"new" expressions are not allowed in faijs — remove `new` and use declared constructors / cad ops instead',
      line,
      'E_SYNTAX',
    )
  }

  // 裸重赋值 part0 = [await] cad.op(...)
  if (expr?.type === 'AssignmentExpression' && expr.operator === '=' && expr.left?.type === 'Identifier') {
    const varName = expr.left.name
    if (!vctx.symbols.declared.has(varName)) {
      if (vctx.looseVars) {
        vctx.symbols.declared.add(varName)
      } else {
        throw new ParseError(`unknown variable "${varName}" in re-assignment`, line, 'E_REFERENCE')
      }
    }
    let init = expr.right
    if (init?.type === 'AwaitExpression') init = init.argument
    if (init?.type === 'CallExpression' && isOpCallCallee(init, vctx)) {
      if (rebindWritebackTarget(init, vctx) !== varName) {
        throw new ParseError(
          `re-assignment of "${varName}" with an op call that does not write back to "${varName}" rebinds its topology origin`,
          line,
          'E_TOPO_ORIGIN_REBIND',
        )
      }
      const summary = classifyOpCall(init, line, vctx, { output: varName, hasAssignment: true })
      lines.push(summary)
      return
    }
    throw new ParseError('re-assignment must be a cad.op() call', line, 'E_STATEMENT')
  }

  // keep 独立声明 `a.keep()` / `a.keepHidden()`（2026-10-22：keep 只能独立成句）
  // 只接受零实参、receiver 必须是已声明变量。刻意不支持 `cad.keep(a)`：
  // 那又是一种"把变量塞进参数里"的形态，正是本次要删掉的东西。
  // 该语句不产生 StatementSummary（无输出、无参数、不进 callees），只登记声明。
  const keepCall = matchKeepCall(expr)
  if (keepCall) {
    const { target: objName, verb, kept, hidden, argCount } = keepCall
    if (vctx.symbols.nsBindings.has(objName) || objName === vctx.symbols.defaultNsName) {
      throw new ParseError(
        `${objName}.${verb}(...) is not supported: write \`<var>.${verb}()\` — ` +
          'it declares how a script variable is kept/shown, it does not take arguments',
        line,
        'E_STATEMENT',
      )
    }
    if (!vctx.symbols.declared.has(objName) && !vctx.looseVars) {
      throw new ParseError(`unknown variable "${objName}" in .${verb}() call`, line, 'E_REFERENCE')
    }
    if (argCount > 0) {
      throw new ParseError(
        `${verb}() takes no arguments — it declares that "${objName}" ` +
          (verb === 'hide' ? 'is hidden from the default canvas' : 'is never consumed'),
        line,
        'E_STATEMENT',
      )
    }
    vctx.symbols.keep.push({ target: objName, kept, hidden, verb, line })
    return
  }

  // keep 写在了调用链上（`cad.subtract(a, b).keep()`）：keep 是编译期声明、不是 Shape 方法，
  // 放行会照常发射调用并撞 `(intermediate value).keep is not a function`。
  const misplacedKeep = matchMisplacedKeepCall(expr)
  if (misplacedKeep) {
    throw new ParseError(
      `${misplacedKeep}() only accepts a variable receiver and must be a statement on its own — ` +
        `write it as \`<var>.${misplacedKeep}()\` (it is not a Shape method, so it cannot be chained ` +
        `after a call such as \`cad.subtract(a, b).${misplacedKeep}()\`)`,
      line,
      'E_STATEMENT',
    )
  }

  // 成员方法 / 命名空间裸调用（无赋值）
  if (expr?.type === 'CallExpression' && expr.callee?.type === 'MemberExpression' &&
    expr.callee.object?.type === 'Identifier' && expr.callee.property?.type === 'Identifier') {
    const objName = expr.callee.object.name
    const isNs = vctx.symbols.nsBindings.has(objName) || objName === vctx.symbols.defaultNsName
    const isReceiver = vctx.symbols.declared.has(objName)
    if (isNs || isReceiver || vctx.looseVars) {
      const summary = classifyOpCall(expr, line, vctx, { hasAssignment: false })
      lines.push(summary)
      return
    }
    throw new ParseError(`unknown variable "${objName}" in .${expr.callee.property.name}() call`, line, 'E_REFERENCE')
  }

  // 本机函数副作用调用 myFn(part0, {...})
  if (expr?.type === 'CallExpression' && expr.callee?.type === 'Identifier') {
    const fnName = expr.callee.name
    if (vctx.symbols.localFnParams.has(fnName) || vctx.looseLocalCalls) {
      const summary = classifyOpCall(expr, line, vctx, { hasAssignment: false })
      lines.push(summary)
      return
    }
    throw new ParseError(`function "${fnName}" does not exist in this script`, line, 'E_REFERENCE')
  }

  // 2026-11-30：非裸名 receiver 的成员裸调用（`getCache().clear()`、
  // `Array.from(xs).push(9)`）——side-effect 语句：方法可能改写 receiver 内部
  // 状态（与裸名 receiver 的 `part0.addNote(...)` 同类），返回值丢弃、无写回。
  // 不产生 StatementSummary（receiver 非符号、无 callee 可分类——与 keep 声明
  // 同例）。receiver/实参经 collectExprIdentifiers 引用预检（未知标识符
  // E_REFERENCE；looseVars 时 lenient），与执行面 emitCall 的 receiver 放宽对齐。
  if (expr?.type === 'CallExpression' && expr.callee?.type === 'MemberExpression' &&
    !expr.callee.computed && expr.callee.property?.type === 'Identifier' &&
    expr.callee.object?.type !== 'Identifier') {
    const params = new Set<string>()
    const refs = new Set<string>()
    collectExprIdentifiers(expr, vctx.symbols, line, params, refs, vctx.looseVars ? { lenient: true } : undefined)
    return
  }

  throw new ParseError(
    `bare expression statements not allowed; use 'const part0 = cad.op(...)' instead`,
    line,
    'E_STATEMENT',
  )
}
