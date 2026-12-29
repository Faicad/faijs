/**
 * Test-only Shape origin factory for topology journal unit tests.
 *
 * Runtime `FeatureOrigin` is the Shape object itself; tests construct
 * identity-registered Shapes with a live birth journal so they can stand in for
 * script top-level Shape variables without a geometry kernel.
 */
import type { Shape } from '../../../src/shape/types'
import { solid } from '../../../src/shape'
import {
  createBirthJournal,
  type CreateBirthJournalInput,
} from '../../../src/topology/journal/overlay-journal'
import { decodeRole, encodeRole, namedRole } from '../../../src/topology/journal/role'
import type { Role } from '../../../src/topology/journal/types'
import { setJournalOfShape } from '../../../src/topology/journal/shape-journal'
import { bindShapeVariableName, clearShapeExportNames, shapeVariableNameOf } from '../../../src/topology/journal/origin'
import { callWithRootOrigin } from '../../../src/topology/journal/root-origin-call'

function newTrackedShape(input: Omit<CreateBirthJournalInput, 'origin'>): Shape {
  const shape = solid({ positions: new Float32Array(), indices: new Uint32Array() } as unknown as Shape)
  const journal = createBirthJournal({ ...input, origin: shape })
  setJournalOfShape(shape, journal)
  return shape
}

/** Creates a distinct tracked Shape object usable as a runtime TopoKey.origin. */
export function fakeOriginShape(label?: string, exportName?: string): Shape {
  const shape = newTrackedShape({
    faces: [{ role: namedRole(label ?? 'top'), ordinal: 0 }],
  })
  if (exportName !== undefined) bindShapeVariableName(shape, exportName)
  return shape
}

/** Creates a tracked Shape with custom birth roles and an optional canonical export name. */
export function originShapeWithJournal(
  input: Omit<CreateBirthJournalInput, 'origin'> & { readonly exportName?: string },
): Shape {
  const { exportName, ...journalInput } = input
  const shape = newTrackedShape(journalInput)
  if (exportName !== undefined) bindShapeVariableName(shape, exportName)
  return shape
}

/** Creates a map of distinct tracked Shapes keyed by exported variable names. */
export function makeOrigins(...names: readonly string[]): Record<string, Shape> {
  const out: Record<string, Shape> = {}
  for (const name of names) out[name] = fakeOriginShape('top', name)
  return out
}

/** Resets the export-name reverse table between tests (same-name reuse across fresh Shapes). */
export function resetExportNameBindings(): void {
  clearShapeExportNames()
}

/** Resolves exported names to the corresponding Shapes from `makeOrigins`. */
export function resolverOf(origins: Readonly<Record<string, Shape>>): (name: string) => Shape | undefined {
  return (name) => origins[name]
}

/** Converts a Shape name table into a ReadonlyMap for migration options. */
export function originMapOf(origins: Readonly<Record<string, Shape>>): ReadonlyMap<string, Shape> {
  return new Map(Object.entries(origins))
}

/** Encodes a Role for assertions, mapping nested Shape origins to canonical export names. */
export function encodeRoleForTest(role: Role, origins?: Readonly<Record<string, Shape>>): string {
  return encodeRole(role, (origin) => {
    const registered = shapeVariableNameOf(origin)
    if (registered !== undefined) return registered
    if (origins) {
      for (const [name, shape] of Object.entries(origins)) {
        if (shape === origin) return name
      }
    }
    return '<anonymous>'
  })
}

/** Decodes an exported Role JSON string using the given Shape name table. */
export function decodeRoleForTest(text: string, origins: Readonly<Record<string, Shape>> = {}): Role {
  return decodeRole(text, resolverOf(origins))
}

let directOriginSeq = 0

/**
 * Runs a direct API op call with a fresh top-level export-name binding, so the
 * produced Shape carries a real birth journal (the same as a script `let x = ...`).
 * Used by direct-API tests that previously passed explicit `originKey`.
 */
export async function withFreshExportName<T>(fn: () => Promise<T>): Promise<T> {
  const name = `origin_${directOriginSeq++}`
  return await callWithRootOrigin(fn as (...a: unknown[]) => unknown, undefined, [], name) as T
}
