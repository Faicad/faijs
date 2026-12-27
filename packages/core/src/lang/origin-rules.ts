/**
 * R2.5 — zero-dependency static origin rules (lang → zero topology imports).
 *
 * S2 (`E_ORIGIN_MULTI_BIND`): within one lexical scope, a second persistent
 * shape binding point with the same name is rejected with both source lines.
 * Cross-function / cross-block locals are kept in separate scopes so unrelated
 * helpers using the same local name are not killed statically; their runtime
 * merge is guarded by E_TOPO_ORIGIN_REBIND instead.
 */
import type { ParseErrorCode } from './parse-error'

/** One shape-binding site in a lexical scope. */
export interface OriginBindingSite {
  readonly name: string
  readonly line: number
}

/** All shape-binding sites belonging to one lexical scope. */
export interface OriginBindingScope {
  readonly sites: readonly OriginBindingSite[]
}

/** S2 diagnostic with both colliding binding positions. */
export interface OriginMultiBindDiagnostic {
  readonly code: Extract<ParseErrorCode, 'E_ORIGIN_MULTI_BIND'>
  readonly name: string
  readonly firstLine: number
  readonly secondLine: number
}

/**
 * Finds duplicate shape binding names inside each lexical scope.
 * @param scopes - one entry per lexical scope (top-level, function body, block).
 * @returns diagnostics in scope order.
 */
export function findOriginMultiBindings(
  scopes: readonly OriginBindingScope[],
): readonly OriginMultiBindDiagnostic[] {
  const out: OriginMultiBindDiagnostic[] = []
  for (const scope of scopes) {
    const byName = new Map<string, OriginBindingSite[]>()
    for (const site of scope.sites) {
      const list = byName.get(site.name) ?? []
      list.push(site)
      byName.set(site.name, list)
    }
    for (const [name, list] of byName) {
      if (list.length < 2) continue
      const [first, second] = list
      out.push({
        code: 'E_ORIGIN_MULTI_BIND',
        name,
        firstLine: first!.line,
        secondLine: second!.line,
      })
    }
  }
  return out
}

/**
 * Builds the S2 error message carrying both binding positions.
 * @param diag - S2 diagnostic.
 * @returns human-readable message.
 */
export function formatOriginMultiBindMessage(diag: OriginMultiBindDiagnostic): string {
  return `variable "${diag.name}" has multiple persistent shape binding points in one lexical scope (lines ${diag.firstLine} and ${diag.secondLine}); use distinct variable names or a distinct explicit originKey`
}
