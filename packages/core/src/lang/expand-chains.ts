/**
 * expand-chains.ts — 链式语句按需展开服务（chained modeling 默认化，2026-12-06）。
 *
 * 链式是面向 AI 的默认建模惯用法；执行 / 登记管线不做任何自动改写。本模块是
 * UI 层**显式调用**的纯静态变换服务：把顶层语句位的方法链拆为分步代码，供特征
 * 树逐节点展示与参数编辑回填使用。
 *
 * 产物纪律（仅 parser 知道，非语言准则）：
 * - 展开产物一个函数调用独立一行，绝不出现一行多个 `;`；
 * - 源代码已有的同行多语句，展开时同样拆分规范化（每语句独占一行）；
 * - 中间环节用 `__c<N>` temp 承接（与用户标识符冲突时递增逃逸），最终结果绑回
 *   原变量名——链式求值序下的原变量值就是链尾结果，绑回才语义等价；
 * - 裸语句链（无赋值）尾环节保持裸调用（丢弃语义不变）；
 * - 变换纯静态、确定性、幂等：对已展开代码再跑返回 `expanded: false` 且
 *   `code` 与输入逐字相同。
 *
 * 首版边界（边界外原样透传，不静默部分展开）：
 * - 只展开**顶层**语句位链（`let x = a.b(...).c(...)` / 裸语句链）；函数体内、
 *   实参内嵌链（表达式位）不展开；
 * - computed member 调用（`x[k](...)`）不展开；
 * - 多 declarator 声明按声明符顺序拆成单声明行后再展开（含链时）；解构声明不展开；
 * - 语法错误原样透传（`expanded: false`），由 check 期报告。
 */
import { parse as acornParse } from 'acorn'
import { splitVariableDeclaration } from './ast-normalize'

/** acorn 节点的本文件最小结构面（start/end 偏移 + 行号；字段按需声明）。 */
interface SrcNode {
  type: string
  kind?: string
  start: number
  end: number
  loc?: { start: { line: number } }
  callee?: SrcNode
  object?: SrcNode
  computed?: boolean
  id?: SrcNode
  init?: SrcNode
  declarations?: SrcNode[]
  name?: string
  expression?: SrcNode
}

/** 顶层语句体（Program.body）。 */
interface SrcProgram {
  body: SrcNode[]
}

/** expandChains 的展开结果。 */
export interface ExpandChainsResult {
  /** 展开后的完整代码；未发生展开时与输入逐字相同。 */
  code: string
  /** 是否发生了展开（链拆分或同行多语句拆分）。 */
  expanded: boolean
  /** 展开产生的语句行数（每个被展开的链贡献其调用环节数；未展开时为 0）。 */
  steps: number
}

/** expandChains 的可选参数（保留位）。 */
export interface ExpandChainsOptions {
  /**
   * 命名空间过滤（保留位）：首版忽略——展开不按 namespace 过滤，语句位链
   * 无论 receiver 形态一律参与检测。
   */
  ns?: string
}

/** 链头判定：成员调用且 receiver 本身也是调用（`<call>.m(...)`）。 */
function isMemberCallOnCall(node: SrcNode | undefined): boolean {
  return node !== undefined
    && node.type === 'CallExpression'
    && node.callee !== undefined
    && node.callee.type === 'MemberExpression'
    && node.callee.object !== undefined
    && node.callee.object.type === 'CallExpression'
}

/**
 * 解析顶层语句。语法错误返回 undefined（调用方降级透传，错误由 check 期报告）。
 */
function parseTopLevel(code: string): SrcProgram | undefined {
  try {
    return acornParse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true }) as unknown as SrcProgram
  } catch {
    return undefined
  }
}

/**
 * 拆解一条链：从链头沿 receiver 递归收集成员调用环节（外 → 内），返回
 * `[base, ...memberCalls 内 → 外]`。base 是最内层调用（receiver 非调用）。
 * 任一成员调用环节为 computed member（`x[k](...)`）时返回 undefined（首版边界）。
 */
