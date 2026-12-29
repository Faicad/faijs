/**
 * recess.ts — W5 螺钉沉孔切割器（方案 §5.4 W5 交付物）。
 *
 * ≈ 上游 `fastener.py:226-347` 的五种沉孔 plan + `default_head_recess`
 * （fastener.py:1576）的 plan/depth/taper 三元组，以及 `make_head`
 * （fastener.py:1513）里的切割器构造：
 *
 *     cutter = extrudeLinear(plan, (0,0,-depth), taper).translate((0,0,topZ))
 *     head_blank = plan Extrude(topZ) − cutter
 *     head = revolved_profile ∩ head_blank
 *
 * B 侧等价替换（探针 §W5-probe11/12 实证，体积解析对齐）：
 * draftPrism 只能沿 +dz 收缩远端，与上游「从顶面向下收」的切割器方向相反——
 * 先向上拔模拉伸（远端收缩）、再关于 XY 面镜像、平移到头顶，三步合成。
 *
 * PH（cross，taper=30°）沉孔：上游 `LocOpe_DPrism` 的截面随深度 d 向内偏移
 * （直线边内缩 d、凹圆角半径 r+d 圆心上移不变），臂宽在 d=m/12 处归零；
 * 之后截面由 4 段圆弧（圆心 (±5m/12, ±5m/12)、半径 r+d）围成，直至
 * d_max=√2·5m/12−m/3 处收成轴上一点（PH2 实测切割器 z 底 −2.349，与上游
 * DPrism 逐位一致）。本实现直接构造**精确解析壳**（17 面）：
 *   - 顶盖：十字 plan 面；
 *   - 12 张平面三角形：每个直边沿法向内缩，d=m/12 时收成轴上点
 *     (±c,0)/(0,±c)（c=5m/12）；
 *   - 4 张解析圆锥面：圆台 `makeCone` 侧面作宿主，`makeFaceOnSurface` 用
 *     顶圆弧 + 切线母线 + 双曲线截线精确裁边（旧混合拓扑 loft 会扭曲，体积
 *     偏大 ~0.057 mm³，已弃用）。
 * 切割器切入头部后顶盖消失，留下与参考一致的 4 圆锥 + 12 平面沉孔面。
 * Robertson（R*）等 taper=0 的沉孔仍走挤压路径。
 *
 * ## 本文件的两节（互不依赖）
 *
 * 1. **W5 沉孔模块**（本节以上）：`fastener.py:226-347` 的五种 plan +
 *    `default_head_recess` + `make_head` 的切割器构造，服务 `src/screw.ts` 的 12 类。
 * 2. **W4 临时孔径切割器**（文件末节，`Temp` 前缀）：`extensions._fastenerHole`
 *    的最小等价路径，只服务 `src/nut.ts` 的 `bradTeeNut`；替换目标是 W9·P1-b 的
 *    `src/holes.ts`。两节之间**禁止互相引用**。
 */

import type { BrepHandle, BrepVec3 } from '@faicad/faijs'
import { getOcctKernel } from '@faicad/faijs/occt-kernel/occtKernel'
import { requireKernel } from './kernel'
import {
  arcEdge,
  draftPrismFace,
  filletCorner2D,
  lineEdge,
  mirrorAbout,
  planarFace,
  polygonWire,
  radiusArcMidpoint,
  orientOutward,
  rotateAbout,
  solidFromFaces,
  wireFromEdges,
} from './primitives'
import { iso10664Def, type ParamRow } from './params'

/** 本包内部统一经 WarehouseKernel 取用。 */
function k(): ReturnType<typeof requireKernel> {
  return requireKernel()
}

const Z_AXIS = { point: { x: 0, y: 0, z: 0 }, direction: { x: 0, y: 0, z: 1 } }

/** 沉孔三元组：plan wire（XY 面、z=0）+ 深度 + 锥角（度）。 */
export interface RecessSpec {
  planWire: BrepHandle
  depth: number
  taperDeg: number
  /** cross（PH）锥度沉孔的十字宽度 m（存在时走精确解析锥壳切割器）。 */
  crossM?: number
}

