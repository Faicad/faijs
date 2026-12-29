/**
 * Same-name derived write-back: runtime TopoKey.origin anchors to the current
 * Shape and journals are re-anchored on write-back; bare-call write-back is
 * equivalent to explicit same-name assignment.
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import { listLiveEntries } from '../../src/topology/journal/overlay-journal'
import { resolveTopoKey } from '../../src/topology/journal/resolve-topo-key'
import { topo } from '../../src/topology/journal/topo'
import {
  exportTopoKey,
  importTopoKey,
  namedRole,
  adjacentRole,
  encodeRole,
  roleIndexKey,
} from '../../src/topology/journal/role'
import {
  shapeVariableNameOf,
  renameOriginInExportedRefs,
  renameOriginInSource,
} from '../../src/topology/journal/origin'
import { inspectMassProps } from '../../src/api/generated/measurement'
import { subShapeCount } from '../../src/api/measure-query'
import { resolveEdgeInputsToHandles } from '../../src/api/internal/resolve-edge-inputs'
import { DirectExecutor } from '../../src/cad-runtime/direct-executor'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import type { Shape } from '../../src/shape/types'
import type { ExportedTopoKey, Role, TopoKey, TopoJournal } from '../../src/topology/journal/types'

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn()
    return undefined
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err) return String((err as { code: unknown }).code)
    throw err
  }
}

async function staticRejectCode(source: string): Promise<string | undefined> {
  try {
    await executeScript(source, { includeOutputs: true })
    return undefined
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err) return String((err as { code: unknown }).code)
    throw err
  }
}

function collectNestedOrigins(role: Role, out: Shape[]): void {
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    const rec = value as Record<string, unknown>
    if (typeof rec.kind === 'string' && rec.origin && typeof rec.origin === 'object' && 'role' in rec) {
      out.push(rec.origin as Shape)
      visit(rec.role)
      return
    }
    for (const v of Object.values(rec)) visit(v)
  }
  visit(role)
}

/** Compares roles modulo Shape origin identity (origin ids differ across runs). */
function summarizeJournal(journal: TopoJournal): string[] {
  const rows: string[] = []
  for (const kind of ['face', 'edge', 'vertex'] as const) {
    for (const { entity } of listLiveEntries(journal, kind)) {
      rows.push(JSON.stringify({
        kind,
        role: encodeRole(entity.role, () => 'X'),
        ordinals: [...entity.ordinals],
        state: entity.state,
      }))
    }
  }
  rows.sort()
  return rows
}