function decomposeChain(head: SrcNode): SrcNode[] | undefined {
  const outerToInner: SrcNode[] = []
  let cur: SrcNode | undefined = head
  // 内联条件（非守卫函数）：TS 原生窄化循环内 cur 的形态。
  while (cur !== undefined && cur.type === 'CallExpression' && cur.callee !== undefined
    && cur.callee.type === 'MemberExpression' && cur.callee.object !== undefined
    && cur.callee.object.type === 'CallExpression') {
    outerToInner.push(cur)
    cur = cur.callee.object
  }
  if (outerToInner.length === 0 || cur === undefined || cur.type !== 'CallExpression') {
    return undefined
  }
  for (const mc of outerToInner) {
    if (mc.callee?.computed === true) return undefined
  }
  return [cur, ...outerToInner.slice().reverse()]
}

/**
 * 链式语句按需展开（纯静态、确定性、幂等）。
 *
 * 变换规则：
 * 1. 顶层语句位链逐环节拆分，一个函数调用独立一行——
 *    `let f = a.b1(...).b2(...).b3(...)` →
 *    `let __c1 = a.b1(...)` / `let __c2 = __c1.b2(...)` / `let f = __c2.b3(...)`；
 * 2. 裸语句链尾环节保持裸调用（`cad.box(1).fillet(0.1)` →
 *    `let __c1 = cad.box(1)` / `__c1.fillet(0.1)`，丢弃语义不变）；
 * 3. 中间环节 temp 命名 `__c<N>`（与用户标识符冲突时递增逃逸），最终结果
 *    绑回原变量名；
 * 4. 源代码同行多语句拆分规范化（每语句独占一行）；语句间注释 / 空行按原文
 *    保留；
 * 5. 表达式位（实参内嵌链）、函数体内链、computed member 首版不展开。
 *
 * @param code .faijs 文本
 * @param _opts 保留位（首版忽略）
 * @returns 展开结果；语法错误时原样透传（`expanded: false`）
 */
