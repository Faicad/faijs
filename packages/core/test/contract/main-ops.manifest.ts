/**
 * P2-1 / C1「50 主力 op」单一机器可读清单。
 *
 * 每条记录固定：
 * - `op`：`cad` 命名空间成员名（必须存在于 `CAD_KERNEL_MAP`）；
 * - `script`：用最小非对称参数真正调用该 op 的脚本；
 * - `oracle`：解析闭式真值（体积/面积/质心）的来源说明与数值；
 * - `mr`：该 op 产物实际执行的变形关系（≥3）。
 *
 * 覆盖测试见 `main-ops-oracle.test.ts`；任何新增/变更主力 op 必须同步本清单。
 */

import {
  boxTruth,
  coneTruth,
  cylinderTruth,
  ellipsoidTruth,
  sphereTruth,
  torusTruth,
  v3,
  type AnalyticSolidTruth,
  type Mat3,
  type SurfaceKind,
  type Vec3,
} from '../support/geometry-oracle'

const ZERO_INERTIA: Mat3 = [0, 0, 0, 0, 0, 0, 0, 0, 0]

/** 构造仅声明解析体积/面积/质心的闭式真值（惯性不参与 oracle 断言）。 */
function truth(volume: number, area: number | undefined, centroid: Vec3): AnalyticSolidTruth {
  return { volume, area, centroid, inertiaCentroid: ZERO_INERTIA }
}

export type MainOpMrId = 'rigid-body' | 'scale-power-law' | 'mirror-involution' | 'boolean-idempotence'

export const MAIN_OP_MR_IDS: readonly MainOpMrId[] = Object.freeze([
  'rigid-body',
  'scale-power-law',
  'mirror-involution',
  'boolean-idempotence',
])

export interface MainOpEntry {
  readonly op: string
  readonly group: 'primitive' | 'boolean' | 'feature' | 'pattern' | 'transform' | 'maintenance'
  readonly script: string
  readonly oracle: string
  readonly truth: AnalyticSolidTruth
  readonly characteristicSize: number
  readonly surfaceKind: SurfaceKind
  readonly mr: readonly MainOpMrId[]
}

const ALL_MR: readonly MainOpMrId[] = MAIN_OP_MR_IDS
/** 含二次曲线/曲面：MR7 两度镜像后的 OCCT 外包围盒比原盒更紧，改用布尔幂等 MR3。 */
const CURVED_MR: readonly MainOpMrId[] = ['rigid-body', 'scale-power-law', 'boolean-idempotence']

const PROFILE_RECT = `let sec = { segments: [
  { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
  { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 6 },
  { kind: 'line', x1: 10, y1: 6, x2: 0, y2: 6 },
  { kind: 'line', x1: 0, y1: 6, x2: 0, y2: 0 }
] }
let f = cad.profile({ contours: [sec], plane: 'XY' })
`
const PROFILE_REVOLVE = `let sec = { segments: [
  { kind: 'line', x1: 2, y1: 0, x2: 6, y2: 0 },
  { kind: 'line', x1: 6, y1: 0, x2: 6, y2: 4 },
  { kind: 'line', x1: 6, y1: 4, x2: 2, y2: 4 },
  { kind: 'line', x1: 2, y1: 4, x2: 2, y2: 0 }
] }
let f = cad.profile({ contours: [sec], plane: 'XY' })
`
const SQUARE_PROFILE = `let part0 = cad.profile({ contours: [{"segments":[
{"kind":"line","x1":0,"y1":0,"x2":10,"y2":0},{"kind":"line","x1":10,"y1":0,"x2":10,"y2":10},
{"kind":"line","x1":10,"y1":10,"x2":0,"y2":10},{"kind":"line","x1":0,"y1":10,"x2":0,"y2":0}],"closed":true}] })
`
const CENTERED_SQUARE_PROFILE = `let f = cad.profile({ contours: [{"segments":[
{"kind":"line","x1":-10,"y1":-10,"x2":10,"y2":-10},{"kind":"line","x1":10,"y1":-10,"x2":10,"y2":10},
{"kind":"line","x1":10,"y1":10,"x2":-10,"y2":10},{"kind":"line","x1":-10,"y1":10,"x2":-10,"y2":-10}],"closed":true}] })
`

