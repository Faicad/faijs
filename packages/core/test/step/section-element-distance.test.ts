/**
 * @vitest-environment node
 *
 * `sectionElementDistance` — 截面元素距离度量（截面线框 diff 的配对判据）
 *
 * 锁住三档：
 * 1. 直线 vs 直线：比端点（最大绝对坐标差），与采样密度无关；
 * 2. 圆 vs 圆：比圆心 / 半径 / 弧中点 / 扫角折算弧长，扫角差按大半径折算成 mm；
 * 3. 异类（含直线 vs B 样条"同几何不同表示"）：退化为采样折线 Hausdorff，
 *    表示差异被量出而不是直接判"缺失"。
 *
 * Run: npx vitest run test/step/section-element-distance.test.ts
 */

import { describe, it, expect } from 'vitest'
import {
  sectionElementDistance,
  type SectionElement,
} from '../../src/step/section-wireframe-diff'

type Vec3 = { x: number; y: number; z: number }

function line(ax: number, ay: number, bx: number, by: number, z = 0): SectionElement {
  const a: Vec3 = { x: ax, y: ay, z }
  const b: Vec3 = { x: bx, y: by, z }
  return {
    kind: 'line',
    curveKind: 'LINE',
    a,
    b,
    length: Math.hypot(bx - ax, by - ay),
    samples: [a, { x: (ax + bx) / 2, y: (ay + by) / 2, z }, b],
  }
}

function circle(radius: number, sweepDeg = 360, cx = 0, cy = 0): SectionElement {
  const midAngle = ((sweepDeg / 2) * Math.PI) / 180
  return {
    kind: 'circle',
    curveKind: 'CIRCLE',
    a: { x: cx + radius, y: cy, z: 0 },
    b: { x: cx + radius * Math.cos((sweepDeg * Math.PI) / 180), y: cy + radius * Math.sin((sweepDeg * Math.PI) / 180), z: 0 },
    length: radius * ((sweepDeg * Math.PI) / 180),
    samples: [
      { x: cx + radius, y: cy, z: 0 },
      { x: cx + radius * Math.cos(midAngle), y: cy + radius * Math.sin(midAngle), z: 0 },
    ],
    center: { x: cx, y: cy, z: 0 },
    axis: { x: 0, y: 0, z: 1 },
    radius,
    mid: { x: cx + radius * Math.cos(midAngle), y: cy + radius * Math.sin(midAngle), z: 0 },
    sweepDeg,
  }
}

/** 与直线同几何、但按"other"（B 样条表示）登记的采样折线。 */
function sameShapeAsOther(l: SectionElement): SectionElement {
  return { ...l, kind: 'other', curveKind: 'BSPLINE' }
}

describe('sectionElementDistance：直线对直线比端点', () => {
  it('完全重合 → 0', () => {
    expect(sectionElementDistance(line(0, 0, 10, 0), line(0, 0, 10, 0))).toBe(0)
  })

  it('整体平移 d → 距离 = d（取端点最大绝对差，不是平均）', () => {
    expect(sectionElementDistance(line(0, 0, 10, 0), line(0, 3, 10, 3))).toBeCloseTo(3, 12)
  })

  it('一端错开得多 → 取大的那个端点差', () => {
    // 起点重合、终点差 5：max(|0|, |5|) = 5
    expect(sectionElementDistance(line(0, 0, 10, 0), line(0, 0, 10, 5))).toBeCloseTo(5, 12)
  })
})

describe('sectionElementDistance：圆对圆比圆心/半径/扫角', () => {
  it('同圆 → 0', () => {
    expect(sectionElementDistance(circle(5), circle(5))).toBe(0)
  })

  it('半径差 → 距离 = 半径差', () => {
    expect(sectionElementDistance(circle(5), circle(5.5))).toBeCloseTo(0.5, 12)
  })

  it('圆心差 → 距离 ≥ 圆心平移量', () => {
    expect(sectionElementDistance(circle(5), circle(5, 360, 2, 0))).toBeCloseTo(2, 12)
  })

  it('扫角差按弧长折算：同半径下 10° 差 = r × 10°(rad)', () => {
    const r = 10
    const expected = r * ((10 * Math.PI) / 180)
    // 同 sweep 起点/中点重合、只有扫角不同：这里直接用 sweep 差异构造
    const full = circle(r, 360)
    const most = { ...circle(r, 350) }
    expect(sectionElementDistance(full, most)).toBeCloseTo(expected, 6)
  })
})

describe('sectionElementDistance：异类退化到采样折线 Hausdorff', () => {
  it('直线 vs 同几何的 B 样条表示 → 距离为 0（不能判成"缺失"）', () => {
    const l = line(0, 0, 10, 0)
    expect(sectionElementDistance(l, sameShapeAsOther(l))).toBe(0)
  })

  it('直线 vs 平移后的 B 样条表示 → 距离 = 平移量（表示差异被量出来）', () => {
    const l = line(0, 0, 10, 0)
    const moved = sameShapeAsOther(line(0, 2.5, 10, 2.5))
    expect(sectionElementDistance(l, moved)).toBeCloseTo(2.5, 12)
  })

  it('对称性：A→B 与 B→A 同值（对称 Hausdorff）', () => {
    const a = line(0, 0, 10, 0)
    const b = sameShapeAsOther(line(0, 1.25, 10, 1.25))
    expect(sectionElementDistance(a, b)).toBeCloseTo(sectionElementDistance(b, a), 12)
  })
})