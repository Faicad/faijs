/**
 * api/appearance 单元测试：颜色归一化、外观合并、Shape 方法挂载。
 *
 * 设计文档 2026-10-05 v2 §4.1/§4.2：外观不是 op，是 Shape 实例方法
 * （`box1.setColor(...)` 走 `asm1.solve()` 同款成员调用语句形态）；
 * `appearance` 字段随 Shape 走双链路（编辑器只读字段，不依赖方法）。
 */

import { describe, it, expect } from 'vitest'
import {
  normalizeColor,
  mergeAppearance,
  attachAppearanceMethods,
  type PbrAppearance,
} from '../../src/api/appearance'
import type { Shape } from '../../src/shape/types'
import { compound, type CompoundShape } from '../../src/shape'

function fakeShape(appearance?: PbrAppearance, faceRanges?: Shape['faceRanges']): Shape {
  return {
    positions: new Float32Array(9),
    indices: new Uint32Array(3),
    appearance,
    faceRanges,
  }
}

/** 模拟 box 的 6 面 × 2 三角形区间（与 mesh/primitives.ts box 面序契约一致）。 */
const boxFaceRanges: Shape['faceRanges'] = [
  { start: 0, count: 2 },
  { start: 2, count: 2 },
  { start: 4, count: 2 },
  { start: 6, count: 2 },
  { start: 8, count: 2 },
  { start: 10, count: 2 },
]

describe('normalizeColor', () => {
  it('hex #rgb → sRGB 0–1（无 alpha）', () => {
    expect(normalizeColor('#f00')).toEqual({ rgb: [1, 0, 0] })
    expect(normalizeColor('#0f0')).toEqual({ rgb: [0, 1, 0] })
  })

  it('hex #rrggbb → sRGB 0–1', () => {
    expect(normalizeColor('#e53935')).toEqual({ rgb: [0xe5 / 255, 0x39 / 255, 0x35 / 255] })
    expect(normalizeColor('#000000')).toEqual({ rgb: [0, 0, 0] })
    expect(normalizeColor('#ffffff')).toEqual({ rgb: [1, 1, 1] })
  })

  it('hex #rrggbbaa → rgb + alpha（alpha 等价 opacity）', () => {
    expect(normalizeColor('#ff000080')).toEqual({ rgb: [1, 0, 0], alpha: 0x80 / 255 })
  })

  it('数组 [r,g,b] / [r,g,b,a]（sRGB 0–1）', () => {
    expect(normalizeColor([0.2, 0.4, 0.6])).toEqual({ rgb: [0.2, 0.4, 0.6] })
    expect(normalizeColor([0.2, 0.4, 0.6, 0.5])).toEqual({ rgb: [0.2, 0.4, 0.6], alpha: 0.5 })
  })

  it('越界/非法输入抛错（内部 API 参数严格）', () => {
    expect(() => normalizeColor([1.1, 0, 0])).toThrow(/0\.\.1/)
    expect(() => normalizeColor([0, -0.1, 0])).toThrow(/0\.\.1/)
    expect(() => normalizeColor('#12345')).toThrow(/invalid hex/)
    expect(() => normalizeColor('#12zzzz')).toThrow(/non-hex/)
    expect(() => normalizeColor('red')).toThrow(/unsupported color/)
  })
})

describe('mergeAppearance', () => {
  it('spec 中 undefined 字段不覆盖旧值', () => {
    const cur: PbrAppearance = { color: [1, 0, 0], opacity: 0.5, metalness: 0.9 }
    const merged = mergeAppearance(cur, { metalness: 0.2, roughness: 0.4, color: undefined })
    expect(merged).toEqual({ color: [1, 0, 0], opacity: 0.5, metalness: 0.2, roughness: 0.4 })
  })

  it('cur 为 undefined 时只取 spec', () => {
    expect(mergeAppearance(undefined, { roughness: 0.3 })).toEqual({ roughness: 0.3 })
  })
})

