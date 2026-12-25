/**
 * closure — InterpClosure, the interpreter's function object.
 *
 * Corresponds to the vm backend's `__ctx.<name> = async function <name>(...)`
 * hoisting: every user function becomes an async callable stored in ctx.
 * Visible bindings inside the body = params + namespace bindings + S4 safe
 * globals + top-level ctx variables/functions (constraint 1: call-time reads;
 * writes stay local per env.assign) + enclosing function locals for nested
 * closures (D3 lexical capture).
 *
 * Module-graph note: this file must NOT import eval-expr/exec-stmt (they
 * import this file); body execution goes through the lazily wired
 * state.evalExpr / state.execBody.
 */
import type { ASTNode } from '../exec-backend'
import { isSimplePattern } from '../../lang/arrow-patterns'
import { InterpEnv, type InterpState } from './env'
import { ReturnSignal } from './signals'

/**
 * An interpreter-created user function value (FunctionDeclaration /
 * FunctionExpression / ArrowFunctionExpression). Corresponds to the vm
 * backend's `__ctx.<name> = async function <name>(...)` hoisted closure.
 */
export class InterpClosure {
  constructor(
    /** FunctionDeclaration / FunctionExpression / ArrowFunctionExpression node */
    private readonly node: ASTNode,
    /** defining env (lexical parent for nested closures; root env → dropped) */
    private readonly defEnv: InterpEnv,
  ) {}

  /**
   * Invoke the closure with positional args.
   * @param args - evaluated call arguments (positional; params ABI §3.4).
   * @param state - shared interpreter state (recursion guard, wired evaluators).
   * @returns the returned value (undefined for a plain body end).
   */
  async call(args: unknown[], state: InterpState): Promise<unknown> {
    if (++state.depth > state.maxDepth) {
      state.depth--
      throw new Error(`E_EXEC_LIMIT: closure recursion depth exceeded (${state.maxDepth})`)
    }
    try {
      // ctx/ns come from the CALL-time host (registerLib hot-update safe);
      // the parent chain carries only lexical function locals (D3).
      const env = new InterpEnv(
        'function',
        state.host.ctx,
        state.host.namespaces,
        this.defEnv.kind === 'root' ? undefined : this.defEnv,
      )
      const params = (this.node.params ?? []).map((p: ASTNode) =>
        p?.type === 'Identifier' ? p.name : null,
      )
      for (const p of params) {
        if (p === null) {
          throw new Error('E_UNSUPPORTED_SYNTAX: non-identifier function parameters are not supported')
        }
      }
      params.forEach((p: string, i: number) => env.vars.set(p, args[i]))
      // Named function expression self-binding (matches the vm path, where
      // transformFunction emits `__ctx.<name> = async function <name>(...)` —
      // the function name inside the body binds to the function itself).
      if (this.node.id?.name) {
        env.vars.set(this.node.id.name, this)
      }
      if (this.node.body?.type === 'BlockStatement') {
        try {
          await state.execBody(this.node.body.body ?? [], env)
        } catch (e) {
          if (e instanceof ReturnSignal) return e.value
          throw e
        }
        return undefined
      }
      // arrow with expression body
      return await state.evalExpr(this.node.body, env)
    } finally {
      state.depth--
    }
  }

  /**
   * 把「纯数据箭头」暴露成**同步**的原生 JS 函数。
   *
   * 为什么需要它：原生数组方法（`Array.prototype.map/filter/some/…`）是同步调用回调的，
   * 而 {@link call} 是 async——把闭包原样交给原生方法只会得到
   * `TypeError: … is not a function`（被调用的是闭包对象，不是函数）。
   * 静态面（`isExprWhitelistInner`）已把实参箭头限制成"纯数据"：表达式体或受控块体、
   * 标识符或简单解构形参、体内仅允许白名单同步纯调用，因此这里可以**同步**求值，
   * 与 vm 后端发射的真箭头行为一致。
   *
   * @param state - 共享解释器状态（取 ctx / 命名空间 / 全局）。
   * @returns 可直接交给原生方法的函数。
   * @throws 体/形参不是受控形态时（静态面本应先拒，这里是兜底）。
   */
  toSyncFunction(state: InterpState): (...args: unknown[]) => unknown {
    const node = this.node
    const body = node.body
    if (!body) {
      throw new Error('E_UNSUPPORTED_SYNTAX: missing body in data arrow')
    }
    const params = (node.params ?? []) as ASTNode[]
    if (!params.every(isSimplePattern)) {
      throw new Error('E_UNSUPPORTED_SYNTAX: unsupported arrow parameter pattern in data arrow')
    }
    return (...args: unknown[]) => {
      const env = new InterpEnv(
        'function',
        state.host.ctx,
        state.host.namespaces,
        this.defEnv.kind === 'root' ? undefined : this.defEnv,
      )
      params.forEach((p, i) => bindSimpleArrowParam(env, p, args[i]))
      if (node.id?.name) env.vars.set(node.id.name, this)
      if (body.type === 'BlockStatement') {
        try {
          evalDataStmts(body.body ?? [], env, state)
        } catch (e) {
          if (e instanceof ReturnSignal) return e.value
          throw e
        }
        return undefined
      }
      return evalDataExpr(body, env, state)
    }
  }
}

