/**
 * XCAF assembly STEP export tests — write/read round-trip with importAssemblyFromStep.
 */
import { describe, expect, it } from 'vitest'
import { exportAssemblyToStep } from '../src/brep/export/xcaf-assembly-export'
import {
  collectLeafParts, getKernel, importAssemblyFromStep, initOcctWasm, releaseAssemblyTree,
} from '../src/occt-kernel/occtKernel'

describe('exportAssemblyToStep (XCAF assembly write side)', () => {
  it('rejects an empty component list', async () => {
    await expect(exportAssemblyToStep([])).rejects.toThrow(/E_XCAF_ASSEMBLY_EMPTY/)
  })

  it('round-trips names, colours and assembly structure through STEP', async () => {
    const k = await initOcctWasm()
    const b1 = k.makeBox(2, 2, 2)
    const b2 = k.translate(k.makeBox(1, 1, 1), 5, 0, 0)
    const step = await exportAssemblyToStep(
      [
        { handle: b1, name: 'left_part', color: [1, 0, 0] },
        { handle: b2, name: 'right_part' },
      ],
      { name: 'my_root' },
    )
    expect(step).toContain('ISO-10303-21')
    expect(step).toContain('my_root')
    expect(step).toContain('left_part')
    expect(step).toContain('right_part')

    const nodes = await importAssemblyFromStep(new TextEncoder().encode(step))
    try {
      expect(nodes).toHaveLength(1)
      expect(nodes[0]!.name).toBe('my_root')
      expect(nodes[0]!.isAssembly).toBe(true)
      const leaves = collectLeafParts(nodes)
      expect(leaves.map((l) => l.name)).toEqual(['left_part', 'right_part'])
      expect(leaves[0]!.color).not.toBeNull()
    } finally {
      releaseAssemblyTree(k, nodes)
      k.release(b1)
      k.release(b2)
    }
  }, 120_000)

  it('honours assembly: false for a flat root product', async () => {
    const k = getKernel()
    const b = k.makeBox(1, 1, 1)
    const step = await exportAssemblyToStep([{ handle: b, name: 'solo' }], { assembly: false })
    expect(step).toContain('solo')
    k.release(b)
  }, 120_000)
})
