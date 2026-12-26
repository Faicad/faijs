/**
 * api validate-solid — 产物体检（`cad.validateSolid`）
 *
 * ## 为什么需要
 *
 * case8 的教训：`nonmanifold_edges=0` / `watertight=true` / 体积吻合**只证明"这个形状
 * 是干净的实体"**，不证明"这个形状是对的"（尺寸错、截面放错平面都照样是干净实体）。
 * 但反过来说，**连干净都做不到的时候，现在没有任何出口能告诉你**——非流形边数只能
 * 靠外部脚本数 STL，`unifySameDomain` 的脏结果就这样一路交付出去。
 *
 * 本 op 把这件事变成一次调用：任意产物 → 一份与 `case8/run/part_stl_check.json`
 * 的 `stats` 同名同义的体检报告。
 *
 * ## 为什么是普通函数而不是 defineOp
 *
 * 返回**纯数据**（非 Shape），`defineOp` 的 brep 包装会把返回值一律收养为 Shape，
 * 装不下报告对象。数据型平台 op 走普通函数是既定口径（先例：`api/shape-type` 的布尔
 * 谓词、`measureVolume`）。
 *
 * ## 判定口径
 *
 * 闭合性判据与布尔操作数校验**共用同一份**（`internal/mesh-closure.ts`），避免
 * "同一件几何在布尔入口判闭合、在体检出口判漏水"。
 *
 * 必须先物化网格：BREP 产物在 'defer' 模式下延迟三角化（`brep/deferred-tess.ts`），
 * 直接读 `positions` 会拿到空载荷、把任何实体都误报成"非闭合"。
 */

