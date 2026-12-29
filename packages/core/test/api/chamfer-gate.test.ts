/**
 * chamfer 参数门禁（assertChamferParams）单测：只接受运行时 TopoKey / 导出串
 * TopoKey 与选择器/Shape；旧 `{ kind:'edge', faces:[...] }` 形态必须拒绝。
 */
import { describe, expect, it } from 'vitest'
import { assertChamferParams } from '../../src/api/chamfer'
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

describe('assertChamferParams edge reference gate', () => {
  it('accepts runtime TopoKey with Shape origin and rejects exported string origins', () => {
    expect(() => assertChamferParams({ edges: [runtimeEdge], type: 'equal', width: 1 })).not.toThrow()
    expect(() => assertChamferParams({ edges: [exportedEdge], type: 'equal', width: 1 })).toThrow(/E_CHAMFER_BAD_EDGE_REF/)
  })

  it('rejects legacy { kind:"edge", faces } refs with E_CHAMFER_BAD_EDGE_REF', () => {
    expect(() => assertChamferParams({
      edges: [{
        kind: 'edge',
        faces: [{ origin: 's2', role: 'top' }, { origin: 's2', role: 'front' }],
        hint: { kind: 'edge' },
      }],
      type: 'equal',
      width: 1,
    })).toThrow(/E_CHAMFER_BAD_EDGE_REF/)
  })

  it('rejects edge objects without origin/role', () => {
    expect(() => assertChamferParams({
      edges: [{ kind: 'edge' }],
      type: 'equal',
      width: 1,
    })).toThrow(/E_CHAMFER_BAD_EDGE_REF/)
  })
})