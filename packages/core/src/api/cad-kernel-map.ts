/**
 * cad-kernel-map — single authoritative kernel tag for every `cad` namespace
 * member (`'common' | 'occt' | 'smlib'`) and the `partial` flag for ops only
 * partially supported on smlib.
 *
 * The map is derived from the static symbol table plus the generated override
 * ledger (`engine-namespaces.generated.ts`). No member is left untagged:
 * omission is not a synonym for "neutral on all engines".
 */

import symbolTable from '../lang/symbol-table.generated'
import { CAD_KERNEL_OVERRIDES, type CadKernelEntry } from './engine-namespaces.generated'

/** Backend family a cad op is allowed to run on. */
export type CadKernelTag = 'common' | 'occt' | 'smlib'

const table = new Map<string, CadKernelEntry>()
for (const name of Object.keys(symbolTable)) {
  table.set(name, CAD_KERNEL_OVERRIDES[name] ?? { kernel: 'common' })
}
for (const [name, entry] of Object.entries(CAD_KERNEL_OVERRIDES)) {
  if (!table.has(name)) table.set(name, entry)
}

/** Every cad member's kernel tag (including partial flags when present). */
export const CAD_KERNEL_MAP: Readonly<Record<string, CadKernelEntry>> = Object.freeze(
  Object.fromEntries([...table.entries()].sort(([a], [b]) => a.localeCompare(b))),
)

/**
 * Look up the kernel tag for a cad op name.
 *
 * @param name - the cad member name (e.g. `'filletVariable'`).
 * @returns the kernel entry, or `undefined` when the name is not a cad member.
 */
export function cadKernelOf(name: string): CadKernelEntry | undefined {
  return table.get(name)
}

/** Names of cad members tagged as OCCT-only. */
export const CAD_OCCT_ONLY_MEMBERS: readonly string[] = Object.freeze(
  [...table.entries()].filter(([, v]) => v.kernel === 'occt').map(([k]) => k).sort(),
)

/** Names of cad members tagged `partial` (partially supported on smlib). */
export const CAD_PARTIAL_MEMBERS: readonly string[] = Object.freeze(
  [...table.entries()].filter(([, v]) => v.partial === true).map(([k]) => k).sort(),
)