/**
 * 同步求值受控块体语句序列（const/let、return、纯表达式语句、if/else）。
 * 每个块创建子 InterpEnv（`child()`），只写局部 vars、读穿透 ctx/ns/globals；
 * `ReturnSignal` 只在 toSyncFunction 的同步闭包边界捕获，不越出原生数组方法。
 */
function evalDataStmts(stmts: ASTNode[], env: InterpEnv, state: InterpState): void {
  const blockEnv = env.child()
  for (const stmt of stmts ?? []) {
    switch (stmt?.type) {
      case 'VariableDeclaration': {
        for (const d of stmt.declarations ?? []) {
          const v = d.init ? evalDataExpr(d.init, blockEnv, state) : undefined
          blockEnv.vars.set(String(d.id.name), v)
        }
        break
      }
      case 'ReturnStatement':
        throw new ReturnSignal(stmt.argument ? evalDataExpr(stmt.argument, blockEnv, state) : undefined)
      case 'ExpressionStatement':
        evalDataExpr(stmt.expression, blockEnv, state)
        break
      case 'IfStatement': {
        const cond = evalDataExpr(stmt.test, blockEnv, state)
        if (cond) {
          evalDataStmts(stmt.consequent?.body ?? [], blockEnv, state)
        } else if (stmt.alternate) {
          if (stmt.alternate.type === 'IfStatement') {
            evalDataStmts([stmt.alternate], blockEnv, state)
          } else if (stmt.alternate.type === 'BlockStatement') {
            evalDataStmts(stmt.alternate.body ?? [], blockEnv, state)
          }
        }
        break
      }
      default:
        throw new Error(`E_UNSUPPORTED_SYNTAX: ${String(stmt?.type)} in data arrow block`)
    }
  }
}

/**
 * 按 JS 原生解构语义把单个实参绑定到简单形参模式（仅服务 `toSyncFunction`，
 * 不放宽 {@link InterpClosure.call} 的本机函数形参约束）。
 *
 * - 每层的 ObjectPattern / ArrayPattern 先判 null/undefined 抛 TypeError（对齐 JS）；
 * - 缺键 / 短数组 / 数组空洞给 undefined；若嵌套子模式拿到 undefined 则在下一层抛 TypeError。
 */
function bindSimpleArrowParam(env: InterpEnv, pattern: ASTNode, value: unknown): void {
  if (!isSimplePattern(pattern)) {
    throw new Error('E_UNSUPPORTED_SYNTAX: unsupported arrow parameter pattern in data arrow')
  }
  switch (pattern.type) {
    case 'Identifier':
      env.vars.set(String(pattern.name), value)
      return
    case 'ObjectPattern': {
      if (value === null || value === undefined) {
        throw new TypeError(`Cannot destructure property of ${String(value)}`)
      }
      for (const prop of (pattern.properties ?? []) as ASTNode[]) {
        const key = prop.key?.type === 'Identifier' ? String(prop.key.name) : String(prop.key.value)
        bindSimpleArrowParam(env, prop.value, (value as Record<string, unknown>)[key])
      }
      return
    }
    case 'ArrayPattern': {
      if (value === null || value === undefined) {
        throw new TypeError(`Cannot destructure property of ${String(value)}`)
      }
      const arr = value as unknown[]
      const elements = (pattern.elements ?? []) as (ASTNode | null)[]
      for (let i = 0; i < elements.length; i++) {
        const el = elements[i]
        if (el !== null && el !== undefined) bindSimpleArrowParam(env, el, arr[i])
      }
      return
    }
    default:
      throw new Error('E_UNSUPPORTED_SYNTAX: unsupported arrow parameter pattern in data arrow')
  }
}

/**
 * 同步求值「纯数据表达式」（箭头体的受限子集）。
 *
 * 覆盖范围：字面量 / 标识符 / 一元 / 二元 / 逻辑 / 条件 / 数组 / 对象 / 成员访问 /
 * 模板 / 链式 / 同步调用 / 嵌套纯数据箭头。**不含 await**——那正是它能同步求值的原因；
 * op 实参里的箭头由静态白名单限制为仅白名单纯调用（`isExprWhitelistInner`），这里的调用
 * 分支同时服务顶层语句中由直接执行器提升的真 JS 箭头。
 *
 * @param node - 表达式 AST。
 * @param env - 箭头调用时的词法环境（形参已绑好）。
 * @param state - 共享状态（嵌套箭头需要）。
 * @returns 求值结果。
 */
