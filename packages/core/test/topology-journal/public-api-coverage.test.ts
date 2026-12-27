import { describe, expect, it } from 'vitest'
import {
  namedRole,
  indexedRole,
  instanceRole,
  adjacentRole,
  xsectRole,
  filletFaceRole,
  filletRimRole,
  incidentRole,
  sameRole,
  mapRoleOrigin,
  hasRoleSupport,
  normalizeRole,
  topo,
} from '../../src/topology/journal/index'
import type { TopoKey } from '../../src/topology/journal/index'
import {
  setCurrentRootOrigin,
  takeCurrentRootOrigin,
  pushRootOriginFrame,
  removeRootOriginFrame,
  consumeCurrentRootOriginFrame,
  clearRootOriginFrames,
} from '../../src/runtime-state'

describe('topology journal public API coverage', () => {
  it('constructs and compares every structured role variant', () => {
    const n = namedRole('top')
    const i = indexedRole('wall', 0)
    const inst = instanceRole(i, 1)
    const adj = adjacentRole([n, namedRole('front')])
    const f: TopoKey = { kind: 'face', origin: 'var:a', role: n }
    const g: TopoKey = { kind: 'face', origin: 'var:b', role: n }
    const xs = xsectRole(f, g)
    const ff = filletFaceRole({ kind: 'edge', origin: 'var:a', role: adj })
    const fr = filletRimRole({ kind: 'edge', origin: 'var:a', role: adj }, 'a')
    const inc = incidentRole([
      { kind: 'edge', origin: 'var:a', role: adj },
      { kind: 'edge', origin: 'var:b', role: adj },
    ])
    expect(sameRole(n, normalizeRole(n))).toBe(true)
    expect(sameRole(i, inst)).toBe(false)
    expect(adj.type).toBe('adjacent')
    expect(xs.type).toBe('xsect')
    expect(ff.type).toBe('fillet-face')
    expect(fr.type).toBe('fillet-rim')
    expect(inc.type).toBe('incident')
  })

  it('maps origins and reports per-engine role support', () => {
    const role = namedRole('top')
    expect(mapRoleOrigin(role, (o) => `x:${o}`)).toEqual(role)
    for (const engine of ['occt', 'smlib', 'brepkit'] as const) {
      for (const kind of ['face', 'edge', 'vertex'] as const) {
        expect(typeof hasRoleSupport('box', kind, role, engine)).toBe('boolean')
      }
    }
    const key = topo('face', 'stock:v1', role)
    expect(key.origin).toBe('stock:v1')
    setCurrentRootOrigin('x')
    expect(takeCurrentRootOrigin()).toBe('x')
    expect(takeCurrentRootOrigin()).toBeUndefined()

    // R2.3 identity-paired root origin frames.
    const frame = { bindings: 'y' }
    pushRootOriginFrame(frame)
    expect(consumeCurrentRootOriginFrame()).toBe(frame)
    pushRootOriginFrame(frame)
    removeRootOriginFrame(frame)
    clearRootOriginFrames()
    expect(consumeCurrentRootOriginFrame()).toBeUndefined()
  })
})