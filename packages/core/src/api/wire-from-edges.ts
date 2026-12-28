/**
 * api wireFromEdges — 边列表 → wire（组装矩阵「部件列表→容器」的 1D 格）
 *
 * 与 `cad.solidFromFaces`（面集→实体）、`cad.sew`（面/壳→壳）同族：把一组
 * 有序子形状组装成一个容器。L1 `makeWire`（`brep/engine/primitives.ts`）
 * 两引擎同实现（occt + brepkit dialect，engine-method-map「brepkit 多 closed
 * 参数」），故本 op 是中立 op。
 *
 * 默认顺序敏感：按入参顺序组装，不做端点排序——排序责任在调用方（与 `cad.wire`
 * 点列的「有序点列」口径一致）。`order: 'chain'` 时按端点连通性串链（可翻转边
 * 方向、`bridge: true` 时以直线边桥接容差内/最近的小间隙）。内核 makeWire 自行
 * 校验连接性，失败抛内核错误（静态规则：BREP 路径异常 = 设计缺陷直接暴露，不兜底）。
 *
 * 产物是 1D curve Shape（`fromBrepCurve` 口径同 `cad.wire`）；1D 产物命名取
 * unmodeled（无面 → 无 roleTable，先例 `cad.wire` / torus / convexHull）。
 */

import type { Shape } from '../shape/types'
import type { BrepHandle, BrepVec3 } from '../brep/engine/types'
import { solidToShape } from '../brep/brep-ops'
import { getBrepApi } from '../brep/handle-bridge'
import { brepOf, fromBrepCurve } from '../shape'
import { defineOp } from '../sdk'
import { checkProfile } from './profile-check'
import type { Provenance } from '../topology/naming/part-lineage'
import { faijsError } from './faijs-error'

/** `cad.wireFromEdges` 选项。 */
export interface WireFromEdgesOptions {
  /** 要求闭合链：组装后校验首尾相连（`curveIsClosed`），不闭合抛错。默认 false（开链合法）。 */
  closed?: boolean
  /** WP-06 closure policy: 'error' throws E_PROFILE_OPEN; 'snap' closes gaps within tolerance; 'none' keeps legacy behavior. Default 'none'. */
  closure?: 'error' | 'snap' | 'none'
  /** Endpoint matching tolerance for closure check/snap (mm). Default 1e-5. */
  tolerance?: number
  /** Edge ordering: `'input'` (default, assemble in the given order) or `'chain'` (order by endpoint connectivity, flipping edge orientation when needed). */
  order?: 'input' | 'chain'
  /** Only meaningful with `order: 'chain'`: insert straight bridge edges for small gaps instead of failing disconnected. Default false. */
  bridge?: boolean
}

const CONNECT_EPS = 1e-9

