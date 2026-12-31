/**
 * chamfer 参数门禁（assertChamferParams）单测：接受 EntityInput（EntityRef / Selection /
 * 非空选择器字符串 / 'all' / 数组），拒绝旧 TopoKey、独立 Edge Shape 与裸数字序号。
 */
import { describe, expect, it } from 'vitest'
import { solid } from '../../src/shape'
import { assertChamferParams } from '../../src/api/chamfer'
import type { EntityRef } from '../../src/topology/entity/types'

const baseShape = solid({ positions: new Float32Array([0,0,0,1,0,0,0,1,0]), indices: new Uint32Array([0,1,2]) })
const edgeRef: EntityRef = { shape: baseShape, kind: 'edge', ordinal: 1 }
const runtimeTopoKey = {
  kind: 'edge' as const,
  origin: baseShape,
  role: { type: 'named', name: 'rim' },
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn()
    return undefined
  } catch (e) {
    return (e as { code?: string }).code
  }
}

describe('assertChamferParams edge reference gate', () => {
  it('accepts edge EntityRef / selector / Selection forms', () => {
    expect(codeOf(() => assertChamferParams({ edges: [edgeRef], type: 'equal', width: 1 }))).toBeUndefined()
    expect(codeOf(() => assertChamferParams({ edges: '|Z', type: 'equal', width: 1 }))).toBeUndefined()
    expect(codeOf(() => assertChamferParams({ edges: 'all', type: 'equal', width: 1 }))).toBeUndefined()
  })

  it('rejects legacy TopoKey / plain objects / Edge Shape / numbers with E_SELECTION_BAD_INPUT', () => {
    expect(codeOf(() => assertChamferParams({ edges: [runtimeTopoKey], type: 'equal', width: 1 }))).toBe('E_SELECTION_BAD_INPUT')
    expect(codeOf(() => assertChamferParams({ edges: [{ kind: 'edge' }], type: 'equal', width: 1 }))).toBe('E_SELECTION_BAD_INPUT')
    expect(codeOf(() => assertChamferParams({ edges: [baseShape], type: 'equal', width: 1 }))).toBe('E_SELECTION_BAD_INPUT')
    expect(codeOf(() => assertChamferParams({ edges: [2], type: 'equal', width: 1 }))).toBe('E_SELECTION_BAD_INPUT')
  })

  it('rejects missing/empty edges with E_SELECTION_EMPTY and bad widths with E_CHAMFER_BAD_WIDTH', () => {
    expect(codeOf(() => assertChamferParams({ type: 'equal', width: 1 }))).toBe('E_SELECTION_EMPTY')
    expect(codeOf(() => assertChamferParams({ edges: [], type: 'equal', width: 1 }))).toBe('E_SELECTION_EMPTY')
    expect(codeOf(() => assertChamferParams({ edges: edgeRef, type: 'equal', width: 0 }))).toBe('E_CHAMFER_BAD_WIDTH')
  })
})