describe('attachAppearanceMethods（Shape 方法）', () => {
  it('挂载后方法可用：setColor hex → color 归一、无 alpha 不动 opacity', () => {
    const s = attachAppearanceMethods(fakeShape())
    const ret = s.setColor('#e53935')
    expect(ret).toBe(s) // 返回 this 可链式
    expect(s.appearance).toEqual({ color: [0xe5 / 255, 0x39 / 255, 0x35 / 255] })
  })

  it('setColor #rrggbbaa：alpha 归一为 opacity（权威字段）', () => {
    const s = attachAppearanceMethods(fakeShape())
    s.setColor('#ff000080')
    expect(s.appearance).toEqual({ color: [1, 0, 0], opacity: 0x80 / 255 })
  })

  it('setColor 数组 [r,g,b,a]：alpha 归入 opacity；后续无 alpha 的 setColor 不动 opacity', () => {
    const s = attachAppearanceMethods(fakeShape())
    s.setColor([1, 0, 0, 0.25])
    expect(s.appearance).toEqual({ color: [1, 0, 0], opacity: 0.25 })
    s.setColor('#00ff00') // 无 alpha → opacity 保留
    expect(s.appearance).toEqual({ color: [0, 1, 0], opacity: 0.25 })
  })

  it('setMaterial 合并材质参数（不含 color/opacity）', () => {
    const s = attachAppearanceMethods(fakeShape())
    s.setColor('#e53935').setMaterial({ metalness: 0.8, roughness: 0.2 })
    expect(s.appearance).toEqual({
      color: [0xe5 / 255, 0x39 / 255, 0x35 / 255],
      metalness: 0.8,
      roughness: 0.2,
    })
  })

  it('setOpacity 校验 0–1；链式返回 this', () => {
    const s = attachAppearanceMethods(fakeShape())
    expect(s.setOpacity(0.5).setMaterial({ unlit: true })).toBe(s)
    expect(s.appearance).toEqual({ opacity: 0.5, unlit: true })
    expect(() => s.setOpacity(1.5)).toThrow(/opacity/)
    expect(() => s.setOpacity(-0.1)).toThrow(/opacity/)
  })

  it('getAppearance：初始 undefined，设置后返回当前外观（只读视图）', () => {
    const s = attachAppearanceMethods(fakeShape())
    expect(s.getAppearance()).toBeUndefined()
    s.setColor('#ffffff')
    expect(s.getAppearance()).toEqual({ color: [1, 1, 1] })
  })

  it('幂等：重复挂载不覆盖已挂方法', () => {
    const s = attachAppearanceMethods(fakeShape())
    const again = attachAppearanceMethods(s)
    expect(again).toBe(s)
    expect(again.setColor('#000000')).toBe(s)
  })

  it('已有 appearance 的 Shape（继承/导入）挂载后方法在其上合并', () => {
    const s = attachAppearanceMethods(fakeShape({ metalness: 0.9 }))
    s.setColor('#ff0000')
    expect(s.appearance).toEqual({ metalness: 0.9, color: [1, 0, 0] })
  })
})

describe('mergeFaceAppearance（面级）', () => {
  it('setFaceColor 单个面 → materialGroups 正确区间 + 外观', () => {
    const s = attachAppearanceMethods(fakeShape(undefined, boxFaceRanges))
    s.setFaceColor([3], '#e53935') // 面 3 = −Y
    expect(s.materialGroups).toEqual([{ start: 6, count: 2, appearance: { color: [0xe5 / 255, 0x39 / 255, 0x35 / 255] } }])
  })

  it('多个面一次设置 → 按 start 排序的多个分组', () => {
    const s = attachAppearanceMethods(fakeShape(undefined, boxFaceRanges))
    s.setFaceColor([5, 1], '#ff0000') // 面 5 (−Z) 在面 1 (−X) 之后 → 排序
    expect(s.materialGroups).toEqual([
      { start: 2, count: 2, appearance: { color: [1, 0, 0] } },
      { start: 10, count: 2, appearance: { color: [1, 0, 0] } },
    ])
  })

  it('相邻面同外观 → 合并为一个分组', () => {
    const s = attachAppearanceMethods(fakeShape(undefined, boxFaceRanges))
    s.setFaceColor([0], '#00ff00').setFaceColor([1], '#00ff00')
    expect(s.materialGroups).toEqual([{ start: 0, count: 4, appearance: { color: [0, 1, 0] } }])
  })

  it('同一面重复设置 → 外观合并（spec 未设置字段保留旧值）', () => {
    const s = attachAppearanceMethods(fakeShape(undefined, boxFaceRanges))
    s.setFaceColor([2], '#ff0000').setFaceMaterial([2], { metalness: 0.8 })
    expect(s.materialGroups).toEqual([
      { start: 4, count: 2, appearance: { color: [1, 0, 0], metalness: 0.8 } },
    ])
  })

  it('已合并分组的部分区间再设置 → 拆分保留两侧', () => {
    const s = attachAppearanceMethods(fakeShape(undefined, boxFaceRanges))
    s.setFaceColor([0, 1], '#ff0000') // 合并 {0,4}
    s.setFaceColor([0], '#0000ff') // 拆分：{0,2} 蓝 + {2,4} 红
    expect(s.materialGroups).toEqual([
      { start: 0, count: 2, appearance: { color: [0, 0, 1] } },
      { start: 2, count: 2, appearance: { color: [1, 0, 0] } },
    ])
  })

  it('setFaceColor 携带 alpha → 归一为 opacity（权威字段）', () => {
    const s = attachAppearanceMethods(fakeShape(undefined, boxFaceRanges))
    s.setFaceColor([0], '#ff000080')
    expect(s.materialGroups).toEqual([
      { start: 0, count: 2, appearance: { color: [1, 0, 0], opacity: 0x80 / 255 } },
    ])
  })

  it('无面结构（布尔/组合/导入）→ 抛 E_FACE_UNAVAILABLE', () => {
    const s = attachAppearanceMethods(fakeShape())
    expect(() => s.setFaceColor([0], '#ff0000')).toThrow(/E_FACE_UNAVAILABLE/)
    expect(() => s.setFaceMaterial([0], { metalness: 1 })).toThrow(/E_FACE_UNAVAILABLE/)
  })

  it('面序号越界 / 非整数 → 抛 E_FACE_INDEX', () => {
    const s = attachAppearanceMethods(fakeShape(undefined, boxFaceRanges))
    expect(() => s.setFaceColor([6], '#ff0000')).toThrow(/E_FACE_INDEX.*out of range/)
    expect(() => s.setFaceColor([-1], '#ff0000')).toThrow(/E_FACE_INDEX/)
    expect(() => s.setFaceColor([1.5], '#ff0000')).toThrow(/E_FACE_INDEX/)
  })

  it('返回 this 可链式；materialGroups 与 appearance 互不影响', () => {
    const s = attachAppearanceMethods(fakeShape(undefined, boxFaceRanges))
    expect(s.setFaceColor([0], '#ff0000')).toBe(s)
    expect(s.appearance).toBeUndefined()
  })
})

