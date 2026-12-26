/**
 * api compound — 平台几何复合体 op（H11 / 方案 §4.2）
 *
 *
 * 与编辑器 `cad.group`（`api/compound.ts`）的区别：
 * - `group` 是 ../3d_editor 的「结构分组」op：产出 `{kind:'compound', children}`
 *   结构壳（无 OCCT 句柄），意义是层级/画布结构，不可变换、不可导出为实体。
 * - 本 op 是 faijs **平台**几何 op：把多个成员聚成一个**几何复合体**
 *   （OCCT `TopoDS_Compound`，持句柄），可被放置、导出、作为后续 op 的输入。
 *
 * 路径：
 * - brep 路径：`kernel.makeCompound(handles)`（收任意 BrepHandle，含非实体）
 *   → `solidToShape` 三角化 → `fromBrep` 登记句柄。
 * - mesh 路径：合并成员 mesh（结构 compound 子节点展平；纯线框无面成员不贡献网格）。
 *
 * 成员不 keep：复合体是单一几何输出，成员作为子形被吸入，不单独作为终端显示。
 */

import type { Shape } from '../shape/types'
import { isCompoundLike, brepOf, fromBrep, ensureSlot, type CompoundShape } from '../shape'
import { BrepUnsupportedError } from '../runtime-state'
import { getBrepApi } from '../brep/handle-bridge'
import { solidToShape } from '../brep/brep-ops'
import type { BrepEngineApi } from '../brep/engine/primitives'
import type { BrepHandle } from '../brep/engine/types'
import { traceOpEvent } from '../op-trace'
import { computeCompoundMetrics, memberNameOf } from '../measurement/occurrence-metrics'

/** Parameters of {@link compound}. */
interface CompoundParams {
  members?: Array<Shape | CompoundShape>
  name?: string
  dropSubsumed?: number[]
  /** true 时按 kernel.isSame 去重成员（唯一 TShape 口径）；默认 false 逐成员出现次数（重复成员会 materialize 独立 TShape）。 */
  dedupe?: boolean
}

/** 把任意成员（Shape 或结构 compound）展平为若干子 mesh。 */
function collectSubMeshes(s: Shape | CompoundShape): Shape[] {
  if (isCompoundLike(s)) {
    const out: Shape[] = []
    for (const c of s.children) out.push(...collectSubMeshes(c))
    return out
  }
  if (s.positions && s.indices) return [s]
  return []
}

/**
 * mesh 路径：合并成员 mesh（展平结构 compound 子节点）。
 *
 * @param members - 待合并的成员（结构 compound 递归展平）。
 * @returns 合并后的单一 mesh Shape。
 */
export function mergeMeshes(members: Array<Shape | CompoundShape>): Shape {
  const positions: number[] = []
  const indices: number[] = []
  for (const m of members) {
    for (const sub of collectSubMeshes(m)) {
      const base = positions.length / 3
      positions.push(...sub.positions)
      for (let i = 0; i < sub.indices.length; i++) indices.push(sub.indices[i] + base)
    }
  }
  return { positions: new Float32Array(positions), indices: new Uint32Array(indices) }
}

/**
 * `cad.compound({ members, name?, dropSubsumed? })` → 几何复合体 Shape（持 OCCT 句柄）。
 *
 * @group 结构
 * @inputs 1
 * @qual ok
 * @name compound
 * @param params.members - 成员数组（Shape 或结构 compound；编译产物 ctx.<var> 引用）。type:Shape[]
 * @param params.name - 可选名称。type:string
 * @param params.dropSubsumed - 可选「吞并删除」参与成员的下标列表（BREP-only）。type:number[]
 * @param params.dedupe - 可选（默认 false）：false 保持逐成员出现次数口径（同一顶层句柄在 members 字面重复时，仅为多出的重复成员 materialize 独立 TShape）；true 在构造时按 kernel.isSame 去重成员，所有读出口按唯一 TShape 统计。type:boolean
 * @note 成员经 `params.members` 传入，不是位置参数。与编辑器 `cad.group` 的区别：本 op 产出**几何**复合体（持 OCCT 句柄，可放置/导出），`group` 是结构壳（无句柄）。平台侧不要用 `group`。
 * @note `dropSubsumed` 是 FreeCAD truth（`export-fcstd-truth.py` 的
 *       `drop_cumulative_part_design`，经 fcstd-port `freecad-parity.py` 逐条移植）的
 *       内核侧镜像：成员 i（在列表内）被更晚的列表内成员 j 以「逐 solid 体积和
 *       ≥ i 的 ×(1−1e−6) 且 i 的包围盒落在 j 的包围盒内（容差 1e−6·max(1,|b|))」
 *       吞并时，i 从复合体中删除。不在列表内的成员既不被删也不参与吞并（对应
 *       truth 的 `is_pd` 门槛）。典型用途：Body-less PartDesign 链的中间特征
 *       结果是 truth root（减材料步骤永不吞并前一特征），需要按同规则裁剪后
 *       才能与 FreeCAD 场景对齐。
 * @returns Shape 几何复合体（brep 路径持句柄，可变换/可导出）。
 * @example
 * const c = cad.compound({ members: [part0, part1] })
 * @example
 * // drop members fully subsumed by a later member (FreeCAD truth mirror)
 * const c = cad.compound({ members: [pad, pocket, pad001], dropSubsumed: [0, 1, 2] })
 */
