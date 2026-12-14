/**
 * keep-statement — `a.keep()` / `a.keepHidden()` / `a.hide()` 的语句形状判定（单一真源）。
 *
 * keep / hide 是**编译期声明**，不是运行时方法：`Shape` 是纯数据接口
 * （`mesh/types.ts`），照常发射调用会得到 `__ctx.a.keep is not a function`。因此两个
 * 地方都要认出同一条语句——语言层（`lang/metadata-extractor.ts` 登记声明）与执行层
 * （`cad-runtime/direct-executor.ts` 让它成为 no-op）——判定只写一份，避免两处漂移。
 *
 * 认的形状：
 * - `CallExpression`，callee 是 `MemberExpression`（非计算属性）；
 * - `object` 是 `Identifier`（receiver 必须是变量，命名空间写法 `cad.keep(a)` 不支持）；
 * - `property` 是 `Identifier`，名为 `keep` / `keepHidden` / `hide`。
 *
 * 三个原语的语义（**正交两位**：kept 恒不被消费，hidden 默认不显示）：
 * | 语句 | kept | hidden |
 * |---|---|---|
 * | `a.keep()` | ✓ | — |
 * | `a.keepHidden()` | ✓ | ✓ |
 * | `a.hide()` | — | ✓ |
 *
 * `hide()` 只改可见性、**不**豁免消费：隐藏不是"冻结"（用户裁决 2026-12-14）。
 *
 * 两档判据：
 * - {@link matchKeepCall} 只认名字（**不**看实参）——语言层用它把
 *   `a.keep(x)` 判成"写错的 keep 语句"并报 `E_STATEMENT`；
 * - {@link matchKeepStatement} 额外要求零实参——执行层用它决定跳过执行。
 */

type ASTNode = any

/** 声明原语（脚本面只认这三个名字）。 */
export type DeclareVerb = 'keep' | 'keepHidden' | 'hide'

/** 命中的声明调用（尚未校验实参个数）。 */
export interface KeepCallMatch {
  /** receiver：被声明的变量名。 */
  target: string
  /** 声明原语。 */
  verb: DeclareVerb
  /** true = 豁免消费（keep / keepHidden）。 */
  kept: boolean
  /** true = 默认不显示（keepHidden / hide）。 */
  hidden: boolean
  /** 实参个数（语言层据此拒绝 `a.keep(x)`）。 */
  argCount: number
}

const VERBS: ReadonlySet<string> = new Set<string>(['keep', 'keepHidden', 'hide'])

/**
 * 判定一个表达式节点是否是 `x.keep(...)` / `x.keepHidden(...)` / `x.hide(...)`
 * 形态的调用。
 *
 * @param expr - `ExpressionStatement.expression`（或任意表达式节点）。
 * @returns 命中时返回 `{ target, verb, kept, hidden, argCount }`；否则 `undefined`。
 */
export function matchKeepCall(expr: ASTNode): KeepCallMatch | undefined {
  if (expr?.type !== 'CallExpression') return undefined
  const callee = expr.callee
  if (callee?.type !== 'MemberExpression') return undefined
  if (callee.computed === true) return undefined
  if (callee.object?.type !== 'Identifier') return undefined
  if (callee.property?.type !== 'Identifier') return undefined
  const prop = callee.property.name as DeclareVerb
  if (!VERBS.has(prop)) return undefined
  return {
    target: callee.object.name,
    verb: prop,
    kept: prop !== 'hide',
    hidden: prop !== 'keep',
    argCount: (expr.arguments ?? []).length,
  }
}

/**
 * 判定是否是**合法的**声明语句（零实参）。
 *
 * @param expr - `ExpressionStatement.expression`（或任意表达式节点）。
 * @returns 命中时返回 `{ target, verb, kept, hidden }`；否则 `undefined`。
 */
export function matchKeepStatement(expr: ASTNode): Omit<KeepCallMatch, 'argCount'> | undefined {
  const m = matchKeepCall(expr)
  if (!m || m.argCount !== 0) return undefined
  const { target, verb, kept, hidden } = m
  return { target, verb, kept, hidden }
}

/**
 * 判定是否是**写成表达式**的声明调用（`cad.subtract(a, b).keep()`、`getA().hide()`）。
 *
 * 声明是编译期语法，不是 `Shape` 上的方法：只有 `Identifier.keep()` 这种语句形状会被
 * 语言层登记。接收者是调用/成员表达式时若放行，脚本会照常发射这次调用，运行期撞
 * `(intermediate value).keep is not a function`——报错里完全看不出"只能写在变量上"。
 * 因此语言层用本判定把它拦成 `E_STATEMENT`，文案直接给出正确写法。
 *
 * @param expr - 任意表达式节点（通常是 `ExpressionStatement.expression`）
 * @returns 命中时返回属性名（`keep` / `keepHidden` / `hide`）；否则 `undefined`
 */
export function matchMisplacedKeepCall(expr: ASTNode): 'keep' | 'keepHidden' | 'hide' | undefined {
  if (expr?.type !== 'CallExpression') return undefined
  const callee = expr.callee
  if (callee?.type !== 'MemberExpression') return undefined
  if (callee.computed === true) return undefined
  if (callee.property?.type !== 'Identifier') return undefined
  const prop = callee.property.name
  if (!VERBS.has(prop)) return undefined
  // 合法形态由 matchKeepCall 处理；这里只认"接收者不是变量"的那一类。
  if (callee.object?.type === 'Identifier') return undefined
  return prop as 'keep' | 'keepHidden' | 'hide'
}