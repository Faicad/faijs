/**
 * shape/weld — 三角缓冲的纯数据规整（顶点焊接 + 朝向统一）。
 *
 * 归属 core 而非 mesh 引擎：这两个算法只吃 `Float32Array` / `Uint32Array`，
 * 不碰 manifold、不碰 wasm，属于「三角数据作为数据」的公共工具，BREP 侧
 * （`api/sweep.ts` 的环焊接）与 mesh 侧（`mesh/reconcile.ts`、`boolean/csg-core.ts`）
 * 共用同一实现——一个事实一个家，避免三份焊接逻辑各自漂移。
 *
 * 依赖方向约束（大分裂方案 §6.1）：core 不得反向依赖 mesh 引擎，故本文件
 * 只允许 import 标准 JS 类型，不得 import `mesh/**`、`boolean/**`、`sdf/**`。
 */

/**
 * Result of a vertex-level rewrite: the compacted vertex buffer plus the index
 * buffer of triangles referencing it.
 */
export interface WeldedMesh {
  positions: Float32Array
  indices: Uint32Array
}

/**
 * Weld duplicate vertices by 1e-6-quantised position (1 µm grid at mm scale).
 *
 * 量化值只做 Map 键、永不写回，所以焊接不引入精度损失；输出保留原始坐标。
 * Uses three nested numeric Maps (no string allocation) → O(n) with small constant.
 * @param positions - flat XYZ vertex buffer, length 3 * vertexCount.
 * @param indices - triangle index buffer, length 3 * triangleCount.
 * @param count - number of indices to consume (defaults to the whole array).
 * @returns welded positions and rewritten indices.
 */
export function weldByPosition(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  count: number = indices.length,
): WeldedMesh {
  const mapX = new Map<number, Map<number, Map<number, number>>>()
  const weldedPosArr: number[] = []
  const weldedIdxArr: number[] = []

  for (let i = 0; i < count; i++) {
    const vi = indices[i]
    const x = positions[vi * 3]
    const y = positions[vi * 3 + 1]
    const z = positions[vi * 3 + 2]
    const qx = Math.round(x * 1e6)
    const qy = Math.round(y * 1e6)
    const qz = Math.round(z * 1e6)

    let mapY = mapX.get(qx)
    if (mapY === undefined) {
      mapY = new Map<number, Map<number, number>>()
      mapX.set(qx, mapY)
    }
    let mapZ = mapY.get(qy)
    if (mapZ === undefined) {
      mapZ = new Map<number, number>()
      mapY.set(qy, mapZ)
    }
    let ni = mapZ.get(qz)
    if (ni === undefined) {
      ni = weldedPosArr.length / 3
      mapZ.set(qz, ni)
      weldedPosArr.push(x, y, z)
    }
    weldedIdxArr.push(ni)
  }

  return {
    positions: new Float32Array(weldedPosArr),
    indices: new Uint32Array(weldedIdxArr),
  }
}

/** 无向边引用：三角形序号 + 该三角形沿边的遍历方向（+1 = a→b，-1 = b→a）。 */
interface WeldEdgeRef {
  /** 三角形序号（indices / 3） */
  tri: number
  /** 该三角形沿排序后边的遍历方向：+1 = a→b，-1 = b→a */
  dir: 1 | -1
}

/**
 * Propagate face winding across each connected component: adjacent triangles
 * sharing an edge must traverse it in opposite directions (manifold winding
 * consistency). Triangles that violate this are flipped (v1/v2 swapped).
 *
 * BFS propagates a flip state f ∈ {+1, -1} per connected component:
 *   f(neighbor) = -f(cur) * baseDir(cur, e) * baseDir(neighbor, e)
 * A conflict (one triangle demanded to flip by two different paths) means the
 * mesh is not orientable — the first assignment is kept and the mesh-side
 * 2-manifold assertion reports the error explicitly.
 * @param positions - flat XYZ vertex buffer.
 * @param indices - triangle index buffer.
 * @returns the orientation-unified buffers (positions are passed through).
 */
export function unifyOrientation(
  positions: Float32Array,
  indices: Uint32Array,
): WeldedMesh {
  const triCount = indices.length / 3
  if (triCount === 0) return { positions, indices }

  // 无向边 → 共享它的 (tri, dir) 列表
  const edgeMap = new Map<number, Map<number, WeldEdgeRef[]>>()
  for (let t = 0; t < triCount; t++) {
    const i0 = indices[t * 3]
    const i1 = indices[t * 3 + 1]
    const i2 = indices[t * 3 + 2]
    addEdgeRef(i0, i1, t)
    addEdgeRef(i1, i2, t)
    addEdgeRef(i2, i0, t)
  }

  function addEdgeRef(a: number, b: number, tri: number): void {
    const lo = a < b ? a : b
    const hi = a < b ? b : a
    let inner = edgeMap.get(lo)
    if (!inner) {
      inner = new Map()
      edgeMap.set(lo, inner)
    }
    let refs = inner.get(hi)
    if (!refs) {
      refs = []
      inner.set(hi, refs)
    }
    refs.push({ tri, dir: a < b ? 1 : -1 })
  }

  // 0 = 未访问，1 = 原朝向，2 = 需翻转
  const flip = new Uint8Array(triCount)
  const queue: number[] = []

  for (let seed = 0; seed < triCount; seed++) {
    if (flip[seed] !== 0) continue
    flip[seed] = 1
    queue.length = 0
    queue.push(seed)

    while (queue.length > 0) {
      const cur = queue.pop()!
      const curFlip = flip[cur] === 2 ? -1 : 1

      for (let k = 0; k < 3; k++) {
        const a = indices[cur * 3 + k]
        const b = indices[cur * 3 + (k + 1) % 3]
        const lo = a < b ? a : b
        const hi = a < b ? b : a
        const refs = edgeMap.get(lo)?.get(hi)
        if (!refs) continue

        const baseDirCur: 1 | -1 = a < b ? 1 : -1
        for (const ref of refs) {
          if (ref.tri === cur) continue
          if (flip[ref.tri] !== 0) continue
          // f(n) = -f(c) × dir(c) × dir(n)
          const needFlip = curFlip * baseDirCur * ref.dir === 1 ? 2 : 1
          flip[ref.tri] = needFlip
          queue.push(ref.tri)
        }
      }
    }
  }

  // 应用翻转：交换每个三角形 v1/v2
  const out = new Uint32Array(indices)
  for (let t = 0; t < triCount; t++) {
    if (flip[t] === 2) {
      const tmp = out[t * 3 + 1]
      out[t * 3 + 1] = out[t * 3 + 2]
      out[t * 3 + 2] = tmp
    }
  }

  return { positions, indices: out }
}