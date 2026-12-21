/**
 * straightSkeleton 回归（原 p5-surface 真实回归用例，core-decouple
 * wrapup §3.1 改写进 core 侧）：brep-operations 自有实现下的断言保持原样。
 *
 * 运行：npx vitest run src/api/brep-operations/straightSkeleton.test.ts
 */
import { describe, expect, it } from 'vitest'
import { computeStraightSkeleton } from '../../../src/api/brep-operations/straightSkeleton'
import { unwrap } from '../../../src/result/result'

describe('computeStraightSkeleton', () => {
  it('computes skeleton for a square', () => {
    const polygon = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
      { x: 0, y: 10 },
    ]
    const skeleton = unwrap(computeStraightSkeleton(polygon))
    expect(skeleton.nodes.length).toBeGreaterThanOrEqual(1)
    const center = skeleton.nodes.find((n) => Math.abs(n.x - 5) < 0.1 && Math.abs(n.y - 5) < 0.1)
    expect(center).toBeDefined()
    expect(skeleton.faces.length).toBe(4)
  })

  it('computes skeleton for an L-shape', () => {
    const polygon = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 5 },
      { x: 5, y: 5 },
      { x: 5, y: 10 },
      { x: 0, y: 10 },
    ]
    const skeleton = unwrap(computeStraightSkeleton(polygon))
    expect(skeleton.faces.length).toBe(6)
  })

  it('computes skeleton for a rectangle (non-square)', () => {
    const polygon = [
      { x: 0, y: 0 },
      { x: 20, y: 0 },
      { x: 20, y: 10 },
      { x: 0, y: 10 },
    ]
    const skeleton = unwrap(computeStraightSkeleton(polygon))
    expect(skeleton.faces.length).toBe(4)
    // Rectangle produces 2 ridge nodes (not 1 center like a square)
    expect(skeleton.nodes.length).toBeGreaterThanOrEqual(1)
  })

  it('square collapses all four corners at one event into a single apex', () => {
    const skeleton = unwrap(
      computeStraightSkeleton([
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 20 },
        { x: 0, y: 20 },
      ])
    )
    // 四边同时收拢：只能有一个中心节点 (10,10,h=10)，不能出现旧实现的伪节点 (10,16.67,h=0)。
    expect(skeleton.nodes.length).toBe(1)
    expect(skeleton.nodes[0]!.x).toBeCloseTo(10, 6)
    expect(skeleton.nodes[0]!.y).toBeCloseTo(10, 6)
    expect(skeleton.nodes[0]!.height).toBeCloseTo(10, 6)
    expect(skeleton.faces.length).toBe(4)
    for (const f of skeleton.faces) {
      expect(f.vertices.length).toBe(3)
      expect(f.heights[0]).toBe(0)
      expect(f.heights[1]).toBe(0)
      expect(f.heights[2]).toBeCloseTo(10, 6)
    }
  })

  it('rectangle produces two ridge nodes at the short-edge collapse time (height 5)', () => {
    const skeleton = unwrap(
      computeStraightSkeleton([
        { x: 0, y: 0 },
        { x: 20, y: 0 },
        { x: 20, y: 10 },
        { x: 0, y: 10 },
      ])
    )
    expect(skeleton.nodes.length).toBe(2)
    const ridge = skeleton.nodes.map((n) => [n.x, n.y, n.height].map((v) => Math.round(v * 1e6) / 1e6))
    expect(ridge).toContainEqual([5, 5, 5])
    expect(ridge).toContainEqual([15, 5, 5])
    expect(skeleton.faces.length).toBe(4)
    for (const f of skeleton.faces) expect(Math.max(...f.heights)).toBeCloseTo(5, 6)
  })

  it('handles degenerate input (fewer than 3 vertices)', () => {
    expect(unwrap(computeStraightSkeleton([])).faces.length).toBe(0)
    expect(unwrap(computeStraightSkeleton([{ x: 0, y: 0 }])).faces.length).toBe(0)
    expect(
      unwrap(
        computeStraightSkeleton([
          { x: 0, y: 0 },
          { x: 1, y: 0 },
        ])
      ).faces.length
    ).toBe(0)
  })

  it('handles CW polygon (auto-reverses to CCW)', () => {
    // CW square (reversed winding)
    const polygon = [
      { x: 0, y: 10 },
      { x: 10, y: 10 },
      { x: 10, y: 0 },
      { x: 0, y: 0 },
    ]
    const skeleton = unwrap(computeStraightSkeleton(polygon))
    expect(skeleton.faces.length).toBe(4)
    expect(skeleton.nodes.length).toBeGreaterThanOrEqual(1)
  })

  it('computes skeleton for a triangle', () => {
    const polygon = [
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 5, y: 8.66 },
    ]
    const skeleton = unwrap(computeStraightSkeleton(polygon))
    expect(skeleton.faces.length).toBe(3)
    expect(skeleton.nodes.length).toBe(1)
  })

  it('computes skeleton for a cross/plus shape (triggers split events)', () => {
    // Plus sign shape — concave vertices create reflex angles that trigger split events
    const polygon = [
      { x: 3, y: 0 },
      { x: 7, y: 0 },
      { x: 7, y: 3 },
      { x: 10, y: 3 },
      { x: 10, y: 7 },
      { x: 7, y: 7 },
      { x: 7, y: 10 },
      { x: 3, y: 10 },
      { x: 3, y: 7 },
      { x: 0, y: 7 },
      { x: 0, y: 3 },
      { x: 3, y: 3 },
    ]
    const skeleton = unwrap(computeStraightSkeleton(polygon))
    expect(skeleton.faces.length).toBe(12)
    expect(skeleton.nodes.length).toBeGreaterThanOrEqual(1)
  })

  it('computes skeleton for a pentagon', () => {
    const polygon = [
      { x: 5, y: 0 },
      { x: 10, y: 3.5 },
      { x: 8, y: 9 },
      { x: 2, y: 9 },
      { x: 0, y: 3.5 },
    ]
    const skeleton = unwrap(computeStraightSkeleton(polygon))
    expect(skeleton.faces.length).toBe(5)
    expect(skeleton.nodes.length).toBeGreaterThanOrEqual(1)
  })

  it('computes skeleton for arrow shape (reflex vertex)', () => {
    // Arrow pointing right — has one reflex vertex
    const polygon = [
      { x: 0, y: 2 },
      { x: 6, y: 2 },
      { x: 6, y: 0 },
      { x: 10, y: 4 },
      { x: 6, y: 8 },
      { x: 6, y: 6 },
      { x: 0, y: 6 },
    ]
    const skeleton = unwrap(computeStraightSkeleton(polygon))
    expect(skeleton.faces.length).toBe(7)
    expect(skeleton.nodes.length).toBeGreaterThanOrEqual(1)
  })
})
