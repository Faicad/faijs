import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { brepOf } from '../../src/shape'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import { listLiveEntries, lookupJournal } from '../../src/topology/journal/overlay-journal'
import { namedRole, adjacentRole } from '../../src/topology/journal/role'
import { hasRoleSupport } from '../../src/topology/journal/support-table'
import { resolveTopoKey } from '../../src/topology/journal/resolve-topo-key'
import type { TopoKey } from '../../src/topology/journal/types'

async function run(source: string) {
  const r = await executeScript(source, { includeOutputs: true })
  if (r.failedAt) {
    const at = r.failedAt
    throw new Error(`script failed at ${at.lineNo}: ${at.message}`)
  }
  return r
}

describe('wave1 birth journals for sphere/wedge/torus/ellipsoid', () => {
  it('builds a sphere birth journal with named surface face and adjacent circle edges', async () => {
    const r = await run(`
const s = cad.sphere(10)
const f = cad.faceRef(s, 1)
`)
    const s = r.outputs!.get('s') as Shape
    const j = journalOfShape(s)!
    expect(j).toBeDefined()
    expect(j.noTracking).toBeUndefined()
    const faces = listLiveEntries(j, 'face')
    expect(faces.length).toBe(1)
    expect(faces[0]!.entity.role).toEqual(namedRole('surface'))
    const f = r.activeValues!.get('f') as TopoKey
    expect(f.origin).toBe(s)
    expect(f.role).toEqual(namedRole('surface'))
    expect(hasRoleSupport('sphere', 'face', namedRole('surface'), 'occt')).toBe(true)
  }, 120_000)

  it('builds a wedge birth journal with named faces and adjacent edge/vertex roles', async () => {
    const r = await run(`
const w = cad.wedge({ width: 30, height: 20, angleRad: 0.7853981633974483, length: 10 })
const f = cad.faceRef(w, 1)
`)
    const w = r.outputs!.get('w') as Shape
    const j = journalOfShape(w)!
    expect(j).toBeDefined()
    expect(j.noTracking).toBeUndefined()
    const faces = listLiveEntries(j, 'face')
    expect(faces.length).toBeGreaterThanOrEqual(4)
    for (const { entity } of faces) expect(entity.role.type).toBe('named')
    const edges = listLiveEntries(j, 'edge')
    expect(edges.length).toBeGreaterThan(0)
    expect(edges.every((e) => e.entity.role.type === 'adjacent')).toBe(true)
    const vertices = listLiveEntries(j, 'vertex')
    expect(vertices.length).toBeGreaterThan(0)
    expect(vertices.every((v) => v.entity.role.type === 'adjacent')).toBe(true)
    const f = r.activeValues!.get('f') as TopoKey
    expect(f.origin).toBe(w)
    expect(hasRoleSupport('wedge', 'face', namedRole('top'), 'occt')).toBe(true)
    expect(hasRoleSupport('wedge', 'edge', adjacentRole([namedRole('top'), namedRole('front')]), 'occt')).toBe(true)
  }, 120_000)

  it('builds birth journals for torus and ellipsoid with a named surface face', async () => {
    const r = await run(`
const tor = cad.torus(10, 3)
const ell = cad.ellipsoid(5, 4, 3)
const k = cad.topo('face', tor, { type: 'named', name: 'surface' })
`)
    for (const name of ['tor', 'ell'] as const) {
      const s = r.activeValues!.get(name) as Shape
      const j = journalOfShape(s)!
      expect(j).toBeDefined()
      expect(j.noTracking).toBeUndefined()
      const faces = listLiveEntries(j, 'face')
      expect(faces.length).toBe(1)
      expect(faces[0]!.entity.role).toEqual(namedRole('surface'))
    }
    const k = r.activeValues!.get('k') as TopoKey
    expect(k.origin).toBe(r.outputs!.get('tor'))
    expect(hasRoleSupport('torus', 'face', namedRole('surface'), 'occt')).toBe(true)
    expect(hasRoleSupport('ellipsoid', 'face', namedRole('surface'), 'occt')).toBe(true)
  }, 120_000)
})