export function expandChains(code: string, _opts?: ExpandChainsOptions): ExpandChainsResult {
  if (code.trim() === '') return { code, expanded: false, steps: 0 }
  const program = parseTopLevel(code)
  if (program === undefined) return { code, expanded: false, steps: 0 }

  // temp 命名逃逸：跳过源代码已占用的 __c<N> 标识符。
  const usedTemps = new Set<string>()
  for (const m of code.matchAll(/\b__c(\d+)\b/g)) usedTemps.add(m[0])
  let tempCounter = 1
  const nextTemp = (): string => {
    let name = `__c${tempCounter}`
    tempCounter += 1
    while (usedTemps.has(name)) {
      name = `__c${tempCounter}`
      tempCounter += 1
    }
    return name
  }

  const segments: string[] = []
  let prevEnd = 0
  let changed = false
  let steps = 0

  for (const stmt of program.body) {
    // 产物纪律：与前一语句同行 → 强制换行（丢弃语句间纯空白间隙，保留其余原文）。
    const gap = code.slice(prevEnd, stmt.start)
    if (prevEnd > 0 && !gap.includes('\n')) {
      segments.push('\n', gap.replace(/^[ \t]+/, ''))
      changed = true
    } else {
      segments.push(gap)
    }

    const stmtText = code.slice(stmt.start, stmt.end)
    const semi = /;\s*$/.test(stmtText) ? ';' : ''

    // 顶层语句位链检测：单 declarator 的 let/const/var 声明，或表达式语句。
    let head: SrcNode | undefined
    let binding: string | undefined
    if (stmt.type === 'VariableDeclaration'
      && stmt.declarations !== undefined
      && stmt.declarations.length === 1
      && stmt.declarations[0].id?.type === 'Identifier'
      && stmt.declarations[0].init !== undefined) {
      head = stmt.declarations[0].init
      binding = `let ${stmt.declarations[0].id.name} = `
    } else if (stmt.type === 'ExpressionStatement' && stmt.expression !== undefined) {
      head = stmt.expression
      binding = ''
    }

    let expandedText: string | undefined
    if (stmt.type === 'VariableDeclaration' && (stmt.declarations?.length ?? 0) > 1) {
      const parts = splitVariableDeclaration(stmt)
      const lines: string[] = []
      let anyChain = false
      for (const part of parts) {
        const decl = part.declarations?.[0]
        if (decl === undefined || decl.id?.type !== 'Identifier' || decl.init === undefined) {
          lines.push(`${stmt.kind ?? 'let'} ${code.slice(decl?.start ?? part.start, decl?.end ?? part.end)}`)
          continue
        }
        const headInit = decl.init
        if (isMemberCallOnCall(headInit)) {
          const chain = decomposeChain(headInit)
          if (chain !== undefined) {
            anyChain = true
            const [base, ...memberCalls] = chain
            let prevTemp = nextTemp()
            lines.push(`let ${prevTemp} = ${code.slice(base.start, base.end)}${semi}`)
            for (let i = 0; i < memberCalls.length; i += 1) {
              const mc = memberCalls[i]
              const tail = code.slice(mc.callee?.object?.end ?? mc.start, mc.end)
              if (i < memberCalls.length - 1) {
                const t = nextTemp()
                lines.push(`let ${t} = ${prevTemp}${tail}${semi}`)
                prevTemp = t
              } else {
                lines.push(`let ${decl.id.name} = ${prevTemp}${tail}${semi}`)
              }
            }
            continue
          }
        }
        lines.push(`let ${decl.id.name} = ${code.slice(decl.init.start, decl.init.end)}${semi}`)
      }
      if (anyChain) {
        expandedText = lines.join('\n')
        steps += lines.length
      }
    } else if (head !== undefined && isMemberCallOnCall(head)) {
      const chain = decomposeChain(head)
      if (chain !== undefined) {
        const [base, ...memberCalls] = chain
        let prevTemp = nextTemp()
        const lines: string[] = [`let ${prevTemp} = ${code.slice(base.start, base.end)}${semi}`]
        for (let i = 0; i < memberCalls.length; i += 1) {
          const mc = memberCalls[i]
          const tail = code.slice(mc.callee?.object?.end ?? mc.start, mc.end)
          if (i < memberCalls.length - 1) {
            const t = nextTemp()
            lines.push(`let ${t} = ${prevTemp}${tail}${semi}`)
            prevTemp = t
          } else {
            lines.push(`${binding}${prevTemp}${tail}${semi}`)
          }
        }
        expandedText = lines.join('\n')
        steps += lines.length
      }
    }

    if (expandedText !== undefined) {
      segments.push(expandedText)
      changed = true
    } else {
      segments.push(stmtText)
    }
    prevEnd = stmt.end
  }
  segments.push(code.slice(prevEnd))

  return changed ? { code: segments.join(''), expanded: true, steps } : { code, expanded: false, steps: 0 }
}

/**
 * 检测顶层语句位链的行号列表（供需要逐步节点的宿主提前调用
 * {@link expandChains}；与 {@link expandChains} 同一检测口径：computed member 不计）。
 *
 * 链式语句是默认建模惯用法，`check()` 不对链式语句发任何警告。
 *
 * @param code .faijs 文本
 * @returns 链语句的 1 基行号升序列表；语法错误返回空列表（由 check 期报告）
 */
export function findStatementChains(code: string): number[] {
  if (code.trim() === '') return []
  const program = parseTopLevel(code)
  if (program === undefined) return []
  const lines: number[] = []
  for (const stmt of program.body) {
    let head: SrcNode | undefined
    if (stmt.type === 'VariableDeclaration'
      && stmt.declarations !== undefined
      && stmt.declarations.length === 1
      && stmt.declarations[0].id?.type === 'Identifier'
      && stmt.declarations[0].init !== undefined) {
      head = stmt.declarations[0].init
    } else if (stmt.type === 'ExpressionStatement' && stmt.expression !== undefined) {
      head = stmt.expression
    }
    if (head !== undefined && isMemberCallOnCall(head) && decomposeChain(head) !== undefined) {
      const line = stmt.loc?.start.line
      if (line !== undefined) lines.push(line)
    }
  }
  return lines
}