/**
 * 50 主力几何 op（唯一名字）。顺序即优先级：基础体 → 布尔 → 特征 → 阵列 → 变换 → 维护。
 */
export const MAIN_OPS: readonly MainOpEntry[] = Object.freeze([
  // ── 基础体（7）──
  {
    op: 'box', group: 'primitive',
    script: `let part = cad.box(10, 20, 30)`,
    oracle: `V=dx·dy·dz=6000, A=2(xy+yz+zx)=2200, c=pnt+(dx,dy,dz)/2`,
    truth: boxTruth(10, 20, 30, v3(5, 10, 15)), characteristicSize: 40, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'cylinder', group: 'primitive',
    script: `let part = cad.cylinder({ radius: 4, height: 9, pnt: [0, 0, 0] })`,
    oracle: `V=πr²h=144π, A=2πr(r+h)=104π, c=(0,0,h/2)`,
    truth: cylinderTruth(4, 9, v3(0, 0, 0)), characteristicSize: 12, surfaceKind: 'analytic', mr: CURVED_MR,
  },
  {
    op: 'cone', group: 'primitive',
    script: `let part = cad.cone(5, 2, 10, { pnt: [1, 2, 3] })`,
    oracle: `V=πh(r1²+r1r2+r2²)/3=130π, 质心距底 h(r1²+2r1r2+3r2²)/(4Σ)=10·57/156`,
    truth: coneTruth(5, 2, 10, v3(1, 2, 3)), characteristicSize: 15, surfaceKind: 'analytic', mr: CURVED_MR,
  },
  {
    op: 'sphere', group: 'primitive',
    script: `let part = cad.sphere({ radius: 3 })`,
    oracle: `V=4/3πr³=36π, A=4πr²=36π, c=(0,0,0)`,
    truth: sphereTruth(3, v3(0, 0, 0)), characteristicSize: 8, surfaceKind: 'analytic', mr: CURVED_MR,
  },
  {
    op: 'torus', group: 'primitive',
    script: `let part = cad.torus(20, 5)`,
    oracle: `V=2π²Rr²=1000π², A=4π²Rr=400π², c=(0,0,0)`,
    truth: torusTruth(20, 5, v3(0, 0, 0)), characteristicSize: 50, surfaceKind: 'analytic', mr: CURVED_MR,
  },
  {
    op: 'ellipsoid', group: 'primitive',
    script: `let part = cad.ellipsoid(9, 6, 4)`,
    oracle: `V=4/3πabc=288π, 无初等闭式面积（truth.area undefined）, c=(0,0,0)`,
    truth: ellipsoidTruth(9, 6, 4, v3(0, 0, 0)), characteristicSize: 18, surfaceKind: 'analytic', mr: CURVED_MR,
  },
  {
    op: 'wedge', group: 'primitive',
    script: `let part = cad.wedge({ width: 20, height: 10, angleDeg: 30, length: 15 })`,
    oracle: `三角楔体 V=width·height·length/2=1500, c=(0,0,h/3)`,
    truth: truth(1500, undefined, v3(0, 0, 10 / 3)), characteristicSize: 27, surfaceKind: 'analytic', mr: ALL_MR,
  },

  // ── 布尔（6）──
  {
    op: 'union', group: 'boolean',
    script: `let a = cad.box(20, 10, 10)\nlet b = cad.box(10, 10, 10, { pnt: [10, 0, 0] })\nlet part = cad.union(a, b)`,
    oracle: `相邻两盒并成 20×10×10 盒：V=2000, A=1000, c=(10,5,5)`,
    truth: boxTruth(20, 10, 10, v3(10, 5, 5)), characteristicSize: 25, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'subtract', group: 'boolean',
    script: `let a = cad.box(20, 10, 10)\nlet b = cad.box(10, 10, 10, { pnt: [10, 0, 0] })\nlet part = cad.subtract(a, b)`,
    oracle: `20×10×10 盒切去右半：V=1000, A=600, c=(5,5,5)`,
    truth: boxTruth(10, 10, 10, v3(5, 5, 5)), characteristicSize: 20, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'intersect', group: 'boolean',
    script: `let a = cad.box(20, 10, 10)\nlet b = cad.box(10, 10, 10, { pnt: [10, 0, 0] })\nlet part = cad.intersect(a, b)`,
    oracle: `两盒交于右半：V=1000, A=600, c=(15,5,5)`,
    truth: boxTruth(10, 10, 10, v3(15, 5, 5)), characteristicSize: 20, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'cut', group: 'boolean',
    script: `let a = cad.box(20, 10, 10)\nlet b = cad.box(10, 10, 10, { pnt: [10, 0, 0] })\nlet part = cad.cut(a, b)`,
    oracle: `cut 与 subtract 同义：剩余左半盒 V=1000, A=600, c=(5,5,5)`,
    truth: boxTruth(10, 10, 10, v3(5, 5, 5)), characteristicSize: 20, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'fuse', group: 'boolean',
    script: `let a = cad.box(20, 10, 10)\nlet b = cad.box(10, 10, 10, { pnt: [10, 0, 0] })\nlet part = cad.fuse(a, b)`,
    oracle: `fuse 与 union 同义：并成 20×10×10 盒 V=2000, A=1000, c=(10,5,5)`,
    truth: boxTruth(20, 10, 10, v3(10, 5, 5)), characteristicSize: 25, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'boolean', group: 'boolean',
    script: `let a = cad.box(20, 10, 10)\nlet b = cad.box(10, 10, 10, { pnt: [10, 0, 0] })\nlet part = cad.boolean([a], [b], 'cut')`,
    oracle: `boolean([a],[b],'cut')：左半盒 V=1000, A=600, c=(5,5,5)`,
    truth: boxTruth(10, 10, 10, v3(5, 5, 5)), characteristicSize: 20, surfaceKind: 'analytic', mr: ALL_MR,
  },

  // ── 截面与特征（14）──
  {
    op: 'extrude', group: 'feature',
    script: PROFILE_RECT + `let part = cad.extrude(f, 6)`,
    oracle: `10×6 矩形截面挤出高 6：V=360, A=312, c=(5,3,3)`,
    truth: boxTruth(10, 6, 6, v3(5, 3, 3)), characteristicSize: 15, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'revolve', group: 'feature',
    script: PROFILE_REVOLVE + `let part = cad.revolve(f, { axis: [1,0,0], at: [0,0,0], angle: 2 * Math.PI })`,
    oracle: `[2,6]×[0,4] 绕 X 轴整周：r=4,h=4 圆柱 V=64π, A=64π, c=(4,0,0)`,
    truth: truth(64 * Math.PI, 64 * Math.PI, v3(4, 0, 0)),
    characteristicSize: 14, surfaceKind: 'analytic', mr: CURVED_MR,
  },
  {
    op: 'loft', group: 'feature',
    script: `let s0 = cad.wire([[-4,-3,0],[4,-3,0],[4,3,0],[-4,3,0]], { closed: true })\nlet s1 = cad.wire([[-4,-3,8],[4,-3,8],[4,3,8],[-4,3,8]], { closed: true })\nlet part = cad.loft([s0, s1])`,
    oracle: `两个 8×6 同形截面相距 8 放样 = 8×6×8 棱柱 V=384, A=320, c=(0,0,4)`,
    truth: boxTruth(8, 6, 8, v3(0, 0, 4)), characteristicSize: 12, surfaceKind: 'nurbs', mr: ALL_MR,
  },
  {
    op: 'sweep', group: 'feature',
    script: `let s = cad.createSketch({ shapes:[{kind:'rect', cx:0, cy:0, w:4, d:4}], constraints:[], plane:'XY' })\nlet sp = cad.wireFromEdges([cad.edge([0,0,0],[0,0,12])])\nlet part = cad.sweep(s, sp)`,
    oracle: `4×4 截面沿 Z 直线扫掠 12：V=192, A=224, c=(0,0,6)`,
    truth: boxTruth(4, 4, 12, v3(0, 0, 6)), characteristicSize: 15, surfaceKind: 'nurbs', mr: ALL_MR,
  },
  {
    op: 'twistExtrude', group: 'feature',
    script: `let w = cad.wire([[-2,-2,0],[2,-2,0],[2,2,0],[-2,2,0]], { closed: true })
let part = cad.twistExtrude(w, DEGREE(90), [0,0,0], [0,0,25])`,
    oracle: `4×4 截面扭转 90° 挤高 25：Cavalieri 截面积守恒 V=400, c=(0,0,12.5)`,
    truth: truth(400, undefined, v3(0, 0, 12.5)), characteristicSize: 28, surfaceKind: 'nurbs', mr: ALL_MR,
  },
  {
    op: 'complexExtrude', group: 'feature',
    script: `let w = cad.wire([[-2,-2,0],[2,-2,0],[2,2,0],[-2,2,0]], { closed: true })
let part = cad.complexExtrude(w, [0,0,0], [0,0,25])`,
    oracle: `4×4 截面沿 Z 挤出 25：V=400, A=432, c=(0,0,12.5)`,
    truth: boxTruth(4, 4, 25, v3(0, 0, 12.5)), characteristicSize: 28, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'draftPrism', group: 'feature',
    script: SQUARE_PROFILE + `let part = cad.draftPrism(part0, [0, 0, 10], 0)`,
    oracle: `拔模角 0 = 普通挤出：10×10 截面挤高 10 → V=1000, A=600, c=(5,5,5)`,
    truth: boxTruth(10, 10, 10, v3(5, 5, 5)), characteristicSize: 14, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'fillet', group: 'feature',
    script: `let a = cad.box(10, 10, 10)\nlet part = cad.fillet(a, { edges: '|Z', radius: 1 })`,
    oracle: `四竖边圆角 r=1：V=1000-4(1-π/4)10=960+10π, A=600-80+20π-2(4-π)=512+22π, c=(5,5,5)`,
    truth: truth(960 + 10 * Math.PI, 512 + 22 * Math.PI, v3(5, 5, 5)),
    characteristicSize: 14, surfaceKind: 'nurbs', mr: ALL_MR,
  },
  {
    op: 'chamfer', group: 'feature',
    script: `let a = cad.box(10, 10, 10)\nlet part = cad.chamfer(a, { edges: '|Z', type: 'equal', width: 1 })`,
    oracle: `四竖边倒角 d=1：V=1000-4·0.5·1²·10=980, A=600-80+40√2-4=516+40√2, c=(5,5,5)`,
    truth: truth(980, 516 + 40 * Math.SQRT2, v3(5, 5, 5)),
    characteristicSize: 14, surfaceKind: 'nurbs', mr: ALL_MR,
  },
  {
    op: 'shell', group: 'feature',
    script: `let a = cad.box(20, 10, 10)\nlet part = cad.shell(a, { thickness: 1, openFaces: '>Z' })`,
    oracle: `顶面开口薄壁 t=1：V=2000-18·8·9=704, A=1468, c=(10,5,(2000·5-1296·5.5)/704)`,
    truth: truth(704, 1468, v3(10, 5, 359 / 88)),
    characteristicSize: 24, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'thicken', group: 'feature',
    script: CENTERED_SQUARE_PROFILE + `let part = cad.thicken(f, 2)`,
    oracle: `20×20 面加厚 2：V=800, A=960, c=(0,0,1)`,
    truth: boxTruth(20, 20, 2, v3(0, 0, 1)), characteristicSize: 25, surfaceKind: 'nurbs', mr: ALL_MR,
  },
  {
    op: 'drill', group: 'feature',
    script: `let a = cad.box(20, 15, 10)\nlet part = cad.drill(a, { at: [10, 7.5, 0], radius: 2, axis: [0,0,1], depth: 10 })`,
    oracle: `20×15×10 盒中心钻通孔 r=2：V=3000-40π, A=1300+32π, c=(10,7.5,5)`,
    truth: truth(3000 - 40 * Math.PI, 1300 + 32 * Math.PI, v3(10, 7.5, 5)),
    characteristicSize: 26, surfaceKind: 'analytic', mr: CURVED_MR,
  },
  {
    op: 'pocket', group: 'feature',
    script: `let b = cad.box(20, 20, 10, { pnt: [-10, -10, -5] })
let w = cad.wire([[-2,-2,0],[2,-2,0],[2,2,0],[-2,2,0]], { closed: true })
let part = cad.pocket(b, { profile: w, depth: 3 })`,
    oracle: `20×20×10 盒顶面 4×4 袋深 3：V=4000-48=3952, A=1600+48=1648, c_z=(0-48·3.5)/3952`,
    truth: truth(3952, 1648, v3(0, 0, -21 / 494)),
    characteristicSize: 28, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'boss', group: 'feature',
    script: `let b = cad.box(20, 20, 10, { pnt: [-10, -10, -5] })
let w = cad.wire([[-2,-2,0],[2,-2,0],[2,2,0],[-2,2,0]], { closed: true })
let part = cad.boss(b, { profile: w, height: 3 })`,
    oracle: `20×20×10 盒顶面 4×4 凸台高 3：V=4000+48=4048, A=1600+48=1648, c_z=48·6.5/4048`,
    truth: truth(4048, 1648, v3(0, 0, 39 / 506)),
    characteristicSize: 28, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'offset', group: 'feature',
    script: `let a = cad.box(10, 10, 10)\nlet part = cad.offset(a, 2)`,
    oracle: `立方体对外偏置 r=2：Steiner V=1000+2·600+4·30π+4/3π·8=2200+392π/3, A=600+136π, c=(5,5,5)`,
    truth: truth(2200 + (392 / 3) * Math.PI, 600 + 136 * Math.PI, v3(5, 5, 5)),
    characteristicSize: 14, surfaceKind: 'nurbs', mr: ALL_MR,
  },

  // ── 阵列（5）──
  {
    op: 'linearPattern', group: 'pattern',
    script: `let a = cad.box(4, 6, 8)\nlet part = cad.linearPattern(a, [1,0,0], 3, 12)`,
    oracle: `4×6×8 盒沿 X 排 3 份间距 12：V=3·192=576, A=3·208=624, c=(14,3,4)`,
    truth: truth(576, 624, v3(14, 3, 4)), characteristicSize: 30, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'circularPattern', group: 'pattern',
    script: `let a = cad.box(4, 6, 8, { pnt: [10,0,0] })\nlet part = cad.circularPattern(a, [0,0,1], 4, DEGREE(90))`,
    oracle: `4×6×8 盒绕 Z 环列 4 份 90°：V=768, A=832, c=(0,0,4)`,
    truth: truth(768, 832, v3(0, 0, 4)), characteristicSize: 30, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'gridPattern', group: 'pattern',
    script: `let a = cad.box(4, 6, 8)\nlet part = cad.gridPattern(a, [1,0,0], [0,1,0], 2, 2, 12, 10)`,
    oracle: `4×6×8 盒 2×2 网格间距 (12,10)：V=768, A=832, c=(8,8,4)`,
    truth: truth(768, 832, v3(8, 8, 4)), characteristicSize: 24, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'rectangularPattern', group: 'pattern',
    script: `let a = cad.box(4, 6, 8)\nlet part = cad.rectangularPattern(a, { xDir: [1,0,0], xCount: 2, xSpacing: 12, yDir: [0,1,0], yCount: 2, ySpacing: 10 })`,
    oracle: `4×6×8 盒 x/y 各 2 份：V=768, A=832, c=(8,8,4)`,
    truth: truth(768, 832, v3(8, 8, 4)), characteristicSize: 24, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'pattern', group: 'pattern',
    script: `let a = cad.box(4, 6, 8)\nlet part = cad.pattern(a, { mode: "linear", dir: [1,0,0], count: 3, spacing: 12 })`,
    oracle: `统一 pattern 入口线性 3 份：V=576, A=624, c=(14,3,4)`,
    truth: truth(576, 624, v3(14, 3, 4)), characteristicSize: 30, surfaceKind: 'analytic', mr: ALL_MR,
  },

  // ── 变换/复制（11）──
  {
    op: 'mirror', group: 'transform',
    script: `let a = cad.box(8, 12, 10, { pnt: [0,0,0] })\nlet part = cad.mirror(a, { normal: [1,0,0] })`,
    oracle: `8×12×10 盒关于 x=0 镜像：V=960, A=592, c=(-4,6,5)`,
    truth: boxTruth(8, 12, 10, v3(-4, 6, 5)), characteristicSize: 18, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'mirrorJoin', group: 'transform',
    script: `let a = cad.box(10, 10, 10, { pnt: [0,0,0] })\nlet part = cad.mirrorJoin(a, { normal: [1,0,0] })`,
    oracle: `10 立方体镜像合并成 20×10×10 盒：V=2000, A=1000, c=(0,5,5)`,
    truth: boxTruth(20, 10, 10, v3(0, 5, 5)), characteristicSize: 24, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'translate', group: 'transform',
    script: `let a = cad.box(8, 12, 10)\nlet part = cad.translate(a, { offset: [5, -3, 7] })`,
    oracle: `刚体平移不改 V=960/A=592，c=(5,10,15)+(5,-3,7)=(9,3,12)`,
    truth: boxTruth(8, 12, 10, v3(9, 3, 12)), characteristicSize: 21, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'rotate', group: 'transform',
    script: `let a = cad.box(8, 12, 10, { pnt: [1,2,3] })\nlet part = cad.rotate(a, 0.6, { axis: [0,0,1] })`,
    oracle: `绕 Z 转 0.6rad：V=960, A=592, c=Rz(0.6)·(5,8,8)`,
    truth: boxTruth(8, 12, 10, v3(5 * Math.cos(0.6) - 8 * Math.sin(0.6), 5 * Math.sin(0.6) + 8 * Math.cos(0.6), 8)),
    characteristicSize: 21, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'rotate_euler', group: 'transform',
    script: `let a = cad.box(8, 12, 10, { pnt: [1,2,3] })\nlet part = cad.rotate_euler(a, { angles: [0, 0, 0.6] })`,
    oracle: `Euler (0,0,0.6) 与绕 Z 0.6rad 同解：V=960, A=592, c=Rz(0.6)·(5,8,8)`,
    truth: boxTruth(8, 12, 10, v3(5 * Math.cos(0.6) - 8 * Math.sin(0.6), 5 * Math.sin(0.6) + 8 * Math.cos(0.6), 8)),
    characteristicSize: 21, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'scale', group: 'transform',
    script: `let a = cad.box(8, 12, 10, { pnt: [1,2,3] })\nlet part = cad.scale(a, { factor: 2, center: [1,0,0] })`,
    oracle: `绕 (1,0,0) 放大 2×：16×24×20 盒 V=7680, A=2368, c=(9,16,16)`,
    truth: boxTruth(16, 24, 20, v3(9, 16, 16)), characteristicSize: 36, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'scale3d', group: 'transform',
    script: `let a = cad.box(8, 12, 10, { pnt: [1,2,3] })\nlet part = cad.scale3d(a, [2, 1.5, 0.5])`,
    oracle: `各向异性缩放 (2,1.5,0.5)：16×18×5 盒 V=1440, A=916, c=(10,12,4)`,
    truth: boxTruth(16, 18, 5, v3(10, 12, 4)), characteristicSize: 27, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'place', group: 'transform',
    script: `let a = cad.box(8, 12, 10, { pnt: [-4,-6,-5] })\nlet part = cad.place(a, { rotation: [0,0,0,1], position: [1,2,3] })`,
    oracle: `单位四元数 + 平移 (1,2,3)：V=960, A=592, c=(1,2,3)`,
    truth: boxTruth(8, 12, 10, v3(1, 2, 3)), characteristicSize: 16, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'alignTo', group: 'transform',
    script: `let a = cad.box(8, 12, 10, { pnt: [1,2,3] })\nlet part = cad.alignTo(a, { x: ['min', 0], y: ['min', 0], z: ['min', 0] })`,
    oracle: `三轴 min 对齐到 0：盒落 [0,8]×[0,12]×[0,10], V=960, A=592, c=(4,6,5)`,
    truth: boxTruth(8, 12, 10, v3(4, 6, 5)), characteristicSize: 18, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'applyMatrix', group: 'transform',
    script: `let a = cad.box(10, 10, 10)\nlet part = cad.applyMatrix(a, [[0, -1, 0, 0], [1, 0, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]])`,
    oracle: `绕 Z 的 90° 齐次矩阵：V=1000, A=600, c=(-5,5,5)`,
    truth: boxTruth(10, 10, 10, v3(-5, 5, 5)), characteristicSize: 14, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'clone', group: 'transform',
    script: `let a = cad.box(10, 20, 30)\nlet part = cad.clone(a)`,
    oracle: `深拷贝不改几何：V=6000, A=2200, c=(5,10,15)`,
    truth: boxTruth(10, 20, 30, v3(5, 10, 15)), characteristicSize: 38, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'copy', group: 'transform',
    script: `let a = cad.box(10, 20, 30)\nlet part = cad.copy(a)`,
    oracle: `复制不改几何：V=6000, A=2200, c=(5,10,15)`,
    truth: boxTruth(10, 20, 30, v3(5, 10, 15)), characteristicSize: 38, surfaceKind: 'analytic', mr: ALL_MR,
  },

  // ── 剖分/修复维护（6）──
  {
    op: 'splitByPlane', group: 'maintenance',
    script: `let a = cad.box(20, 10, 10)\nlet r = cad.splitByPlane(a, { origin: [10,0,0], direction: [1,0,0] })\nlet part = r.positive`,
    oracle: `x=10 平面剖分取正侧：10×10×10 盒 V=1000, A=600, c=(15,5,5)`,
    truth: boxTruth(10, 10, 10, v3(15, 5, 5)), characteristicSize: 18, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'unifySameDomain', group: 'maintenance',
    script: `let part = cad.unifySameDomain(cad.box(10, 10, 10))`,
    oracle: `同域合并守恒：V=1000, A=600, c=(5,5,5)`,
    truth: boxTruth(10, 10, 10, v3(5, 5, 5)), characteristicSize: 14, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'simplify', group: 'maintenance',
    script: `let part = cad.simplify(cad.box(10, 10, 10))`,
    oracle: `简化守恒：V=1000, A=600, c=(5,5,5)`,
    truth: boxTruth(10, 10, 10, v3(5, 5, 5)), characteristicSize: 14, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'heal', group: 'maintenance',
    script: `let part = cad.heal(cad.box(10, 10, 10))`,
    oracle: `愈合守恒：V=1000, A=600, c=(5,5,5)`,
    truth: boxTruth(10, 10, 10, v3(5, 5, 5)), characteristicSize: 14, surfaceKind: 'analytic', mr: ALL_MR,
  },
  {
    op: 'fixShape', group: 'maintenance',
    script: `let part = cad.fixShape(cad.box(10, 10, 10))`,
    oracle: `修复守恒：V=1000, A=600, c=(5,5,5)`,
    truth: boxTruth(10, 10, 10, v3(5, 5, 5)), characteristicSize: 14, surfaceKind: 'analytic', mr: ALL_MR,
  },
])