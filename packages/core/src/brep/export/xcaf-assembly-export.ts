/**
 * XCAF assembly STEP export — the write-side counterpart of
 * `importAssemblyFromStep` in `occt-kernel/occtKernel.ts`.
 *
 * A flat list of already-placed part shapes is exported as a real XCAF assembly
 * (root product + one named/coloured component per entry) so STEP readers that
 * inspect assembly structure (e.g. CadQuery `Assembly.importStep`) recognise it
 * as an assembly rather than a single compound.
 *
 * Placement is expected to be baked into each entry's geometry; components are
 * emitted at identity locations under the assembly root.
 */
import type { ShapeHandle, XCAFDocument } from 'occt-wasm'
import { initOcctWasmForExport } from '../brep-ops'
import { faijsError } from '../../api/faijs-error'

/** One component of the exported XCAF assembly. */
export interface XcafAssemblyEntry {
  /** BREP handle of the already-placed part geometry. */
  readonly handle: ShapeHandle
  /** Component product name written to the STEP file. */
  readonly name: string
  /** Optional RGB colour in 0..1 range. */
  readonly color?: readonly [number, number, number]
}

/** Options for {@link exportAssemblyToStep}. */
export interface XcafAssemblyExportOptions {
  /** Root assembly product name (default `'assembly'`). */
  readonly name?: string
  /** Mark the root as an assembly label (default true). */
  readonly assembly?: boolean
}

/**
 * Export a flat list of part shapes as an XCAF assembly STEP text.
 *
 * @param entries - ordered components with their names and optional colours
 * @param opts - root assembly name and assembly-flag options
 * @returns STEP file text
 */
export async function exportAssemblyToStep(
  entries: readonly XcafAssemblyEntry[],
  opts?: XcafAssemblyExportOptions,
): Promise<string> {
  if (entries.length === 0) {
    throw faijsError('E_XCAF_ASSEMBLY_EMPTY', 'cannot export an assembly with no components', {
      op: 'exportAssemblyToStep',
      hint: '请传入至少一个已有零件句柄的 XcafAssemblyEntry 再导出 XCAF 装配 STEP。',
    })
  }
  const rawKernel = (await initOcctWasmForExport()) as unknown as {
    createXCAFDocument(): XCAFDocument
    makeCompound(shapes: ShapeHandle[]): ShapeHandle
  }
  const doc = rawKernel.createXCAFDocument()
  try {
    const compound = rawKernel.makeCompound(entries.map((e) => e.handle))
    const root = doc.addShape(compound, {
      name: opts?.name ?? 'assembly',
      assembly: opts?.assembly !== false,
    })
    const components = doc.getChildren(root)
    if (components.length === 0 && entries.length === 1) {
      // Non-assembly root: the single product itself carries the name/colour.
      doc.setName(root, entries[0]!.name)
      if (entries[0]!.color) doc.setColor(root, [...entries[0]!.color])
    } else {
      entries.forEach((entry, i) => {
        const comp = components[i]
        if (comp === undefined) return
        doc.setName(comp, entry.name)
        if (entry.color) doc.setColor(comp, [...entry.color])
      })
    }
    return doc.exportSTEP()
  } finally {
    doc.close()
  }
}