function exportedKeysFor(shape: Shape, label: string): string[] {
  const journal = journalOfShape(shape)!
  const out: string[] = []
  const kinds = ['face', 'edge', 'vertex'] as const
  for (const kind of kinds) {
    const entries = listLiveEntries(journal, kind)
    const counts = new Map<string, number>()
    for (const { entity } of entries) {
      const key = roleIndexKey(entity.role)
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    for (const { entity } of entries) {
      if (counts.get(roleIndexKey(entity.role)) !== 1) continue
      if (entity.state !== 'alive' || entity.ordinals.length !== 1) continue
      const key = topo(kind, shape, entity.role)
      const exported = exportTopoKey(key)
      expect(exported.origin).toBe(label)
      out.push(JSON.stringify(exported))
    }
  }
  out.sort()
  return out
}

describe('same-name derived write-back (§5.1)', () => {
  const WRITEBACK_SCRIPT = `
let part0 = cad.box(30, 40, 50)
const old = part0
const e = cad.topo('edge', part0, {
  type: 'adjacent',
  faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }],
})
part0 = cad.fillet(part0, { edges: [e], radius: 2 })
const top = cad.topo('face', part0, { type: 'named', name: 'top' })
const parent = { kind: 'edge', origin: part0, role: e.role }
const rimA = cad.topo('edge', part0, { type: 'fillet-rim', parent, side: 'a' })
const rimB = cad.topo('edge', part0, { type: 'fillet-rim', parent, side: 'b' })
const exportedTop = cad.exportTopoKey(top)
const exportedRimA = cad.exportTopoKey(rimA)
const reTop = cad.importTopoKey(exportedTop)
const reRimA = cad.importTopoKey(exportedRimA)
const keepAll = [top, rimA, rimB, reTop, reRimA]
`

  it('re-anchors origins to the new part0 and releases the old export name', async () => {
    const r = await executeScript(WRITEBACK_SCRIPT, { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    const old = r.outputs!.get('old') as Shape
    const newPart0 = r.outputs!.get('part0') as Shape
    expect(old).toBeDefined()
    expect(newPart0).toBeDefined()
    expect(old).not.toBe(newPart0)

    const active = r.activeValues!
    const top = active.get('top') as TopoKey
    const rimA = active.get('rimA') as TopoKey
    const rimB = active.get('rimB') as TopoKey
    const reTop = active.get('reTop') as TopoKey
    const reRimA = active.get('reRimA') as TopoKey
    for (const key of [top, rimA, rimB, reTop, reRimA]) {
      expect(key.origin).toBe(newPart0)
    }

    const exportedTop = active.get('exportedTop') as ExportedTopoKey
    const exportedRimA = active.get('exportedRimA') as ExportedTopoKey
    expect(exportedTop.origin).toBe('part0')
    expect(exportedRimA.origin).toBe('part0')
    expect(JSON.parse(exportedRimA.role).parent.origin).toBe('part0')
    const exportedRimB = exportTopoKey(rimB)
    expect(JSON.parse(exportedRimB.role).parent.origin).toBe('part0')

    const importedTop = importTopoKey(exportedTop, (name) => (name === 'part0' ? newPart0 : undefined))
    expect(importedTop.origin).toBe(newPart0)
    const kernel = getBrepApi()!
    const journal = journalOfShape(newPart0)
    expect(resolveTopoKey(importedTop, { shape: newPart0, journal, kernel })).toBeDefined()
    expect(resolveTopoKey(rimA, { shape: newPart0, journal, kernel })).toBeDefined()
    expect(resolveTopoKey(reRimA, { shape: newPart0, journal, kernel })).toBeDefined()

    // Old TopoKey objects hold the old Shape and cannot be exported any more.
    const oldKey = topo('edge', old, adjacentRole([namedRole('front'), namedRole('left')]))
    expect(oldKey.origin).toBe(old)
    expect(codeOf(() => exportTopoKey(oldKey))).toBe('E_TOPO_ORIGIN_UNBOUND')

    // Every live journal entry and nested role origin is anchored to the new part0.
    for (const kind of ['face', 'edge', 'vertex'] as const) {
      for (const entry of listLiveEntries(journal!, kind)) {
        expect(entry.origin).toBe(newPart0)
        const nested: Shape[] = []
        collectNestedOrigins(entry.entity.role, nested)
        for (const o of nested) expect(o).toBe(newPart0)
      }
    }
  }, 120_000)

  it('reports E_TOPO_ORIGIN_UNBOUND when exporting a pre-write-back key inside a script', async () => {
    const r = await executeScript(`
let part0 = cad.box(30, 40, 50)
const e = cad.topo('edge', part0, {
  type: 'adjacent',
  faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }],
})
part0 = cad.fillet(part0, { edges: [e], radius: 2 })
const bad = cad.exportTopoKey(e)
`, { includeOutputs: true })
    expect(r.failedAt?.code).toBe('E_TOPO_ORIGIN_UNBOUND')
  }, 120_000)

  it('supports consecutive same-name write-backs with only the latest generation exported', async () => {
    const r = await executeScript(`
let part0 = cad.box(30, 40, 50)
const gen0 = part0
const e1 = cad.topo('edge', part0, {
  type: 'adjacent',
  faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }],
})
part0 = cad.fillet(part0, { edges: [e1], radius: 2 })
const gen1 = part0
const e2 = cad.topo('edge', part0, {
  type: 'adjacent',
  faces: [{ type: 'named', name: 'top' }, { type: 'named', name: 'front' }],
})
part0 = cad.fillet(part0, { edges: [e2], radius: 1 })
const top = cad.topo('face', part0, { type: 'named', name: 'top' })
const exported = cad.exportTopoKey(top)
const reimported = cad.importTopoKey(exported)
const keep = [top, exported, reimported]
`, { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    const gen0 = r.outputs!.get('gen0') as Shape
    const gen1 = r.outputs!.get('gen1') as Shape
    const finalPart0 = r.outputs!.get('part0') as Shape
    expect(new Set([gen0, gen1, finalPart0]).size).toBe(3)
    expect(shapeVariableNameOf(gen0)).toBeUndefined()
    expect(shapeVariableNameOf(gen1)).toBeUndefined()
    expect(shapeVariableNameOf(finalPart0)).toBe('part0')

    const journal = journalOfShape(finalPart0)!
    for (const kind of ['face', 'edge', 'vertex'] as const) {
      for (const entry of listLiveEntries(journal, kind)) {
        expect(entry.origin).toBe(finalPart0)
        const nested: Shape[] = []
        collectNestedOrigins(entry.entity.role, nested)
        for (const o of nested) expect(o).toBe(finalPart0)
      }
    }

    expect(shapeVariableNameOf(gen0)).toBeUndefined()
    const old0Key = topo('face', gen0, namedRole('top'))
    expect(codeOf(() => exportTopoKey(old0Key))).toBe('E_TOPO_ORIGIN_UNBOUND')
    const old1Key = topo('face', gen1, namedRole('top'))
    expect(codeOf(() => exportTopoKey(old1Key))).toBe('E_TOPO_ORIGIN_UNBOUND')

    const active = r.activeValues!
    const top = active.get('top') as TopoKey
    const reimported = active.get('reimported') as TopoKey
    expect(top.origin).toBe(finalPart0)
    expect(reimported.origin).toBe(finalPart0)
    expect((active.get('exported') as ExportedTopoKey).origin).toBe('part0')
  }, 120_000)
})

describe('bare call vs explicit assignment equivalence (§5.2)', () => {
  const bare = (line3: string) => [
    'let part0 = cad.box(30, 40, 50)',
    "const e = cad.topo('edge', part0, { type: 'adjacent', faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }] })",
    line3,
    "const top = cad.topo('face', part0, { type: 'named', name: 'top' })",
    'const exported = cad.exportTopoKey(top)',
    'const keep = [top, exported]',
  ].join('\n')
  const BARE = bare("cad.fillet(part0, { edges: [e], radius: 2 })")
  const ASSIGNED = bare("part0 = cad.fillet(part0, { edges: [e], radius: 2 })")

  it('bare call and explicit same-name assignment produce identical geometry, journal and exports', async () => {
    const rb = await executeScript(BARE, { includeOutputs: true })
    const ra = await executeScript(ASSIGNED, { includeOutputs: true })
    expect(rb.failedAt).toBeUndefined()
    expect(ra.failedAt).toBeUndefined()

    const pb = rb.outputs!.get('part0') as Shape
    const pa = ra.outputs!.get('part0') as Shape
    expect(pb).toBeDefined()
    expect(pa).toBeDefined()

    const mb = inspectMassProps(pb)
    const ma = inspectMassProps(pa)
    expect(mb.volume).toBeCloseTo(ma.volume, 6)
    expect(mb.area).toBeCloseTo(ma.area, 6)
    expect(mb.centerOfMass.x).toBeCloseTo(ma.centerOfMass.x, 6)
    expect(mb.centerOfMass.y).toBeCloseTo(ma.centerOfMass.y, 6)
    expect(mb.centerOfMass.z).toBeCloseTo(ma.centerOfMass.z, 6)
    for (const kind of ['face', 'edge', 'vertex'] as const) {
      expect(subShapeCount(pb, kind)).toBe(subShapeCount(pa, kind))
    }

    const jb = journalOfShape(pb)!
    const ja = journalOfShape(pa)!
    expect(summarizeJournal(jb)).toEqual(summarizeJournal(ja))
    expect(exportedKeysFor(pb, 'part0')).toEqual(exportedKeysFor(pa, 'part0'))

    for (const kind of ['face', 'edge', 'vertex'] as const) {
      for (const entry of listLiveEntries(jb, kind)) expect(entry.origin).toBe(pb)
      for (const entry of listLiveEntries(ja, kind)) expect(entry.origin).toBe(pa)
    }
    expect((rb.activeValues!.get('exported') as ExportedTopoKey).origin).toBe('part0')
    expect((ra.activeValues!.get('exported') as ExportedTopoKey).origin).toBe('part0')
    expect(Array.from(rb.outputs!.keys()).sort()).toEqual(Array.from(ra.outputs!.keys()).sort())
  }, 120_000)

  it('registers inplaceWrites only for the bare call while ctx keys and geometry match', async () => {
    const cadNs = createApiNamespaceWithEditorOps()
    const ports = { events: { emit: () => {} } } as unknown as HostPorts
    const rt = new CadRuntime(ports, { cad: cadNs })
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')

    const exBare = new DirectExecutor({ namespaces: { cad: cadNs } })
    const outBare = await exBare.execute(BARE)
    const exAssigned = new DirectExecutor({ namespaces: { cad: cadNs } })
    const outAssigned = await exAssigned.execute(ASSIGNED)
    expect(outBare.failedAt).toBeUndefined()
    expect(outAssigned.failedAt).toBeUndefined()
    expect(outBare.inplaceWrites?.get(3)).toBe('part0')
    expect(outBare.inplaceWrites?.size).toBe(1)
    expect(outAssigned.inplaceWrites?.size ?? 0).toBe(0)

    expect(exBare.listCtxKeys().sort()).toEqual(exAssigned.listCtxKeys().sort())
    expect(outBare.ctxKeys.slice().sort()).toEqual(outAssigned.ctxKeys.slice().sort())
    expect((outBare.changed ?? []).slice().sort()).toEqual((outAssigned.changed ?? []).slice().sort())
    const pb = exBare.getCtxVar('part0') as Shape
    const pa = exAssigned.getCtxVar('part0') as Shape
    expect(inspectMassProps(pb).volume).toBeCloseTo(inspectMassProps(pa).volume, 6)
  }, 120_000)

  it('read-only bare call cad.bboxCenter(part0) leaves the variable, export name and journal unchanged', async () => {
    const r = await executeScript(`
let part0 = cad.box(20, 20, 20)
const before = part0
cad.bboxCenter(part0)
const after = part0
const keep = [before, after]
`, { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    const before = r.outputs!.get('before') as Shape
    const part0 = r.outputs!.get('part0') as Shape
    expect(before).toBe(part0)
    expect(shapeVariableNameOf(part0)).toBe('part0')
    expect(journalOfShape(part0)?.noTracking).toBeUndefined()
    const top = topo('face', part0, namedRole('top'))
    expect(top.origin).toBe(part0)
    expect(exportTopoKey(top).origin).toBe('part0')
  }, 120_000)
})

describe('same-name rebind restrictions (§5.3)', () => {
  it('allows derived write-back forms: fillet, fuse, translate and await', async () => {
    const rFuse = await executeScript(`
let part0 = cad.box(10, 10, 10)
const part1 = cad.box(10, 10, 10, { pnt: [5, 0, 0] })
part0 = cad.fuse(part0, part1)
const keep = part0
`, { includeOutputs: true })
    expect(rFuse.failedAt).toBeUndefined()

    const rTranslate = await executeScript(`
let part0 = cad.box(10, 10, 10)
part0 = cad.translate(part0, 5, 5, 5)
const top = cad.topo('face', part0, { type: 'named', name: 'top' })
const keep = top
`, { includeOutputs: true })
    expect(rTranslate.failedAt).toBeUndefined()
    const moved = rTranslate.outputs!.get('part0') as Shape
    expect((rTranslate.activeValues!.get('top') as TopoKey).origin).toBe(moved)

    const rAwait = await executeScript(`
let part0 = cad.box(10, 10, 10)
const e = cad.topo('edge', part0, { type: 'adjacent', faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }] })
part0 = await cad.fillet(part0, { edges: [e], radius: 1 })
const keep = part0
`, { includeOutputs: true })
    expect(rAwait.failedAt).toBeUndefined()
  }, 120_000)

  it('rejects unrelated shapes and non-target RHS statically', async () => {
    expect(await staticRejectCode(`
let part0 = cad.box(10, 10, 10)
part0 = cad.sphere(5)
`)).toBe('E_TOPO_ORIGIN_REBIND')

    expect(await staticRejectCode(`
let part0 = cad.box(10, 10, 10)
let part1 = cad.sphere(5)
part0 = cad.fillet(part1, { edges: 'all', radius: 1 })
`)).toBe('E_TOPO_ORIGIN_REBIND')

    expect(await staticRejectCode(`
let part0 = cad.box(10, 10, 10)
let part1 = cad.box(10, 10, 10)
part0 = cad.fuse(part1, cad.translate(part0, [1, 0, 0]))
`)).toBe('E_TOPO_ORIGIN_REBIND')

    expect(await staticRejectCode(`
let part0 = cad.box(10, 10, 10)
let part1 = cad.box(10, 10, 10)
part0 = part1
`)).toBe('E_STATEMENT')

    expect(await staticRejectCode(`
let part0 = cad.box(10, 10, 10)
part0 = 1 + 1
`)).toBe('E_STATEMENT')
  }, 120_000)

  it('allows derived noTracking outputs (non-uniform scale, unify) and moves the binding atomically', async () => {
    const r = await executeScript(`
let part0 = cad.box(10, 10, 10)
const before = part0
let part1 = cad.translate(cad.box(10, 10, 10), [5, 0, 0])
part0 = cad.union(part0, part1, { unify: true })
`, { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    const before = r.outputs!.get('before') as Shape
    const after = r.outputs!.get('part0') as Shape
    expect(after).toBeDefined()
    expect(after).not.toBe(before)
    expect(shapeVariableNameOf(before)).toBeUndefined()
    expect(shapeVariableNameOf(after)).toBe('part0')
    expect(journalOfShape(after)?.noTracking).toBe(true)

    const rScale = await executeScript(`
let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })
const before = part0
part0 = cad.scale(part0, [2, 1, 0.5])
`, { includeOutputs: true })
    expect(rScale.failedAt).toBeUndefined()
    const beforeScale = rScale.outputs!.get('before') as Shape
    const scaled = rScale.outputs!.get('part0') as Shape
    expect(shapeVariableNameOf(beforeScale)).toBeUndefined()
    expect(shapeVariableNameOf(scaled)).toBe('part0')
    expect(inspectMassProps(scaled).volume).toBeCloseTo(inspectMassProps(beforeScale).volume, 6)
  }, 120_000)

  it('incremental append rebinds a prefix name through the same validation and release path', async () => {
    const cadNs = createApiNamespaceWithEditorOps()
    const ports = { events: { emit: () => {} } } as unknown as HostPorts
    const rt = new CadRuntime(ports, { cad: cadNs })
    await rt.execute('let warmup = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })')

    const ex = new DirectExecutor({ namespaces: { cad: cadNs } })
    const first = await ex.execute('let part0 = cad.box(10, 10, 10)')
    expect(first.failedAt).toBeUndefined()
    const oldShape = ex.getCtxVar('part0') as Shape
    expect(shapeVariableNameOf(oldShape)).toBe('part0')

    const out = await ex.append('part0 = cad.fillet(part0, { edges: "all", radius: 1 })')
    expect(out.failedAt).toBeUndefined()
    const newShape = ex.getCtxVar('part0') as Shape
    expect(newShape).not.toBe(oldShape)
    expect(shapeVariableNameOf(oldShape)).toBeUndefined()
    expect(shapeVariableNameOf(newShape)).toBe('part0')
    const top = topo('face', newShape, namedRole('top'))
    expect(top.origin).toBe(newShape)
    expect(exportTopoKey(top).origin).toBe('part0')
  }, 120_000)
})

describe('non-same-name derivation and rename (§5.4)', () => {
  const SOURCE = [
    'let part0 = cad.box(30, 40, 50)',
    "const eInherit = cad.topo('edge', part0, { type: 'adjacent', faces: [{ type: 'named', name: 'top' }, { type: 'named', name: 'front' }] })",
    "const eCut = cad.topo('edge', part0, { type: 'adjacent', faces: [{ type: 'named', name: 'left' }, { type: 'named', name: 'front' }] })",
    'const part1 = cad.fillet(part0, { edges: [eCut], radius: 2 })',
    "const inheritOnP0 = cad.topo('edge', part0, { type: 'adjacent', faces: [{ type: 'named', name: 'top' }, { type: 'named', name: 'front' }] })",
    "const inheritOnP1 = cad.topo('edge', part1, { type: 'adjacent', faces: [{ type: 'named', name: 'top' }, { type: 'named', name: 'front' }] })",
    "const filletFace = cad.topo('face', part1, { type: 'fillet-face', parent: eCut })",
    'const exInheritP0 = cad.exportTopoKey(inheritOnP0)',
    'const exInheritP1 = cad.exportTopoKey(inheritOnP1)',
    'const exFilletFace = cad.exportTopoKey(filletFace)',
    'const keep = [inheritOnP0, inheritOnP1, filletFace, exInheritP0, exInheritP1, exFilletFace]',
  ].join('\n')

  it('anchors inherited and newly born keys to their queried Shape and resolves cross-context keys', async () => {
    const r = await executeScript(SOURCE, { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    const part0 = r.outputs!.get('part0') as Shape
    const part1 = r.outputs!.get('part1') as Shape
    const active = r.activeValues!
    const inheritOnP0 = active.get('inheritOnP0') as TopoKey
    const inheritOnP1 = active.get('inheritOnP1') as TopoKey
    const filletFace = active.get('filletFace') as TopoKey
    expect(inheritOnP0.origin).toBe(part0)
    expect(inheritOnP1.origin).toBe(part1)
    expect(filletFace.origin).toBe(part1)

    const exInheritP0 = active.get('exInheritP0') as ExportedTopoKey
    const exInheritP1 = active.get('exInheritP1') as ExportedTopoKey
    const exFilletFace = active.get('exFilletFace') as ExportedTopoKey
    expect(exInheritP0.origin).toBe('part0')
    expect(exInheritP1.origin).toBe('part1')
    expect(exFilletFace.origin).toBe('part1')
    expect(JSON.parse(exFilletFace.role).parent.origin).toBe('part0')

    const kernel = getBrepApi()!
    const handles = resolveEdgeInputsToHandles(part1, [inheritOnP0], kernel)
    expect(handles.length).toBeGreaterThan(0)
    const resolved = resolveTopoKey(inheritOnP0, { shape: part1, journal: journalOfShape(part1), kernel })
    expect(resolved).toBeDefined()
    for (const h of handles) { try { kernel.release(h) } catch { /* borrowed */ } }
  }, 120_000)

  it('variable rename keeps geometry and topology while exporting the new name', async () => {
    const r0 = await executeScript(SOURCE, { includeOutputs: true })
    expect(r0.failedAt).toBeUndefined()
    const part1Before = r0.outputs!.get('part1') as Shape
    const massBefore = inspectMassProps(part1Before)

    const renamed = renameOriginInSource(SOURCE, 'part0', 'base')
    const r1 = await executeScript(renamed, { includeOutputs: true })
    expect(r1.failedAt).toBeUndefined()
    const base = r1.outputs!.get('base') as Shape
    const part1After = r1.outputs!.get('part1') as Shape
    const massAfter = inspectMassProps(part1After)
    expect(massAfter.volume).toBeCloseTo(massBefore.volume, 6)
    expect(massAfter.area).toBeCloseTo(massBefore.area, 6)
    expect(summarizeJournal(journalOfShape(part1After)!)).toEqual(summarizeJournal(journalOfShape(part1Before)!))

    const active = r1.activeValues!
    expect((active.get('exInheritP0') as ExportedTopoKey).origin).toBe('base')
    expect((active.get('exInheritP1') as ExportedTopoKey).origin).toBe('part1')
    const exFilletFace = active.get('exFilletFace') as ExportedTopoKey
    expect(exFilletFace.origin).toBe('part1')
    expect(JSON.parse(exFilletFace.role).parent.origin).toBe('base')

    const imported = importTopoKey(exFilletFace, (name) => {
      if (name === 'base') return base
      if (name === 'part1') return part1After
      return undefined
    })
    expect(imported.origin).toBe(part1After)
    expect((imported.role as { parent: TopoKey }).parent.origin).toBe(base)

    const beforeExports = [
      r0.activeValues!.get('exFilletFace') as ExportedTopoKey,
    ]
    const rewritten = renameOriginInExportedRefs(beforeExports, 'part0', 'base')
    expect(rewritten[0]!.origin).toBe('part1')
    expect(JSON.parse(rewritten[0]!.role).parent.origin).toBe('base')
    const importedRewritten = importTopoKey(rewritten[0]!, (name) => {
      if (name === 'base') return base
      if (name === 'part1') return part1After
      return undefined
    })
    expect((importedRewritten.role as { parent: TopoKey }).parent.origin).toBe(base)
  }, 120_000)

  it('multi-input fuse anchors queried keys to each Shape and same-name fuse re-anchors only the overwritten input', async () => {
    const r = await executeScript(`
let part0 = cad.box(10, 10, 10)
let part1 = cad.box(10, 10, 10, { pnt: [5, 0, 0] })
const part2 = cad.fuse(part0, part1)
const keep = [part0, part1, part2]
`, { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    const part0 = r.outputs!.get('part0') as Shape
    const part1 = r.outputs!.get('part1') as Shape
    const part2 = r.outputs!.get('part2') as Shape
    const journal2 = journalOfShape(part2)!
    let checkedP2 = false
    for (const kind of ['face', 'edge', 'vertex'] as const) {
      const entries = listLiveEntries(journal2, kind)
      const counts = new Map<string, number>()
      for (const { entity } of entries) counts.set(roleIndexKey(entity.role), (counts.get(roleIndexKey(entity.role)) ?? 0) + 1)
      for (const { origin, entity } of entries) {
        if (checkedP2 || counts.get(roleIndexKey(entity.role)) !== 1) continue
        if (entity.state !== 'alive' || entity.ordinals.length !== 1) continue
        const key = topo(kind, part2, entity.role)
        expect(key.origin).toBe(part2)
        checkedP2 = true
        if (origin === part0) {
          const onP0 = topo(kind, part0, entity.role)
          expect(onP0.origin).toBe(part0)
          expect(exportTopoKey(onP0).origin).toBe('part0')
        } else if (origin === part1) {
          const onP1 = topo(kind, part1, entity.role)
          expect(onP1.origin).toBe(part1)
          expect(exportTopoKey(onP1).origin).toBe('part1')
        }
      }
    }
    expect(checkedP2).toBe(true)

    const r2 = await executeScript(`
let part0 = cad.box(10, 10, 10)
const old0 = part0
let part1 = cad.box(10, 10, 10, { pnt: [5, 0, 0] })
part0 = cad.fuse(part0, part1)
const out = part0
const keep = [out]
`, { includeOutputs: true })
    expect(r2.failedAt).toBeUndefined()
    const old0 = r2.outputs!.get('old0') as Shape
    const newPart0 = r2.outputs!.get('part0') as Shape
    const p1 = r2.outputs!.get('part1') as Shape
    expect(newPart0).not.toBe(old0)
    expect(shapeVariableNameOf(old0)).toBeUndefined()
    expect(shapeVariableNameOf(newPart0)).toBe('part0')
    expect(shapeVariableNameOf(p1)).toBe('part1')
    const j = journalOfShape(newPart0)!
    let sawPart1Bucket = false
    for (const kind of ['face', 'edge', 'vertex'] as const) {
      for (const { origin, entity } of listLiveEntries(j, kind)) {
        expect(origin).not.toBe(old0)
        if (origin === p1) {
          sawPart1Bucket = true
          const nested: Shape[] = []
          collectNestedOrigins(entity.role, nested)
          for (const o of nested) expect(o).not.toBe(old0)
        }
      }
    }
    expect(sawPart1Bucket).toBe(true)
  }, 120_000)
})
describe('TopoKey variable binding identity', () => {
  it('keeps the source Shape export name when a TopoKey is assigned to a variable', async () => {
    const r = await executeScript(`
let part0 = cad.box(10, 10, 10)
const face = cad.topo('face', part0, { type: 'named', name: 'top' })
`, { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    const part0 = r.outputs!.get('part0') as Shape
    expect(shapeVariableNameOf(part0)).toBe('part0')
  }, 120_000)
})

describe('derived noTracking chain through attachNoTracking ops', () => {
  it('allows repeated same-name write-back across non-uniform scale, fillet and translate', async () => {
    const r = await executeScript(`
let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })
const before = part0
part0 = cad.scale(part0, [2, 1, 0.5])
part0 = cad.fillet(part0, { edges: 'all', radius: 1 })
part0 = cad.translate(part0, [5, 0, 0])
`, { includeOutputs: true })
    expect(r.failedAt).toBeUndefined()
    const before = r.outputs!.get('before') as Shape
    const finalPart = r.outputs!.get('part0') as Shape
    expect(finalPart).toBeDefined()
    expect(finalPart).not.toBe(before)
    expect(shapeVariableNameOf(before)).toBeUndefined()
    expect(shapeVariableNameOf(finalPart)).toBe('part0')
  }, 120_000)
})
