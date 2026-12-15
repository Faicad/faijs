/**
 * `MeshShape` — 网格面的值类型（方案 2026-12-15-api-split-brep-mesh §6.3）。
 *
 * 与 `Shape` 的关系：`Shape` 必有 BREP 句柄（方案 §6.1 不变量 1），`MeshShape`
 * 只有三角载荷、没有句柄、没有拓扑身份。两者字段同形（`positions` / `indices`
 * / `normals` 等），宿主显示路径不必区分，判别用 `kind === 'mesh'`。
 *
 * 刻意不复制 `Shape` 的：`pmi`、`faceRanges`、角色表、`keep`、拓扑命名——网格
 * 没有面身份（方案 D8）。
 */

import type { PbrAppearance } from '../api/appearance'
import type { UnitName } from '../units'
import type { Shape } from './types'

/** 网格面的变换声明（仅 3MF 组件导入写入；导出时透传）。 */
export interface MeshTransform {
  translate?: [number, number, number]
  rotate?: { angle: number; axis?: [number, number, number] }
  matrix?: number[]
}

/** 网格面：三角载荷 + 必填单位，无句柄、无拓扑。 */
export interface MeshShape {
  readonly kind: 'mesh'
  positions: Float32Array
  indices: Uint32Array
  normals?: Float32Array
  materialGroups?: Array<{ start: number; count: number; appearance: PbrAppearance }>
  vertexColors?: Float32Array
  transform?: MeshTransform
  /**
   * 必填（方案 D7）：构造 op 负责填满，不读全局态、没有缺省值。文件有单位声明
   * 取声明，无声明取调用方传入值，两者皆无则由构造 op 报 `E_MESH_UNIT_REQUIRED`。
   */
  unit: UnitName
  name?: string
  /** 多零件（3MF multi-object）唯一需要的树结构（方案 D15）。 */
  children?: MeshShape[]
  meta?: { name?: string; description?: string }
}

/**
 * `MeshShape` 判别。
 * @param value - 待检查的值。
 * @returns 是 `MeshShape` 时为 true（同时把类型收窄）。
 */
export function isMeshShape(value: unknown): value is MeshShape {
  if (!value || typeof value !== 'object') return false
  const v = value as { kind?: unknown; positions?: unknown; indices?: unknown }
  return v.kind === 'mesh' && v.positions instanceof Float32Array && v.indices instanceof Uint32Array
}

/**
 * 断言入参是 `MeshShape`。
 * @param value - 待检查的值。
 * @param opName - 报错时展示的 op 名（用于定位脚本行）。
 * @param code - 错误码（缺省 `E_ARGS_FORM`）。
 * @returns 原值（已收窄为 `MeshShape`）。
 */
export function assertMeshShape(value: unknown, opName: string, code = 'E_ARGS_FORM'): MeshShape {
  if (!isMeshShape(value)) {
    throw new TypeError(`${opName}: ${code} — expected a MeshShape (cad_mesh output), got ${describeValue(value)}`)
  }
  return value
}

function describeValue(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'object') {
    const v = value as { kind?: unknown; brep?: unknown }
    if (v.kind !== undefined) return `object(kind=${String(v.kind)})`
    return 'object'
  }
  return typeof value
}

/**
 * 把三角载荷包装成 `MeshShape`。
 * @param shape - 载荷来源（`Shape` 或已有 `MeshShape`）。
 * @param unit - 该网格的单位（必填，见 `MeshShape.unit`）。
 * @param extra - 附加字段（`name` / `children` / `meta` / `transform`）。
 * @returns 新的 `MeshShape`（三角载荷按引用复用）。
 */
export function toMeshShape(
  shape: Pick<Shape, 'positions' | 'indices'> & Partial<Shape> | MeshShape,
  unit: UnitName,
  extra?: Pick<MeshShape, 'name' | 'children' | 'meta' | 'transform' | 'materialGroups'>,
): MeshShape {
  const out: MeshShape = {
    kind: 'mesh',
    positions: shape.positions,
    indices: shape.indices,
    unit,
  }
  if (shape.normals) out.normals = shape.normals
  if (extra?.materialGroups) out.materialGroups = extra.materialGroups
  if (extra?.transform) out.transform = extra.transform
  if (extra?.name !== undefined) out.name = extra.name
  if (extra?.children) out.children = extra.children
  if (extra?.meta) out.meta = extra.meta
  return out
}