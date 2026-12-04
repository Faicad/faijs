/**
 * 测量名册（F5）单测：格式稳定性 + BREP/mesh 两条口径 + 隐藏终端剔除。
 *
 * 这里不启真内核（单位测试只问「名册怎么算/怎么印」），内核契约已由
 * `test/api/measurement/measurement-script.test.ts` 在真 occt / brepkit 上验过。
 */
import { describe, expect, it } from 'vitest'
import { formatMeasurementRoster, measureTerminals } from '../../src/node-host/measure-roster'
import type { MeasurementSource } from '../../src/node-host/measure-roster'
import type { TerminalShape } from '../../src/lang/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'

/** 桩内核：只回名册要读的那五个数。 */
function stubKernel(box: { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number }): BrepEngineApi {
  return {
    getBoundingBox: () => box,
    subShapeCount: (_h: BrepHandle, type: string) => ({ vertex: 8, edge: 12, face: 6 })[type] ?? 0,
    isSolid: () => true,
    shapeType: () => 'solid',
  } as unknown as BrepEngineApi
}

const BOX = { xmin: 0, ymin: 0, zmin: 0, xmax: 20, ymax: 10, zmax: 5 }

describe('measureTerminals', () => {
  it('BREP 终端问内核：尺寸 / 顶点 / 面边 / 实体 / 类型', () => {
    const source: MeasurementSource = {
      terminals: [{ id: 'part' } as TerminalShape],
      outputs: new Map(),
      brepSolids: new Map([['part', { solid: 1 as BrepHandle, kernel: stubKernel(BOX) }]]),
    }
    const [m] = measureTerminals(source)
    expect(m).toEqual({
      name: 'part',
      size: [20, 10, 5],
      vertexCount: 8,
      faceCount: 6,
      edgeCount: 12,
      solid: true,
      shapeType: 'solid',
      source: 'brep',
    })
  })

  it('无内核时退 mesh：positions 现算尺寸、顶点数 = 点数', () => {
    const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 4, 2])
    const source: MeasurementSource = {
      terminals: [{ id: 'meshPart' } as TerminalShape],
      outputs: new Map([['meshPart', { positions }]]),
    }
    const [m] = measureTerminals(source)
    expect(m).toEqual({
      name: 'meshPart',
      size: [10, 4, 2],
      vertexCount: 3,
      source: 'mesh',
    })
  })

  it('隐藏终端（keep 的过程件）与无几何终端不进名册', () => {
    const source: MeasurementSource = {
      terminals: [
        { id: 'src', hidden: true } as TerminalShape,
        { id: 'ghost' } as TerminalShape,
        { id: 'kept' } as TerminalShape,
      ],
      outputs: new Map([['src', { positions: new Float32Array([0, 0, 0, 1, 1, 1]) }]]),
      brepSolids: new Map([['kept', { solid: 2 as BrepHandle, kernel: stubKernel(BOX) }]]),
    }
    expect(measureTerminals(source).map((m) => m.name)).toEqual(['kept'])
  })

  it('内核查询抛错时该终端降级 mesh，不让整张名册失败', () => {
    const broken = { getBoundingBox: () => { throw new Error('E_SHAPE_ID') } } as unknown as BrepEngineApi
    const source: MeasurementSource = {
      terminals: [{ id: 'a' } as TerminalShape, { id: 'b' } as TerminalShape],
      outputs: new Map([['b', { positions: new Float32Array([0, 0, 0, 2, 2, 2]) }]]),
      brepSolids: new Map([['a', { solid: 3 as BrepHandle, kernel: broken }]]),
    }
    const roster = measureTerminals(source)
    expect(roster.map((m) => [m.name, m.source])).toEqual([['b', 'mesh']])
  })
})

describe('formatMeasurementRoster', () => {
  it('格式稳定：`name W×D×H/verts`，逗号空格分隔', () => {
    const line = formatMeasurementRoster([
      { name: 'base', size: [60, 40, 10], vertexCount: 8, source: 'brep' },
      { name: 'boss', size: [10, 10, 3.5], vertexCount: 12, source: 'brep' },
    ])
    expect(line).toBe('base 60×40×10/8v, boss 10×10×3.5/12v')
  })

  it('空名册给 (none)', () => {
    expect(formatMeasurementRoster([])).toBe('(none)')
  })
})
