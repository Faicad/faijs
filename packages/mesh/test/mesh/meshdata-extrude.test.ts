/**
 * meshdata-extrude — `extrudeShape` 与 three r162 `ExtrudeGeometry` 的 golden 对照。
 *
 * 对照策略（方案 R1/R2/R6）：
 * - three `Shape.extractPoints(curveSegments)` 会把每段（含直线）细分为
 *   curveSegments+1 个冗余点；`extrudeShape` 输出干净网格（不细分直线）。
 *   因此 three 参照输出（非索引三角流，已由 three r162 预采集到
 *   `meshdata-extrude.golden.ts`）先按坐标**去重**、再与我们的输出比对：
 *   positions 顶点集合、面法线集合均须逐位相等（Object.is）。
 * - 曲线采样（bezier/arc）的一致性由 `primitives/svg/svg-path` 层负责
 *   （见 test/primitives/svg-path.test.ts），本文件只验证折线轮廓的拉伸语义。
 * - golden 来源：three r162（REVISION=162），固定输入，2026-12-17 采集，
 *   见 golden 文件头 / scripts/collect-three-r162-golden.mjs。测试不依赖 three 包。
 *
 * 运行：npx vitest run test/mesh/meshdata-extrude.test.ts
 */
import { describe, it, expect } from 'vitest'
import { extrudeShape } from '@faicad/faijs-mesh/mesh/meshdata/extrude'
import type { Contour } from '@faicad/faijs-mesh/mesh/meshdata/contour'
import { GOLDEN } from './meshdata-extrude.golden'

/** 逐位比较两个数组（Object.is，-0/0 视为相等——浮点符号无关）。 */
function expectExact(actual: ArrayLike<number>, expected: ArrayLike<number>, label: string): void {
  expect(actual.length).toBe(expected.length)
  for (let i = 0; i < actual.length; i++) {
    if (!(Object.is(actual[i], expected[i]) || (actual[i] === 0 && expected[i] === 0))) {
      throw new Error(`${label}: bit mismatch at [${i}]: ${actual[i]} !== ${expected[i]}`)
    }
  }
}

/** 我们的索引几何展开为三角流（每三角形 3 顶点坐标副本 / 法线副本）。 */
function oursExtrude(contours: Contour[], depth: number): { positions: number[]; normals: number[] } {
  const shape = extrudeShape(contours, depth)
  const positions: number[] = []
  const normals: number[] = []
  for (const i of shape.indices) {
    positions.push(shape.positions[i * 3], shape.positions[i * 3 + 1], shape.positions[i * 3 + 2])
    normals.push(shape.normals![i * 3], shape.normals![i * 3 + 1], shape.normals![i * 3 + 2])
  }
  return { positions, normals }
}

/** 矩形外环 + 矩形孔。 */
function rectWithHole(cwOuter: boolean): Contour {
  const outer: [number, number][] = cwOuter
    ? [[0, 0], [0, 10], [10, 10], [10, 0]] // CW（Y-up shoelace<0）
    : [[0, 0], [10, 0], [10, 10], [0, 10]] // CCW
  const hole: [number, number][] = cwOuter
    ? [[3, 3], [7, 3], [7, 7], [3, 7]] // CCW
    : [[3, 3], [3, 7], [7, 7], [7, 3]] // CW
  return {
    outer: outer.map(([x, y]) => ({ x, y })),
    holes: [hole.map(([x, y]) => ({ x, y }))],
  }
}

/** 去重后的顶点集合（排序），与 golden 的 verts 同构。 */
function dedupSorted(arr: ArrayLike<number>): number[] {
  const seen = new Set<string>()
  const out: number[] = []
  for (let i = 0; i < arr.length / 3; i++) {
    const k = `${arr[i * 3]},${arr[i * 3 + 1]},${arr[i * 3 + 2]}`
    if (!seen.has(k)) {
      seen.add(k)
      out.push(arr[i * 3], arr[i * 3 + 1], arr[i * 3 + 2])
    }
  }
  return out.sort((a, b) => a - b)
}

/** 三角流的面法线集合（排序后展开为数值），与 golden 的 normals 同构。 */
function faceNormalSet(arr: ArrayLike<number>): number[] {
  const set = new Set<string>()
  for (let i = 0; i < arr.length; i += 9) {
    const ax = arr[i], ay = arr[i + 1], az = arr[i + 2]
    const bx = arr[i + 3], by = arr[i + 4], bz = arr[i + 5]
    const cx = arr[i + 6], cy = arr[i + 7], cz = arr[i + 8]
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1
    nx /= len; ny /= len; nz /= len
    set.add(`${nx},${ny},${nz}`)
  }
  return [...set].sort().flatMap((t) => t.split(',').map(Number))
}

/** 用预采集的 three r162 golden 对照同轮廓的自研输出。 */
function compareWithGolden(contours: Contour[], depth: number, key: keyof typeof GOLDEN): void {
  const ours = oursExtrude(contours, depth)
  const ref = GOLDEN[key]
  // 顶点集合（去重坐标排序）逐位一致 —— winding 归一与坐标完全对齐
  expectExact(dedupSorted(ours.positions), ref.verts, 'vertex set (sorted)')
  // 面法线集合（每三角形叉积 normalize 后排序）逐位一致 —— 朝向/法线语义对齐
  expectExact(faceNormalSet(ours.positions), ref.normals, 'face normal set')
}

describe('extrudeShape ≡ three r162 ExtrudeGeometry (dedup-level, golden)', () => {
  it('rectangle with hole — outer CCW / hole CW (reverse-normalize branch)', () => {
    const contour = rectWithHole(false)
    const depth = 5
    const shape = extrudeShape([contour], depth)
    // 几何合理性：非索引三角流 = 32 三角形 × 3 顶点；去重后 16 个不同坐标
    //（底 8 + 顶 8；4 外环 + 4 孔，z=0 与 z=depth 各 8）
    expect(shape.positions.length / 3).toBe(32 * 3)
    expect(shape.indices.length / 3).toBe(32)
    const keys = new Set<string>()
    for (let i = 0; i < shape.positions.length; i += 3) {
      keys.add(`${shape.positions[i]},${shape.positions[i + 1]},${shape.positions[i + 2]}`)
    }
    expect(keys.size).toBe(16)
    compareWithGolden([contour], depth, 'RECT_CCW_CW')
  })

  it('rectangle with hole — outer CW / hole CCW (no-reverse branch)', () => {
    compareWithGolden([rectWithHole(true)], 3, 'RECT_CW_CCW')
  })

  it('two independent contours (multi-contour merge order)', () => {
    const c1 = rectWithHole(false)
    const c2: Contour = {
      outer: [{ x: 20, y: 0 }, { x: 24, y: 0 }, { x: 24, y: 4 }, { x: 20, y: 4 }],
      holes: [],
    }
    compareWithGolden([c1, c2], 2, 'TWO_CONTOURS')
  })

  it('L-shaped polygon (concave, no hole)', () => {
    const c: Contour = {
      outer: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 4, y: 10 }, { x: 4, y: 4 }, { x: 0, y: 4 }],
      holes: [],
    }
    compareWithGolden([c], 7, 'L_SHAPE')
  })

  it('rejects bevel (unsupported, explicit error)', () => {
    expect(() => extrudeShape([rectWithHole(false)], 2, { bevelEnabled: true })).toThrow(/bevel/)
  })

  it('rejects non-positive depth', () => {
    expect(() => extrudeShape([rectWithHole(false)], 0)).toThrow(/depth/)
  })
})
