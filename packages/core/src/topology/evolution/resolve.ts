/**
 * topology/evolution/resolve — 跨派生链的实体引用解析（`resolveEntity`）与 `cad.evolution` 诊断。
 *
 * 解析全程只查 lineage 图与 ordinal，不做几何距离/坐标打分；`isSame` 只在捕获期使用。
 */

import type { Shape } from '../../shape/types'
import { brepOf, hasBrep, isShape } from '../../shape'
import { getBrepApi } from '../../brep/handle-bridge'
import type { BrepHandle } from '../../brep/engine/types'
import type { EntityKind, EntityRef } from '../entity/types'
import { isEntityKind, isEntityRef } from '../entity/ref'
import { topoError } from '../entity/errors'
import { lineageOfShape } from './lineage'
import type { EvolutionEdge, ShapeEvolution } from './types'

function isBrepShape(s: unknown): s is Shape {
  return isShape(s) && hasBrep(s) && brepOf(s) !== undefined
}

function enumerateChecked(shape: Shape, kind: EntityKind): number {
  const handle = brepOf(shape) as BrepHandle
  try {
    return getBrepApi().getSubShapes(handle, kind).length
  } catch {
    throw topoError(
      'E_ENTITY_STALE',
      `shape BREP handle is stale and cannot enumerate ${kind} sub-shapes`,
      'recompute on a live Shape or re-select entities on the current Shape',
    )
  }
}

const edgeIds = new WeakMap<object, number>()
let edgeSeq = 0

function edgeId(e: EvolutionEdge): number {
  let id = edgeIds.get(e as object)
  if (id === undefined) {
    edgeSeq += 1
    id = edgeSeq
    edgeIds.set(e as object, id)
  }
  return id
}

/**
 * 在 `targetShape` 的 lineage 祖先图中，沿 `incoming` 反向查找从 `sourceShape` 到 `targetShape`
 * 的全部简单边序列（按有向 EvolutionEdge 对象序列区分不同路径，去重相同边引用序列）。
 */
function findPaths(sourceShape: Shape, targetShape: Shape): EvolutionEdge[][] {
  const found = new Map<string, EvolutionEdge[]>()
  const visit = (node: Shape, revPath: EvolutionEdge[], visitedNodes: Set<Shape>): void => {
    const incoming = lineageOfShape(node)?.incoming ?? []
    for (const edge of incoming) {
      if (edge.to !== node) continue
      if (edge.from === sourceShape) {
        const forward = [...revPath, edge].reverse()
        found.set(forward.map(edgeId).join('>'), forward)
        continue
      }
      if (visitedNodes.has(edge.from)) continue
      const nextVisited = new Set(visitedNodes)
      nextVisited.add(edge.from)
      visit(edge.from, [...revPath, edge], nextVisited)
    }
  }
  visit(targetShape, [], new Set([targetShape]))
  return [...found.values()]
}

/**
 * 严格单值解析：把绑定在 `ref.shape` 上的实体引用解析到 `targetShape` 上的对应实体。
 * 校验与解析顺序严格按方案 2.4.2 第 1–8 步。
 * @param ref - 绑定在源 Shape 快照上的 EntityRef。
 * @param targetShape - 目标 Shape 快照（须与 ref.shape 存在唯一派生路径或同一对象）。
 * @param expectedKind - 可选期望的实体种类（不符抛 E_ENTITY_KIND_MISMATCH）。
 * @returns targetShape 上的对应 EntityRef。
 */
