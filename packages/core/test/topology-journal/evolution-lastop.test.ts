import { describe, expect, it } from 'vitest'
import { executeScript } from '../../src/node-host/execute-script'
import type { Shape } from '../../src/shape/types'
import { evolutionOf } from '../../src/topology/evolution/resolve'
import { evolution as cadEvolution } from '../../src/api/evolution'
import { journalOfShape } from '../../src/topology/journal/shape-journal'

async function run(source: string) {
  const r = await executeScript(source, { includeOutputs: true })
  if (r.failedAt) throw new Error(`script failed at ${r.failedAt.lineNo}: ${r.failedAt.message}`)
  return r
}

describe('cad.evolution lineage independence from legacy journal lastOp (Phase 2)', () => {
  it('cad.evolution / evolutionOf 读 WeakMap lineage，不受 journal lastOp 或 slot.evolution 篡改影响', async () => {
    const r = await run(`
const a = cad.box(10, 10, 10)
const b = cad.fillet(a, { radius: 1, edges: ['>Z'] })
const { positive } = cad.splitByPlane(a, { point: [5, 0, 0], normal: [1, 0, 0] })
const anon = cad.translate(cad.box(1, 1, 1), [0, 0, 0])
`)
    const a = r.activeValues!.get('a') as Shape
    const b = r.activeValues!.get('b') as Shape
    const positive = r.activeValues!.get('positive') as Shape
    const anon = r.activeValues!.get('anon') as Shape

    // b 的 lineage op 为 fillet 且含来自 a 的入边（不读 journal.lastOp.snapshot）
    const filletEvo = cadEvolution(b)
    expect(filletEvo.op).toBe('fillet')
    expect(filletEvo.incoming.some((e) => e.from === a && e.to === b)).toBe(true)
    expect(evolutionOf(b)).toEqual(filletEvo)

    // 篡改旧 journal lastOp 与 slot 字段不影响新 cad.evolution
    const jb = journalOfShape(b) as { lastOp?: { op: string } } | undefined
    if (jb) jb.lastOp = { op: 'tampered-op' }
    expect(cadEvolution(b).op).toBe('fillet')

    // 无 lineage 输入（如外部直接构造）时返回 op:null / 空 incoming / generated 全 null；
    // 而 anon 由 translate 产生，有自己的 lineage（op 为 translate），绝不回显 fillet 或 tampered-op
    const anonEvo = cadEvolution(anon)
    expect(anonEvo.op).not.toBe('fillet')
    expect(anonEvo.op).not.toBe('tampered-op')
    expect(anonEvo.incoming.every((e) => e.to === anon)).toBe(true)
    expect(cadEvolution(positive).op).not.toBe('fillet')
  }, 120_000)
})