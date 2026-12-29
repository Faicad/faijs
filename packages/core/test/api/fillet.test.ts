/**
 * fillet unit tests — parameter validation (assertFilletParams)
 *
 * Tests the parameter validation layer in isolation (no OCCT kernel needed).
 * Error code coverage: E_FILLET_NO_EDGES, E_FILLET_BAD_EDGE_REF, E_FILLET_BAD_RADIUS.
 */

import { describe, it, expect } from 'vitest'
import { assertFilletParams } from '../../src/api/fillet'
import { fakeOriginShape } from '../topology-journal/_support/shape-origin'

const baseShape = fakeOriginShape('rim')
const runtimeEdge = {
  kind: 'edge' as const,
  origin: baseShape,
  role: { type: 'named', name: 'rim' },
}
const exportedEdge = {
  kind: 'edge' as const,
  origin: 'var:base',
  role: '{"type":"named","name":"rim"}',
}

describe('assertFilletParams', () => {
  it('valid params pass with Shape origin; exported string origins are rejected', () => {
    expect(() => assertFilletParams({ edges: [runtimeEdge], radius: 2 })).not.toThrow()
    expect(() => assertFilletParams({ edges: [exportedEdge], radius: 2 })).toThrow(/E_FILLET_BAD_EDGE_REF/)
  })

  it('empty edges → E_FILLET_NO_EDGES', () => {
    expect(() => assertFilletParams({ edges: [], radius: 2 })).toThrow(/E_FILLET_NO_EDGES/)
  })

  it('missing edges → E_FILLET_NO_EDGES', () => {
    expect(() => assertFilletParams({ radius: 2 })).toThrow(/E_FILLET_NO_EDGES/)
  })

  it('edge without kind → E_FILLET_BAD_EDGE_REF', () => {
    expect(() => assertFilletParams({
      edges: [{ faces: [{ origin: 'a', role: 'r1' }, { origin: 'a', role: 'r2' }] }],
      radius: 2,
    })).toThrow(/E_FILLET_BAD_EDGE_REF/)
  })

  it('edge with wrong kind → E_FILLET_BAD_EDGE_REF', () => {
    expect(() => assertFilletParams({
      edges: [{ kind: 'face', faces: [{ origin: 'a', role: 'r1' }, { origin: 'a', role: 'r2' }] }],
      radius: 2,
    })).toThrow(/E_FILLET_BAD_EDGE_REF/)
  })

  it('legacy { kind:"edge", faces } ref is rejected → E_FILLET_BAD_EDGE_REF', () => {
    expect(() => assertFilletParams({
      edges: [{
        kind: 'edge',
        faces: [{ origin: 's2', role: 'top' }, { origin: 's2', role: 'front' }],
        hint: { kind: 'edge' },
      }],
      radius: 2,
    })).toThrow(/E_FILLET_BAD_EDGE_REF/)
  })

  it('edge with kind but no origin/role → E_FILLET_BAD_EDGE_REF', () => {
    expect(() => assertFilletParams({
      edges: [{ kind: 'edge', hint: { kind: 'edge' } }],
      radius: 2,
    })).toThrow(/E_FILLET_BAD_EDGE_REF/)
  })

  it('radius <= 0 → E_FILLET_BAD_RADIUS', () => {
    expect(() => assertFilletParams({ edges: [runtimeEdge], radius: 0 })).toThrow(/E_FILLET_BAD_RADIUS/)
    expect(() => assertFilletParams({ edges: [runtimeEdge], radius: -1 })).toThrow(/E_FILLET_BAD_RADIUS/)
  })

  it('radius NaN/Infinity → E_FILLET_BAD_RADIUS', () => {
    expect(() => assertFilletParams({ edges: [runtimeEdge], radius: NaN })).toThrow(/E_FILLET_BAD_RADIUS/)
    expect(() => assertFilletParams({ edges: [runtimeEdge], radius: Infinity })).toThrow(/E_FILLET_BAD_RADIUS/)
  })

  it('missing radius → E_FILLET_BAD_RADIUS', () => {
    expect(() => assertFilletParams({ edges: [runtimeEdge] })).toThrow(/E_FILLET_BAD_RADIUS/)
  })
})