export function resolveEntity(ref: EntityRef, targetShape: Shape, expectedKind?: EntityKind): EntityRef {
  // 1. 结构校验
  if (!isEntityRef(ref)) {
    throw topoError('E_SELECTION_BAD_INPUT', 'resolveEntity: ref must be a valid EntityRef { shape, kind, ordinal }')
  }
  // 2. kind 匹配
  if (expectedKind !== undefined && ref.kind !== expectedKind) {
    throw topoError('E_ENTITY_KIND_MISMATCH', `expected ${expectedKind} EntityRef but got ${ref.kind}`)
  }
  if (expectedKind !== undefined && !isEntityKind(expectedKind)) {
    throw topoError('E_SELECTOR_BAD_KIND', `expectedKind must be 'face' | 'edge' | 'vertex' (got ${String(expectedKind)})`)
  }
  // 3. BREP 检查
  if (!isBrepShape(targetShape) || !isBrepShape(ref.shape)) {
    throw topoError(
      'E_TOPO_MESH_UNSUPPORTED',
      'resolveEntity: both ref.shape and targetShape must be BREP shapes',
      'evolution resolution is only defined for cad (BREP) shapes',
    )
  }
  // 4. 源 ordinal 与双方句柄存活校验（同/跨 Shape 都做；源快照句柄可能因同名写回
  //    已被内核释放，但 EntityRef 语义要求快照可经 lineage 解析到派生 Shape：
  //    此时把源 ordinal 校验推迟到路径首边的 byInput 映射，目标句柄仍必须存活）。
  let srcAlive = true
  try {
    const srcCount = enumerateChecked(ref.shape, ref.kind)
    if (!Number.isInteger(ref.ordinal) || ref.ordinal < 0 || ref.ordinal >= srcCount) {
      throw topoError('E_ENTITY_STALE', `ref.ordinal ${ref.ordinal} is out of range [0, ${srcCount}) for ${ref.kind}`)
    }
  } catch (err) {
    if ((err as { code?: string }).code === 'E_ENTITY_STALE') {
      srcAlive = false
    } else {
      throw err
    }
  }
  enumerateChecked(targetShape, ref.kind)
  // 5. 同快照直接返回
  if (ref.shape === targetShape) {
    if (!srcAlive) {
      throw topoError('E_ENTITY_STALE', `shape BREP handle is stale for ${ref.kind} entity resolution`)
    }
    return Object.freeze({ shape: targetShape, kind: ref.kind, ordinal: ref.ordinal })
  }

  // 6. 路径查找（0 条 → FOREIGN；≥2 条 → AMBIGUOUS_PATH）
  const paths = findPaths(ref.shape, targetShape)
  if (paths.length === 0) {
    if (!srcAlive) {
      throw topoError(
        'E_ENTITY_STALE',
        `shape BREP handle is stale and no lineage path exists for ${ref.kind}`,
        're-select entities on the current Shape',
      )
    }
    throw topoError(
      'E_ENTITY_FOREIGN_SHAPE',
      `targetShape is not derived from the EntityRef's source Shape (ref kind=${ref.kind}, ordinal=${ref.ordinal})`,
      'select the entity on targetShape with a current-state selector such as cad.face(targetShape, "top")',
    )
  }
  if (paths.length > 1) {
    throw topoError(
      'E_ENTITY_AMBIGUOUS_PATH',
      `found ${paths.length} distinct derivation paths from ref.shape to targetShape for ${ref.kind}`,
      're-select the entity directly on targetShape to avoid path ambiguity',
    )
  }
  if (!srcAlive) {
    const firstMap = paths[0]![0]!.kindMaps[ref.kind]
    if (firstMap.status === 'available' && !firstMap.byInput.has(ref.ordinal)) {
      throw topoError(
        'E_ENTITY_STALE',
        `ref.ordinal ${ref.ordinal} is not a valid input ${ref.kind} ordinal of the derivation path`,
      )
    }
  }

  // 7. 沿唯一路径逐步应用 kindMaps
  let current = ref.ordinal
  for (const edge of paths[0]!) {
    const km = edge.kindMaps[ref.kind]
    if (km.status !== 'available') {
      throw topoError(
        'E_EVOLUTION_UNAVAILABLE',
        `evolution history for ${ref.kind} is unavailable at op "${edge.op}"`,
        're-select the entity on the current targetShape with a selector',
      )
    }
    const next = km.byInput.get(current)
    if (next === undefined) {
      throw topoError('E_EVOLUTION_UNAVAILABLE', `evolution map at op "${edge.op}" has no entry for input ordinal ${current}`)
    }
    if (next.length === 0) {
      throw topoError(
        'E_ENTITY_DELETED',
        `${ref.kind} ordinal ${current} was deleted by op "${edge.op}"`,
        're-select the entity on the current targetShape',
      )
    }
    if (next.length > 1) {
      throw topoError(
        'E_ENTITY_SPLIT',
        `${ref.kind} ordinal ${current} split into ${next.length} entities [${next.join(', ')}] by op "${edge.op}"`,
        'v1 has no expandSplit; select the desired entity directly on the current targetShape',
      )
    }
    current = next[0]!
  }
  return Object.freeze({ shape: targetShape, kind: ref.kind, ordinal: current })
}

/**
 * 返回 Shape 的 lineage 诊断（与 `cad.evolution(shape)` 同语义）。
 * 非 BREP 抛 E_TOPO_MESH_UNSUPPORTED；无 lineage 记录返回 `op:null, incoming:[], generated` 全 null。
 * @param shape - 要诊断的 BREP Shape。
 * @returns ShapeEvolution 诊断结构。
 */
export function evolutionOf(shape: Shape): ShapeEvolution {
  if (!isBrepShape(shape)) {
    throw topoError('E_TOPO_MESH_UNSUPPORTED', 'evolution: shape must be a BREP shape')
  }
  const lineage = lineageOfShape(shape)
  if (lineage === undefined) {
    return { shape, op: null, incoming: [], generated: { face: null, edge: null, vertex: null } }
  }
  return { shape, op: lineage.op, incoming: lineage.incoming, generated: lineage.generated }
}
