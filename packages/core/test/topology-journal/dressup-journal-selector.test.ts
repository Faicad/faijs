/**
 * Multi-step dressup chain driven purely by journal edge selectors.
 *
 * GOTCHA (corrections.md §8.8, fixed):
 * A single generated fillet/chamfer face can have 4 new boundary edges — two
 * longitudinal sides adjacent to the parent edge's original adjacent faces,
 * plus two end arcs adjacent to the faces at the ends of that parent edge.
 * Bucketing *all* new boundary edges under `fillet-rim(parent, 'rim')` produced
 * a 4-way `split` (`E_TOPO_AMBIGUOUS`), making every new rim edge unselectable
 * by `edgeRef` / `cad.topo` and blocking multi-step journal-driven dressup.
 * `computeFilletRimRoles` now derives the parent edge's two adjacent face roles
 * geometrically from the input solid (works for nested `fillet-rim` parents too)
 * and only emits rim roles for boundaries adjacent to those faces.
 */
import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { brepOf } from '../../src/shape'
import { getBrepApi } from '../../src/brep/handle-bridge'
import type { BrepHandle } from '../../src/brep/engine/types'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import { listLiveEntries, lookupJournal } from '../../src/topology/journal/overlay-journal'
import { resolveTopoKey } from '../../src/topology/journal/resolve-topo-key'
import type { Role, TopoKey } from '../../src/topology/journal/types'

async function run(source: string): Promise<Map<string, Shape>> {
  const r = await executeScript(source, { includeOutputs: true })
  if (r.failedAt) throw new Error(`script failed at ${r.failedAt.lineNo}: ${r.failedAt.message}`)
  return r.outputs! as Map<string, Shape>
}

function rimEntries(shape: Shape) {
  const journal = journalOfShape(shape)!
  return listLiveEntries(journal, 'edge')
    .filter((e) => e.entity.role.type === 'fillet-rim')
    .map((e) => ({ ...e, key: { kind: 'edge' as const, origin: e.origin, role: e.entity.role } }))
}

function edgeCenter(key: TopoKey, shape: Shape): [number, number, number] {
  const kernel = getBrepApi()!
  const handle = resolveTopoKey(key, {
    shape,
    kernel,
    journal: journalOfShape(shape),
  }) as never
  const b = kernel.getBoundingBox(handle)
  return [(b.xmin + b.xmax) / 2, (b.ymin + b.ymax) / 2, (b.zmin + b.zmax) / 2]
}

describe('multi-step dressup via journal edge selectors', () => {
  it('emits two unique a/b fillet-rim edges for a single chamfer or fillet (no 4-way split)', async () => {
    for (const op of ['chamfer', 'fillet'] as const) {
      const args = op === 'chamfer' ? "type: 'equal', width: 2" : 'radius: 2'
      const out = await run(`
const b = cad.box(20, 20, 10)
const e = cad.edgeRef(b, 1)
const d = cad.${op}(b, { edges: [e], ${args} })
`)
      const b = out.get('b')!
      const d = out.get('d')!
      const journal = journalOfShape(d)!
      expect(journal.noTracking, op).toBeUndefined()
      const rims = rimEntries(d)
      expect(rims.length, op).toBe(2)
      expect(new Set(rims.map((r) => (r.entity.role as Extract<Role, { type: 'fillet-rim' }>).side)), op)
        .toEqual(new Set(['a', 'b']))
      for (const rim of rims) {
        expect(rim.entity.state, op).toBe('alive')
        expect(rim.entity.ordinals.length, op).toBe(1)
        expect(lookupJournal(journal, 'edge', rim.origin, rim.entity.role).status, op).toBe('found')
        const c = edgeCenter(rim.key, d)
        // Both rim edges are longitudinal (z spans 0..10): one on x=0, one on y=0.
        expect(c[2], op).toBeCloseTo(5, 3)
        expect(Math.min(Math.abs(c[0]), Math.abs(c[1])), op).toBeCloseTo(0, 3)
        expect(Math.max(Math.abs(c[0]), Math.abs(c[1])), op).toBeCloseTo(2, 3)
      }
      const generated = listLiveEntries(journal, 'face')
        .filter((f) => f.entity.role.type === 'fillet-face')
      expect(generated.length, op).toBe(1)
      const parent = (generated[0]!.entity.role as Extract<Role, { type: 'fillet-face' }>).parent
      expect(parent.origin, op).toBe('var:b')
      expect(parent.kind, op).toBe('edge')
      expect(resolveTopoKey(parent, { shape: b, kernel: getBrepApi()!, journal: journalOfShape(b) }), op)
        .toBeDefined()
    }
  }, 120_000)

  it('chains 4 chamfers using nested cad.topo fillet-rim keys and survives first-width change', async () => {
    const source = (w1: number) => `
const b = cad.box(100, 60, 40)
const e = cad.edgeRef(b, 1)
const c1 = cad.chamfer(b, { edges: [e], type: 'equal', width: ${w1} })
const r1 = cad.topo('edge', c1, { type: 'fillet-rim', parent: e, side: 'b' })
const c2 = cad.chamfer(c1, { edges: [r1], type: 'equal', width: 0.5 })
const r2 = cad.topo('edge', c2, { type: 'fillet-rim', parent: r1, side: 'a' })
const c3 = cad.chamfer(c2, { edges: [r2], type: 'equal', width: 0.2 })
const r3 = cad.topo('edge', c3, { type: 'fillet-rim', parent: r2, side: 'a' })
const c4 = cad.chamfer(c3, { edges: [r3], type: 'equal', width: 0.05 })
`
    for (const w1 of [2, 3]) {
      const out = await run(source(w1))
      for (let step = 1; step <= 4; step++) {
        const s = out.get(`c${step}`)!
        const journal = journalOfShape(s)!
        expect(journal.noTracking, `w1=${w1} c${step}`).toBeUndefined()
        const rims = rimEntries(s)
        expect(rims.length, `w1=${w1} c${step}`).toBe(2)
        for (const rim of rims) {
          expect(rim.entity.state, `w1=${w1} c${step}`).toBe('alive')
          expect(rim.entity.ordinals.length, `w1=${w1} c${step}`).toBe(1)
          expect(lookupJournal(journal, 'edge', rim.origin, rim.entity.role).status, `w1=${w1} c${step}`).toBe('found')
          expect(resolveTopoKey(rim.key, {
            shape: s,
            kernel: getBrepApi()!,
            journal,
          }), `w1=${w1} c${step}`).toBeDefined()
        }
        expect(listLiveEntries(journal, 'face').filter((f) => f.entity.role.type === 'fillet-face').length,
          `w1=${w1} c${step}`).toBe(step)
      }
      const kernel = getBrepApi()!
      const solid = brepOf(out.get('c4')!) as BrepHandle
      expect(kernel.getSubShapes(solid, 'face').length).toBe(10)
    }
  }, 120_000)
})
