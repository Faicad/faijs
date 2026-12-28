/**
 * Revolve topology identity regression (R4/R5 hard cut).
 *
 * Historically this was a probe dumping `runtimeLineage.outputTablesByPart`
 * (removed in R5) for an XY-plane revolve that now correctly rejects with
 * `E_REVOLVE_ZERO_THICKNESS`. The meaningful invariant is that a valid
 * XZ-plane revolve produces a per-Shape `TopoJournal` with structured `Role`
 * objects — no part-key side tables and no string roles / hints.
 */
import { describe, expect, it } from 'vitest'
import { createNodePorts } from '../../src/node'
import { createEditorRuntime } from '../support/editor-ops'
import { journalOfShape } from '../../src/topology/journal/shape-journal'
import { listLiveEntries } from '../../src/topology/journal/overlay-journal'
import type { Shape } from '../../src/shape/types'

const SQUARE_XZ = `{ contours: [{ segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 10 },
  { kind: 'line', x1: 10, y1: 10, x2: 0, y2: 10 },
  { kind: 'line', x1: 0, y1: 10, x2: 0, y2: 0 },
], closed: true }] }`

describe('revolve roles (TopoJournal)', () => {
  it('XZ revolve carries structured rev-face / bottom / top roles on the shape journal', async () => {
    const runtime = createEditorRuntime(createNodePorts(), 'brep')
    const code = `
      const part0 = cad.profile({ plane: 'XZ', ${SQUARE_XZ.slice(1, -1)} })
      const part1 = cad.revolve(part0, { axis: [0, 0, 1], at: [0, 0, 0], angle: 6.283185307179586 })
    `
    const r = await runtime.execute(code, { topology: 'auto' })
    expect(r.failedAt).toBeUndefined()
    const part1 = r.outputs.get('part1' as never) as Shape
    const journal = journalOfShape(part1 as object)
    expect(journal).toBeDefined()
    expect(journal!.noTracking).toBeUndefined()
    const faces = listLiveEntries(journal!, 'face')
    expect(faces.length).toBe(3)
    const roles = faces.map((e) => [e.origin, JSON.stringify(e.entity.role), e.entity.ordinals])
    expect(roles).toEqual(expect.arrayContaining([
      ['var:part1', JSON.stringify({ type: 'indexed', base: 'rev-face', index: 0 }), [1]],
      ['var:part1', JSON.stringify({ type: 'named', name: 'bottom' }), [0]],
      ['var:part1', JSON.stringify({ type: 'named', name: 'top' }), [2]],
    ]))
    runtime.dispose()
  }, 120_000)
})
