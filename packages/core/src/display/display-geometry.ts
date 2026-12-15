import type { Shape } from '../shape/types'
import { BREP_TESS } from '../shape/types'
import { deriveNormals } from './deriveNormals'

/**
 * 显示几何（渲染就绪）——**法线在这里定，宿主与端侧都不再算**。
 *
 * 口径（12-12 单内核收口定论，方案 2026-12-14 §8 P2「法线」）：
 * - BREP 建模与 STEP 导入件用 OCCT 的节点法线（内核三角化时按面算好并按朝向翻转，
 *   面内平滑、BRep 边自然硬）；
 * - Manifold 造型与网格布尔用 60° 折痕（`deriveNormals` → `deriveCreasedNormalsData`），
 *   那一侧没有 BRep 面，折痕是唯一来源。
 *
 * 两条来源都归这里回答，调用方（宿主 `script-host`、三端壳）只搬结果。
 * 拿不到可用法线返回 `null`——调用方据此报 `no-normals`，不在下游补算。
 */
export interface DisplaySource {
  positions: ArrayLike<number>
  indices: ArrayLike<number>
  /** 与 `positions` 逐顶点对齐（长度 = positions.length）。缺省时看 `BREP_TESS`。 */
  normals?: ArrayLike<number> | null
}

/** 渲染就绪的一份几何：非索引顶点位置 + 与之逐点对应的法线。 */
export interface DisplayGeometry {
  /** 非索引：一个顶点一份，长度 = 顶点数 × 3。 */
  positions: Float32Array
  /** 与 `positions` 一一对应。 */
  normals: Float32Array
}

/** `indices` 是否是「0,1,2,3…」的顺序表（即几何本来就是非索引的）。 */
function isSequential(indices: ArrayLike<number>, vertexCount: number): boolean {
  if (indices.length !== vertexCount) return false
  for (let i = 0; i < indices.length; i++) {
    if (indices[i] !== i) return false
  }
  return true
}

/** 取一条几何事实上的法线：显式字段优先，其次 BREP 三角化产物（OCCT 节点法线）。 */
function normalsOf(source: Shape | DisplaySource): ArrayLike<number> | null {
  const own = (source as DisplaySource).normals
  if (own && own.length > 0) return own
  const tess = (source as unknown as Record<symbol, unknown>)[BREP_TESS] as
    | { normals?: ArrayLike<number> }
    | undefined
  if (tess && tess.normals && tess.normals.length > 0) return tess.normals
  return null
}

/**
 * 把一份零件几何转成渲染要的非索引 `{positions, normals}`。
 *
 * - 已有法线（OCCT 节点法线或生产方给的）→ 只按 `indices` 展开，不做任何插值/平均；
 * - 无法线（mesh 源：STL/3MF 导入、网格布尔）→ 60° 折痕派生，输出本就非索引；
 * - 长度对不上（法线与顶点数不匹配）→ `null`，由调用方报 `no-normals`。
 *
 * @param source - 零件几何（`Shape` 或 `{positions, indices, normals?}`；BREP 产物可只带 `BREP_TESS`）
 * @returns 渲染用的非索引 `{positions, normals}`；几何/法线不足以回答时返回 `null`
 */
export function displayGeometryOf(source: Shape | DisplaySource): DisplayGeometry | null {
  const positions = source.positions
  const indices = source.indices
  if (!positions || positions.length === 0) return null
  const vertexCount = Math.floor(positions.length / 3)
  const normals = normalsOf(source)

  if (normals === null) {
    if (!indices || indices.length === 0) return null
    const creased = deriveNormals(
      {
        positions: new Float32Array(positions),
        indices: new Uint32Array(indices),
      } as Shape,
      60,
    )
    return { positions: creased.positions as Float32Array, normals: creased.normals as Float32Array }
  }
  if (normals.length !== positions.length) return null

  const pos = new Float32Array(positions)
  const nrm = new Float32Array(normals)
  if (!indices || indices.length === 0 || isSequential(indices, vertexCount)) {
    return { positions: pos, normals: nrm }
  }
  const count = indices.length
  const outPos = new Float32Array(count * 3)
  const outNrm = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const src = (indices[i] as number) * 3
    if (src + 2 >= positions.length) return null
    outPos[i * 3] = pos[src] as number
    outPos[i * 3 + 1] = pos[src + 1] as number
    outPos[i * 3 + 2] = pos[src + 2] as number
    outNrm[i * 3] = nrm[src] as number
    outNrm[i * 3 + 1] = nrm[src + 1] as number
    outNrm[i * 3 + 2] = nrm[src + 2] as number
  }
  return { positions: outPos, normals: outNrm }
}