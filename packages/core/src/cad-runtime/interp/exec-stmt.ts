/**
 * exec-stmt — statement execution for the AST interpreter.
 *
 * Block semantics intentionally mirror the vm backend's hoistBlockText (R-5
 * v1): there are NO nested scopes for let/const inside blocks — every
 * declaration writes through to the persistent ctx. Closures created inside
 * blocks therefore capture the shared ctx binding, exactly as the vm path
 * does.
 *
 * Local function declarations inside blocks become InterpClosure values in a
 * function-local env (the vm path's text rewrite cannot express them; the
 * corpus does not exercise them — interpreter picks the sane behavior).
 *
 * The positional+named call ABI (§3.4/§3.6, splitPositionalOptions) is
 * implemented in InterpClosure.call — user functions are invoked through it
 * by evalExpr's CallExpression path.
 *
 * 2026-12-11 control-flow narrowing: loops (for/for-in/for-of/while/do-while),
 * switch, try/catch/finally, throw, labeled statements and break/continue are
 * rejected everywhere by extractMetadata's assertNoBannedControlFlow; their
 * interpreter cases (and the Break/Continue unwind signals) were removed.
 * Only if/blocks/expressions/declarations/return remain executable.
 */
import type { ASTNode } from '../exec-backend'
import { InterpEnv, type InterpState } from './env'
import { InterpClosure } from './closure'
import { ReturnSignal } from './signals'
import { evalExpr } from './eval-expr'

function unsupported(node: ASTNode): never {
  throw new Error(`E_UNSUPPORTED_SYNTAX: statement ${node?.type} is not supported by the interpreter backend`)
}

/**
 * Execute a statement list. Returns when a signal unwinds (caller catches).
 * @param body - statement AST nodes to execute in order.
 * @param env - current lexical environment.
 * @param state - shared interpreter state.
 */
export async function execBody(body: ASTNode[], env: InterpEnv, state: InterpState): Promise<void> {
  // 顶层函数声明提升（2026-11-02，与 vm 后端对齐）：JS 的 function 声明是
  // hoisted——调用出现在定义之前也应解析到函数绑定。vm 后端函数体是原生 JS
  // （引擎天然 hoist）；interp 顺序执行在定义前的调用会拿到未绑定名 → 解析到
  // ctx 报 "__ctx.<name> is not a function"。这里先预注册本层顶层 function 声明，
  // 顺序执行遇 FunctionDeclaration 再 assign 同值（幂等，无害）。
  for (const stmt of body) {
    if (stmt.type === 'FunctionDeclaration' && stmt.id?.type === 'Identifier') {
      env.assign(stmt.id.name, new InterpClosure(stmt, env))
    }
  }
  for (const stmt of body) {
    await execStmt(stmt, env, state)
  }
}

/**
 * Execute one AST statement node.
 * @param node - statement AST node.
 * @param env - current lexical environment.
 * @param state - shared interpreter state.
 */
export async function execStmt(node: ASTNode, env: InterpEnv, state: InterpState): Promise<void> {
  switch (node.type) {
    case 'VariableDeclaration': {
      for (const d of node.declarations ?? []) {
        await execDeclarator(d, env, state)
      }
      return
    }
    case 'ExpressionStatement':
      await evalExpr(node.expression, env, state)
      return
    case 'BlockStatement':
      await execBody(node.body ?? [], env, state) // no new scope (R-5 v1)
      return
    case 'FunctionDeclaration': {
      const name = node.id?.name
      if (!name) unsupported(node)
      env.assign(name, new InterpClosure(node, env))
      return
    }
    case 'IfStatement': {
      if (await evalExpr(node.test, env, state)) {
        await execStmt(node.consequent, env, state)
      } else if (node.alternate) {
        await execStmt(node.alternate, env, state)
      }
      return
    }
    case 'ReturnStatement':
      throw new ReturnSignal(node.argument ? await evalExpr(node.argument, env, state) : undefined)
    case 'EmptyStatement':
      return
    default:
      unsupported(node)
  }
}

async function execDeclarator(d: ASTNode, env: InterpEnv, state: InterpState): Promise<void> {
  const init = d?.init ? await evalExpr(d.init, env, state) : undefined
  if (d?.id?.type === 'ObjectPattern') {
    for (const prop of d.id.properties ?? []) {
      if (prop.type !== 'Property') unsupported(prop)
      const key = prop.key?.type === 'Identifier' ? prop.key.name : String(prop.key?.value)
      const bind = prop.value?.type === 'Identifier' ? prop.value.name : null
      if (bind === null) unsupported(prop)
      env.assign(bind, (init as Record<string, unknown>)?.[key])
    }
    return
  }
  if (d?.id?.type === 'ArrayPattern') {
    let i = 0
    for (const el of d.id.elements ?? []) {
      if (el?.type === 'Identifier') env.assign(el.name, (init as unknown[])?.[i])
      else if (el !== null) unsupported(el)
      i++
    }
    return
  }
  if (d?.id?.type === 'Identifier') {
    env.assign(d.id.name, init)
    return
  }
  unsupported(d)
}
