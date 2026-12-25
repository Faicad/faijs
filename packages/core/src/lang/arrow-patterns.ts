/**
 * arrow-patterns — 简单解构形参模式的单一事实源（零依赖叶子模块）。
 *
 * 供 metadata-extractor、direct-executor、interp/closure 三方共用：静态白名单、
 * vm 文本发射与 interp 同步绑定必须使用同一套「简单模式」定义和同一套绑定名收集口径，
 * 否则会出现「静态放行但某一后端跑错」的双后端差分。
 *
 * 「简单模式」= Identifier / 可嵌套的 ObjectPattern / ArrayPattern；禁默认值
 * （AssignmentPattern）、rest（RestElement）、计算键、方法/getter/setter；
 * 对象键限 Identifier 或 Literal。数组空洞允许（JS 原生解构语义）。
 */

type ASTNode = any

/**
 * 是否是可安全静态/同步绑定的简单形参模式。
 * @param node 待判定的形参模式 AST 节点。
 * @returns 是标识符或可嵌套的简单对象/数组模式 → true。
 */
export function isSimplePattern(node: ASTNode): boolean {
  if (!node || typeof node !== 'object') return false
  switch (node.type) {
    case 'Identifier':
      return typeof node.name === 'string'
    case 'ObjectPattern':
      return ((node.properties ?? []) as ASTNode[]).every(
        (prop) =>
          prop?.type === 'Property' &&
          !prop.computed &&
          prop.kind === 'init' &&
          prop.method !== true &&
          (prop.key?.type === 'Identifier' || prop.key?.type === 'Literal') &&
          isSimplePattern(prop.value),
      )
    case 'ArrayPattern':
      return ((node.elements ?? []) as ASTNode[]).every((el) => el === null || isSimplePattern(el))
    default:
      return false
  }
}

/**
 * 收集简单模式引入的绑定名（只收 value 的绑定名，绝不收 ObjectPattern 的 key）。
 * @param node 简单形参模式 AST 节点。
 * @param out 收集绑定名的输出集合（原地追加）。
 */
export function collectPatternBindings(node: ASTNode, out: Set<string>): void {
  if (!node || typeof node !== 'object') return
  switch (node.type) {
    case 'Identifier':
      out.add(String(node.name))
      return
    case 'ObjectPattern':
      for (const prop of (node.properties ?? []) as ASTNode[]) {
        if (prop?.type !== 'Property') continue
        collectPatternBindings(prop.value, out)
      }
      return
    case 'ArrayPattern':
      for (const el of (node.elements ?? []) as ASTNode[]) {
        if (el !== null && el !== undefined) collectPatternBindings(el, out)
      }
      return
    default:
      return
  }
}
