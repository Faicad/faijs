import { describe, it, expect } from 'vitest'
import { buildPartNaming } from '../../../src/topology/naming/build-naming'

describe('buildPartNaming', () => {
  it('builds hint-only face, edge, and vertex rows indexed by ordinal', () => {
    const naming = buildPartNaming({
      source: 'brep',
      faces: [
        { surfaceType: 'plane', normal: [0, 0, 1], center: [0, 0, 5], area: 10 },
        { surfaceType: 'cylinder', axis: { origin: [0, 0, 0], direction: [0, 0, 1] } },
      ],
      edges: [
        { length: 4, center: [1, 0, 0] },
        { length: 5, center: [0, 1, 0], axis: { origin: [0, 0, 0], direction: [1, 0, 0] } },
      ],
      vertices: [{ position: [1, 2, 3] }, {}],
    })

    expect(naming.source).toBe('brep')
    expect(naming.faceNaming).toHaveLength(2)
    expect(naming.faceNaming[0]!.hint.kind).toBe('face')
    expect(naming.faceNaming[1]!.hint.surfaceType).toBe('cylinder')
    expect(naming.edgeNaming).toHaveLength(2)
    expect(naming.edgeNaming[0]!.hint.length).toBe(4)
    expect(naming.vertexNaming).toHaveLength(2)
    expect(naming.vertexNaming[0]!.hint.position).toEqual([1, 2, 3])
    expect(naming.vertexNaming[1]!.hint).toEqual({ kind: 'vertex' })
  })

  it('omits vertex rows when the input has no vertices', () => {
    const naming = buildPartNaming({ source: 'mesh', faces: [], edges: [] })
    expect(naming.faceNaming).toEqual([])
    expect(naming.edgeNaming).toEqual([])
    expect(naming.vertexNaming).toEqual([])
  })
})
