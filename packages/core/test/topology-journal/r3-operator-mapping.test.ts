import { describe, expect, it, beforeEach } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { brepOf } from '../../src/shape'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import { listLiveEntries } from '../../src/topology/journal/overlay-journal'
import { indexedRole, instanceRole, namedRole, xsectRole } from '../../src/topology/journal/role'
import { hasRoleSupport } from '../../src/topology/journal/support-table'
import { resolveTopoKey } from '../../src/topology/journal/resolve-topo-key'
import type { TopoKey } from '../../src/topology/journal/types'
import { makeOrigins, resetExportNameBindings } from './_support/shape-origin'

beforeEach(() => resetExportNameBindings())

async function run(source: string) {
  const r = await executeScript(source, { includeOutputs: true })
  if (r.failedAt) {
    const at = r.failedAt
    throw new Error(`script failed at ${at.lineNo}: ${at.message}`)
  }
  return r
}

function faceCom(shape: Shape, key: TopoKey): { x: number; y: number; z: number } {
  const kernel = getBrepApi()!
  const handle = resolveTopoKey(key, {
    shape,
    kernel,
    journal: journalOfShape(shape),
  }) as never
  return kernel.surfaceCenterOfMass(handle)
}

describe('R3.2 extrude profile-segment mapping', () => {
  it('maps 0-based contour segments to wall / profile edges / corners and caps', async () => {
    const r = await run(`
const sk = cad.sketch({ plane: 'XY', shapes: [{ kind: 'rect', w: 10, d: 20 }] })
const e = cad.extrude(sk, { length: 5 })
`)
    const s = r.outputs!.get('e') as Shape
    const j = journalOfShape(s)!
    expect(j).toBeDefined()
    expect(j.noTracking).toBeUndefined()
    const origin = Array.from(new Set(listLiveEntries(j, 'face').map((e) => e.origin)))[0]!
    const wallCenters = [0, 1, 2, 3].map((i) =>
      faceCom(s, { kind: 'face', origin, role: indexedRole('wall', i) }),
    )
    // 4 distinct wall faces at mid-height z=2.5.
    for (const c of wallCenters) expect(c.z).toBeCloseTo(2.5, 4)
    expect(new Set(wallCenters.map((c) => `${c.x.toFixed(2)}:${c.y.toFixed(2)}`)).size).toBe(4)
    // Caps: bottom z=0, top z=5.
    expect(faceCom(s, { kind: 'face', origin, role: namedRole('cap-bottom') }).z).toBeCloseTo(0, 4)
    expect(faceCom(s, { kind: 'face', origin, role: namedRole('cap-top') }).z).toBeCloseTo(5, 4)
    // Profile edges: prof-bottom at z=0, prof-top at z=5.
    for (let i = 0; i < 4; i++) {
      const bot = { kind: 'edge' as const, origin, role: indexedRole('prof-bottom', i) }
      const top = { kind: 'edge' as const, origin, role: indexedRole('prof-top', i) }
      const bh = resolveTopoKey(bot, { shape: s, kernel: getBrepApi()!, journal: j }) as never
      const th = resolveTopoKey(top, { shape: s, kernel: getBrepApi()!, journal: j }) as never
      expect(bh).toBeDefined()
      expect(th).toBeDefined()
      const bboxB = getBrepApi()!.getBoundingBox(bh)
      const bboxT = getBrepApi()!.getBoundingBox(th)
      expect((bboxB.zmin + bboxB.zmax) / 2).toBeCloseTo(0, 4)
      expect((bboxT.zmin + bboxT.zmax) / 2).toBeCloseTo(5, 4)
    }
    // Corners and vertical side edges.
    for (let i = 0; i < 4; i++) {
      const cb = { kind: 'vertex' as const, origin, role: indexedRole('corner-bottom', i) }
      const ct = { kind: 'vertex' as const, origin, role: indexedRole('corner-top', i) }
      const se = { kind: 'edge' as const, origin, role: indexedRole('side-edge', i) }
      expect(resolveTopoKey(cb, { shape: s, kernel: getBrepApi()!, journal: j })).toBeDefined()
      expect(resolveTopoKey(ct, { shape: s, kernel: getBrepApi()!, journal: j })).toBeDefined()
      const sh = resolveTopoKey(se, { shape: s, kernel: getBrepApi()!, journal: j }) as never
      const sb = getBrepApi()!.getBoundingBox(sh)
      expect(sb.zmin).toBeCloseTo(0, 4)
      expect(sb.zmax).toBeCloseTo(5, 4)
    }
    // All wall/edge/vertex roles are declared in support table.
    expect(hasRoleSupport('extrude', 'face', indexedRole('wall', 0), 'occt')).toBe(true)
    expect(hasRoleSupport('extrude', 'edge', indexedRole('side-edge', 0), 'occt')).toBe(true)
    expect(hasRoleSupport('extrude', 'vertex', indexedRole('corner-bottom', 0), 'occt')).toBe(true)
  }, 120_000)
})

describe('R3.3 pattern definition-slot mapping', () => {
  it('maps each linearPattern slot to instanceRole(base, k) with real geometry', async () => {
    const r = await run(`
const b = cad.box(10, 10, 10)
const p = cad.linearPattern(b, [1, 0, 0], 3, 20)
`)
    const p = r.outputs!.get('p') as Shape
    const j = journalOfShape(p)!
    expect(j).toBeDefined()
    expect(j.noTracking).toBeUndefined()
    const origin = listLiveEntries(j, 'face')[0]!.origin
    for (let k = 0; k < 3; k++) {
      const key = { kind: 'face' as const, origin, role: instanceRole(namedRole('top'), k) }
      const com = faceCom(p, key)
      expect(com.x).toBeCloseTo(5 + k * 20, 3)
      expect(com.z).toBeCloseTo(10, 3)
    }
    expect(hasRoleSupport('linearPattern', 'face', instanceRole(namedRole('top'), 0), 'occt')).toBe(true)
  }, 120_000)
})

