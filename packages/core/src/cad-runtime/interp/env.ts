/**
 * env — scope/binding resolution for the AST interpreter.
 *
 * Env kinds (design D1/D2):
 * - root: the persistent ctx IS the variable container — reads resolve ctx,
 *   writes go to ctx (block-level const/let included, R-5 semantics per D1).
 * - function: params + function-local let/const, plus call-time READ access to
 *   top-level ctx variables/functions (constraint 1 contract — matches the vm
 *   backend's injected `let { ... } = __ctx` destructuring). Writes stay
 *   local (assign): function bodies never modify top-level variables.
 * - overlay: catch-clause scope — local vars, reads fall through to parent,
 *   writes stay local (matches the vm path where the catch param is a plain
 *   function-scope binding, not hoisted to ctx).
 *
 * Root identifier resolution order (matches hoistText: declared/ctx names are
 * rewritten to `__ctx.<name>`, so ctx wins over ns): overlay vars → ctx →
 * namespace bindings → S4 safe globals → ReferenceError.
 * Function env: vars → parent function vars → ctx → ns → globals (ctx reads
 * are call-time; ctx writes from function bodies land in local vars).
 */
import type { ExecHost, ASTNode } from '../exec-backend'
import { S4_SAFE_GLOBALS } from '../../lang/security-scanner'
import { getRuntimeState } from '../../runtime-state'

/** Where a resolved identifier binding lives. */
export type BindingWhere = 'ns' | 'ctx' | 'global' | 'local'

/** Result of resolving an identifier: its scope kind and current value. */
export interface ResolvedBinding {
  where: BindingWhere
  value: unknown
}

/**
 * Interpreter-wide state shared by all eval/exec calls within one unit run.
 * `evalExpr`/`execBody` are wired by the backend (lazily, to keep the module
 * graph acyclic: eval-expr → closure, exec-stmt → eval-expr, closure → state).
 */
export interface InterpState {
  host: ExecHost
  /** current closure recursion depth (guard against stack blowout) */
  depth: number
  /** maximum closure recursion depth before E_EXEC_LIMIT */
  maxDepth: number
  /** expression evaluator (wired by the backend) */
  evalExpr: (node: ASTNode, env: InterpEnv) => Promise<unknown>
  /** statement-list executor (wired by the backend) */
  execBody: (body: ASTNode[], env: InterpEnv) => Promise<unknown>
  /** Root RHS call node for the current unit (origin context boundary). */
  rootCallNode?: ASTNode
  /** Root RHS variable bindings for the current unit. */
  rootOriginBindings?: string | readonly string[] | Readonly<Record<string, string>>
  /** R2.3: AST binding-site coordinates for the current unit's root call. */
  rootBindingSite?: { readonly scriptSourceId: string; readonly bindingSiteId: string }
}

/**
 * Lexical environment for one scope level of the AST interpreter.
 * See module doc for the root/function/overlay semantics (D1/D2).
 */
export class InterpEnv {
  /** local bindings (function params/locals, catch params, for-in/of vars) */
  readonly vars = new Map<string, unknown>()

  constructor(
    readonly kind: 'root' | 'function' | 'overlay',
    private readonly ctx: Record<string, unknown>,
    private readonly ns: Record<string, unknown>,
    /** enclosing function env (closures only; never crosses into a root env — D2) */
    private readonly parent?: InterpEnv,
  ) {}

  /**
   * 创建子块级作用域：只写局部 vars，读沿 parent 链穿透到 ctx/ns/globals。
   * 服务受控块体箭头的同步求值（对齐 vm 的 const/let 块作用域）。
   * @returns 以本环境为 parent 的新子环境。
   */
  child(): InterpEnv {
    return new InterpEnv('overlay', this.ctx, this.ns, this)
  }

  /**
   * True when `name` is a namespace binding.
   * @param name - identifier to test.
   * @returns true when the namespaces record owns `name`.
   */
  hasNs(name: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.ns, name)
  }

  /**
   * Resolve an identifier through vars → parent vars → ctx → ns → S4 globals.
   * Function envs read top-level ctx bindings at call time (constraint 1);
   * writes from function envs never reach ctx (see assign).
   * @param name - identifier to resolve.
   * @returns the binding, or undefined when unresolvable (caller throws ReferenceError).
   */
  lookup(name: string): ResolvedBinding | undefined {
    if (this.vars.has(name)) return { where: 'local', value: this.vars.get(name) }
    let p = this.parent
    while (p) {
      if (p.vars.has(name)) return { where: 'local', value: p.vars.get(name) }
      p = p.parent
    }
    if (Object.prototype.hasOwnProperty.call(this.ctx, name)) {
      return { where: 'ctx', value: this.ctx[name] }
    }
    if (this.hasNs(name)) {
      return { where: 'ns', value: (this.ns as Record<string, unknown>)[name] }
    }
    if (S4_SAFE_GLOBALS.has(name)) {
      const ctxGlobals = getRuntimeState().scriptGlobals
      const value =
        ctxGlobals && Object.prototype.hasOwnProperty.call(ctxGlobals, name)
          ? ctxGlobals[name]
          : (globalThis as Record<string, unknown>)[name]
      return { where: 'global', value }
    }
    return undefined
  }

  /**
   * Write a variable: function/overlay envs stay local; the root env writes
   * through to the persistent ctx (D1). Namespace bindings are read-only.
   * @param name - identifier to write.
   * @param value - value to store.
   */
  assign(name: string, value: unknown): void {
    if (this.kind === 'function' || this.kind === 'overlay' || this.vars.has(name)) {
      // function bodies never write ctx (D2); overlay writes stay local
      if (this.hasNs(name) && !this.vars.has(name)) {
        throw new Error(`E_NS_ASSIGN: cannot assign to namespace binding "${name}"`)
      }
      this.vars.set(name, value)
      return
    }
    if (this.hasNs(name)) {
      throw new Error(`E_NS_ASSIGN: cannot assign to namespace binding "${name}"`)
    }
    // root env: writes go to the persistent ctx (D1)
    this.ctx[name] = value
  }
}