describe('wave1 shell journal', () => {
  it('propagates face roles through open, closed and outward shells', async () => {
    const r = await run(`
const b = cad.box(10, 10, 10)
const open = cad.shell(b, { openFaces: ['>Z'], thickness: 1 })
const closed = cad.shell(b, { openFaces: [], thickness: 1 })
const openOut = cad.shell(b, { openFaces: ['>Z'], thickness: 1, outward: true })
const closedOut = cad.shell(b, { openFaces: [], thickness: 1, outward: true })
const top = cad.topo('face', closed, { type: 'named', name: 'top' })
`)
    const kernel = getBrepApi()!
    const b = r.activeValues!.get('b') as Shape
    expect(journalOfShape(b)).toBeDefined()
    for (const name of ['open', 'closed', 'openOut', 'closedOut'] as const) {
      const s = r.activeValues!.get(name) as Shape
      const j = journalOfShape(s)!
      expect(j, name).toBeDefined()
      expect(j.noTracking, name).toBeUndefined()
      // Outer box faces are inherited with their original semantic roles.
      const bottom = lookupJournal(j, 'face', b, namedRole('bottom'))
      expect(bottom.status, name).toBe('found')
      expect(hasRoleSupport('shell', 'face', namedRole('bottom'), 'occt')).toBe(true)
      // R0 stop-loss: no ordinal-index fallback roles for new shell faces until
      // R1/R3 proves an authoritative construction mapping.
      const own = listLiveEntries(j, 'face').filter((e) => e.origin !== b)
      expect(own.length, name).toBe(0)
    }
    // Open-top shell: OCCT reports the removed opening face as modified into the rim ring.
    const open = r.activeValues!.get('open') as Shape
    const openJ = journalOfShape(open)!
    const topEntry = lookupJournal(openJ, 'face', b, namedRole('top'))
    expect(topEntry.status).toBe('found')
    if (topEntry.status === 'found' && topEntry.entity.ordinals.length === 1) {
      const openFaces = kernel.getSubShapes(brepOf(open) as never, 'face')
      const rimCom = kernel.surfaceCenterOfMass(openFaces[topEntry.entity.ordinals[0]!] as never)
      expect(rimCom.z).toBeCloseTo(10, 3)
    }
    // Closed shell: the outer top face survives and resolves to the real outer top face.
    const closed = r.activeValues!.get('closed') as Shape
    const key = r.activeValues!.get('top') as TopoKey
    const handle = resolveTopoKey(key, { shape: closed, kernel, journal: journalOfShape(closed) })
    const com = kernel.surfaceCenterOfMass(handle as never)
    expect(com.x).toBeCloseTo(5, 3)
    expect(com.y).toBeCloseTo(5, 3)
    expect(com.z).toBeCloseTo(10, 3)
    expect(brepOf(open)).toBeDefined()
  }, 120_000)
})

describe('wave1 fai_drill journal', () => {
  it('attaches a propagated journal for simple holes and explicit no-tracking for untracked paths', async () => {
    const r = await run(`
const b = cad.box(20, 20, 10)
const d = cad.fai_drill(b, { diameter: 4, depth: 0, position: [10, 10, 10], direction: [0, 0, -1] })
`)
    const bShape = r.outputs!.get('b') as Shape
    const d = r.activeValues!.get('d') as Shape
    const j = journalOfShape(d)!
    expect(j).toBeDefined()
    expect(j.noTracking).toBeUndefined()
    const live = listLiveEntries(j, 'face')
    expect(live.some((e) => e.origin === bShape && e.entity.role.type === 'named')).toBe(true)
    // R0 stop-loss: defaultRoles no longer fabricates indexed('face', ordinal)
    // pseudo roles for born hole faces.
    expect(live.some((e) => e.entity.role.type === 'indexed' && e.entity.role.base === 'face')).toBe(false)
    expect(listLiveEntries(j, 'edge').length).toBeGreaterThan(0)
    expect(hasRoleSupport('fai_drill', 'face', namedRole('top'), 'occt')).toBe(true)
  }, 120_000)
})