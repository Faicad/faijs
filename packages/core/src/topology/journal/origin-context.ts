/**
 * One-shot root RHS origin bindings and explicit originKey resolution.
 *
 * The stack is pushed only by defineOp for the current invocation; nested
 * argument calls are evaluated before the outer wrapper starts and therefore
 * never observe the outer binding.
 */
import type { FeatureOrigin } from './types'
import { failTopo, isPlainRecord } from './types'
import { assertValidOriginKey, isValidVariableName } from './origin'
import { clearRootOriginFrames } from '../../runtime-state'

/** Root RHS bindings: single name, destructuring map, or ordered outputs. */
export type RootOriginBindings = string | readonly string[] | Readonly<Record<string, string>>

/** R2.2: source/binding-site coordinates attached to one root-call origin frame. */
export interface RootBindingSite {
  readonly scriptSourceId: string
  readonly bindingSiteId: string
}

const DEFAULT_BINDING_SITE: RootBindingSite = { scriptSourceId: 'default', bindingSiteId: 'unknown' }
const siteStack: Array<RootBindingSite | undefined> = []
const stack: Array<RootOriginBindings | undefined> = []

/**
 * Pushes the AST binding-site coordinates for one root call.
 * @param site - scriptSourceId + bindingSiteId.
 */
export function pushRootBindingSite(site: RootBindingSite | undefined): void {
  siteStack.push(site)
}

/**
 * Pops the current AST binding-site frame.
 */
export function popRootBindingSite(): void {
  siteStack.pop()
}

/**
 * Returns the current AST binding-site coordinates (default for direct unit calls).
 * @returns RootBindingSite
 */
export function currentRootBindingSite(): RootBindingSite {
  return siteStack[siteStack.length - 1] ?? DEFAULT_BINDING_SITE
}

/**
 *  Pushes root bindings for one op invocation.
 * @param bindings - bindings value.
 */
export function pushRootOriginBindings(bindings: RootOriginBindings | undefined): void {
  stack.push(bindings)
}

/**
 *  Pops the current op invocation bindings.
 */
export function popRootOriginBindings(): void {
  stack.pop()
}

/**
 *  Returns the current invocation root bindings.
 * @returns RootOriginBindings | undefined
 */
export function currentRootOriginBindings(): RootOriginBindings | undefined {
  return stack[stack.length - 1]
}

/**
 *  Reads a root-origin marker object appended by the VM call rewrite.
 * @param value - value value.
 * @returns RootOriginBindings | undefined
 */
export function readRootOriginMarker(value: unknown): RootOriginBindings | undefined {
  if (!isPlainRecord(value)) return undefined
  const raw = value.__faijsRootOrigin
  if (raw === undefined) return undefined
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw) && raw.every((x) => typeof x === 'string')) return raw as string[]
  if (isPlainRecord(raw)) {
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v !== 'string') return undefined
      out[k] = v
    }
    return out
  }
  return undefined
}

function bindingsForOutput(bindings: RootOriginBindings | undefined, outputKey?: string): string | undefined {
  if (bindings === undefined) return undefined
  if (typeof bindings === 'string') return outputKey === undefined || outputKey === bindings ? bindings : undefined
  if (Array.isArray(bindings)) {
    if (outputKey === undefined) return bindings[0]
    // R2.3: ordinal-indexed multi-output bindings (0-based output ordinal).
    const idx = /^\d+$/.test(outputKey) ? Number(outputKey) : -1
    return idx >= 0 ? bindings[idx] : undefined
  }
  return outputKey !== undefined ? (bindings as Readonly<Record<string, string>>)[outputKey] : Object.values(bindings)[0]
}

/**
 *  Validates an explicit originKey parameter.
 * @param value - value value.
 * @returns string | undefined
 */
export function validateExplicitOriginKey(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') {
    failTopo('E_TOPO_ORIGIN_INVALID', 'originKey must be a string')
  }
  assertValidOriginKey(value)
  return value
}

/**
 * Resolves the durable origin for new roles of the current op output.
 * @param outputKey - named output key for multi-output ops.
 * @param explicit - explicit originKey from op options/params.
 * @returns var:<binding>, explicit originKey, or undefined (anonymous).
 */
export function resolveOpOrigin(outputKey?: string, explicit?: unknown): FeatureOrigin | undefined {
  const explicitKey = validateExplicitOriginKey(explicit)
  if (explicitKey !== undefined) return explicitKey
  const name = bindingsForOutput(currentRootOriginBindings(), outputKey)
  if (name === undefined) return undefined
  if (!isValidVariableName(name)) {
    failTopo('E_TOPO_ORIGIN_INVALID', `invalid variable binding name ${JSON.stringify(name)}`)
  }
  return `var:${name}`
}

/**
 *  Resets the binding stack (test / error recovery).
 */
export function resetRootOriginBindings(): void {
  stack.length = 0
  siteStack.length = 0
  clearRootOriginFrames()
}