/** cross（PH）/ Robertson（R）尺寸表——`fastener.py:232/336` 逐字。 */
const CROSS_WIDTHS: Record<string, number> = { PH0: 1.9, PH1: 3.1, PH2: 5.3, PH3: 6.8, PH4: 10.0 }
/** cross（PH）槽深表（按 PH 规格索引）——`fastener.py:232` 逐字。 */
const CROSS_DEPTHS: Record<string, number> = { PH0: 1.1, PH1: 2.0, PH2: 3.27, PH3: 3.53, PH4: 5.88 }
/** Robertson（R）槽宽表（按 R 规格索引）——`fastener.py:336` 逐字。 */
const SQUARE_WIDTHS: Record<string, number> = { R00: 1.8, R0: 2.31, R1: 2.86, R2: 3.38, R3: 4.85 }
/** Robertson（R）槽深表（按 R 规格索引）——`fastener.py:336` 逐字。 */
const SQUARE_DEPTHS: Record<string, number> = { R00: 1.85, R0: 2.87, R1: 3.56, R2: 4.19, R3: 5.11 }

/**
 * 2D 点 → 世界坐标（XY 平面，z=0）。
 */
function v(p: { x: number; y: number }): BrepVec3 {
  return { x: p.x, y: p.y, z: 0 }
}

/**
 * cross / Type H 沉孔 plan（`fastener.py:226 cross_recess`）。
 * 12 边十字；4 个内角（±w/12, ±w/12）用 `fillet2D(m/3)` 圆化。
 * A 侧实证（probe31/37/41）：圆化后面积 11.262240262 逐位一致。
 * @param size - PH0…PH4。
 * @returns plan wire。
 */
export function crossRecessPlanWire(size: string): BrepHandle {
  const m = CROSS_WIDTHS[size]
  if (m === undefined) throw new Error(`cross_recess: invalid cross size ${size}`)
  return crossSectionWire(m, 0, 0)
}

/**
 * 十字沉孔截面（内偏 d、位于 z 平面）——`crossRecessPlanWire` 的广义偏移版：
 * 上游 DPrism 在深度 d 处的截面 = 原十字内偏 d（直线边内缩 d、凹圆角半径 r+d，
 * 圆心固定在 (±(w+r), ±(w+r))）。要求 `0 ≤ d < m/12`（臂宽 > 0）。
 * @param m - 十字宽度（PH 规格表 CROSS_WIDTHS）。
 * @param d - 水平内偏量。
 * @param z - 截面高度。
 * @returns 16 边闭合 wire。
 */
function crossSectionWire(m: number, d: number, z: number): BrepHandle {
  const w = m / 12 - d
  const r = m / 3 + d
  const L = m / 2 - d
  const at = (x: number, y: number): BrepVec3 => ({ x, y, z })
  // 上游象限：moveTo(m/2,0)→vLineTo(m/12)→hLineTo(m/12)→vLineTo(m/2)→hLineTo(0)
  // 经 mirrorX/mirrorY 展开后，臂尖上的镜像缝点（(±m/2,0)/(0,±m/2)）是共线冗余
  // 顶点——几何等价的 12 角环（probe41 面积 11.262240262 与 A 侧逐位一致）。
  const orig: Array<{ x: number; y: number }> = [
    { x: L, y: w },
    { x: w, y: w },
    { x: w, y: L },
    { x: -w, y: L },
    { x: -w, y: w },
    { x: -L, y: w },
    { x: -L, y: -w },
    { x: -w, y: -w },
    { x: -w, y: -L },
    { x: w, y: -L },
    { x: w, y: -w },
    { x: L, y: -w },
  ]
  // (±w,±w) 四个内角：索引 1、4、7、10。
  const filletIdx = new Set([1, 4, 7, 10])
  const p1of = new Map<number, { x: number; y: number }>()
  const p2of = new Map<number, { x: number; y: number }>()
  const midof = new Map<number, { x: number; y: number }>()
  for (const i of filletIdx) {
    const cur = orig[i]!
    const prev = orig[(i + 11) % 12]!
    const next = orig[(i + 1) % 12]!
    const f = filletCorner2D(prev, cur, next, r)
    p1of.set(i, f.p1)
    p2of.set(i, f.p2)
    midof.set(i, f.mid)
  }
  const edges: BrepHandle[] = []
  for (let i = 0; i < 12; i++) {
    const cur = orig[i]!
    const next = orig[(i + 1) % 12]!
    if (filletIdx.has(i)) {
      // 圆角顶点：P1→(arc)→P2，再接 P2→next 连线（探针 probe38 16 边闭合形态）。
      edges.push(arcEdge(at(p1of.get(i)!.x, p1of.get(i)!.y), at(midof.get(i)!.x, midof.get(i)!.y), at(p2of.get(i)!.x, p2of.get(i)!.y)))
      edges.push(lineEdge(at(p2of.get(i)!.x, p2of.get(i)!.y), at(next.x, next.y)))
    } else {
      const target = filletIdx.has((i + 1) % 12) ? p1of.get((i + 1) % 12)! : next
      edges.push(lineEdge(at(cur.x, cur.y), at(target.x, target.y)))
    }
  }
  return wireFromEdges(edges)
}

