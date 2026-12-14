/**
 * error-message-scan — 面向 `.fai.js` 作者的错误文案扫描器（方案 2026-12-14-common-sense-gaps §5.6）。
 *
 * 规则（三段式）：一条错误文案必须包含
 *   ① `E_*` 码  ② 一句"发生了什么"  ③ 一句"怎么改"（含可直接抄的写法或合法取值集合）
 *
 * 本模块只做机械可判的那部分：从源码 AST 里抽出**每个错误构造点的字面量文本**
 * （`new XxxError(...)` / `validationError(...)` / `kernelError(...)` / `OpError(...)`），
 * 若其中出现 `E_*` 码，则要求同一段文本里出现修法关键词（`write` / `use` / `try` /
 * `pass` / `supported` / `expected` / `instead` / `改成` / `请` / `用`）。
 *
 * 为什么按构造点而不是按文案：一句文案常由多段字符串拼起来（`` `${a}: E_X: ` + `…` ``），
 * 只有把同一次构造的字面量拼起来判才成立。
 *
 * 已知缺口由 `error-message-baseline.json` 暂放过（防退化，与 api-coverage-baseline 同思路）：
 * 已存在的历史文案不强制返工，但**新增**的构造点必须合规。
 */
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

/** 一处违规：错误构造点的 `E_*` 文案缺"怎么改"。 */
export interface ErrorMessageViolation {
  /** 相对扫描根的文件路径（正斜杠）。 */
  file: string
  /** 1-based 行号。 */
  line: number
  /** 命中的错误码（构造点文本里的第一个 `E_*`）。 */
  code: string
  /** 拼起来的字面量文本（截断到 200 字符，便于人读）。 */
  text: string
  /** 基线键：file#code#line。 */
  key: string
}

/**
 * 修法关键词（三段式里的第 ③ 段）。
 *
 * 只判"有没有给出下一步"这一件事，所以宁可宽：漏一个词会把好文案判红（误报），
 * 而误报的代价是逼作者写一句真正的指导——这恰好是规则想要的。
 *
 * 用词干前缀匹配（`use` 也吃 `uses`），避免"一句话里明明写了 use、却因为复数
 * 而被判红"这类纯噪声。
 */
const FIX_HINTS: RegExp[] = [
  /\b(write|use|try|pass|call|give|set|add|drop|remove|provide|specify|narrow|keep|instead|support|expect|valid|must|need|require|accept|allow|choose|turn|build|move|reduce|increase|fix|check|first)/i,
  /改成/,
  /请/,
  /用/,
  /正确/,
  /规范签名/,
]

/** `new XxxError(...)` 的类名判定：以 `Error` 结尾。 */
function isErrorClass(text: string): boolean {
  return /(Error|Failure|Fault)$/.test(text)
}

/** 被当作错误构造的工厂函数名。 */
const ERROR_FACTORIES = new Set([
  'validationError',
  'kernelError',
  'faijsError',
  'createError',
  'opError',
  'makeError',
  'throwError',
  'argsError',
])

/**
 * 取一个表达式里"肉眼可见的字面量文本"：字符串字面量、无插值模板串，以及由 `+`
 * 连接的字面量子树。变量与函数调用一律跳过（它们的值是运行期才知道的）。
 *
 * @param node - 待取文本的 AST 节点
 * @returns 拼好的字面量文本（可能为空串）
 */
function literalTextOf(node: ts.Node | undefined): string {
  if (node === undefined) return ''
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isTemplateExpression(node)) {
    // 模板串：头 + 各段的字面量部分（插值本身拿不到值，但码常在字面量里）
    return node.head.text + node.templateSpans.map((s) => s.literal.text).join(' ')
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return literalTextOf(node.left) + literalTextOf(node.right)
  }
  if (ts.isParenthesizedExpression(node)) return literalTextOf(node.expression)
  if (ts.isConditionalExpression(node)) {
    return `${literalTextOf(node.whenTrue)} ${literalTextOf(node.whenFalse)}`.trim()
  }
  return ''
}

/** 收集一次错误构造点上的全部字面量文本（含嵌套调用实参里的）。 */
function collectConstructionText(args: readonly ts.Node[]): string {
  return args.map(literalTextOf).filter((s) => s.length > 0).join(' ')
}

/**
 * 扫描一段源码文本（门禁自检用：规则本身也要能被测）。
 *
 * @param sourceText - TS 源码文本
 * @param relPath - 违规键里显示的路径（可以是虚构名，如 `inline.ts`）
 * @returns 违规列表
 */
export function scanSource(sourceText: string, relPath: string): ErrorMessageViolation[] {
  const source = ts.createSourceFile(relPath, sourceText, ts.ScriptTarget.Latest, true)
  const out: ErrorMessageViolation[] = []

  const record = (node: ts.Node, text: string): void => {
    const m = /\bE_[A-Z][A-Z0-9_]{2,}\b/.exec(text)
    if (m === null) return
    if (FIX_HINTS.some((re) => re.test(text))) return
    const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
    out.push({
      file: relPath,
      line: line + 1,
      code: m[0],
      text: text.replace(/\s+/g, ' ').slice(0, 200),
      key: `${relPath}#${m[0]}#${line + 1}`,
    })
  }

  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node)) {
      const ctor = node.expression.getText(source)
      if (isErrorClass(ctor)) record(node, collectConstructionText(node.arguments ?? []))
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(source)
      const name = callee.split('.').pop() ?? callee
      if (ERROR_FACTORIES.has(name)) record(node, collectConstructionText(node.arguments))
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return out
}

/**
 * 扫描一个源文件，返回违规列表。
 *
 * @param filePath - 源文件绝对路径
 * @param relPath - 相对扫描根的正斜杠路径（违规键用）
 * @returns 违规列表（该文件内）
 */
export function scanFile(filePath: string, relPath: string): ErrorMessageViolation[] {
  return scanSource(ts.sys.readFile(filePath) ?? '', relPath)
}

/** 递归收集目录下的 `.ts` 文件（跳过 `__tests__` / `.test.` / `.d.ts`）。 */
function collectTsFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      collectTsFiles(full, acc)
      continue
    }
    if (!entry.endsWith('.ts')) continue
    if (entry.endsWith('.d.ts') || entry.endsWith('.test.ts')) continue
    acc.push(full)
  }
  return acc
}

/**
 * 扫描整棵源码树。
 *
 * @param srcRoot - `packages/core/src` 的绝对路径
 * @returns 全部违规
 */
export function scanErrorMessages(srcRoot: string): ErrorMessageViolation[] {
  const files = collectTsFiles(srcRoot)
  const out: ErrorMessageViolation[] = []
  for (const f of files) {
    const rel = f.slice(srcRoot.length + 1).replace(/\\/g, '/')
    out.push(...scanFile(f, rel))
  }
  return out
}