describe('CompoundShape 外观传播（F1/F2）', () => {
  function makeCompound(): { comp: CompoundShape; leaves: Shape[]; nested: CompoundShape } {
    const leafA = attachAppearanceMethods(fakeShape({ color: [0, 0, 1] })) as Shape
    const leafB = attachAppearanceMethods(fakeShape()) as Shape
    const nestedLeaf = attachAppearanceMethods(fakeShape({ metalness: 0.5 })) as Shape
    const nestedRaw = { kind: 'compound', children: [nestedLeaf] } as unknown as CompoundShape
    const nested = attachAppearanceMethods(nestedRaw) as CompoundShape
    const comp = compound([leafA, leafB, nested as unknown as Shape])
    return { comp, leaves: [leafA, leafB, nestedLeaf], nested }
  }

  it('setColor 合并到根与所有后代 leaf，既有颜色被覆盖、已有其他字段保留', () => {
    const { comp, leaves } = makeCompound()
    const returned = comp.setColor('#ff0000')
    expect(returned).toBe(comp)
    expect(comp.appearance?.color).toEqual([1, 0, 0])
    expect(leaves[0]!.appearance?.color).toEqual([1, 0, 0])
    expect(leaves[1]!.appearance?.color).toEqual([1, 0, 0])
    expect(leaves[2]!.appearance?.color).toEqual([1, 0, 0])
    expect(leaves[2]!.appearance?.metalness).toBe(0.5)
  })

  it('setAppearance/setMaterial/setOpacity 只覆盖本次显式字段，保留 leaf 既有颜色', () => {
    const { comp, leaves } = makeCompound()
    comp.setAppearance({ roughness: 0.4 })
    expect(leaves[0]!.appearance).toEqual({ color: [0, 0, 1], roughness: 0.4 })
    expect(leaves[1]!.appearance).toEqual({ roughness: 0.4 })
    comp.setMaterial({ metalness: 0.8 })
    expect(leaves[0]!.appearance).toEqual({ color: [0, 0, 1], roughness: 0.4, metalness: 0.8 })
    expect(leaves[1]!.appearance).toEqual({ roughness: 0.4, metalness: 0.8 })
    expect(leaves[2]!.appearance).toEqual({ roughness: 0.4, metalness: 0.8 })
    comp.setOpacity(0.25)
    expect(comp.appearance?.opacity).toBe(0.25)
    expect(leaves[1]!.appearance).toEqual({ roughness: 0.4, metalness: 0.8, opacity: 0.25 })
    expect(leaves[0]!.appearance?.opacity).toBe(0.25)
    expect(leaves[1]!.appearance?.color).toBeUndefined()
  })

  it('共享子对象不重复合并；嵌套 compound 递归到最内层 leaf', () => {
    const shared = attachAppearanceMethods(fakeShape({ roughness: 0.1 })) as Shape
    const comp = attachAppearanceMethods({
      kind: 'compound',
      children: [shared, { kind: 'compound', children: [shared] }],
    }) as unknown as CompoundShape
    comp.setColor('#00ff00')
    expect(shared.appearance?.color).toEqual([0, 1, 0])
    expect(shared.appearance?.roughness).toBe(0.1)
  })

  it('面级方法作用于 compound 抛 E_FACE_UNAVAILABLE（不映射到 leaf）', () => {
    const { comp } = makeCompound()
    expect(() => comp.setFaceColor([0], '#ff0000')).toThrow(/E_FACE_UNAVAILABLE/)
    expect(() => comp.setFaceMaterial([0], { metalness: 1 })).toThrow(/E_FACE_UNAVAILABLE/)
  })

  it('getAppearance 返回根外观；appearance 字段可 JSON 序列化、方法不序列化', () => {
    const { comp } = makeCompound()
    comp.setColor('#ff0000')
    expect(comp.getAppearance()?.color).toEqual([1, 0, 0])
    const parsed = JSON.parse(JSON.stringify(comp)) as { appearance?: PbrAppearance; kind?: string }
    expect(parsed.kind).toBe('compound')
    expect(parsed.appearance?.color).toEqual([1, 0, 0])
    expect(Object.keys(parsed)).not.toContain('setAppearance')
  })
})
