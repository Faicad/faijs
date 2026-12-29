import { describe, expect, it, beforeEach } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { createNodePorts } from '../../src/node-host'
import { withCliLibLoader } from '../../src/node-host/cli'
import {
  renameOriginInExportedRefs,
  renameOriginInSource,
} from '../../src/topology/journal/origin'
import { exportTopoKey, importTopoKey, filletRimRole, namedRole } from '../../src/topology/journal/role'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import { listLiveEntries } from '../../src/topology/journal/overlay-journal'
import type { Shape } from '../../src/shape/types'
import type { TopoKey } from '../../src/topology/journal/types'
import { makeOrigins, resetExportNameBindings } from './_support/shape-origin'

const source = [
  'let part0 = cad.box(30, 40, 50)',
  "let e = cad.topo('edge', part0, { type: 'adjacent', faces: [{ type: 'named', name: 'front' }, { type: 'named', name: 'left' }] })",
  'let part1 = cad.fillet(part0, { edges: [e], radius: 2 })',
].join('\n')

/**
 * Executes real faijs source and gives direct read-only access to the runtime's
 * top-level variable table. `executeScript` intentionally omits consumed DAG
 * intermediates such as `e` from `activeValues`, so we read the live ctx values
 * from the same runtime instance instead of reconstructing anything from names.
 */
async function runScript(code: string) {
  await registerOcctBrepEngine()
  const runtime = createRuntime(withCliLibLoader(createNodePorts()))
  const result = await runtime.execute(code)
  if (result.failedAt) throw new Error(`script failed at ${result.failedAt.lineNo}: ${result.failedAt.message}`)
  const de = (runtime as unknown as {
    directExecutor: { getCtxVar(name: string): unknown; listCtxKeys(): string[] }
  }).directExecutor
  const get = (name: string): unknown => de.getCtxVar(name)
  return { get, keys: de.listCtxKeys() }
}

beforeEach(() => resetExportNameBindings())

describe('rename-origin-e2e: variable rename keeps topological identity', () => {
  it('runs the original script with Shape object origin and export name part0', async () => {
    const { get } = await runScript(source)
    const part0 = get('part0') as Shape
    const part1 = get('part1') as Shape
    const e = get('e') as TopoKey
    expect(part0).toBeDefined()
    expect(part1).toBeDefined()
    expect(e.origin).toBe(part0)
    expect(exportTopoKey(e).origin).toBe('part0')

    const journal = journalOfShape(part1)!
    expect(journal.noTracking).toBeUndefined()
    const rim = listLiveEntries(journal, 'edge').find((entry) => entry.entity.role.type === 'fillet-rim')
    expect(rim).toBeDefined()
    expect(rim!.origin).toBe(part1)
    expect(typeof rim!.origin).toBe('object')
  }, 120_000)

  it('renames the source binding and re-runs with the new Shape identity and export name', async () => {
    const renamed = renameOriginInSource(source, 'part0', 'base')
    expect(renamed).toContain('let base = cad.box(30, 40, 50)')
    expect(renamed).toContain("cad.topo('edge', base,")
    expect(renamed).toContain('cad.fillet(base,')
    expect(renamed).not.toContain('part0')

    const { get } = await runScript(renamed)
    const baseShape = get('base') as Shape
    const e = get('e') as TopoKey
    expect(baseShape).toBeDefined()
    expect(get('part1')).toBeDefined()
    expect(e.origin).toBe(baseShape)
    expect(exportTopoKey(e).origin).toBe('base')

    const journal = journalOfShape(get('part1') as Shape)!
    const expectedOrigins = new Set(['base', 'part1'])
    for (const kind of ['face', 'edge', 'vertex'] as const) {
      for (const entry of listLiveEntries(journal, kind)) {
        expect(expectedOrigins.has(exportTopoKey({ kind, origin: entry.origin, role: entry.entity.role }).origin)).toBe(true)
      }
    }
  }, 120_000)

  it('renames nested exported refs without touching similar names, then imports back to Shape objects', async () => {
    const { part0, padding } = makeOrigins('part0', 'padding')
    const parent: TopoKey = { kind: 'edge', origin: part0!, role: namedRole('e1') }
    const exported = [
      exportTopoKey({ kind: 'edge', origin: part0!, role: filletRimRole(parent, 'a') }),
      exportTopoKey({ kind: 'face', origin: padding!, role: namedRole('top') }),
    ]
    const renamed = renameOriginInExportedRefs(exported, 'part0', 'base')
    expect(renamed[0]!.origin).toBe('base')
    expect(JSON.parse(renamed[0]!.role)).toMatchObject({ parent: { origin: 'base' } })
    expect(renamed[1]!.origin).toBe('padding')

    // After renaming source and re-running, the canonical export name is 'base'.
    resetExportNameBindings()
    const { get } = await runScript(renameOriginInSource(source, 'part0', 'base'))
    const baseShape = get('base') as Shape
    const resolver = (name: string) => (name === 'base' ? baseShape : undefined)
    const imported = importTopoKey(renamed[0]!, resolver)
    expect(imported.origin).toBe(baseShape)
    expect((imported.role as Extract<TopoKey['role'], { type: 'fillet-rim' }>).parent.origin).toBe(baseShape)
  }, 120_000)

  it('boundaries reject illegal exported origin names', () => {
    const { part0 } = makeOrigins('part0')
    const exported = exportTopoKey({ kind: 'face', origin: part0!, role: namedRole('top') })
    const resolver = (name: string) => (name === 'part0' ? part0 : undefined)
    for (const badName of ['var:part0', 'hole:left', 's12', 'fcstd:Pad001', '', '1bad']) {
      expect(() => importTopoKey({ ...exported, origin: badName }, resolver)).toThrowError(
        expect.objectContaining({ code: badName === 's12' ? 'E_TOPO_ORIGIN_LEGACY' : 'E_TOPO_ORIGIN_INVALID' }),
      )
    }
  })
})
