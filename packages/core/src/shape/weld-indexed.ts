/**
 * shape/weld-indexed — 索引网格的容差焊接（`fromMesh` 入口与 `cad_mesh.weld` 共用）。
 *
 * 方案 D14：算法归 core（纯数据、无内核），两个包引用同一实现，避免入口侧与 op 侧
 * 各写一份焊接而慢慢漂移。
 */

/**
 * 按容差焊接索引网格的重复顶点。
 *
 * 坐标按 `tol` 量化后落同桶即视为同一顶点；桶只做键、不写回，故不引入精度损失。
 * @param positions - 顶点坐标（xyz 连续排布）。
 * @param indices - 三角索引。
 * @param tol - 焊接容差（mm，缺省 1e-4）。
 * @returns 焊接后的坐标、索引与被合并掉的顶点数。
 */
export function weldIndexedMesh(
  positions: Float32Array,
  indices: Uint32Array,
  tol = 1e-4,
): { positions: Float32Array; indices: Uint32Array; weldedVertices: number } {
  const step = tol > 0 ? tol : 1e-4
  const map = new Map<string, number>()
  const outPos: number[] = []
  const remap = new Uint32Array(positions.length / 3)
  for (let i = 0; i < positions.length / 3; i++) {
    const x = positions[i * 3]
    const y = positions[i * 3 + 1]
    const z = positions[i * 3 + 2]
    const key = `${Math.round(x / step)}:${Math.round(y / step)}:${Math.round(z / step)}`
    const hit = map.get(key)
    if (hit !== undefined) {
      remap[i] = hit
      continue
    }
    const idx = outPos.length / 3
    map.set(key, idx)
    outPos.push(x, y, z)
    remap[i] = idx
  }
  const outIdx = new Uint32Array(indices.length)
  for (let i = 0; i < indices.length; i++) outIdx[i] = remap[indices[i]]
  return {
    positions: new Float32Array(outPos),
    indices: outIdx,
    weldedVertices: positions.length / 3 - outPos.length / 3,
  }
}