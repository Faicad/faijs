import { describe, it, expect } from 'vitest'
import { isTopoRef, originOf, resolveTopoArgs, resolveTopoValue } from '../../../src/topology/naming/ref-params'
import { TopoRefError } from '../../../src/topology/naming/types'
import { fakeOriginShape } from '../../topology-journal/_support/shape-origin'

const originP = fakeOriginShape('top')

describe('isTopoRef', () => {
  it('recognizes durable topology keys (runtime TopoKey) and rejects exported role strings', () => {
    expect(isTopoRef({ kind: 'face', origin: originP, role: { type: 'named', name: 'top' } })).toBe(true)
    // Exported JSON form (string role) must be imported via importTopoKey first.
    expect(isTopoRef({ kind: 'edge', origin: originP, role: '{"type":"named","name":"e1"}' })).toBe(false)
    expect(isTopoRef({ kind: 'vertex', origin: originP, role: { type: 'named', name: 'v1' } })).toBe(true)
  })
  it('rejects non-objects, null, arrays, other kinds and legacy shapes', () => {
    expect(isTopoRef(null)).toBe(false)
    expect(isTopoRef(undefined)).toBe(false)
    expect(isTopoRef('face')).toBe(false)
    expect(isTopoRef(42)).toBe(false)
    expect(isTopoRef([{ kind: 'face' }])).toBe(false)
    expect(isTopoRef({ kind: 'body' })).toBe(false)
    expect(isTopoRef({})).toBe(false)
    expect(isTopoRef({ kind: 'derived-face', origin: originP, role: {} })).toBe(false)
    expect(isTopoRef({ kind: 'face', origin: 'p', role: { type: 'named', name: 'top' } })).toBe(false)
    expect(isTopoRef({ kind: 'face', origin: 'var:p', role: { type: 'named', name: 'top' } })).toBe(false)
    expect(isTopoRef({ kind: 'face', origin: {}, role: { type: 'named', name: 'top' } })).toBe(false)
    expect(isTopoRef({ kind: 'edge', faces: [] })).toBe(false)
  })
})

describe('resolveTopoValue', () => {
  const NO_LOOKUP = () => undefined

  it('throws TopoRefError when the ref origin has no input shape', () => {
    expect(() => resolveTopoValue({ kind: 'face', origin: originP, role: { type: 'named', name: 'top' } }, NO_LOOKUP)).toThrowError(
      TopoRefError,
    )
  })

  it('recurses through arrays and plain objects, resolving leaf TopoRefs', () => {
    // no topo refs → unchanged structure
    const input = { blend: { radius: 2, edges: [[1, 2], 3] }, tag: 'x' }
    expect(resolveTopoValue(input, NO_LOOKUP)).toEqual(input)
    // array root
    expect(resolveTopoValue([1, { a: [true, null] }], NO_LOOKUP)).toEqual([1, { a: [true, null] }])
  })

  it('leaves primitives unchanged', () => {
    expect(resolveTopoValue('hi', NO_LOOKUP)).toBe('hi')
    expect(resolveTopoValue(7, NO_LOOKUP)).toBe(7)
    expect(resolveTopoValue(null, NO_LOOKUP)).toBeNull()
    expect(resolveTopoValue(undefined, NO_LOOKUP)).toBeUndefined()
  })

  it('enters nested objects and arrays to find topo refs', () => {
    // a nested face ref with an origin that has no input → throws, proving recursion reached it
    expect(() =>
      resolveTopoValue({ level: { items: [{ ref: { kind: 'face', origin: originP, role: { type: 'named', name: 'top' } } }] } }, NO_LOOKUP),
    ).toThrowError(TopoRefError)
  })
})

describe('originOf', () => {
  it('returns the Shape origin carried on the durable topology key', () => {
    const key = { kind: 'face', origin: originP, role: { type: 'named', name: 'top' } } as const
    expect(originOf(key)).toBe(originP)
    const nested = fakeOriginShape('e1')
    const nestedKey = { kind: 'edge', origin: nested, role: { type: 'named', name: 'e1' } } as const
    expect(originOf(nestedKey)).toBe(nested)
  })
})

describe('resolveTopoArgs', () => {
  const NO_LOOKUP = () => undefined

  it('returns a new object with plain params unchanged', () => {
    const params = { radius: 2, nested: { label: 'x', flags: [true, null] } }
    const out = resolveTopoArgs(params, NO_LOOKUP)
    expect(out).toEqual(params)
    expect(out).not.toBe(params)
  })

  it('looks up the origin Shape of a TopoRef inside params and throws when missing', () => {
    const seen: unknown[] = []
    const ref = { kind: 'face', origin: originP, role: { type: 'named', name: 'top' } } as const
    expect(() => resolveTopoArgs({ ref }, (origin) => { seen.push(origin); return undefined })).toThrowError(TopoRefError)
    expect(seen).toEqual([originP])
  })
})
