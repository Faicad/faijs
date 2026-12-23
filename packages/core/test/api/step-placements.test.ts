/**
 * stepPlacements — read-only STEP assembly placement metadata (I-08).
 *
 * Kernel `faceDetails` / `edgeDetails` already return world coordinates; this
 * API only exposes the recorded 3x4 row-major locations from `faijs:assemblyMembers`.
 */
import { describe, expect, it } from 'vitest'
import { stepPlacements } from '../../src/api/step-placements'
import type { Shape } from '../../src/shape/types'

function shapeWithMetadata(metadata: Record<string, unknown>): Shape {
  return { meta: { metadata } } as unknown as Shape
}

describe('cad.stepPlacements', () => {
  it('returns 12-element row-major location and member fields in order', () => {
    const members = [
      {
        name: 'partA',
        path: 'root/partA',
        location: [1, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, 30],
        bbox: { xmin: 10, xmax: 12, ymin: 20, ymax: 22, zmin: 30, zmax: 32 },
        centerOfMass: { x: 11, y: 21, z: 31 },
        volume: 8,
        faceCount: 6,
      },
    ]
    const placements = stepPlacements(shapeWithMetadata({
      'faijs:assemblyMembers': JSON.stringify(members),
    }))
    expect(placements).toHaveLength(1)
    expect(placements[0]).toMatchObject({
      name: 'partA',
      path: 'root/partA',
      location: [1, 0, 0, 10, 0, 1, 0, 20, 0, 0, 1, 30],
      volume: 8,
      faceCount: 6,
    })
  })

  it('returns an empty array when metadata is missing or invalid', () => {
    expect(stepPlacements(shapeWithMetadata({}))).toEqual([])
    expect(stepPlacements(shapeWithMetadata({ 'faijs:assemblyMembers': 'not-json' }))).toEqual([])
    expect(stepPlacements(shapeWithMetadata({ 'faijs:assemblyMembers': '{"a":1}' }))).toEqual([])
  })

  it('keeps null location when a member has no placement matrix', () => {
    const placements = stepPlacements(shapeWithMetadata({
      'faijs:assemblyMembers': JSON.stringify([{ name: 'flat', location: null }]),
    }))
    expect(placements[0]?.name).toBe('flat')
    expect(placements[0]?.location).toBeNull()
  })
})