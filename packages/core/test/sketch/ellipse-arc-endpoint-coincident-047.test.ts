/**
 * 回归复现：047.FCStd（faijs-mpeg 桥上报）椭圆弧端点 coincident 约束未落到弧端点。
 *
 * 047 转换出的 `fcutout_1_sketch` 是「顶线 + 两段圆角 + 两侧竖线 + 底部椭圆弧」的闭合环：
 * - 几何 10 是椭圆弧，canonical 引用 at:'start' / at:'end' 表示它的两个弧端点；
 * - 约束 14/15 分别把椭圆弧起点、终点 coincident 到竖线 4.end / 5.end；
 * - 约束 11 把椭圆中心约束在构造竖线上。
 *
 * 现状（PlanegcsSolver）：push 椭圆弧时把弧端点注册为 P(i,4)/P(i,5)（P(i,1) 是焦点、
 * P(i,3) 是中心），但 constraintToPrimitives 的 pt() 对椭圆弧 at:'start'/'end' 仍走
 * 通用分支 P(i,pos) → 绑到了 P(i,1) 和根本不存在的 P(i,2)。于是 planegcs 报
 * `Sketcher Redundant solving: 1 redundants`、丢弃约束，求解后的椭圆弧端点与竖线端点
 * 脱开（残差约 0.95mm），extractContours 得到 0 个轮廓，cad.createSketch 抛
 * `E_SKETCHC_NO_CONTOUR`。
 *
 * 缺陷尚未修复，故用 `it.fails` 锁定「修复后应当成立」的正向断言：当前用例预期失败
 * （即成功复现 bug）；修复后 vitest 会报 Unexpected pass，届时去掉 `.fails` 即可。
 *
 * 数据来源：faijs-mpeg 对 `C:/my/faijs-freecad/fixtures/library/047.FCStd` 解码后生成的
 * `fcutout_1_sketch`（11 几何 + 28 约束，内联自包含，无外部文件依赖）。
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createNodePlanegcsSolver } from '../../src/sketch/node.js'
import { solveSketch } from '../../src/sketch/solve.js'
import { extractContours } from '../../src/sketch/contour.js'
import { toFreeCadGeoms } from '../../src/sketch/project.js'
import type { SketchConstraint, SketchGeom } from '../../src/sketch/canonical.js'
import type { SketchSolver } from '../../src/sketch/solver.js'

const GEOMS: SketchGeom[] = [
  { kind: 'line', x1: -5.3, y1: 19.5, x2: 5.3, y2: 19.5 },
  { kind: 'line', construction: true, x1: -10.829067873954, y1: -8, x2: 10.829067873954, y2: -8 },
  { kind: 'point', construction: true, x: 0, y: -1.756500261768 },
  { kind: 'point', construction: true, x: 0, y: -14.243499738232 },
  { kind: 'line', x1: -9.5, y1: 15.3, x2: -9.5, y2: -2 },
  { kind: 'line', x1: 9.5, y1: 15.3, x2: 9.5, y2: -2 },
  { kind: 'arc', cx: -5.3, cy: 15.3, r: 4.2, a0: 1.570796326795, a1: 3.14159265359, ccw: true },
  { kind: 'arc', cx: 5.3, cy: 15.3, r: 4.2, a0: 0, a1: 1.570796326795, ccw: true },
  { kind: 'line', construction: true, x1: 0, y1: 19.5, x2: 0, y2: -20.5 },
  { kind: 'line', construction: true, x1: 0, y1: 4.5, x2: 0, y2: -20.5 },
  { kind: 'ellipse', cx: 0, cy: -8, rx: 12.5, ry: 10.829067873954, angle: 1.570796326795, a0: 1.07014161439, a1: 5.213043692789 },
  { kind: 'line', construction: true, x1: 0, y1: 4.5, x2: 0, y2: -20.5 },
]

const CONSTRAINTS: SketchConstraint[] = [
  { kind: 'vertical', of: { index: 4 } },
  { kind: 'distanceX', a: { index: 4, at: 'start' }, b: { index: 5, at: 'start' }, value: 19 },
  { kind: 'distanceY', a: { index: -1, at: 'start' }, b: { index: 0, at: 'start' }, value: 19.5 },
  { kind: 'distanceY', a: { index: 8, at: 'start' }, b: { index: 8, at: 'end' }, value: -40 },
  { kind: 'pointOnObject', p: { index: 8, at: 'start' }, on: { index: -2 } },
  { kind: 'pointOnObject', p: { index: 8, at: 'start' }, on: { index: 0 } },
  { kind: 'coincident', a: { index: 9, at: 'end' }, b: { index: 8, at: 'end' } },
  { kind: 'pointOnObject', p: { index: 9, at: 'start' }, on: { index: 8 } },
  { kind: 'distanceY', a: { index: 9, at: 'start' }, b: { index: 8, at: 'end' }, value: -25 },
  { kind: 'vertical', of: { index: 5 } },
  { kind: 'vertical', of: { index: 11 } },
  { kind: 'pointOnObject', p: { index: 10, at: 'center' }, on: { index: 8 } },
  { kind: 'coincident', a: { index: 11, at: 'start' }, b: { index: 9, at: 'start' } },
  { kind: 'coincident', a: { index: 11, at: 'end' }, b: { index: 8, at: 'end' } },
  { kind: 'coincident', a: { index: 10, at: 'start' }, b: { index: 4, at: 'end' } },
  { kind: 'coincident', a: { index: 10, at: 'end' }, b: { index: 5, at: 'end' } },
  { kind: 'distanceY', a: { index: -1, at: 'start' }, b: { index: 4, at: 'end' }, value: -2 },
  { kind: 'tangent', a: { index: 0 }, b: { index: 6 } },
  { kind: 'coincident', a: { index: 0, at: 'start' }, b: { index: 6, at: 'start' } },
  { kind: 'tangent', a: { index: 4 }, b: { index: 6 } },
  { kind: 'coincident', a: { index: 4, at: 'start' }, b: { index: 6, at: 'end' } },
  { kind: 'tangent', a: { index: 0 }, b: { index: 7 } },
  { kind: 'coincident', a: { index: 0, at: 'end' }, b: { index: 7, at: 'end' } },
  { kind: 'tangent', a: { index: 5 }, b: { index: 7 } },
  { kind: 'coincident', a: { index: 5, at: 'start' }, b: { index: 7, at: 'start' } },
  { kind: 'symmetric', p1: { index: 4, at: 'start' }, p2: { index: 5, at: 'start' }, about: { index: -2 } },
  { kind: 'symmetric', p1: { index: 0, at: 'start' }, p2: { index: 0, at: 'end' }, about: { index: -2 } },
  { kind: 'radius', of: { index: 6 }, value: 4.2 },
]

let solver: SketchSolver
beforeAll(async () => { solver = await createNodePlanegcsSolver() }, 120_000)
afterAll(() => {})

function arcEnd(g: SketchGeom): [number, number] {
  if (g.kind !== 'arc') throw new Error(`expected arc, got ${g.kind}`)
  return [g.cx + g.r * Math.cos(g.a1), g.cy + g.r * Math.sin(g.a1)]
}

function lineStart(g: SketchGeom): [number, number] {
  if (g.kind !== 'line') throw new Error(`expected line, got ${g.kind}`)
  return [g.x1, g.y1]
}

describe('回归复现：047.FCStd 椭圆弧端点 coincident 导致 E_SKETCHC_NO_CONTOUR', () => {
  it.fails('椭圆弧端点 coincident 被求解器采纳，闭合环挤出 1 个闭合轮廓', async () => {
    const out = await solveSketch(GEOMS, CONSTRAINTS, { solver })
    expect(out.converged).toBe(true)
    // 约束 15（椭圆弧 end ↔ 竖线 5.end）当前会被 planegcs 报 redundant 而丢弃。
    expect(out.droppedConstraints).toEqual([])

    // 圆角弧 6 的终点必须与竖线 4 的起点重合（当前残差约 0.95mm）。
    const [ax, ay] = arcEnd(out.geoms[6]!)
    const [lx, ly] = lineStart(out.geoms[4]!)
    expect(Math.hypot(ax - lx, ay - ly)).toBeLessThan(1e-6)

    const contours = extractContours(toFreeCadGeoms(out.geoms))
    expect(contours.length).toBe(1)
    expect(contours[0]!.closed).toBe(true)
  })
})
