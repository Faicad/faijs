/**
 * One-shot root RHS variable bindings for the current op invocation.
 *
 * The stack is pushed only by defineOp for the current invocation; nested
 * argument calls are evaluated before the outer wrapper starts and therefore
 * never observe the outer binding. The binding name is used only to register
 * the export name of the output Shape — never as a runtime topology origin.
 */
import type { Shape } from '../../shape/types'
import { failTopo, isPlainRecord } from './types'
import { isValidVariableName } from './origin-validation'
import { bindShapeVariableName, releaseShapeExportName, shapeByExportName } from './origin'
import { isDerivedJournal } from './origin-guard'
import { journalOfShape } from './shape-journal'
import { clearRootOriginFrames, getRuntimeState } from '../../runtime-state'

/** Root RHS bindings: single name, destructuring map, or ordered outputs. */
export type RootOriginBindings = string | readonly string[] | Readonly<Record<string, string>>

/** R2.2: source/binding-site coordinates attached to one root-call origin frame. */
export interface RootBindingSite {
  readonly scriptSourceId: string
  readonly bindingSiteId: string
  /** False for function-local bindings, which are never registered as export names. */
  readonly topLevel?: boolean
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
 * Resolves the top-level variable name bound to the current op's output, if any.
 * The name is only registered for export; it never becomes a runtime origin.
 * @param outputKey - named output key for multi-output ops.
 * @returns bare variable name or undefined (anonymous output).
 */
export function resolveRootBinding(outputKey?: string): string | undefined {
  const name = bindingsForOutput(currentRootOriginBindings(), outputKey)
  if (name === undefined) return undefined
  if (!isValidVariableName(name)) {
    failTopo('E_TOPO_ORIGIN_INVALID', `invalid variable binding name ${JSON.stringify(name)}`)
  }
  return name
}

/**
 * Resolves the Shape origin for a newly constructed op output and registers its
 * canonical export variable name when the output is bound to a top-level variable.
 * Anonymous outputs return undefined (no-tracking).
 * @param shape - the op's output Shape object.
 * @param outputKey - named output key for multi-output ops.
 * @returns the output Shape as birth origin, or undefined.
 */
/**
 * Returns the birth-layer Shape for a newly constructed op output without
 * registering its export name. Internal journal builders use this so an
 * intermediate unified/replaced Shape cannot claim the statement's export name
 * before the op's final output is known.
 * @param shape - the op's output Shape object.
 * @param outputKey - named output key for multi-output ops.
 * @returns the Shape as birth origin, or undefined when unbound.
 */
export function resolveOpBirthOrigin(shape: Shape, outputKey?: string): Shape | undefined {
  const name = resolveRootBinding(outputKey)
  return name === undefined ? undefined : shape
}

/**
 * Registers the op output Shape as the canonical export-name binding for a root
 * variable, releasing a derives-from Shape that previously held the same name.
 * @param shape - the op's output Shape object.
 * @param outputKey - named output key for multi-output ops.
 * @param inputs - direct op inputs used to verify a legal derived write-back.
 * @returns the Shape as birth origin, or undefined when unbound.
 */
export function resolveOpOriginShape(shape: Shape, outputKey?: string, inputs?: readonly Shape[]): Shape | undefined {
  const name = resolveRootBinding(outputKey)
  if (name === undefined) return undefined
  // Only script top-level bindings own canonical export names; function-local
  // variables produce live Shape-keyed journals but stay unbound for export.
  if (currentRootBindingSite().topLevel !== false) {
    const previous = shapeByExportName(name)
    const opInputs = inputs ?? getRuntimeState().currentOpInputs
    if (previous !== undefined && previous !== shape && opInputs !== undefined) {
      const ownerJournal = journalOfShape(previous)
      const derives = opInputs.some(
        (input) => input === previous || isDerivedJournal(ownerJournal, journalOfShape(input)),
      )
      if (derives) releaseShapeExportName(previous)
    }
    bindShapeVariableName(shape, name)
  }
  return shape
}

/**
 *  Resets the binding stack (test / error recovery).
 */
export function resetRootOriginBindings(): void {
  stack.length = 0
  siteStack.length = 0
  clearRootOriginFrames()
}