/**
 * 逼近曲线句柄 → 单条 edge（`approximatePoints` 返回形态按引擎可能是 edge 或 wire）。
 * @param curve - 曲线句柄。
 * @returns edge 句柄。
 */
function asEdge(curve: BrepHandle): BrepHandle {
  const edges = k().getSubShapes(curve, 'edge')
  return edges.length === 1 ? edges[0]! : curve
}

/**
 * PH 十字 30° 锥度沉孔切割器（精确解析壳，复刻上游 `LocOpe_DPrism` 自交续锥）：
 *
 * 几何（probe12 逐面核对参考 STEP 后确立）：
 * - `d ∈ [0, m/12]`：直线边沿法向内缩 d（臂长 L−d、臂宽 w−d），凹圆角半径 r+d
 *   （圆心固定在 (±c,±c)），每个直边在 d=w=m/12 时收成一轴上点 (±c,0)/(0,±c)，
 *   故 12 个直边侧面是**平面三角形**（顶边 + 收束点）；
 * - `d ∈ [m/12, d_max]`：截面退化为 4 段圆弧（半径 r+d），4 张**圆锥面**
 *   （轴在 (±c,±c)、半顶角 taper）从顶面圆弧沿切线母线向下延伸，两两沿平面
 *   x=0 / y=0 上的双曲线交线相交，最终在轴上尖点 (0,0,z_tip) 汇合
 *   （z_tip = topZ − (√2c−r)/tan(taper)）。
 *
 * 因此切割器是 1 张顶盖面 + 12 张平面三角形 + 4 张圆锥面 = 17 面的封闭实体；
 * 切入头部后顶盖面落在头外消失，留下与参考一致的 4 圆锥 + 12 平面沉孔面。
 * 圆锥面用 `makeCone` 圆台的解析侧面作宿主、`makeFaceOnSurface` 精确裁边
 * （避免混合拓扑 loft 的扭曲误差；旧 loft 实现体积偏大 ~0.057 mm³）。
 *
 * @param m - 十字宽度。
 * @param depth - 名义槽深（上游 datum 的槽深，可能超过几何极限 d_max）。
 * @param taperDeg - 锥角（30）。
 * @param topZ - 头顶面高度。
 * @returns 切割器实体。
 */
