/**
 * Phase 10: FreeCAD remaining App-layer tests port — carbon copy core test.
 * Host-contract shells (FCStd fixture, expression engine, 4 PlacementUpdate GUI
 * tests) are tracked in scripts/cross-repo-contract-ledger.json instead of
 * staying as empty `it.skip` placeholders in this repo.
 */
import { describe, it, expect } from 'vitest'
import { carbonCopy } from '../../src/sketch/edit.js'
import type { SketchInput } from '../../src/sketch/canonical.js'

describe('Remaining App-layer tests', () => {
  // PORTED (core): test_CarbonCopyReverseMapping — carbon copy index mapping
  // and transformed geometry. The FCStd-fixture variant stays in faijs-freecad.
  it('test_CarbonCopyReverseMapping: carbonCopy maps source indices and transforms geometry', () => {
    const dest: SketchInput = {
      geoms: [{ kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }],
      constraints: [],
    }
    const src: SketchInput = {
      geoms: [
        { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
        { kind: 'circle', cx: 5, cy: 5, r: 2 },
      ],
      constraints: [],
    }
    const res = carbonCopy(dest, src, { dx: 10, dy: 20 })
    expect(res.mapping.size).toBe(2)
    expect(res.mapping.get(0)).toBe(1)
    expect(res.mapping.get(1)).toBe(2)
    expect(res.input.geoms).toHaveLength(3)
    const copiedLine = res.input.geoms[1] as { kind: 'line'; x1: number; y1: number; x2: number; y2: number }
    const copiedCircle = res.input.geoms[2] as { kind: 'circle'; cx: number; cy: number; r: number }
    expect(copiedLine).toMatchObject({ x1: 10, y1: 20, x2: 20, y2: 20 })
    expect(copiedCircle).toMatchObject({ cx: 15, cy: 25, r: 2 })
  })
})