function evalDataExpr(node: ASTNode, env: InterpEnv, state: InterpState): unknown {
  switch (node.type) {
    case 'Literal':
      return node.value
    case 'Identifier': {
      const b = env.lookup(String(node.name))
      if (b === undefined) throw new ReferenceError(`${String(node.name)} is not defined`)
      return b.value
    }
    case 'UnaryExpression': {
      const v = evalDataExpr(node.argument, env, state)
      switch (node.operator) {
        case '!':
          return !v
        case '-':
          return -(v as number)
        case '+':
          return +(v as number)
        case 'typeof':
          return typeof v
        case 'void':
          return undefined
        default:
          throw new Error(`E_UNSUPPORTED_SYNTAX: unary ${String(node.operator)} in data arrow`)
      }
    }
    case 'BinaryExpression':
      return applyBinary(
        String(node.operator),
        evalDataExpr(node.left, env, state),
        evalDataExpr(node.right, env, state),
      )
    case 'LogicalExpression': {
      const l = evalDataExpr(node.left, env, state)
      if (node.operator === '&&') return l ? evalDataExpr(node.right, env, state) : l
      if (node.operator === '||') return l ? l : evalDataExpr(node.right, env, state)
      return l ?? evalDataExpr(node.right, env, state)
    }
    case 'ConditionalExpression':
      return evalDataExpr(node.test, env, state)
        ? evalDataExpr(node.consequent, env, state)
        : evalDataExpr(node.alternate, env, state)
    case 'ArrayExpression':
      return (node.elements as ASTNode[]).map((el) => (el ? evalDataExpr(el, env, state) : undefined))
    case 'ObjectExpression': {
      const out: Record<string, unknown> = {}
      for (const prop of node.properties as ASTNode[]) {
        if (prop?.type !== 'Property') continue
        const key = prop.key?.type === 'Identifier' ? String(prop.key.name) : String(prop.key?.value)
        out[key] = prop.shorthand
          ? evalDataExpr(prop.key, env, state)
          : evalDataExpr(prop.value, env, state)
      }
      return out
    }
    case 'MemberExpression': {
      const obj = evalDataExpr(node.object, env, state) as Record<string | symbol, unknown> | null
      const key = node.computed ? evalDataExpr(node.property, env, state) : node.property.name
      if (obj === null || obj === undefined) throw new TypeError(`Cannot read properties of ${obj}`)
      return obj[key as string]
    }
    case 'ChainExpression':
      return evalDataExpr(node.expression, env, state)
    case 'CallExpression': {
      // 顶层语句里的箭头不走静态白名单（那是 op 实参的口径），体里可以调用同步函数：
      // 捕获的箭头变量（`[10].map(q => fn(q))`）、`Math.abs`、字符串方法等。vm 后端发射
      // 的是真 JS 箭头，天然支持；interp 原先没有这个分支，同一脚本只在 interp 报
      // `E_UNSUPPORTED_SYNTAX: CallExpression in data arrow`（两后端分叉）。
      const callee = node.callee
      let fn: unknown
      let thisArg: unknown
      if (callee?.type === 'MemberExpression') {
        const obj = evalDataExpr(callee.object, env, state)
        if (obj === null || obj === undefined) throw new TypeError(`Cannot read properties of ${obj}`)
        const key = callee.computed ? evalDataExpr(callee.property, env, state) : callee.property.name
        fn = (obj as Record<string, unknown>)[key as string]
        thisArg = obj
      } else {
        fn = evalDataExpr(callee, env, state)
        thisArg = undefined
      }
      if (typeof fn !== 'function') throw new TypeError('expression is not a function')
      const args = ((node.arguments ?? []) as ASTNode[]).map((a) => evalDataExpr(a, env, state))
      return (fn as (...a: unknown[]) => unknown).apply(thisArg, args)
    }
    case 'TemplateLiteral': {
      const quasis = node.quasis ?? []
      const exprs = node.expressions ?? []
      let out = ''
      for (let i = 0; i < quasis.length; i++) {
        out += quasis[i].value.cooked ?? quasis[i].value.raw ?? ''
        if (i < exprs.length) out += String(evalDataExpr(exprs[i], env, state))
      }
      return out
    }
    case 'ArrowFunctionExpression':
    case 'FunctionExpression':
      return new InterpClosure(node, env).toSyncFunction(state)
    default:
      throw new Error(
        `E_UNSUPPORTED_SYNTAX: ${String(node.type)} in data arrow (only pure data expressions are allowed)`,
      )
  }
}

/** 二元运算（按 JS 语义；`in` / `instanceof` 不在纯数据子集内）。 */
function applyBinary(op: string, l: unknown, r: unknown): unknown {
  switch (op) {
    case '+':
      return (l as number) + (r as number)
    case '-':
      return (l as number) - (r as number)
    case '*':
      return (l as number) * (r as number)
    case '/':
      return (l as number) / (r as number)
    case '%':
      return (l as number) % (r as number)
    case '**':
      return (l as number) ** (r as number)
    case '<':
      return (l as number) < (r as number)
    case '<=':
      return (l as number) <= (r as number)
    case '>':
      return (l as number) > (r as number)
    case '>=':
      return (l as number) >= (r as number)
    case '==':
    case '===':
      return l === r
    case '!=':
    case '!==':
      return l !== r
    case '&':
      return (l as number) & (r as number)
    case '|':
      return (l as number) | (r as number)
    case '^':
      return (l as number) ^ (r as number)
    case '<<':
      return (l as number) << (r as number)
    case '>>':
      return (l as number) >> (r as number)
    default:
      throw new Error(`E_UNSUPPORTED_SYNTAX: operator ${op} in data arrow`)
  }
}