function crossTaperedCutter(m: number, depth: number, taperDeg: number, topZ: number): BrepHandle {
  const kern = k()
  const t = Math.tan((taperDeg * Math.PI) / 180)
  const w = m / 12
  const r = m / 3
  const c = w + r
  const dMax = Math.SQRT2 * c - r
  const dEnd = Math.min(depth * t, dMax)
  if (dEnd < dMax - 1e-9) {
    throw new Error(
      `crossTaperedCutter: depth ${depth} does not reach the cross apex ` +
        `(depth*tan(taper)=${dEnd} < dMax=${dMax}); partial-depth cross recess unsupported`,
    )
  }
  const zW = topZ - w / t
  const at = (x: number, y: number, z: number): BrepVec3 => ({ x, y, z })

  // 1) 顶盖 + 12 张直边侧面三角形（复用 plan wire 的边句柄，保证共享拓扑）。
  const planWire = crossSectionWire(m, 0, topZ)
  const faces: BrepHandle[] = [planarFace(planWire)]
  for (const e of kern.getSubShapes(planWire, 'edge')) {
    if (kern.curveType(e) !== 'line') continue
    const { first, last } = kern.curveParameters(e)
    const p0 = kern.curvePointAtParam(e, first)
    const p1 = kern.curvePointAtParam(e, last)
    const mx = (p0.x + p1.x) / 2
    const my = (p0.y + p1.y) / 2
    // 该直边所属十字臂的收束点：臂尖点沿臂轴线上移到 (±c,0)/(0,±c)。
    const isXArm = Math.abs(mx) >= Math.abs(my)
    const apex = isXArm
      ? at(Math.sign(mx) * c, 0, zW)
      : at(0, Math.sign(my) * c, zW)
    faces.push(planarFace(wireFromEdges([e, lineEdge(p1, apex), lineEdge(apex, p0)])))
  }

  // 2) 4 张解析圆锥面：宿主 = makeCone 圆台侧面；边界 = 顶圆弧 + 2 切线母线 +
  //    2 条双曲线截线（共用同一采样边 → 相邻圆锥面严格共边）。
  const coneSolid0 = kern.makeCone(r + topZ * t, r, topZ)
  for (const sx of [1, -1]) {
    for (const sy of [1, -1]) {
      const coneSolid = kern.translate(coneSolid0, sx * c, sy * c, 0)
      const host = kern
        .getSubShapes(coneSolid, 'face')
        .find((f) => kern.surfaceType(f).includes('cone'))
      if (!host) throw new Error('crossTaperedCutter: makeCone lateral face not found')

      // A：水平臂侧切点（y=sy*w）；B：竖直臂侧切点（x=sx*w）。
      const A = at(sx * c, sy * w, topZ)
      const B = at(sx * w, sy * c, topZ)
      const arcMid = at(sx * (c - r / Math.SQRT2), sy * (c - r / Math.SQRT2), topZ)
      const q1 = at(sx * c, 0, zW)
      const q2 = at(0, sy * c, zW)

      const N = 48
      const curvePts = (plane: 'x' | 'y', reverse: boolean): BrepVec3[] => {
        const pts: BrepVec3[] = []
        for (let i = 0; i <= N; i++) {
          const k2 = reverse ? N - i : i
          const phi = (Math.PI / 4) * (k2 / N)
          const R = c / Math.cos(phi)
          const sdist = c * Math.tan(phi)
          const z = topZ - (R - r) / t
          pts.push(plane === 'x' ? at(sx * (c - sdist), 0, z) : at(0, sy * (c - sdist), z))
        }
        return pts
      }
      const eQ2ToTip = asEdge(kern.approximatePoints(curvePts('y', false), 1e-8))
      const eTipToQ1 = asEdge(kern.approximatePoints(curvePts('x', true), 1e-8))

      const wire = wireFromEdges([
        arcEdge(A, arcMid, B),
        lineEdge(B, q2),
        eQ2ToTip,
        eTipToQ1,
        lineEdge(q1, A),
      ])
      const patch = getOcctKernel().makeFaceOnSurface(host as never, wire as never) as unknown as BrepHandle
      faces.push(patch)
    }
  }

  // sew 出的壳体各面朝向不一致（平面/圆锥面法向由各自构造决定），须归一化朝向后再取正体积。
  const solid = solidFromFaces(faces, 1e-3)
  return orientOutward(kern.fixFaceOrientations(solid))
}

/**
 * 六角沉孔 plan（`fastener.py:257 hex_recess`）：`polygon(6, polygon_diagonal(s))`。
 * @param widthAcrossFlats - 对边距 s。
 * @returns plan wire。
 */
export function hexRecessPlanWire(widthAcrossFlats: number): BrepHandle {
  // polygon_diagonal(s, 6) = s/cos(π/6)（nut.ts polygonDiagonal 同式）。
  const e = widthAcrossFlats / Math.cos(Math.PI / 6)
  const pts: BrepVec3[] = []
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i
    pts.push({ x: (e / 2) * Math.cos(a), y: (e / 2) * Math.sin(a), z: 0 })
  }
  return polygonWire(pts)
}

