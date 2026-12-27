/**
 * api/from-mesh — `cad.fromMesh`：网格 → BREP 实体的**唯一**入口（方案 2026-12-15
 * api-split-brep-mesh §6.2 / D4 / D12 / D14）。
 *
 * @platform occt
 *
 * 归属判据（§6.2）：产出什么就住在哪一侧——`fromMesh` 产出 `Shape`，所以它住 `cad`；
 * 反向的 `cad_mesh.fromBrep` 住在网格包。两条边之外，两个命名空间互不吃吐对方的类型。
 *
 * 管线固定，顺序不可交换（§4.4）：
 * 1. `weldIndexedMesh(tol)` —— core 的纯数据焊接（D14：网格包的 `cad_mesh.weld` 用同一函数，
 *    避免两套容差语义），缺省 `tol = max(1e-6, 包围盒对角 × 1e-6)`；
 * 2. 内核 `importStl` + 愈合（`reconstructSolidFromMesh`：fixShape → healSolid →
 *    fixFaceOrientations → removeDegenerateEdges → unifySameDomain，容差多轮重试）；
 * 3. 装成持句柄的 `Shape`。
 *
 * **往返不闭合**：`fromMesh(fromBrep(x)) ≠ x`——丢的是曲面、面边界、拓扑与公差。这是
 * 几何事实，见 `docs/api-contract.md`，不要写成 bug。
 */

import { defineOp } from '../sdk'
import type { Shape } from '../shape/types'
import { fromBrep } from '../shape'
import { weldIndexedMesh } from '../shape/weld-indexed'
import { reconstructSolidFromMesh } from '../occt-kernel/meshReconstruct'
import type { BrepEngineApi, BrepHandle } from '../brep/engine/primitives'
import { OpError } from './internal/result-unwrap'
import { getBackends, getCurrentStmt } from '../runtime-state'
import { setUntrackedJournal } from '../topology/journal/shape-journal'

/** `fromMesh` 的选项（§6.2 签名）。 */
export interface FromMeshOptions {
  /** 覆盖网格自带的单位（缺省用 `mesh.unit`，两者都没有则按 `'mm'` 处理并记入 meta）。 */
  unit?: string
  /** 焊接容差（mm）。缺省 `max(1e-6, 包围盒对角 × 1e-6)`（D12）。 */
  tol?: number
  /**
   * 是否跑内核愈合管线（默认 `true`）。关掉只做 `importStl` + `fixShape`——快，但多块
   * 网格可能只得到 shell 而不是 solid。
   */
  heal?: boolean
}

/** 三角载荷的最小结构（`MeshShape` 与 `Shape` 都满足）。 */
interface TriPayload {
  positions: ArrayLike<number>
  indices: ArrayLike<number>
  unit?: string
}

function isTriPayload(v: unknown): v is TriPayload {
  const o = v as TriPayload | null
  return !!o && typeof o === 'object' && !!o.positions && !!o.indices
}

/** 包围盒对角长度（缺省焊接容差的量纲来源）。 */
function bboxDiagonal(positions: ArrayLike<number>): number {
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i]!, y = positions[i + 1]!, z = positions[i + 2]!
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (z < minZ) minZ = z
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
    if (z > maxZ) maxZ = z
  }
  if (!Number.isFinite(minX)) return 0
  const dx = maxX - minX, dy = maxY - minY, dz = maxZ - minZ
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

/**
 * 网格 → 实体实现（`cad.fromMesh` 的 brep 分支）。
 * @param meshArg - 待重建的网格（`cad_mesh.load` / `cad_mesh` 任何 op 的产物）。
 * @param options - `unit` / `tol` / `heal`。
 * @returns 持内核句柄的 `Shape`。
 */
