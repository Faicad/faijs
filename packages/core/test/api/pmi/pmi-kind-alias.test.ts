/**
 * PMI legacy-literal read migration tests.
 *
 * Pins both the legacy input shape and the normalized current output for every
 * migration path: note/techNote, surfaceFinish (scope split), ASME GD&T
 * spellings, the theoreticalExact flag, and legacy surface-texture fields.
 * `Rmax` must NOT be disguised as a current parameter member.
 */

import { describe, it, expect } from 'vitest'
import {
  normalizePmiKind, migratePmiItem, migratePmiSet,
} from '../../../src/api/pmi/kind-alias'

const faceRef = {
  kind: 'face', origin: 's1', role: 'top',
  hint: { kind: 'face', surfaceType: 'plane', normal: [0, 0, 1] },
} as never

describe('kind-alias: normalizePmiKind', () => {
  it('note / techNote split by placement', () => {
    expect(normalizePmiKind('note', true)).toBe('localNote')
    expect(normalizePmiKind('note', false)).toBe('generalNote')
    expect(normalizePmiKind('techNote', false)).toBe('generalNote')
  })

  it('surfaceFinish splits by placement into the two surfaceTexture kinds', () => {
    expect(normalizePmiKind('surfaceFinish', true)).toBe('localSurfaceTexture')
    expect(normalizePmiKind('surfaceFinish', false)).toBe('generalSurfaceTexture')
  })

  it('current literals pass through unchanged', () => {
    expect(normalizePmiKind('dimension', false)).toBe('dimension')
    expect(normalizePmiKind('gdt', true)).toBe('gdt')
  })
})

describe('kind-alias: migratePmiItem', () => {
  it('legacy note without placement lifts text into generalNote.items[0]', () => {
    const out = migratePmiItem({ kind: 'note', text: '未注倒角 C0.5' })!
    expect(out).toEqual({ kind: 'generalNote', items: [{ text: '未注倒角 C0.5' }] })
  })

  it('legacy note with placement becomes localNote and keeps its text/target', () => {
    const out = migratePmiItem({ kind: 'note', text: '局部', target: faceRef })!
    expect(out.kind).toBe('localNote')
    expect((out as { text: string }).text).toBe('局部')
    expect((out as { target: unknown }).target).toBe(faceRef)
  })

  it('surfaceFinish with a face becomes localSurfaceTexture with renamed fields', () => {
    const out = migratePmiItem({
      kind: 'surfaceFinish', target: faceRef, parameter: 'Ra', value: 1.6,
      textureDirection: 'circular', method: 'milling',
    })!
    expect(out.kind).toBe('localSurfaceTexture')
    const st = out as { lay?: string; productionMethod?: string; textureDirection?: unknown; method?: unknown }
    expect(st.lay).toBe('circular')
    expect(st.productionMethod).toBe('milling')
    expect(st.textureDirection).toBeUndefined()
    expect(st.method).toBeUndefined()
  })

  it('surfaceFinish without a target becomes a target-free generalSurfaceTexture', () => {
    const out = migratePmiItem({ kind: 'surfaceFinish', parameter: 'Ra', value: 6.3 })!
    expect(out.kind).toBe('generalSurfaceTexture')
    expect('target' in out).toBe(false)
    expect((out as { value: number }).value).toBe(6.3)
  })

  it('Rmax is NOT remapped into the current parameter closed set', () => {
    const out = migratePmiItem({ kind: 'surfaceFinish', parameter: 'Rmax', value: 4 })!
    // Rmax is a legacy parameter; migrating it to Ra/Rz would be a disguised value.
    expect((out as { parameter: string }).parameter).toBe('Rmax')
  })

  it('ASME GD&T spellings map to ISO/GB names', () => {
    const cases: Array<[string, string]> = [
      ['circularity', 'roundness'],
      ['concentricity', 'coaxiality'],
      ['profileLine', 'lineProfile'],
      ['profileSurface', 'surfaceProfile'],
    ]
    for (const [legacy, normative] of cases) {
      const out = migratePmiItem({ kind: 'gdt', gdtType: legacy, target: faceRef, tolerance: 0.05 })!
      expect(out.kind).toBe('gdt')
      expect((out as { gdtType: string }).gdtType).toBe(normative)
    }
  })

  it('theoreticalExact flag is promoted to dimType', () => {
    const out = migratePmiItem({
      kind: 'dimension', dimType: 'linear', targets: [faceRef], theoreticalExact: true,
    })!
    expect((out as { dimType: string }).dimType).toBe('theoreticallyExactDimension')
    // legacy flag kept as diagnostic, not silently dropped
    expect((out as { theoreticalExact?: boolean }).theoreticalExact).toBe(true)
  })

  it('non-object entries are dropped by migratePmiSet', () => {
    const set = migratePmiSet({ items: [null, 42, { kind: 'datum', identifier: 'A' }] })
    expect(set.items).toHaveLength(1)
    expect(set.items[0].kind).toBe('datum')
  })

  it('malformed input (items not an array) throws', () => {
    expect(() => migratePmiSet({ items: 'not-an-array' as never })).toThrow(/items/)
  })
})