/**
 * hexalobular（Torx® T）沉孔 plan（`fastener.py:265 hexalobular_recess`）。
 * 六分之一轮廓 = 外弧(Re)→内弧(−Ri)→外弧(Re) 三段 radiusArc，再绕 Z 每 −60°
 * 复制 6 份（clockwise，与上游 `range(0,-360,-60)` 一致）。
 * A 侧实证（probe27/28）：T30 plan 面积 17.521497 与 A 侧一致。
 * @param size - T6…T100。
 * @returns plan wire。
 */
export function hexalobularRecessPlanWire(size: string): BrepHandle {
  const row: ParamRow | undefined = iso10664Def[size]
  if (!row) throw new Error(`hexalobular_recess: invalid hexalobular size ${size}`)
  const A = Number(row['A'])
  const B = Number(row['B'])
  const Re = Number(row['Re'])
  const sqrt3 = Math.sqrt(3)
  // Ri = (A²−√3·A·B−4·A·Re+B²+2√3·B·Re) / (2(√3·A−2·B−2√3·Re+4·Re))
  const Ri =
    (A * A - sqrt3 * A * B - 4 * A * Re + B * B + 2 * sqrt3 * B * Re) /
    (2 * (sqrt3 * A - 2 * B - 2 * sqrt3 * Re + 4 * Re))

  const centerExternal0 = { x: 0, y: A / 2 - Re }
  const centerExternal1 = { x: (sqrt3 * (A / 2 - Re)) / 2, y: A / 4 - Re / 2 }
  const centerInternal = { x: B / 4 + Ri / 2, y: (sqrt3 * (B / 2 + Ri)) / 2 }
  // 切点 = 外弧圆心 + 单位向量(内弧圆心−外弧圆心) × Re
  const tangentPoints = [centerExternal0, centerExternal1].map((c) => {
    const dx = centerInternal.x - c.x
    const dy = centerInternal.y - c.y
    const l = Math.hypot(dx, dy)
    return { x: c.x + (dx / l) * Re, y: c.y + (dy / l) * Re }
  })

  // 六分之一：moveTo(0, A/2) → radiusArc(tp0, Re) → radiusArc(tp1, −Ri)
  //           → radiusArc((√3A/4, A/4), Re)
  const start = { x: 0, y: A / 2 }
  const end = { x: (sqrt3 * A) / 4, y: A / 4 }
  const m1 = radiusArcMidpoint(start, tangentPoints[0]!, Re)
  const m2 = radiusArcMidpoint(tangentPoints[0]!, tangentPoints[1]!, -Ri)
  const m3 = radiusArcMidpoint(tangentPoints[1]!, end, Re)
  const oneSixth = [
    arcEdge(v(start), v(m1), v(tangentPoints[0]!)),
    arcEdge(v(tangentPoints[0]!), v(m2), v(tangentPoints[1]!)),
    arcEdge(v(tangentPoints[1]!), v(m3), v(end)),
  ]
  const edges: BrepHandle[] = []
  for (let a = 0; a > -360; a -= 60) {
    const rad = (a * Math.PI) / 180
    for (const e of oneSixth) edges.push(rotateAbout(e, Z_AXIS, rad))
  }
  return wireFromEdges(edges)
}

/**
 * 开槽沉孔 plan（`fastener.py:323 slot_recess`）：`rect(width, length)`
 * （cq rect 以原点为中心）。length 方向必须超出头顶面——上游由
 * `make_head` 用 3×maxR 的默认 plan 包容（slot 的 length 参数是 n，宽度 dk）。
 * 等等——上游 slot_recess(dk, n)：**宽度 dk、长度 n**，而 n < dk；
 * `make_head` 注释说明 slot 横贯整个头、必须伸出顶面，故矩形以原点为中心、
 * 长边 = dk 落在 X、短边 = n 落在 Y。
 * @param width - X 向边长（= dk，横贯头径）。
 * @param length - Y 向边长（= 槽宽 n）。
 * @returns plan wire。
 */