export function compound(params: CompoundParams): Shape {
  try {
    const result = compoundCore(params)
    traceOpEvent('compound', [params], result)
    return result
  } catch (err) {
    traceOpEvent('compound', [params], undefined, err)
    throw err
  }
}

function compoundCore(params: CompoundParams): Shape {
  // Runtime fallback: a bare members array (`cad.compound([a, b])`) is accepted as
  // `{ members: [...] }`. Not part of the documented surface — object form is canonical.
  const raw: unknown = params
  const resolved: CompoundParams = Array.isArray(raw)
    ? { members: raw as Array<Shape | CompoundShape> }
    : params
  const members = resolved.members ?? []
  const dropIdx = resolved.dropSubsumed ?? []
  // D12 中立取核；引擎未初始化（纯 mesh 场景）→ null 容忍走 mesh 路径。
  let kernel: BrepEngineApi | null = null
  try { kernel = getBrepApi() } catch { /* no engine -> mesh path */ }

  // 结构 compound 是结构壳（无 OCCT 句柄）：不在 BREP 链上 → 视为无句柄成员。
  const handles = members.map((m) => (isCompoundLike(m) ? undefined : brepOf(m)))
  const allBrep = !!kernel && handles.every((h) => h !== undefined)

  if (!allBrep) {
    throw new BrepUnsupportedError(
      'E_BREP_UNSUPPORTED: compound members are not all on the BREP chain',
      undefined,
      'compound 的成员必须全部来自 BREP 链：不要混入纯网格形状（先转 BREP 或移除）。',
    )
  }

  // brep 路径：合并为 TopoDS_Compound 并登记句柄
  {
    let kept = handles as BrepHandle[]
    let keptOrigIdx = members.map((_, i) => i)
    if (dropIdx.length > 0) {
      const dropped = dropSubsumedMembers(kernel!, kept, dropIdx)
      kept = dropped.kept
      keptOrigIdx = dropped.keptIdx.map((i) => keptOrigIdx[i]!)
    }
    const dedupe = resolved.dedupe === true
    if (dedupe) {
      const uniqueHandles: BrepHandle[] = []
      const uniqueIdx: number[] = []
      for (let i = 0; i < kept.length; i++) {
        if (!uniqueHandles.some((h) => kernel!.isSame(h, kept[i]!))) {
          uniqueHandles.push(kept[i]!)
          uniqueIdx.push(keptOrigIdx[i]!)
        }
      }
      kept = uniqueHandles
      keptOrigIdx = uniqueIdx
    }
    // Fixed trigger (not export-probed): only literal repeated top-level handles
    // are materialized into independent TShapes. Different top-level solids that
    // merely share sub-shapes (a, b, union(a,b)) are left untouched, so 029/559
    // member assemblies pay zero copy cost.
    let materialized = false
    let occurrenceSource: Array<{ memberIndex: number; sourceMemberIndex: number; sourceName?: string }> | undefined
    if (!dedupe) {
      const copiedHandles: BrepHandle[] = []
      const copiedIdx: number[] = []
      const newlyCreated: BrepHandle[] = []
      let firstDupAt = -1
      try {
        for (let i = 0; i < kept.length; i++) {
          const srcAt = kept.findIndex((candidate, j) => j < i && kernel!.isSame(kept[i]!, candidate))
          if (srcAt >= 0) {
            const copy = kernel!.transform(kept[i]!, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])
            newlyCreated.push(copy)
            if (firstDupAt < 0) firstDupAt = i
            if (!occurrenceSource) occurrenceSource = []
            occurrenceSource.push({
              memberIndex: i,
              sourceMemberIndex: srcAt,
              ...(memberNameOf(members[keptOrigIdx[srcAt]!] as object) ? { sourceName: memberNameOf(members[keptOrigIdx[srcAt]!] as object)! } : {}),
            })
            copiedHandles.push(copy)
            copiedIdx.push(keptOrigIdx[i]!)
          } else {
            copiedHandles.push(kept[i]!)
            copiedIdx.push(keptOrigIdx[i]!)
          }
        }
        if (newlyCreated.length > 0) {
          kept = copiedHandles
          keptOrigIdx = copiedIdx
          materialized = true
        }
      } catch {
        // Materialization failed: cancel atomically, keep shared handles, and
        // rely on dedupe:true as the strict unique-TShape export path.
        for (const c of newlyCreated) { try { kernel!.release(c) } catch { /* ignore */ } }
        occurrenceSource = undefined
        materialized = false
      }
    }
    const compoundHandle = kernel!.makeCompound(kept)
    let mesh: Shape
    try {
      mesh = solidToShape(kernel!, compoundHandle)
    } catch (e) {
      // Tessellating the merged compound can hit an OCCT issue (e.g. translated
      // NURBS/ruled shells in a compound). The BREP compound handle is still
      // valid for exportStep and downstream ops; fall back to merging the
      // members' already-computed meshes when no members were dropped.
      if (dropIdx.length > 0) throw e
      mesh = mergeMeshes(members)
    }
    const result = fromBrep(mesh, { solid: compoundHandle })
    if (kernel) {
      const memberShapes = keptOrigIdx.map((i) => members[i] as object | undefined)
      const metrics = computeCompoundMetrics(kernel, compoundHandle, kept, memberShapes, {
        ...(dedupe ? { deduped: true } : {}),
        ...(materialized ? { materialized: true } : {}),
        ...(occurrenceSource ? { occurrenceSource } : {}),
      })
      ensureSlot(result).compoundMetrics = metrics
    }
    return result
  }

  // dropSubsumed 是 BREP-only 能力：mesh 路径不得静默忽略（静默 = 几何错）。
  if (dropIdx.length > 0) {
    throw new BrepUnsupportedError(
      'E_BREP_UNSUPPORTED: compound dropSubsumed requires the BREP chain',
      undefined,
      'compound 去子形状合并（dropSubsumed）需要 BREP 链：改用 BREP 建模的形状，或关闭该选项。',
    )
  }

  // mesh 路径：合并成员 mesh
  return mergeMeshes(members)
}

