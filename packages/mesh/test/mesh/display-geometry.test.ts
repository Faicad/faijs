import { describe, it, expect } from 'vitest'
import { displayGeometryOf } from '../../../core/src/display/display-geometry'
import { BREP_TESS } from '@faicad/faijs/shape/types'

const boxPositions = new Float32Array([
  0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
])
const boxIndices = new Uint32Array([0, 1, 2, 0, 2, 3])
const boxNormals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1])

describe('displayGeometryOf', () => {
  it('已给法线时按 indices 机械展开，不做插值', () => {
    const g = displayGeometryOf({ positions: boxPositions, indices: boxIndices, normals: boxNormals })
    expect(g).not.toBeNull()
    // 6 个索引顶点 → 18 个 float
    expect(g!.positions.length).toBe(18)
    expect(g!.normals.length).toBe(18)
    // 第二个三角形 = 顶点 0,2,3
    expect(Array.from(g!.positions.slice(0, 3))).toEqual([0, 0, 0])
    expect(Array.from(g!.positions.slice(6, 9))).toEqual([1, 1, 0])
    expect(Array.from(g!.positions.slice(12, 15))).toEqual([1, 1, 0])
    expect(Array.from(g!.positions.slice(15, 18))).toEqual([0, 1, 0])
    // 展开后法线逐点仍是 +Z
    expect(g!.normals[2]).toBeCloseTo(1)
    expect(g!.normals[17]).toBeCloseTo(1)
  })

  it('BREP_TESS 上的 OCCT 节点法线就是来源（不折痕）', () => {
    const shape = { positions: boxPositions, indices: boxIndices } as Record<string, unknown>
    shape[BREP_TESS as unknown as string] = { normals: boxNormals }
    const g = displayGeometryOf(shape as never)
    expect(g).not.toBeNull()
    expect(g!.positions.length).toBe(18)
    expect(g!.normals[2]).toBeCloseTo(1)
  })

  it('没有法线的索引几何走 60° 折痕（非索引输出）', () => {
    const g = displayGeometryOf({ positions: boxPositions, indices: boxIndices })
    expect(g).not.toBeNull()
    expect(g!.positions.length).toBe(18)
    expect(g!.normals.length).toBe(g!.positions.length)
  })

  it('法线长度与顶点数不匹配时返回 null（不猜）', () => {
    const g = displayGeometryOf({
      positions: boxPositions,
      indices: boxIndices,
      normals: new Float32Array(3),
    })
    expect(g).toBeNull()
  })

  it('index 越界时返回 null', () => {
    const g = displayGeometryOf({
      positions: boxPositions,
      indices: new Uint32Array([0, 1, 9]),
      normals: boxNormals,
    })
    expect(g).toBeNull()
  })

  it('非索引几何（顺序 indices）原样返回', () => {
    const seq = new Uint32Array([0, 1, 2, 3])
    const g = displayGeometryOf({ positions: boxPositions, indices: seq, normals: boxNormals })
    expect(g).not.toBeNull()
    expect(Array.from(g!.positions)).toEqual(Array.from(boxPositions))
    expect(Array.from(g!.normals)).toEqual(Array.from(boxNormals))
  })
})