export function slotRecessPlanWire(width: number, length: number): BrepHandle {
  const hw = width / 2
  const hl = length / 2
  return wireFromEdges([
    lineEdge(v({ x: -hw, y: -hl }), v({ x: hw, y: -hl })),
    lineEdge(v({ x: hw, y: -hl }), v({ x: hw, y: hl })),
    lineEdge(v({ x: hw, y: hl }), v({ x: -hw, y: hl })),
    lineEdge(v({ x: -hw, y: hl }), v({ x: -hw, y: -hl })),
  ])
}

/**
 * Robertson 方沉孔 plan（`fastener.py:328 square_recess`）：`rect(m, m)`。
 * @param size - R00…R3。
 * @returns plan wire。
 */
export function squareRecessPlanWire(size: string): BrepHandle {
  const m = SQUARE_WIDTHS[size]
  if (m === undefined) throw new Error(`square_recess: invalid square size ${size}`)
  return slotRecessPlanWire(m, m)
}

/**
 * `fastener.py:1576 default_head_recess`：按 screw_data 列名依序探测
 * slot(dk,n,t) → hex(s,t) → recess 列（PH/T/R），返回三元组。
 * 与上游一致：多个 try 块**后面的命中会覆盖前面的**（fastener.py 逐 try 赋值）。
 * @param row - 该规格的参数行（已 isolate 到具体 fastener_type）。
 * @returns 沉孔三元组（PH 带 `crossM`，切割器走精确解析锥壳）。
 * @throws 无任何沉孔列 → 上游同文报错。
 */
export function defaultHeadRecess(row: ParamRow): RecessSpec {
  let spec: RecessSpec | null = null
  // Slot Recess：dk, n, t → slot_recess(dk, n)，taper=0
  if (row['dk'] !== undefined && row['n'] !== undefined && row['t'] !== undefined) {
    spec = {
      planWire: slotRecessPlanWire(Number(row['dk']), Number(row['n'])),
      depth: Number(row['t']),
      taperDeg: 0,
    }
  }
  // Hex Recess：s, t → hex_recess(s)，taper=0
  if (row['s'] !== undefined && row['t'] !== undefined) {
    spec = {
      planWire: hexRecessPlanWire(Number(row['s'])),
      depth: Number(row['t']),
      taperDeg: 0,
    }
  }
  // Philips / Torx / Robertson：recess 列
  const recess = row['recess']
  if (recess !== undefined && recess !== '') {
    const r = String(recess).toUpperCase()
    if (r.startsWith('PH')) {
      const m = CROSS_WIDTHS[r]
      const depth = CROSS_DEPTHS[r]
      if (m === undefined || depth === undefined)
        throw new Error(`cross_recess: invalid cross size ${r}`)
      spec = {
        planWire: crossRecessPlanWire(r),
        depth,
        taperDeg: 30,
        crossM: m,
      }
    } else if (r.startsWith('T')) {
      spec = {
        planWire: hexalobularRecessPlanWire(r),
        depth: 0.6 * Number(iso10664Def[r]!['A']),
        taperDeg: 0,
      }
    } else if (r.startsWith('R')) {
      spec = {
        planWire: squareRecessPlanWire(r),
        depth: SQUARE_DEPTHS[r]!,
        taperDeg: 0,
      }
    }
  }
  if (!spec) throw new Error(`Recess data missing from screw_data ${JSON.stringify(row)}`)
  return spec
}

/**
 * 沉孔切割器（`make_head` fastener.py:1548-1552 的 B 侧等价）：
 * draftPrism 向上（远端收缩）→ 关于 XY 镜像 → 平移到头顶 z=topZ。
 * 结果占 z ∈ [topZ−depth, topZ]，开口（全尺寸截面）朝上。
 * @param spec - 沉孔三元组。
 * @param topZ - 头顶面高度（max_head_height）。
 * @returns 切割器实体。
 */