async function fromMeshImpl(
  meshArg: unknown,
  options?: FromMeshOptions,
): Promise<Shape> {
  if (!isTriPayload(meshArg)) {
    throw new OpError(
      'fromMesh',
      'E_ARGS_FORM',
      'fromMesh: pass a MeshShape — fromMesh(cad_mesh.load("a.stl", { unit: "mm" }))',
    { hint: '参数形态不符合该 op 约定：按文档传位置参数或完整参数对象，并检查字段名与必填项。' })
  }
  const positions = Float32Array.from(meshArg.positions as ArrayLike<number>)
  const indices = Uint32Array.from(meshArg.indices as ArrayLike<number>)
  if (positions.length === 0 || indices.length === 0) {
    throw new OpError('fromMesh', 'E_FROM_MESH_EMPTY', 'fromMesh: the mesh has no triangles', { hint: 'fromMesh 需要非空三角网格（positions/indices 不能为空）。' })
  }

  const kernel = (getBackends().kernel as { brep: BrepEngineApi | null }).brep
  if (!kernel) {
    throw new OpError(
      'fromMesh',
      'E_FROM_MESH_NO_ENGINE',
      'fromMesh: no BREP engine registered — call initOcctWasm()/registerOcctBrepEngine() (or a brepkit engine) first',
    { hint: 'fromMesh 需要可用的 BREP 内核引擎：确认 OCCT 引擎已初始化并注册。' })
  }

  const diag = bboxDiagonal(positions)
  const tol = options?.tol ?? Math.max(1e-6, diag * 1e-6)
  const welded = weldIndexedMesh(positions, indices, tol)

  let handle: BrepHandle
  try {
    if (options?.heal === false) {
      handle = kernel.fixShape(kernel.importStl(toAsciiStlBinary(kernel, welded)))
    } else {
      handle = reconstructSolidFromMesh(kernel as unknown as import('../brep/engine/primitives').OcctBrepEngineApi, welded.positions, welded.indices)
    }
  } catch (err) {
    throw new OpError(
      'fromMesh',
      'E_FROM_MESH_FAILED',
      `fromMesh: mesh reconstruction failed (${welded.weldedVertices} vertices welded, tol=${tol}): ${err instanceof Error ? err.message : String(err)}`,
    { hint: '网格转 BREP 失败：网格可能不闭合、自交或非流形，先修复为封闭流形网格再转换。' })
  }

  if (!kernel.isSolid(handle)) {
    // 方案 §6.9：失败必须带完整诊断，不许只给一句「几何无效」。
    throw new OpError(
      'fromMesh',
      'E_FROM_MESH_NOT_SOLID',
      `fromMesh: reconstructed shape is not a solid (open or non-manifold mesh; ` +
        `${welded.positions.length / 3} vertices after welding, ${welded.indices.length / 3} triangles, tol=${tol})`,
    { hint: '网格转 BREP 未得到实体：确保网格是封闭流形（watertight）后再用 fromMesh。' })
  }

  const stmtId = String(getCurrentStmt()?.id ?? '')
  const hashes = kernel.subShapeHashes(handle, 'face', 2147483647)
  const roles = new Map<string, number[]>()
  for (let i = 0; i < hashes.length; i++) roles.set(`imported:${i}`, [hashes[i]!])

  const out = fromBrep({ positions: welded.positions, indices: welded.indices } as unknown as Shape, {
    solid: handle,
    roleTable: new Map([[stmtId, roles]]),
  })
  // R1.3: mesh reconstruction carries no durable causal face identity.
  setUntrackedJournal(out)
  return out
}

/**
 * `heal: false` 分支要喂内核的 STL 文本。
 *
 * 内核有 `importStl(string)`，这里把索引三角展开成 ASCII STL（顶点焊接后法线由
 * 三角形自行给出，STL 的 facet normal 只作提示）。
 * @param _kernel - 当前内核（保留参数，便于后续按引擎切换格式）。
 * @param mesh - 已焊接的三角网格。
 */
function toAsciiStlBinary(_kernel: BrepEngineApi, mesh: { positions: Float32Array; indices: Uint32Array }): string {
  const { positions, indices } = mesh
  const lines: string[] = ['solid faijs']
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i]! * 3
    const b = indices[i + 1]! * 3
    const c = indices[i + 2]! * 3
    const ax = positions[a]!, ay = positions[a + 1]!, az = positions[a + 2]!
    const bx = positions[b]!, by = positions[b + 1]!, bz = positions[b + 2]!
    const cx = positions[c]!, cy = positions[c + 1]!, cz = positions[c + 2]!
    // 面法线（逆时针右手法则）
    const ux = bx - ax, uy = by - ay, uz = bz - az
    const vx = cx - ax, vy = cy - ay, vz = cz - az
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz) || 1
    nx /= len; ny /= len; nz /= len
    lines.push(`  facet normal ${nx} ${ny} ${nz}`)
    lines.push('    outer loop')
    lines.push(`      vertex ${ax} ${ay} ${az}`)
    lines.push(`      vertex ${bx} ${by} ${bz}`)
    lines.push(`      vertex ${cx} ${cy} ${cz}`)
    lines.push('    endloop')
    lines.push('  endfacet')
  }
  lines.push('endsolid faijs')
  return lines.join('\n')
}

/**
 * 网格 → BREP 实体（方案 §6.2 的唯一跨界入口之一）。
 *
 * 有损重建：曲面、面边界、拓扑与公差都会丢，`fromMesh(fromBrep(x))` 不等于 `x`。
 * 失败时抛带诊断的 `E_FROM_MESH_*`（空网格 / 无引擎 / 重建失败 / 非实体），语句边界
 * 自动落成 `ExecutionResult.failedAt`。
 *
 * @param mesh - `cad_mesh` 侧产物（`MeshShape`）。
 * @param options - `unit` / `tol` / `heal`。
 * @returns Promise<Shape> 持内核句柄的实体。
 * @example
 * const m = cad_mesh.load('bracket.stl', { unit: 'mm' })
 * const s = cad.fromMesh(m, { tol: 1e-4 })
 * @group 创建
 * @name fromMesh
 * @async true
 * @qual ok
 */
export const fromMesh = defineOp({
  name: 'fromMesh',
  brep: fromMeshImpl,
  // 网格重建依赖内核 importStl + 愈合：只有 brep 链能做，mesh 链没有句柄概念。
  kernel: 'occt',
// 参数量纲（D8+）：网格载荷本身无量纲，选项里只有 `tol` 是长度。
  spec: {
    kind: 'object',
    fields: {
      tol: { kind: 'dim', dim: 'length' },
      unit: { kind: 'plain' },
      heal: { kind: 'plain' },
    },
  },
  // 全新几何，没有上游面可继承：`imported:<i>` 按内核子形状哈希序枚举（与
  // `import_brep` 同口径）。
  naming: {
    kind: 'construct',
    newFaces: { via: 'explicit', vocab: [{ kind: 'imported', index: 0 }] },
  },
})