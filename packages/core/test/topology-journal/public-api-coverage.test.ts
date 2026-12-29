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
import { makeOrigins, resetExportNameBindings } from './_support/shape-origin'

describe('topology journal public API coverage', () => {
  it('constructs and compares every structured role variant', () => {
    const { a, b } = makeOrigins('a', 'b')
    const n = namedRole('top')
    const i = indexedRole('wall', 0)
    const inst = instanceRole(i, 1)
    const adj = adjacentRole([n, namedRole('front')])
    const f: TopoKey = { kind: 'face', origin: a!, role: n }
    const g: TopoKey = { kind: 'face', origin: b!, role: n }
    const xs = xsectRole(f, g)
    const ff = filletFaceRole({ kind: 'edge', origin: a!, role: adj })
    const fr = filletRimRole({ kind: 'edge', origin: a!, role: adj }, 'a')
    const inc = incidentRole([
      { kind: 'edge', origin: a!, role: adj },
      { kind: 'edge', origin: b!, role: adj },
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
    resetExportNameBindings()
    const { a, b } = makeOrigins('a', 'b')
    const role = namedRole('top')
    expect(mapRoleOrigin(role, () => b!)).toEqual(role)
    for (const engine of ['occt', 'smlib', 'brepkit'] as const) {
      for (const kind of ['face', 'edge', 'vertex'] as const) {
        expect(typeof hasRoleSupport('box', kind, role, engine)).toBe('boolean')
      }
    }
    const key = topo('face', a!, role)
    expect(key.origin).toBe(a)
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