export function recessCutter(spec: RecessSpec, topZ: number): BrepHandle {
  if (spec.crossM !== undefined) return crossTaperedCutter(spec.crossM, spec.depth, spec.taperDeg, topZ)
  const face = k().makeFace(spec.planWire)
  const up = spec.taperDeg === 0 ? k().extrude(face, 0, 0, spec.depth) : draftPrismFace(face, spec.depth, spec.taperDeg)
  const flipped = mirrorAbout(up, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 })
  return k().translate(flipped, 0, 0, topZ)
}
// 引擎约束：PH（crossM）解析锥壳用 occt 平台面 `makeFaceOnSurface`（裁圆锥面）；
// `taperDeg === 0` 走 L1 `extrude`；手工构造 `taperDeg !== 0` 且无 `crossM` 的 spec
// 走 occt 平台原语 `draftPrism`（brepkit 无）。声明只能覆盖整函数，故保留**保守值**
// occt——与 engine-declaration.test.ts 的「recessCutter 不在公共命名空间、门管不到」偏差一致。
;(recessCutter as { kernel?: 'common' | 'occt' | 'smlib' }).kernel = 'occt'

/** SQUARE_DEPTHS 仅 square_recess 用；导出供测试对表。 */
export { SQUARE_DEPTHS, CROSS_DEPTHS }

// ── W4：`extensions._fastenerHole` 的最小等价路径（BradTeeNut 用）────────────
//
// W9·P1-b 已落地：孔切割器迁入 `src/holes.ts`（`fastenerHoleCutter`），本文件
// 仅保留 `tempCounterSunkCountersinkProfile`（沉头轮廓，BradTeeNut 仍在用）。
// 原 `TempClearanceHoleCutterParams` / `tempClearanceHoleCutter` 已随迁移删除。

/** 钻尖角（度）—— 上游 `_fastenerHole` 的 `cskAngle = 82`（extensions.py:975）。 */
export { DRILL_TIP_ANGLE } from './holes'

/** 沉头轮廓（XZ 平面 `{r,z}` 点列，闭合，`r` 为到轴距离）。 */
export interface TempProfilePoint {
  r: number
  z: number
}

/**
 * `CounterSunkScrew.countersink_profile`（fastener.py:1786-1798）的临时等价实现 —— 90° 截锥。
 *
 * 上游逐字转写：`vLineTo(k)` → `hLineTo(dk/2)` → `polarLine(k/cos(a/2), -90-a/2)` → `close()`。
 *
 * ⚠️ 注意上游此方法**不读 `fit`**（与 `Screw.default_countersink_profile` 不同）：
 * 轮廓只由 `a`（头角）/`dk`（头径）/`k`（头高）决定。参数里的 `fit` 仅为签名对齐。
 *
 * ⚠️ 与 `src/screw.ts` 的 `CounterSunkScrew` 沉孔轮廓**同式**：该重复是 W4 明示的
 * 临时债（见本文件头与 W5 分析文档），随 `_fastenerHole` 整体迁入 `src/holes.ts` 时一并消除。
 * @param screwData - `countersunk_head_parameters.csv` 中该规格行的求值结果（含 a/dk/k）。
 * @param _fit - 配合等级（上游此路径未使用）。
 * @returns 截锥轮廓点列：`(0,0) → (0,k) → (dk/2,k) → (dk/2−k·tan(a/2), 0)`。
 */
export function tempCounterSunkCountersinkProfile(
  screwData: Record<string, number | string>,
  _fit: 'Close' | 'Normal' | 'Loose' = 'Normal',
): TempProfilePoint[] {
  const a = screwData['a']
  const dk = screwData['dk']
  const k = screwData['k']
  if (typeof a !== 'number' || typeof dk !== 'number' || typeof k !== 'number')
    throw new Error(
      `recess(Temp): countersunk screw data must be numeric (a/dk/k), got ${JSON.stringify({ a, dk, k })}`,
    )
  const half = ((a * Math.PI) / 180) / 2
  const sideLength = k / Math.cos(half)
  const dir = ((-90 - a / 2) * Math.PI) / 180
  const endR = dk / 2 + sideLength * Math.cos(dir)
  const endZ = k + sideLength * Math.sin(dir)
  return [
    { r: 0, z: 0 },
    { r: 0, z: k },
    { r: dk / 2, z: k },
    { r: endR, z: endZ },
  ]
}
