import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { evolutionOf } from '../../src/topology/evolution-query'
import { journalOfShape } from '../../src/topology/journal/shape-journal'

async function run(source: string) {
  const r = await executeScript(source, { includeOutputs: true })
  if (r.failedAt) throw new Error(`script failed at ${r.failedAt.lineNo}: ${r.failedAt.message}`)
  return r
}

describe('cad.evolution reads only the root journal lastOp', () => {
  it('returns the snapshot of a tracked op and never an older snapshot for an untracked op', async () => {
    const r = await run(`
const a = cad.box(10, 10, 10)
const b = cad.fillet(a, { radius: 1, edges: ['>Z'] })
const { positive } = cad.splitByPlane(a, { point: [5, 0, 0], normal: [1, 0, 0] })
const anon = cad.translate(cad.box(1, 1, 1), [0, 0, 0])
`)
    const b = r.activeValues!.get('b') as Shape
    const positive = r.activeValues!.get('positive') as Shape
    const anon = r.activeValues!.get('anon') as Shape

    expect(journalOfShape(b)?.lastOp).toMatchObject({ op: 'fillet' })
    expect(journalOfShape(b)?.lastOp?.snapshot?.op).toBe('fillet')
    const filletEvo = evolutionOf(b)
    expect(filletEvo.op).toBe('fillet')
    expect(filletEvo.coverage).not.toBe('none')

    // splitByPlane writes no journal / no lastOp: evolution must not echo the fillet snapshot.
    expect(journalOfShape(positive)?.lastOp).toBeUndefined()
    const afterUntracked = evolutionOf(positive)
    expect(afterUntracked.op).toBeNull()
    expect(afterUntracked.coverage).toBe('none')
    expect(afterUntracked.records).toEqual([])

    // An anonymous (no-tracking) op likewise exposes no lastOp snapshot.
    expect(journalOfShape(anon)?.noTracking).toBe(true)
    const anonEvo = evolutionOf(anon)
    expect(anonEvo.op).toBeNull()
    expect(anonEvo.coverage).toBe('none')

    // The earlier tracked shape keeps its own snapshot.
    expect(evolutionOf(b).op).toBe('fillet')
  }, 120_000)
})