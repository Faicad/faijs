/**
 * 测量名册（F5）单测：格式稳定性 + BREP/mesh 两条口径 + 隐藏终端剔除。
 *
 * 这里不启真内核（单位测试只问「名册怎么算/怎么印」），内核契约已由
 * `test/api/measurement/measurement-script.test.ts` 在真 occt / brepkit 上验过。
 */
import { describe, expect, it } from 'vitest'
import { formatMeasurementRoster, measureTerminals, measurementRosterNotes } from '../../src/measurement/measure-roster'
import type { MeasurementSource } from '../../src/measurement/measure-roster'
import type { TerminalShape } from '../../src/lang/types'
import type { BrepHandle } from '../../src/brep/engine/types'
import type { BrepEngineApi } from '../../src/brep/engine/primitives'

/** 桩内核：只回名册要读的那几个数（P5 起多问 volume / isValid）。 */
function stubKernel(
  box: { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number },
  extra: { volume?: number; valid?: boolean; solid?: boolean; shapeType?: string } = {},
): BrepEngineApi {
  return {
    getBoundingBox: () => box,
    subShapeCount: (_h: BrepHandle, type: string) => ({ vertex: 8, edge: 12, face: 6 })[type] ?? 0,
    isSolid: () => extra.solid ?? true,
    isValid: () => extra.valid ?? true,
    getVolume: () => {
      if (extra.volume === undefined) throw new Error('E_SHAPE_ID')
      return extra.volume
    },
    shapeType: () => extra.shapeType ?? 'solid',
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
      valid: true,
      watertight: true,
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

describe('P5 名册补 volume / 闭合性', () => {
  const box = { xmin: 0, ymin: 0, zmin: 0, xmax: 60, ymax: 40, zmax: 10 }

  it('P5-1 BREP 实体：文本逐字 `base 60×40×10/8v/6f/12e/V=24000.00/W=ok`', () => {
    const source: MeasurementSource = {
      terminals: [{ id: 'base' } as TerminalShape],
      outputs: new Map(),
      brepSolids: new Map([['base', { solid: 1 as BrepHandle, kernel: stubKernel(box, { volume: 24000 }) }]]),
    }
    const [m] = measureTerminals(source)
    expect(m?.volume).toBe(24000)
    expect(m?.valid).toBe(true)
    expect(m?.watertight).toBe(true)
    expect(formatMeasurementRoster(measureTerminals(source))).toBe('base 60×40×10/8v/6f/12e/V=24000.00/W=ok/BV=ok')
  })

  it('P5-2 mesh 终端：文本只到 /Nv，不出现 f/e/V/W', () => {
    const positions = new Float32Array([0, 0, 0, 10, 0, 0, 0, 4, 2])
    const source: MeasurementSource = {
      terminals: [{ id: 'm' } as TerminalShape],
      outputs: new Map([['m', { positions }]]),
    }
    const line = formatMeasurementRoster(measureTerminals(source))
    expect(line).toBe('m 10×4×2/3v')
    expect(line).not.toMatch(/[fFeEVW]=/)
  })

  it('P5-3 compound 终端：volume 为各副本之和，W=no（isSolid=false）', () => {
    const grid = { xmin: 0, ymin: 0, zmin: 0, xmax: 25, ymax: 25, zmax: 10 }
    const source: MeasurementSource = {
      terminals: [{ id: 'g' } as TerminalShape],
      outputs: new Map(),
      brepSolids: new Map([
        ['g', { solid: 2 as BrepHandle, kernel: stubKernel(grid, { volume: 4000, solid: false, shapeType: 'compound' }) }],
      ]),
    }
    const line = formatMeasurementRoster(measureTerminals(source))
    expect(line).toContain('V=4000.00')
    expect(line).toContain('W=no')
  })

  it('P5-4 空名册仍 (none)', () => {
    expect(formatMeasurementRoster([])).toBe('(none)')
  })

  it('BV 与 W 解耦：闭合拓扑但 isValid=false 时 W=ok/BV=no 并给出备注', () => {
    // compound 包 1 个 solid；edgeToFaceMap 每条边被两个面引用（计 2）。
    const kernel = {
      ...stubKernel({ xmin: 0, ymin: 0, zmin: 0, xmax: 10, ymax: 10, zmax: 10 }, {
        volume: 1000, valid: false, solid: false, shapeType: 'compound',
      }),
      subShapeCount: (_h: BrepHandle, type: string) => ({ vertex: 8, edge: 12, face: 6, solid: 1 })[type] ?? 0,
      edgeToFaceMap: () => [11, 2, 101, 102, 12, 2, 101, 103, 13, 2, 101, 104],
      getSubShapes: () => [],
    } as unknown as BrepEngineApi
    const source: MeasurementSource = {
      terminals: [{ id: 'c' } as TerminalShape],
      outputs: new Map(),
      brepSolids: new Map([['c', { solid: 4 as BrepHandle, kernel }]]),
    }
    const roster = measureTerminals(source)
    const [m] = roster
    expect(m?.watertight).toBe(true)
    expect(m?.valid).toBe(false)
    expect(formatMeasurementRoster(roster)).toBe('c 10×10×10/8v/6f/12e/V=0.00/W=ok/BV=no')
    expect(measurementRosterNotes(roster)).toEqual([
      expect.stringContaining('isValid=false'),
    ])
  })

  it('W=no 但不给 BV 备注：valid=false 且未闭合时不触发 note', () => {
    const kernel = {
      ...stubKernel(BOX, { volume: 100, valid: false, solid: false, shapeType: 'compound' }),
      subShapeCount: (_h: BrepHandle, type: string) => ({ vertex: 8, edge: 12, face: 6, solid: 1 })[type] ?? 0,
      edgeToFaceMap: () => [11, 1, 101],
      getSubShapes: () => [],
    } as unknown as BrepEngineApi
    const source: MeasurementSource = {
      terminals: [{ id: 'c' } as TerminalShape],
      outputs: new Map(),
      brepSolids: new Map([['c', { solid: 5 as BrepHandle, kernel }]]),
    }
    const roster = measureTerminals(source)
    expect(roster[0]?.watertight).toBe(false)
    expect(measurementRosterNotes(roster)).toEqual([])
  })

  it('单项内核查询抛错只丢该字段（不整条降级）', () => {
    const source: MeasurementSource = {
      terminals: [{ id: 'p' } as TerminalShape],
      outputs: new Map(),
      // volume 查询抛错（stub 里 extra.volume 未给即抛）
      brepSolids: new Map([['p', { solid: 3 as BrepHandle, kernel: stubKernel(box) }]]),
    }
    const [m] = measureTerminals(source)
    expect(m?.source).toBe('brep')
    expect(m?.volume).toBeUndefined()
    expect(formatMeasurementRoster([m!])).toBe('p 60×40×10/8v/6f/12e/W=ok/BV=ok')
  })
})