import type { Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import { brepOf } from '../shape'
import { getBrepApi } from '../brep/handle-bridge'
import { materializeTessellation } from '../brep/brep-ops'
import { meshClosure } from './internal/mesh-closure'
import { inspectShapeHealth, inspectTolerances, inspectTopologyCounts, type SolidSummary, type ToleranceReport, type TopologyCounts } from './internal/shape-health'
import { occurrenceMetricsOf } from '../measurement/occurrence-metrics'
import { FaijsError, faijsError } from './faijs-error'

/** validateSolid 选项。 */
export interface ValidateSolidOptions {
  /** true 时同时返回逐 solid 明细（solid_count>1 时默认也会返回）。 */
  perSolid?: boolean
}

/** 产物体检报告。字段与 `case8/run/part_stl_check.json` 的 `stats` 同名同义。 */
export interface SolidReport {
  /** 三角面数（物化后）。 */
  triangles: number
  /** 包围盒（mm）。 */
  box: {
    min: [number, number, number]
    max: [number, number, number]
    size: [number, number, number]
  }
  /** 体积（mm³）。非实体（壳/面）时为 0。 */
  volume_mm3: number
  /** BREP 边数（拓扑边，不是网格边）。 */
  edge_count: number
  /** 非流形边数（网格无向边被 >2 个三角共用）。 */
  nonmanifold_edges: number
  /** 边界边数（网格无向边只被 1 个三角用 = 洞的边界）。 */
  boundary_edges: number
  /** 网格闭合（全部无向边计数恰为 2）。 */
  watertight: boolean
  /** 退化为零面积的面数（BREP 面面积 ≈ 0）。 */
  degenerate_faces: number
  /** 内核形状类型（'solid' | 'compound' | ...）。 */
  shape_type: string
  /** solid 成员数（solid=1；compound 为成员数；无 solid 为 0）。 */
  solid_count: number
  /** 内核 isValid；无法查询为 null。 */
  is_valid: boolean | null
  /** 容差巡检摘要（mm）。 */
  tolerances: ToleranceReport
  /** 逐 solid 明细（perSolid:true 或 solid_count>1 时提供）。 */
  solids?: SolidSummary[]
  /** BREP 面数。 */
  face_count: number
  /** BREP 顶点数。 */
  vertex_count: number
  /** BREP 壳数。 */
  shell_count: number
  /** 仅邻 1 个面的 BREP 边数（开放边）。 */
  open_edges: number
  /** open_edges 的同义字段（同值）。 */
  free_edges: number
  /** 被 >2 个面共用的 BREP 边数（非流形边）。 */
  non_manifold_edges: number
  /** BREP 拓扑计数汇总。 */
  topology: TopologyCounts
}

/** 退化面判定阈值（mm²）。低于此值视为零面积碎片。 */
const DEGENERATE_AREA_EPS = 1e-9

/**
 * 产物体检：非流形边 / 边界边 / 闭合性 / 包围盒 / 体积 / 退化面。
 *
 * @param shape - 待体检的产物（任意 Shape；mesh-only 形状报 `E_VALIDATE_NO_BREP`）。
 * @param options - optional report options (perSolid).
 * @returns 体检报告（纯数据）。
 * @throws `E_VALIDATE_NOT_TESSELATED` 网格为空（未物化且无三角载荷）。
 * @throws `E_VALIDATE_NO_BREP` 形状不带 BREP 句柄（只有 mesh，量不了体积/包围盒）。
 */
export function validateSolid(shape: Shape, options?: ValidateSolidOptions): SolidReport {
  const handle = brepOf(shape) as BrepHandle | undefined
  if (handle === undefined) {
    throw faijsError('E_VALIDATE_NO_BREP', 'validateSolid requires a BREP handle (mesh-only shape has none)', { hint: 'validateSolid 需要带 BREP 句柄的实体：请传入 BREP 实体，不要传纯网格。' })
  }
  // 先物化：'defer' 模式下 positions 是空的，不物化会把实体误报成"非闭合"
  try {
    materializeTessellation(shape)
  } catch {
    /* 物化失败不阻断体检：下面按现有载荷判，并在 triangles=0 时报未物化 */
  }
  const pos = shape.positions
  const idx = shape.indices
  const closure = meshClosure(pos ?? new Float32Array(0), idx ?? new Uint32Array(0))
  if (closure.tris === 0) {
    throw new FaijsError("E_VALIDATE_NOT_TESSELATED",
      'E_VALIDATE_NOT_TESSELATED: validateSolid needs a tessellated shape (triangles=0). ' +
        'BREP results are lazily tessellated in defer mode — call this on a terminal shape, ' +
        'or materialize it first.',
    { hint: 'validateSolid 需要已三角化的形状：先三角化（tessellate）或由 cad 建模产出后再校验。' })
  }

  const kernel = getBrepApi()
  const bb = kernel.getBoundingBox(handle)
  const size: [number, number, number] = [
    bb.xmax - bb.xmin,
    bb.ymax - bb.ymin,
    bb.zmax - bb.zmin,
  ]
  const occ = occurrenceMetricsOf(shape, kernel, handle)
  const volume = occ ? occ.volume : kernel.getVolume(handle)

  const subFaces = kernel.getSubShapes(handle, 'face')
  let degenerateFaces = 0
  try {
    for (const f of subFaces) {
      try {
        const area = kernel.getSurfaceArea(f)
        if (Number.isFinite(area) && Math.abs(area) <= DEGENERATE_AREA_EPS) degenerateFaces++
      } catch {
        /* 面积查询失败不计退化 */
      }
    }
  } finally {
    for (const f of subFaces) {
      try { kernel.release(f) } catch { /* 已释放 */ }
    }
  }
  const edgeCount = occ ? occ.edgeCount : kernel.subShapeCount(handle, 'edge')
  const health = inspectShapeHealth(kernel, handle)
  const tolerances = inspectTolerances(kernel, handle)
  const topology = inspectTopologyCounts(kernel, handle)
  const solidCount = occ ? occ.solidCount : health.solid_count
  const wantSolids = options?.perSolid === true || solidCount > 1

  return {
    triangles: closure.tris,
    box: {
      min: [bb.xmin, bb.ymin, bb.zmin],
      max: [bb.xmax, bb.ymax, bb.zmax],
      size,
    },
    volume_mm3: volume,
    edge_count: edgeCount,
    nonmanifold_edges: closure.nonmanifoldEdges,
    boundary_edges: closure.boundaryEdges,
    watertight: closure.closed,
    degenerate_faces: degenerateFaces,
    shape_type: health.shape_type,
    solid_count: solidCount,
    is_valid: health.is_valid,
    tolerances,
    face_count: occ ? occ.faceCount : topology.face_count,
    vertex_count: occ ? occ.vertexCount : topology.vertex_count,
    shell_count: topology.shell_count,
    open_edges: topology.open_edges,
    free_edges: topology.free_edges,
    non_manifold_edges: topology.non_manifold_edges,
    topology: occ
      ? {
          ...topology,
          face_count: occ.faceCount,
          edge_count: occ.edgeCount,
          vertex_count: occ.vertexCount,
        }
      : topology,
    ...(wantSolids ? { solids: health.solids } : {}),
  }
}