describe('R3.4 boolean xsect / incident structural keys', () => {
  it('boolean emits xsect/incident roles from role-bearing neighbors', async () => {
    // Structural key normalization: xsect roles sort by topoKeyIndexKey and reject equal keys.
    const { a, b } = makeOrigins('a', 'b')
    const kA = { kind: 'face' as const, origin: a, role: namedRole('top') }
    const kB = { kind: 'face' as const, origin: b, role: namedRole('bottom') }
    const x1 = xsectRole(kA, kB)
    const x2 = xsectRole(kB, kA)
    expect(x1).toEqual(x2)
    expect(() => xsectRole(kA, kA)).toThrow()
    expect(hasRoleSupport('boolean', 'edge', x1, 'occt')).toBe(true)

    const r = await run(`
const a = cad.box(10, 10, 10)
const b = cad.box(10, 10, 10, { pnt: [5, 5, 5] })
const u = cad.union(a, b)
`)
    const u = r.outputs!.get('u') as Shape
    const j = journalOfShape(u)!
    expect(j).toBeDefined()
    expect(j.noTracking).toBeUndefined()
    const xsectEdges = listLiveEntries(j, 'edge').filter((e) => e.entity.role.type === 'xsect')
    // R5: boolean face history + primitive birth journals preserve neighbor face
  // roles, so new intersection edges receive deterministic xsect roles.
  expect(xsectEdges.length).toBeGreaterThan(0)
    const incidentVerts = listLiveEntries(j, 'vertex').filter((v) => v.entity.role.type === 'incident')
    const keys = incidentVerts.map((v) => JSON.stringify(v.entity.role))
    expect(new Set(keys).size).toBe(keys.length)
  }, 120_000)
})

describe('R3.5 fillet/chamfer native *Indexed history', () => {
  it('derives fillet-face from edgeGeneratedIndexed and fillet-rim from generated boundaries', async () => {
    const r = await run(`
const b = cad.box(10, 10, 10)
const e = cad.edgeRef(b, 1)
const f = cad.fillet(b, { edges: [e], radius: 2 })
`)
    const b = r.outputs!.get('b') as Shape
    const f = r.outputs!.get('f') as Shape
    const j = journalOfShape(f)!
    expect(j).toBeDefined()
    expect(j.noTracking).toBeUndefined()
    const inputEdges = listLiveEntries(journalOfShape(b)!, 'edge')
    const filletFaces = listLiveEntries(j, 'face').filter((e) => e.entity.role.type === 'fillet-face')
    expect(filletFaces.length).toBe(1)
    const role = filletFaces[0]!.entity.role
    if (role.type === 'fillet-face') {
      expect(role.parent.kind).toBe('edge')
      expect(role.parent.origin).toBe(b)
      expect(inputEdges.some((e) => e.origin === role.parent.origin
        && JSON.stringify(e.entity.role) === JSON.stringify(role.parent.role))).toBe(true)
    }
    const rims = listLiveEntries(j, 'edge').filter((e) => e.entity.role.type === 'fillet-rim')
    expect(rims.length).toBeGreaterThan(0)
    for (const rim of rims) {
      const rr = rim.entity.role
      if (rr.type === 'fillet-rim') {
        expect(rr.parent.kind).toBe('edge')
        expect(rr.parent.origin).toBe(b)
      }
    }
    // No count-paired fake roles: exactly parent edge + rim.
    expect(hasRoleSupport('fillet', 'face', role, 'occt')).toBe(true)
    expect(brepOf(b)).toBeDefined()
  }, 120_120)
})

describe('R3.6 shell / fai_drill non-regression', () => {
  it('carries inherited face + edge roles without fabricated new face roles', async () => {
    const r = await run(`
const b = cad.box(20, 20, 10)
const d = cad.fai_drill(b, { diameter: 4, depth: 0, position: [10, 10, 10], direction: [0, 0, -1] })
const s = cad.shell(b, { openFaces: ['>Z'], thickness: 1 })
`)
    const b = r.outputs!.get('b') as Shape
    for (const name of ['d', 's'] as const) {
      const s = r.outputs!.get(name) as Shape
      const j = journalOfShape(s)!
      expect(j, name).toBeDefined()
      expect(j.noTracking, name).toBeUndefined()
      const faces = listLiveEntries(j, 'face')
      const inherited = faces.filter((e) => e.origin === b)
      expect(inherited.length, name).toBeGreaterThanOrEqual(5)
      // No fabricated indexed('face' / 'edge' / 'vertex') ordinal roles.
      for (const kind of ['face', 'edge', 'vertex'] as const) {
        const own = listLiveEntries(j, kind).filter((e) => e.origin !== b)
        for (const e of own) {
          if (e.entity.role.type === 'indexed') {
            expect(['face', 'edge', 'vertex']).not.toContain(e.entity.role.base)
          }
        }
      }
      const edges = listLiveEntries(j, 'edge').filter((e) => e.origin === b)
      expect(edges.length, name).toBeGreaterThan(0)
    }
    expect(hasRoleSupport('shell', 'face', namedRole('bottom'), 'occt')).toBe(true)
    expect(hasRoleSupport('fai_drill', 'edge', indexedRole('wall', 0), 'occt')).toBe(false)
    expect(hasRoleSupport('fai_drill', 'edge', { type: 'instance', base: namedRole('top'), index: 0 }, 'occt')).toBe(true)
  }, 120_000)
})