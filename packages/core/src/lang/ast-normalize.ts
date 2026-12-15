/**
 * Shared AST normalization helpers.
 *
 * Multi-declarator `const a = 1, b = a + 1` statements are split into one
 * VariableDeclaration per declarator so every downstream consumer (direct
 * executor, chain expansion, diagnostics) follows the same sequential
 * single-declarator semantics.
 */

/** Minimal structural view used by the normalizer (acorn-compatible). */
export interface SplitAstNode {
  type?: string
  kind?: string
  start?: number
  end?: number
  loc?: { start?: { line?: number; column?: number }; end?: { line?: number; column?: number } }
  declarations?: SplitAstNode[]
}

/**
 * Split one VariableDeclaration with multiple declarators into sequential
 * single-declarator nodes. Non-declarations and single-declarator nodes are
 * returned unchanged. Each generated node keeps the declarator's own
 * `start`/`end`/`loc` when present (otherwise the original node's location),
 * so diagnostics keep pointing at the exact declarator.
 *
 * @param node - AST node to normalize.
 * @returns Array of one or more nodes in source order.
 */
export function splitVariableDeclaration<T extends SplitAstNode>(node: T): T[] {
  if (!node || node.type !== 'VariableDeclaration') return [node]
  const declarations = node.declarations
  if (!Array.isArray(declarations) || declarations.length <= 1) return [node]
  return declarations.map((decl) => ({
    ...node,
    start: decl.start ?? node.start,
    end: decl.end ?? node.end,
    loc: decl.loc ?? node.loc,
    declarations: [decl],
  })) as T[]
}