function dist3(a: BrepVec3, b: BrepVec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

interface EdgeEnds {
  start: BrepVec3
  end: BrepVec3
  closed: boolean
}

function edgeEndsOf(kernel: ReturnType<typeof getBrepApi>, h: BrepHandle): EdgeEnds {
  const params = kernel.curveParameters(h)
  const start = kernel.curvePointAtParam(h, params.first)
  const end = kernel.curvePointAtParam(h, params.last)
  return { start, end, closed: kernel.curveIsClosed(h) }
}

interface ChainCandidate {
  index: number
  reversed: boolean
  gap: number
  nearPoint: BrepVec3
  nextPoint: BrepVec3
}

/**
 * Order edges by endpoint connectivity. Returns the ordered handles plus the list of
 * temporary handles (reversed copies + bridge line edges) the caller must release
 * after `makeWire` consumes them.
 */
function chainEdges(
  kernel: ReturnType<typeof getBrepApi>,
  handles: BrepHandle[],
  opts: { tolerance: number; bridge: boolean; closed: boolean },
): { ordered: BrepHandle[]; temps: BrepHandle[] } {
  const { tolerance, bridge, closed } = opts
  const n = handles.length
  const infos = handles.map((h) => edgeEndsOf(kernel, h))
  const used = new Array<boolean>(n).fill(false)
  const temps: BrepHandle[] = []

  const orient = (i: number, reversed: boolean): BrepHandle => {
    if (!reversed) return handles[i]!
    const rev = kernel.reverseShape(handles[i]!)
    if (rev !== handles[i]) temps.push(rev)
    return rev
  }

  const first = handles[0]!
  used[0] = true
  const ordered: BrepHandle[] = [first]
  let head = infos[0]!.start
  let tail = infos[0]!.end
  let remaining = n - 1

  const pick = (point: BrepVec3, side: 'tail' | 'head'): ChainCandidate | null => {
    const cands: ChainCandidate[] = []
    for (let i = 0; i < n; i++) {
      if (used[i]) continue
      const info = infos[i]!
      if (info.closed) continue // a self-closed loop cannot attach to an open chain
      if (side === 'tail') {
        const dStart = dist3(info.start, point)
        if (dStart <= tolerance) {
          cands.push({ index: i, reversed: false, gap: dStart, nearPoint: info.start, nextPoint: info.end })
          continue
        }
        const dEnd = dist3(info.end, point)
        if (dEnd <= tolerance) {
          cands.push({ index: i, reversed: true, gap: dEnd, nearPoint: info.end, nextPoint: info.start })
        }
      } else {
        const dEnd = dist3(info.end, point)
        if (dEnd <= tolerance) {
          cands.push({ index: i, reversed: false, gap: dEnd, nearPoint: info.end, nextPoint: info.start })
          continue
        }
        const dStart = dist3(info.start, point)
        if (dStart <= tolerance) {
          cands.push({ index: i, reversed: true, gap: dStart, nearPoint: info.start, nextPoint: info.end })
        }
      }
    }
    if (cands.length === 0) return null
    const exact = cands.filter((c) => c.gap <= CONNECT_EPS)
    const pool = exact.length > 0 ? exact : cands
    if (pool.length > 1) {
      pool.sort((a, b) => a.gap - b.gap)
      if (Math.abs(pool[0]!.gap - pool[1]!.gap) <= CONNECT_EPS) {
        throw faijsError(
          'E_WIRE_FROM_EDGES_AMBIGUOUS_CHAIN',
          `ambiguous chain at endpoint (${point.x.toFixed(6)}, ${point.y.toFixed(6)}, ${point.z.toFixed(6)}): ` +
            `${pool.length} unused edges match (indices ${pool.map((c) => c.index).join(', ')})`,
        { hint: "端点处有多条候选边可连接（分叉/重合）：指定 order:'chain'，或拆分/去重边后重试。" })
      }
      return pool[0]!
    }
    return pool[0]!
  }

  const bridgeLine = (from: BrepVec3, to: BrepVec3): BrepHandle => {
    const e = kernel.makeLineEdge(from, to)
    temps.push(e)
    return e
  }

  while (remaining > 0) {
    if (dist3(head, tail) <= CONNECT_EPS) {
      throw faijsError('E_WIRE_FROM_EDGES_DISCONNECTED', `wireFromEdges: multiple disjoint loops/chains (${remaining} unused edge(s))`, { hint: '边集分成多个不相连的环/链：只传同一闭合环的边，或分别构造多个 wire。' })
    }
    const tailCand = pick(tail, 'tail')
    if (tailCand !== null) {
      if (tailCand.gap > CONNECT_EPS) {
        if (!bridge) {
          throw faijsError('E_WIRE_FROM_EDGES_DISCONNECTED', `wireFromEdges: gap ${tailCand.gap.toExponential(3)} mm exceeds exact endpoint match (set bridge: true to bridge)`, { hint: '首尾间隙超过精确端点匹配：调大 tolerance，或设置 bridge:true 桥接。' })
        }
        ordered.push(bridgeLine(tail, tailCand.nearPoint))
      }
      ordered.push(orient(tailCand.index, tailCand.reversed))
      tail = tailCand.nextPoint
      used[tailCand.index] = true
      remaining--
      continue
    }
    const headCand = pick(head, 'head')
    if (headCand !== null) {
      if (headCand.gap > CONNECT_EPS) {
        if (!bridge) {
          throw faijsError('E_WIRE_FROM_EDGES_DISCONNECTED', `wireFromEdges: gap ${headCand.gap.toExponential(3)} mm exceeds exact endpoint match (set bridge: true to bridge)`, { hint: '首尾间隙超过精确端点匹配：调大 tolerance，或设置 bridge:true 桥接。' })
        }
        ordered.unshift(bridgeLine(headCand.nearPoint, head))
      }
      ordered.unshift(orient(headCand.index, headCand.reversed))
      head = headCand.nextPoint
      used[headCand.index] = true
      remaining--
      continue
    }
    throw faijsError('E_WIRE_FROM_EDGES_DISCONNECTED', `wireFromEdges: cannot chain all edges (${remaining} unused edge(s) are not connected within tolerance ${tolerance})`, { hint: '存在未连接边：检查边之间是否真的首尾相连，或放宽容差/设 bridge:true。' })
  }

  if (closed && dist3(head, tail) > CONNECT_EPS) {
    const gap = dist3(head, tail)
    if (!bridge) {
      throw faijsError('E_WIRE_FROM_EDGES_DISCONNECTED', `wireFromEdges: closed chain has a closing gap of ${gap.toExponential(3)} mm (set bridge: true to bridge)`, { hint: '闭合链收尾间隙过大：调大 tolerance，或设置 bridge:true 桥接。' })
    }
    ordered.push(bridgeLine(tail, head))
  }

  return { ordered, temps }
}

/** BREP 路径：借入边句柄 → L1 makeWire（顺序敏感）→ （可选）闭合校验 → fromBrepCurve 收养。 */
function wireFromEdgesBrep(edges: Shape[], opts?: WireFromEdgesOptions): Shape {
  if (!Array.isArray(edges) || edges.length < 1) {
    throw faijsError('E_WIRE_FROM_EDGES_TOO_FEW', 'wireFromEdges requires at least 1 edge', { hint: 'wireFromEdges 至少需要 1 条边：请传入非空的边数组。' })
  }
  const order = opts?.order ?? 'input'
  if (order !== 'input' && order !== 'chain') {
    throw faijsError('E_WIRE_FROM_EDGES_BAD_ORDER', `wireFromEdges order must be 'input' or 'chain' (got ${JSON.stringify(order)})`, { hint: "wireFromEdges.order 只能是 'input' 或 'chain'。" })
  }
  const handles = edges.map((s) => {
    const h = brepOf(s) as BrepHandle | undefined
    if (h === undefined) throw faijsError('E_WIRE_FROM_EDGES_NO_BREP', 'wireFromEdges input shape is not BREP', { hint: 'wireFromEdges 只接受带 BREP 句柄的边：请传入 BREP 边。' })
    return h
  })
  const kernel = getBrepApi()
  const tolerance = opts?.tolerance ?? 1e-5
  const bridge = opts?.bridge === true
  const chain = order === 'chain'
    ? chainEdges(kernel, handles, { tolerance, bridge, closed: opts?.closed === true })
    : { ordered: handles, temps: [] as BrepHandle[] }
  let wire: BrepHandle
  try {
    wire = kernel.makeWire(chain.ordered)
  } finally {
    for (const t of chain.temps) {
      try { kernel.release(t) } catch { /* ignore temp release failures */ }
    }
  }
  let isClosed = kernel.curveIsClosed(wire)
  const closure = opts?.closure
  if (!isClosed && (closure === 'error' || closure === 'snap')) {
    const prof = checkProfile(fromBrepCurve(solidToShape(kernel, wire), { solid: wire }), { tolerance: opts?.tolerance })
    if (!prof.closed) {
      if (closure === 'error') throw faijsError('E_PROFILE_OPEN', `wire is not closed (gap=${prof.gap.toExponential(3)} mm, start=${JSON.stringify(prof.gapStart)}, end=${JSON.stringify(prof.gapEnd)})`, { hint: '轮廓未闭合：把首尾端点对齐到容差内，或调整 gap/snap 容差后重试。' })
      if (prof.gap > tolerance) throw faijsError('E_PROFILE_OPEN', `gap ${prof.gap.toExponential(3)} mm exceeds snap tolerance`, { hint: '轮廓未闭合：把首尾端点对齐到容差内，或调整 gap/snap 容差后重试。' })
      let sewn: BrepHandle | undefined
      try {
        sewn = kernel.sew([wire], tolerance)
        const wires = kernel.getSubShapes(sewn, 'wire')
        if (wires[0] && kernel.curveIsClosed(wires[0])) {
          const prev = wire
          wire = wires[0]
          isClosed = true
          kernel.release(prev)
        }
      } catch { /* leave open */ } finally {
        if (sewn !== undefined) {
          try { kernel.release(sewn) } catch { /* ignore */ }
        }
      }
    }
  }
  if (opts?.closed === true && !isClosed) {
    throw faijsError('E_WIRE_FROM_EDGES_NOT_CLOSED', 'assembled wire is not closed (start and end points must coincide)', { hint: '要求闭合线框但首尾端点不重合：请连接边使起点和终点重合，或去掉 closed:true。' })
  }
  return fromBrepCurve(solidToShape(kernel, wire), { solid: wire })
}

/**
 * 边列表 → wire：把边 Shape 组装成一条 wire（1D 曲线）。
 * @group 创建
 * @inputs 1
 * @async false
 * @qual ok
 * @name wireFromEdges
 * @note 中立 op：L1 makeWire 两引擎同实现。默认按入参顺序组装（`order:'input'`），
 *       不做端点排序；`order:'chain'` 按端点连通性串链（自动翻转边方向；`bridge:true`
 *       时对容差内/最近的小间隙插入直线桥接边，否则报断链/歧义/多环错误）。
 *
 *       单边合法（2026-11-14 放宽，原下限是 2）：`makeWire([singleEdge])` 本身就
 *       是内核支持的形态（探针实测 `makeWire([circleEdge])` 即整圆 wire）。这条对
 *       **扫掠脊柱**是关键出路——`cad.circleArc` 产出单条 edge，只有允许单边组 wire，
 *       脚本层才能写出"单段真弧脊柱"（`cad.sweep(section, cad.wireFromEdges([arc]))`）。
 *       此前下限 2 让真弧脊柱在脚本层无路可走，只能退化成折线（体积按 2/π 丢）。
 * @returns Shape 1D 曲线（kind:'curve'）。
 * @param edges - 边 Shape 列表（`cad.edge` / `cad.circleArc` / `cad.tangentArc` 等产物），至少 1 条。type:Shape[] required:true
 * @param options.closed - 要求闭合链（组装后校验首尾相连，不闭合抛 E_WIRE_FROM_EDGES_NOT_CLOSED；默认 false 开链合法）。type:boolean required:false
 * @param options.order - 边排序策略：'input'（默认，按入参顺序）或 'chain'（按端点连通性串链，可翻转边方向；非法值抛 E_WIRE_FROM_EDGES_BAD_ORDER）。type:string 默认 'input'
 * @param options.bridge - 仅 order:'chain' 时有意义：true 时对未精确重合的端点（容差内或最近未使用边端点）插入直线桥接边；false 时遇间隙抛 E_WIRE_FROM_EDGES_DISCONNECTED。默认 false。type:boolean 默认 false
 * @example
 * const e1 = cad.edge([0,0,0],[10,0,0])
 * const e2 = cad.edge([10,0,0],[10,10,0])
 * const w = cad.wireFromEdges([e1, e2])
 * // 乱序/反向的闭合边 → 按端点串链成闭合 wire
 * const loop = cad.wireFromEdges([e2, cad.edge([0,0,0],[0,10,0]), cad.edge([10,10,0],[0,10,0]), e1], { order: 'chain', closed: true })
 * // 单条真弧 → wire，可直接当扫掠脊柱（扫掠体积须等于 面积 × 弧长）
 * const spine = cad.wireFromEdges([cad.circleArc([0,-10,0],[1,0,0],10,DEGREE(0),DEGREE(90))])
 */
export const wireFromEdges = defineOp({
  brep(edges: Shape[], opts?: WireFromEdgesOptions) {
    return wireFromEdgesBrep(edges, opts)
  },
  naming: { kind: 'unmodeled', reason: 'construct vocabulary pending Phase 3' } as Provenance,

  paramDims: {},
})