/**
 * `drop_cumulative_part_design` 的逐条移植（见 op JSDoc 的规则说明）。
 * 体积口径与 truth 一致：逐 solid 求和（复合体整体体积不可靠），
 * ≤1e−12 时回退整形状体积（线/面片）。
 */
function dropSubsumedMembers(
  kernel: BrepEngineApi,
  handles: BrepHandle[],
  eligibleIdx: readonly number[],
): { kept: BrepHandle[]; keptIdx: number[] } {
  const eligible = new Set(eligibleIdx.filter((i) => Number.isInteger(i) && i >= 0 && i < handles.length))
  if (eligible.size < 2) return { kept: handles, keptIdx: handles.map((_, i) => i) }
  const vol: number[] = []
  const bb: Array<[number, number, number, number, number, number]> = []
  for (let i = 0; i < handles.length; i++) {
    if (!eligible.has(i)) continue
    let v = 0
    for (const s of kernel.getSubShapes(handles[i]!, 'solid')) v += kernel.getVolume(s)
    if (v <= 1e-12) v = kernel.getVolume(handles[i]!)
    vol[i] = v
    const b = kernel.getBoundingBox(handles[i]!)
    bb[i] = [b.xmin, b.ymin, b.zmin, b.xmax, b.ymax, b.zmax]
  }
  const kept: BrepHandle[] = []
  const keptIdx: number[] = []
  for (let i = 0; i < handles.length; i++) {
    if (eligible.has(i) && vol[i]! > 0) {
      let superseded = false
      for (let j = i + 1; j < handles.length; j++) {
        if (!eligible.has(j) || vol[j]! < vol[i]! * (1 - 1e-6)) continue
        const a = bb[i]!
        const b = bb[j]!
        const tol = 1e-6 * Math.max(1, Math.abs(b[0]), Math.abs(b[1]), Math.abs(b[2]), Math.abs(b[3]), Math.abs(b[4]), Math.abs(b[5]))
        if (
          a[0] >= b[0] - tol && a[1] >= b[1] - tol && a[2] >= b[2] - tol &&
          a[3] <= b[3] + tol && a[4] <= b[4] + tol && a[5] <= b[5] + tol
        ) {
          superseded = true
          break
        }
      }
      if (superseded) continue
    }
    kept.push(handles[i]!)
    keptIdx.push(i)
  }
  return { kept, keptIdx }
}
