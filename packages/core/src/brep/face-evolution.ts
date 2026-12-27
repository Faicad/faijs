/**
 * 面演化（face evolution）工具：hash 映射 ↔ ordinal 映射转换
 *
 * @platform occt — 本文件 import occt-kernel（translateWithHashEvolution /
 * scaleWithHashEvolution / directEditWithRoleTable(chamfer 分支) 走 occt-only
 * `*WithHistory` 原生面，D3）。文件级标注满足守卫①（平台 import 自证身份）；
 * 文件内的**中立函数**（getFaceHashes/decodeEvolution/booleanWithRoleTable/
 * identityHashEvolution 等只用 L1 BrepEngineApi）不因标注改变函数级中立性——
 * 调用它们的**中立 op**（三轴 scale / fillet / boolean 等）不声明 kernel，
 * 运行时不拦截（与 replicate.ts 同口径）。
 *
 * See docs/api-contract.md §11 (topology contract) for face evolution context.
 *
 * occt-wasm 的 *WithHistory API 返回 BrepEvolutionData，其中 modified/generated
 * 用面 hash（内存指针哈希）编码。本模块将其解码为 ordinal 映射（面枚举序号），
 * 可安全持久化进 faijs 文本。
 *
 * 核心原理（分析文档 §4.4）：
 * getSubShapes(shape,'face')[i] ↔ subShapeHashes(shape,'face',B)[i] 一一对应
 * 因此可以把 hash 映射无损转换为 ordinal 映射。
 */

import type { BrepHandle, BrepEvolutionData } from './engine/types'
import type { BrepEngineApi } from './engine/primitives'
import type { HashEvolution, EdgeSubShapeEvolution } from '../topology/evolution-types'
export type { HashEvolution } from '../topology/evolution-types'
import { decodeSubShapeEvolution } from './subshape-evolution'
import { getOcctKernel, type ShapeHandle } from '../occt-kernel/occtKernel'
import { toOcctJoinType, type OcctJoinName } from '../occt-kernel/join-type'
// D3：cut/intersect 的新面判定分叉——occt/brepkit 的演化是权威 BOP 历史（hash 差集），
// smlib 是集合差（必须几何对账）。引擎事实读 native-history，不探测实现面。
import { hasAuthoritativeHistory } from './engine/native-history'
// 几何键（S4a）：新造面除了 hash 还要落一份与内核无关的身份。依赖方向
// brep → naming/geom-key → naming/{geom-hint,types} 无环（roles.ts 对本模块只是
// type-only import），因此这里可以直接用采集器，不必再写一份结构等价实现。
import { assignFaceGeomKeys, faceGeomKey, observeFaceGeom } from '../topology/naming/geom-key'

/** hash 上界（与 occt-wasm kernel.cpp 一致：`% 2147483647`） */
export const HASH_UPPER_BOUND = 2147483647

/**
 * 面演化映射：输入面 ordinal → 输出面 ordinal 列表
 *
 * - 1→1：面被修改但未被切割（如面带孔仍是单面）
 * - 1→N：面被切割成多个面
 * - 不在 map 中：面未被修改或被删除
 */
export type FaceEvolution = Map<number, number[]>

/**
 * Collect the hash list of all faces of a shape (via subShapeHashes; efficient, no handles allocated).
 * @param kernel - the OCCT kernel.
 * @param shape - the shape whose face hashes to collect.
 * @returns the array of face hashes.
 */
export function getFaceHashes(kernel: BrepEngineApi, shape: BrepHandle): number[] {
  return Array.from(kernel.subShapeHashes(shape, 'face', HASH_UPPER_BOUND))
}

/** `getUnionFaceHashes` 的返回：A∪B 并集 + A/B 两侧列表（D3 hash 透传，调用方拆流不再重复 `subShapeHashes`）。 */
export interface UnionFaceHashes {
  /** A∪B 面去重并集（喂 `*WithHistory`）。 */
  readonly union: number[]
  /** A 侧面 hash 列表（`splitHashEvolutionByOrigin` 拆流用）。 */
  readonly hashesA: number[]
  /** B 侧面 hash 列表（`splitHashEvolutionByOrigin` 拆流用）。 */
  readonly hashesB: number[]
}

/**
 * Collect the union of face hashes of two shapes (for WithHistory calls of binary boolean operations).
 *
 * Analysis doc §4.2: fuse/cut/intersect must pass subShapeHashes(A) ∪ subShapeHashes(B)
 * to track both inputs' face evolution. D3（hash 透传）：并集之外把 A/B 两侧列表
 * 一并带回——`booleanWithRoleTable` 拆流要用，不必再各调一遍 `subShapeHashes`。
 *
 * @param kernel - the OCCT kernel.
 * @param shapeA - the first input shape.
 * @param shapeB - the second input shape.
 * @returns the union plus both sides' face hash lists.
 */
export function getUnionFaceHashes(
  kernel: BrepEngineApi,
  shapeA: BrepHandle,
  shapeB: BrepHandle,
): UnionFaceHashes {
  const hashesA = getFaceHashes(kernel, shapeA)
  const hashesB = getFaceHashes(kernel, shapeB)
  return { union: [...new Set([...hashesA, ...hashesB])], hashesA, hashesB }
}

/**
 * 解码 BrepEvolutionData 的 modified 数组为 ordinal 映射。
 *
 * modified 分段编码格式：[inputHash, count, outHash1, outHash2, ...] × N
 *
 * @param kernel      the OCCT kernel.
 * @param evo         the BrepEvolutionData (from a *WithHistory API).
 * @param inputShape  the input shape (for the input face hash → ordinal mapping).
 * @param resultShape the result shape (for the output face hash → ordinal mapping).
 * @returns the FaceEvolution: inOrdinal → outOrdinal[].
 */
export function decodeEvolution(
  kernel: BrepEngineApi,
  evo: BrepEvolutionData,
  inputShape: BrepHandle,
  resultShape: BrepHandle,
): FaceEvolution {
  const inputHashes = getFaceHashes(kernel, inputShape)
  const resultHashes = getFaceHashes(kernel, resultShape)

  // 构建 hash → ordinal 查找表
  const resultHashToOrdinal = new Map<number, number>()
  for (let i = 0; i < resultHashes.length; i++) {
    resultHashToOrdinal.set(resultHashes[i], i)
  }
  const inputHashToOrdinal = new Map<number, number>()
  for (let i = 0; i < inputHashes.length; i++) {
    inputHashToOrdinal.set(inputHashes[i], i)
  }

  // 解码 modified 数组
  const evolution: FaceEvolution = new Map()
  const modified = evo.modified
  let idx = 0
  while (idx < modified.length) {
    const inHash = modified[idx]
    const count = modified[idx + 1]
    const outOrdinals: number[] = []
    for (let j = 0; j < count; j++) {
      const outHash = modified[idx + 2 + j]
      const outOrdinal = resultHashToOrdinal.get(outHash)
      if (outOrdinal !== undefined) {
        outOrdinals.push(outOrdinal)
      }
    }
    const inOrdinal = inputHashToOrdinal.get(inHash)
    if (inOrdinal !== undefined) {
      evolution.set(inOrdinal, outOrdinals)
    }
    idx += 2 + count
  }

  return evolution
}


/**
 * 把 BrepEvolutionData 解码为 hash 键演化（§2.4）。
 *
 * modified 分段编码格式：[inHash, count, outHash1, ...] × N —— 本身就是
 * hash→hash[] 的 1→多映射，直接按同一格式解出 hash 键版本，不需要
 * getSubShapes 逐句柄 hashCode，也不分配任何句柄。
 *
 * generated 刻意不进 role 传播。**实测依据（2026-09-22，`brep/engine/phase0-kernel-probes.test.ts`）**：
 * `generated` 与 `modified` **同构分段、键集相同**，其值是各输入面派生出的**中间形**——
 * `cut` 实测 12 个 hash、结果里 **0 个存活**（`fillet`/`fuse` 里整个桶为空）。
 * ⇒ 新造面**不能**由 `generated` 定位，只能由"三类命运"的补集判定
 * （既不在输入 hash 集合、也不在任何 `modified` 输出里），再交 `construct`/派生词汇命名。
 *
 * @param evo - the BrepEvolutionData (from a *WithHistory API).
 * @returns the hash-keyed evolution.
 */
export function decodeHashEvolution(evo: BrepEvolutionData): HashEvolution {
  const modified = new Map<number, number[]>()
  const m = evo.modified
  let idx = 0
  while (idx < m.length) {
    const inHash = m[idx]
    const count = m[idx + 1]
    const outHashes: number[] = []
    for (let j = 0; j < count; j++) {
      outHashes.push(m[idx + 2 + j])
    }
    modified.set(inHash, outHashes)
    idx += 2 + count
  }
  return { modified, deleted: new Set(evo.deleted) }
}

/**
 * 把一次双输入布尔（cut/fuse/intersect）的打包演化按「inHash 属于 A 还是 B」
 * 拆成 A、B 两张 hash 演化（§3.4 布尔合流，faijs 对 brepjs 的必要扩展）。
 *
 * 现有 *WithHistoryBrep 包装只用 getUnionFaceHashes 传入 A∪B 两边 hash、且只对
 * 基体 a 解码序号演化。本函数对同一份 evo 零额外内核调用：用 subShapeHashes(a)
 * / subShapeHashes(b) 两个集合判定每个 inHash 的归属，各自传播各自的 role 表。
 *
 * @param evo     - the BrepEvolutionData (from a binary boolean *WithHistory API).
 * @param hashesA - the face hashes of input A (target), via subShapeHashes.
 * @param hashesB - the face hashes of input B (tool), via subShapeHashes.
 * @returns the A/B split hash evolutions (faces from neither input are dropped).
 */
export function splitHashEvolutionByOrigin(
  evo: BrepEvolutionData,
  hashesA: readonly number[],
  hashesB: readonly number[],
): { a: HashEvolution; b: HashEvolution } {
  const raw = decodeHashEvolution(evo)
  const setA = new Set(hashesA)
  const setB = new Set(hashesB)

  const aModified = new Map<number, number[]>()
  const bModified = new Map<number, number[]>()
  for (const [inHash, outs] of raw.modified) {
    if (setA.has(inHash)) aModified.set(inHash, [...outs])
    else if (setB.has(inHash)) bModified.set(inHash, [...outs])
  }

  const aDeleted = new Set<number>()
  const bDeleted = new Set<number>()
  for (const h of raw.deleted) {
    if (setA.has(h)) aDeleted.add(h)
    else if (setB.has(h)) bDeleted.add(h)
  }

  return { a: { modified: aModified, deleted: aDeleted }, b: { modified: bModified, deleted: bDeleted } }
}

/**
 * 构造 hash 键恒等演化：输入第 i 面 hash → 输出第 i 面 hash（按枚举序号对齐）。
 *
 * ⚠️ **Phase 0.3 后本函数只用于「内核无 `*WithHistory` 可表达」的 4 个 op**：
 *
 * | op | 为什么不能走权威映射 |
 * |---|---|
 * | 三轴 `scale` | 非等比；`generalTransform` 无历史（`scaleWithHistory` 只收均匀 factor） |
 * | `copy` | 深拷贝；内核无 `copyWithHistory` |
 * | `place` | 任意矩阵 `located`；内核无对应历史 API |
 *
 * `translate` / `scale`（均匀）已改走权威映射（`translateWithHashEvolution` /
 * `scaleWithHashEvolution`），不再经过本函数。
 *
 * ⚠️ **本函数的正确性依赖一个曾经未被验证的假设**：刚体变换/深拷贝保持 OCCT 的
 * 面枚举序号。该假设现由 `brep/face-evolution.ordering.test.ts` 实测钉住。
 * 若该测试变红 ⇒ 本函数在这 4 个 op 上会产出**错误的身份映射**，
 * 必须为它们找别的权威来源，**不是**调松测试。
 *
 * @param kernel       - the OCCT kernel.
 * @param inputShape   - the input shape.
 * @param resultShape  - the transformed/copied output shape.
 * @returns the hash identity evolution (modified: in[i] → [out[i]]).
 */
export function identityHashEvolution(
  kernel: BrepEngineApi,
  inputShape: BrepHandle,
  resultShape: BrepHandle,
): HashEvolution {
  const inputHashes = getFaceHashes(kernel, inputShape)
  const resultHashes = getFaceHashes(kernel, resultShape)
  const count = Math.min(inputHashes.length, resultHashes.length)
  const modified = new Map<number, number[]>()
  for (let i = 0; i < count; i++) {
    modified.set(inputHashes[i], [resultHashes[i]])
  }
  return { modified, deleted: new Set() }
}

/**
 * 平移 + **权威**面演化（Phase 0.3）：走内核 `translateWithHistory`。
 *
 * 与 `identityHashEvolution` 的区别：这里的 `inHash → outHash[]` 是 OCCT 自己给的，
 * **不依赖**"枚举序号在变换后保持"这个此前从未验证的假设（分析文档 §7 第 6 项）。
 * 实测（`brep/engine/evolution-bindings.test.ts`）：刚体变换的权威映射为
 * 1:1 全覆盖（`coveredInputs === 面数`、`deleted` 空、`generated` 空）。
 *
 * @param kernel - the OCCT kernel.
 * @param shape  - the input shape.
 * @param d      - the translation vector as [dx, dy, dz].
 * @returns the translated handle plus the authority hash evolution.
 */
export function translateWithHashEvolution(
  kernel: BrepEngineApi,
  shape: BrepHandle,
  d: readonly [number, number, number],
): { result: BrepHandle; evolution: HashEvolution } {
  const inputHashes = getFaceHashes(kernel, shape)
  const evo = getOcctKernel().translateWithHistory(shape as unknown as ShapeHandle, d[0], d[1], d[2], inputHashes, HASH_UPPER_BOUND) as unknown as BrepEvolutionData
  return { result: evo.result, evolution: decodeHashEvolution(evo) }
}

/**
 * 均匀缩放 + **权威**面演化（Phase 0.3）：走内核 `scaleWithHistory`。
 *
 * ⚠️ **仅均匀缩放**。非均匀缩放内核无 `*WithHistory`（`generalTransform` 无历史），
 * 故非等比 `scale` 无法走本函数——它退回 `identityHashEvolution`，其"面序保持"假设
 * 由 `brep/face-evolution.ordering.test.ts` 钉住。
 *
 * @param kernel - the OCCT kernel.
 * @param shape  - the input shape.
 * @param center - the fixed point of the scaling (not scaled).
 * @param factor - the uniform scale factor.
 * @returns the scaled handle plus the authority hash evolution.
 */
export function scaleWithHashEvolution(
  kernel: BrepEngineApi,
  shape: BrepHandle,
  center: readonly [number, number, number],
  factor: number,
): { result: BrepHandle; evolution: HashEvolution } {
  const inputHashes = getFaceHashes(kernel, shape)
  const evo = getOcctKernel().scaleWithHistory(
    shape as unknown as ShapeHandle,
    { x: center[0], y: center[1], z: center[2] },
    factor,
    inputHashes,
    HASH_UPPER_BOUND,
  ) as unknown as BrepEvolutionData
  return { result: evo.result, evolution: decodeHashEvolution(evo) }
}

/**
 * 单轴旋转 + **权威**面演化：走内核 `rotateWithHistory`。
 *
 * 仅当旋转可由**单轴**表达时可用（内核只提供单轴 API）。多轴欧拉角
 * 非等比 `scale` 仍退回 `identityHashEvolution`（`face-evolution.ordering.test.ts` 钉住）。
 *
 * @param kernel    - the OCCT kernel.
 * @param shape     - the input shape.
 * @param axisPoint - a point on the rotation axis (the pivot).
 * @param axisDir   - the unit rotation-axis direction.
 * @param angleRad  - the rotation angle in radians.
 * @returns the rotated handle plus the hash-keyed and ordinal-keyed evolutions.
 */
export function rotateWithHashEvolution(
  kernel: BrepEngineApi,
  shape: BrepHandle,
  axisPoint: readonly [number, number, number],
  axisDir: readonly [number, number, number],
  angleRad: number,
): { result: BrepHandle; evolution: HashEvolution; faceEvolution: FaceEvolution } {
  const inputHashes = getFaceHashes(kernel, shape)
  const evo = getOcctKernel().rotateWithHistory(
    shape as unknown as ShapeHandle,
    { point: { x: axisPoint[0], y: axisPoint[1], z: axisPoint[2] }, direction: { x: axisDir[0], y: axisDir[1], z: axisDir[2] } },
    angleRad,
    inputHashes,
    HASH_UPPER_BOUND,
  ) as unknown as BrepEvolutionData
  return {
    result: evo.result,
    evolution: decodeHashEvolution(evo),
    faceEvolution: decodeEvolution(kernel, evo, shape, evo.result),
  }
}

/**
 * 镜像 + **权威**面演化：走内核 `mirrorWithHistory`。
 *
 * 镜像不改变面数/顺序（刚体反射），内核给 1:1 映射；brepkit 侧无此能力时
 * 由调用方显式回退 `identityHashEvolution`（**不报错**）。
 *
 * @param kernel - the OCCT kernel.
 * @param shape  - the input shape.
 * @param point  - a point on the mirror plane.
 * @param normal - the mirror-plane normal.
 * @returns the mirrored handle plus the hash-keyed and ordinal-keyed evolutions.
 */
export function mirrorWithHashEvolution(
  kernel: BrepEngineApi,
  shape: BrepHandle,
  point: readonly [number, number, number],
  normal: readonly [number, number, number],
): { result: BrepHandle; evolution: HashEvolution; faceEvolution: FaceEvolution } {
  const inputHashes = getFaceHashes(kernel, shape)
  const evo = getOcctKernel().mirrorWithHistory(
    shape as unknown as ShapeHandle,
    { x: point[0], y: point[1], z: point[2] },
    { x: normal[0], y: normal[1], z: normal[2] },
    inputHashes,
    HASH_UPPER_BOUND,
  ) as unknown as BrepEvolutionData
  return {
    result: evo.result,
    evolution: decodeHashEvolution(evo),
    faceEvolution: decodeEvolution(kernel, evo, shape, evo.result),
  }
}

/**
 * 抽壳 + **权威**面演化：走内核 `shellWithHistory`。
 *
 * `shell` 是中立 op（L1 两引擎均有裸实现）——occt 走本函数的权威映射，
 * brepkit 无 `shellWithHistory` 时由调用方显式回退裸 `shell`（**不报错**）。
 *
 * @param kernel    - the OCCT kernel.
 * @param solid     - the input solid.
 * @param faces     - the faces to remove (open faces).
 * @param thickness - the wall thickness.
 * @param tolerance - the tolerance.
 * @param joinType  - how walls meet at offset corners (arc rounds, intersection keeps sharp).
 * @returns the shelled handle plus both the hash-keyed and ordinal-keyed evolutions.
 */
export function shellWithHashEvolution(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  faces: BrepHandle[],
  thickness: number,
  tolerance: number,
  joinType: OcctJoinName = 'arc',
): { result: BrepHandle; evolution: HashEvolution; faceEvolution: FaceEvolution; nativeEvolution: BrepEvolutionData } {
  const inputHashes = getFaceHashes(kernel, solid)
  const evo = getOcctKernel().shellWithHistory(
    solid as unknown as ShapeHandle,
    faces as unknown as ShapeHandle[],
    thickness,
    tolerance,
    inputHashes,
    HASH_UPPER_BOUND,
    toOcctJoinType(joinType),
  ) as unknown as BrepEvolutionData
  return {
    result: evo.result,
    evolution: decodeHashEvolution(evo),
    faceEvolution: decodeEvolution(kernel, evo, solid, evo.result),
    nativeEvolution: evo,
  }
}

/**
 * 抽壳（shell）+ roleTable 传播封装（OCCT `shellWithHistory` 路径）。
 *
 * 与 `directEditWithRoleTable` 同口径的三类命运：
 * - 原样幸存 / 改型幸存：沿 hash 演化传播输入 `roleTable`，被移除的开口面因无后继
 *   而保留旧几何键，解析时如实报 `E_TOPO_DELETED`；
 * - 新造面（抽壳产生的内壁等）：登记在本次语句 origin 下的 `gen:shell:<i>`；
 * - 被改型的原面刷新几何键，保证后续选择器仍能按 `(origin, role)` 命中。
 *
 * @param kernel         - the OCCT BREP kernel.
 * @param solid          - the input solid.
 * @param faces          - live face handles removed by shelling.
 * @param thickness      - shell wall thickness.
 * @param tolerance      - kernel tolerance.
 * @param inputRoleTable - the input solid's role table.
 * @param outStmt        - the shell statement's StmtId (origin for new faces).
 * @param joinType       - how offset walls meet at corners (default `'arc'`).
 * @returns the result handle, ordinal evolution and propagated role table.
 */
export function shellWithRoleTable(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  faces: BrepHandle[],
  thickness: number,
  tolerance: number,
  inputRoleTable: ReadonlyMap<unknown, unknown>,
  outStmt: string,
  joinType: OcctJoinName = 'arc',
): { result: BrepHandle; faceEvolution: FaceEvolution; roleTable: ReadonlyMap<unknown, unknown>; evolution: BrepEvolutionData } {
  const { result, evolution: hashEvo, faceEvolution, nativeEvolution } = shellWithHashEvolution(
    kernel,
    solid,
    faces,
    thickness,
    tolerance,
    joinType,
  )
  const propagated = propagateAllOriginsLocal(inputRoleTable, hashEvo)
  const inputHashes = getFaceHashes(kernel, solid)
  const resultHashes = getFaceHashes(kernel, result)
  const inputHashSet = new Set(inputHashes)
  const modifiedOutputHashes = new Set<number>()
  for (const outs of hashEvo.modified.values()) {
    for (const h of outs) modifiedOutputHashes.add(h)
  }
  const generatedHashes = resultHashes.filter(
    (h) => !inputHashSet.has(h) && !modifiedOutputHashes.has(h),
  )

  const roleTable = new Map(propagated)
  if (generatedHashes.length > 0) {
    const resultFaces = grabFaces(kernel, result)
    try {
      const genRoles = new Map<string, unknown>()
      for (let i = 0; i < generatedHashes.length; i++) {
        genRoles.set(
          `gen:shell:${i}`,
          generatedRoleValue(kernel, resultFaces, resultHashes, generatedHashes[i]!),
        )
      }
      mergeOriginRoles(roleTable, outStmt, genRoles)
    } finally {
      releaseFaces(kernel, resultFaces)
    }
  }
  return {
    result,
    faceEvolution,
    roleTable: refreshRoleGeomKeys(kernel, result, roleTable, collectTouchedHashes(hashEvo)),
    evolution: nativeEvolution,
  }
}

/**
 * 全封闭抽壳（`openFaces: []`）+ roleTable 传播封装（OCCT 路径）。
 *
 * **为什么不直接调 `shellWithHistory(solid, [], t)`**：occt-wasm 在「无移除面」时
 * `shell` 退化为 inward offset——返回的是内腔实心体（体积 (a−2t)(b−2t)(c−2t)、
 * 6 面、bbox 内缩），不是「外壳 + 内腔」的薄壁实体（见
 * `docs/analysis/2026-10-28-smlib-shell-defect-analysis.md` 复核更正一；分析文档
 * 已给出修法 `cut(solid, offset(solid, −t))`）。本函数按该修法构造：
 *
 * 1. `inner = offset(solid, −thickness)`（内腔实体）；
 * 2. `cutWithHistory(solid, inner)` 得薄壁实体——外表面原样幸存（hash 不变），
 *    内腔 6 面为新造面；
 * 3. 外表面沿 hash 演化传播输入 `roleTable`（语义角色 top/bottom/left/... 保留），
 *    新造内腔面登记为本次语句 origin 下的 `gen:shell:<i>`（与开口抽壳的内壁
 *    `gen:shell:*` 同一词汇表）。
 *
 * @param kernel         - the OCCT BREP kernel.
 * @param solid          - the input solid.
 * @param thickness      - shell wall thickness (> 0).
 * @param tolerance      - kernel tolerance.
 * @param inputRoleTable - the input solid's role table.
 * @param outStmt        - the shell statement's StmtId (origin for inner-wall roles).
 * @param joinType       - how offset walls meet at corners (default `'arc'`).
 * @param outward        - when true the walls grow outward from the original surface
 *                         (`offset(solid, +t)` minus `solid`) instead of inward.
 * @returns the thin-wall result handle, ordinal evolution and propagated role table.
 */
export function closedShellWithRoleTable(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  thickness: number,
  tolerance: number,
  inputRoleTable: ReadonlyMap<unknown, unknown>,
  outStmt: string,
  joinType: OcctJoinName = 'arc',
  outward = false,
): { result: BrepHandle; faceEvolution: FaceEvolution; roleTable: ReadonlyMap<unknown, unknown>; evolution: BrepEvolutionData; evolutionInputCounts: [{ face: number; edge: number }, { face: number; edge: number }] } {
  const offsetShape = getOcctKernel().offset(
    solid as unknown as ShapeHandle,
    outward ? thickness : -thickness,
    tolerance,
    toOcctJoinType(joinType),
  ) as unknown as BrepHandle
  try {
    const base = outward ? offsetShape : solid
    const tool = outward ? solid : offsetShape
    const baseHashes = getFaceHashes(kernel, base)
    const toolHashes = getFaceHashes(kernel, tool)
    const evo = kernel.cutWithHistory(base, tool, [...baseHashes, ...toolHashes], HASH_UPPER_BOUND)
    const hashEvo = decodeHashEvolution(evo)
    const faceEvolution = decodeEvolution(kernel, evo, solid, evo.result)
    const propagated = propagateAllOriginsLocal(inputRoleTable, hashEvo) as Map<unknown, unknown>

    const covered = new Set<number>()
    for (const roles of propagated.values()) {
      for (const value of (roles as ReadonlyMap<string, unknown>).values()) {
        for (const h of roleHashesOf(value)) covered.add(h)
      }
    }
    const resultHashes = getFaceHashes(kernel, evo.result)
    const genHashes = resultHashes.filter((h) => !covered.has(h))
    if (genHashes.length > 0) {
      const existing = propagated.get(outStmt) as ReadonlyMap<string, unknown> | undefined
      let next = 0
      while (existing?.has(`gen:shell:${next}`) === true) next++
      const resultFaces = grabFaces(kernel, evo.result)
      try {
        const genRoles = new Map<string, unknown>()
        for (let i = 0; i < genHashes.length; i++) {
          genRoles.set(
            `gen:shell:${next + i}`,
            generatedRoleValue(kernel, resultFaces, resultHashes, genHashes[i]!),
          )
        }
        mergeOriginRoles(propagated, outStmt, genRoles)
      } finally {
        releaseFaces(kernel, resultFaces)
      }
    }
    const baseCounts = {
      face: kernel.getSubShapes(base, 'face').length,
      edge: kernel.getSubShapes(base, 'edge').length,
    }
    const toolCounts = {
      face: kernel.getSubShapes(tool, 'face').length,
      edge: kernel.getSubShapes(tool, 'edge').length,
    }
    return {
      result: evo.result,
      faceEvolution,
      roleTable: refreshRoleGeomKeys(kernel, evo.result, propagated, collectTouchedHashes(hashEvo)),
      evolution: evo,
      evolutionInputCounts: [baseCounts, toolCounts],
    }
  } finally {
    try { kernel.release(offsetShape) } catch { /* already released */ }
  }
}

/**
 * Outward shell of an open solid + geometry-reconciled roleTable (OCCT only).
 *
 * `shellWithHistory` has no outward fallback in occt-wasm (it fails at concave
 * corners), so outward open-face shells go through the non-history `shell`
 * with a negative thickness and reconcile the role table by geometry.
 *
 * @param kernel         - the OCCT BREP kernel.
 * @param solid          - the input solid.
 * @param faces          - the face handles removed by the shell (non-empty).
 * @param thickness      - shell wall thickness (> 0).
 * @param tolerance      - kernel tolerance.
 * @param inputRoleTable - the input solid's role table.
 * @param outStmt        - the shell statement's StmtId (origin for new faces).
 * @param joinType       - how offset walls meet at corners (default `'arc'`).
 * @returns the shelled handle plus the geometry-reconciled role table.
 */
export function shellOutwardWithRoleTable(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  faces: readonly BrepHandle[],
  thickness: number,
  tolerance: number,
  inputRoleTable: ReadonlyMap<unknown, unknown>,
  outStmt: string,
  joinType: OcctJoinName = 'arc',
): { result: BrepHandle; roleTable: ReadonlyMap<unknown, unknown> } {
  const result = getOcctKernel().shell(
    solid as never,
    faces as never,
    -thickness,
    tolerance,
    toOcctJoinType(joinType),
  ) as never
  const roleTable = reconcileRoleTableByGeom(
    kernel,
    solid,
    result,
    inputRoleTable,
    outStmt,
    'gen:shell',
  )
  return { result, roleTable }
}

/**
 * 双输入布尔 + roleTable 合流组合封装（§3.4，api boolean 链式调用用）。
 *
 * 一次 *WithHistory 内核调用同时产出：
 * - result：结果实体
 * - faceEvolution：序号键演化（进 faceEvolutionCache，服务选择器/可视化）
 * - roleTable：A/B 两侧 role 表各自传播后合并（进 roleTableCache，服务命名）
 *
 * 缝面（generated）刻意不进 role 传播（§1.3/R2：generated hash 指向中间形、
 * 实测 0 存活）。新 origin 一律是**本次语句的 StmtId**（Phase 1.6：不再用 LHS
 * 变量名——PartName 会被改名/复用，StmtId 全局唯一）。
 *
 * D3（2026-12-08）演化驱动登记：新面判定按引擎演化分叉——权威映射引擎
 * （occt/brepkit，`hasAuthoritativeHistory`）走内容 hash 差集（零几何观测），
 * 集合差引擎（smlib）保留几何对账；几何键刷新按「触及集」hash 定向，不再全量。
 *
 * @param kernel  - the OCCT kernel.
 * @param op      - the boolean operation ('fuse' | 'cut' | 'intersect').
 * @param a       - the target shape.
 * @param b       - the tool shape.
 * @param tableA  - the target's role table.
 * @param tableB  - the tool's role table.
 * @param outStmt - the boolean statement's StmtId (串形；新 origin for seam faces).
 * @returns the result handle, ordinal evolution and merged role table.
 */
export function booleanWithRoleTable(
  kernel: BrepEngineApi,
  op: 'fuse' | 'cut' | 'intersect',
  a: BrepHandle,
  b: BrepHandle,
  tableA: ReadonlyMap<unknown, unknown>,
  tableB: ReadonlyMap<unknown, unknown>,
  outStmt: string,
): {
  result: BrepHandle
  faceEvolution: FaceEvolution
  hashEvolution: HashEvolution
  edges?: EdgeSubShapeEvolution
  roleTable: ReadonlyMap<unknown, unknown>
} {
  // D3 hash 透传：并集喂内核，A/B 两侧列表留给拆流（不再重复 subShapeHashes）。
  const { union: inputHashes, hashesA, hashesB } = getUnionFaceHashes(kernel, a, b)
  let evo: BrepEvolutionData
  if (op === 'fuse') evo = kernel.fuseWithHistory(a, b, inputHashes, HASH_UPPER_BOUND)
  else if (op === 'cut') evo = kernel.cutWithHistory(a, b, inputHashes, HASH_UPPER_BOUND)
  else evo = kernel.intersectWithHistory(a, b, inputHashes, HASH_UPPER_BOUND)

  const faceEvolution = decodeEvolution(kernel, evo, a, evo.result)
  const hashEvolution = decodeHashEvolution(evo)
  // Edge-level evolution (inputs are kernel indices 0 = A, 1 = B). Skipped when the
  // engine supplied no edge history at all, so non-occt paths pay nothing.
  // R1.2: corrupt or truncated `*Indexed` edge history must propagate as
  // SubShapeDecodeError (history unavailable) — never be swallowed into a
  // face-only propagation that silently drops edge identities.
  let edges: EdgeSubShapeEvolution | undefined
  if (evo.edgeModifiedIndexed !== undefined || evo.edgeGeneratedIndexed !== undefined || evo.edgeDeletedIndexed !== undefined) {
    edges = decodeSubShapeEvolution(kernel, evo, [
      { shape: a, inputIndex: 0 },
      { shape: b, inputIndex: 1 },
    ]).edges
  }

  // A/B 拆流 → 各自传播 → 合表（§3.4）
  const { a: evoA, b: evoB } = splitHashEvolutionByOrigin(evo, hashesA, hashesB)
  const merged = mergeRoleTablesLocal(tableA, evoA, tableB, evoB, outStmt) as Map<unknown, unknown>

  // D3 触及集：本次布尔**改型**的结果面 hash（两侧 modified 值并集）。
  // 只有这些面的几何键需要重算；未触及面（hash+旧键均仍有效，内容 hash 前提）
  // 在 refreshRoleGeomKeys 里零观测保留。
  const touched = collectTouchedHashes(evoA, evoB)

  // G 组（2026-10-03，Flapper LHS 语料）：fuse 的接缝面（两半挤出 union 时
  // 共享平面被 BOP 重建的面）既不属于 A 也不属于 B 的血缘，merge 后无 role —
  // 下游 edgeRef/fillet 查邻面时报 "no role lineage"（face-evolution 注释里
  // 一直挂着的 "seam faces are a Phase 4+ concern" 正是本盲区）。把不属于任何
  // 已知血缘的结果面登记为新 origin（本次语句）的 `seam` 角色——血缘真实
  // （该面确实诞生于本次布尔），不是伪造映射。
  if (op === 'fuse') {
    const covered = new Set<unknown>()
    for (const roles of merged.values()) {
      for (const value of (roles as ReadonlyMap<string, unknown>).values()) {
        for (const h of roleHashesOf(value)) covered.add(h)
      }
    }
    const resultHashesForSeam = getFaceHashes(kernel, evo.result)
    const seamHashes = resultHashesForSeam.filter((h) => !covered.has(h))
    if (seamHashes.length > 0) {
      const resultFaces = grabFaces(kernel, evo.result)
      try {
        // 接缝面仍统一记在 `seam` 这一个 role 下（role 名不变，值为两态）：
        // 同一次布尔的接缝是同一处几何事件，拆成 seam:0/1 会改掉既有命名。
        const values = seamHashes.map((h) => generatedRoleValue(kernel, resultFaces, resultHashesForSeam, h))
        const seamRole = roleEntry(
          values.flatMap((v) => v.hashes ?? []),
          values.flatMap((v) => v.geomKeys ?? []),
        )
        ;(merged as Map<unknown, unknown>).set(outStmt, new Map([['seam', seamRole]]))
      } finally {
        releaseFaces(kernel, resultFaces)
      }
    }
  } else if (hasAuthoritativeHistory(op === 'cut' ? 'cutWithHistory' : 'intersectWithHistory')) {
    // D3（2026-12-08）：occt/brepkit 的 *WithHistory 是权威 BOP 历史——新面判定
    // 走内容 hash 差集（与 fuse seam 同构、零几何观测），逐面轻量观测成
    // `gen:<op>:<i>`（量级 = 新面数）；幸存/改型面由既有演化传播权威归因
    // （splitHashEvolutionByOrigin → mergeRoleTablesLocal），无需几何匹配。
    // smlib 逼出来的几何对账（registerCutNewFacesByGeom，结果+A+B 三组全量
    // 观测）在这条路径上既多余又贵，不再运行。
    const covered = new Set<unknown>()
    for (const roles of merged.values()) {
      for (const value of (roles as ReadonlyMap<string, unknown>).values()) {
        for (const h of roleHashesOf(value)) covered.add(h)
      }
    }
    const resultHashes = getFaceHashes(kernel, evo.result)
    const genHashes = resultHashes.filter((h) => !covered.has(h))
    if (genHashes.length > 0) {
      const resultFaces = grabFaces(kernel, evo.result)
      try {
        const genRoles = new Map<string, unknown>()
        for (let i = 0; i < genHashes.length; i++) {
          genRoles.set(`gen:${op}:${i}`, generatedRoleValue(kernel, resultFaces, resultHashes, genHashes[i]!))
        }
        // 合并而非覆盖：内联调用的上游产物与本步同属一条语句（origin 相同）。
        mergeOriginRoles(merged, outStmt, genRoles)
      } finally {
        releaseFaces(kernel, resultFaces)
      }
    }
  } else {
    // cut / intersect 同一盲区（S8）：切削挖出来的内壁、相交新生的交线面，既不属于
    // A 也不属于 B，merge 后无 role → 下游选择器在新面上必然报 `no role lineage`。
    // smlib（集合差演化）上 hash 差集会把**每一个**结果面都判成新造（hash 跨 op
    // 必变），所以这条引擎按几何判（D4）：
    //   原样幸存（键相同）→ 改型幸存（同族同向、surfId 精确匹配或锚点 ≤10 µm 兜底）→ 新造。
    // 新造面逐面登记成 `gen:<op>:<i>`（与 chamfer/drill 的 gen 族同形）。
    registerCutNewFacesByGeom(kernel, op, a, b, evo.result, merged, outStmt)
  }

  return {
    result: evo.result,
    faceEvolution,
    hashEvolution,
    ...(edges !== undefined ? { edges } : {}),
    roleTable: refreshRoleGeomKeys(kernel, evo.result, merged, touched),
  }
}

/** 收集若干演化的「触及集」：全部 modified 输出面 hash（结果侧）并集，D3 hash 定向刷新用。 */
function collectTouchedHashes(...evolutions: readonly HashEvolution[]): Set<number> {
  const touched = new Set<number>()
  for (const evolution of evolutions) {
    for (const outs of evolution.modified.values()) {
      for (const h of outs) touched.add(h)
    }
  }
  return touched
}

/**
 * cut / intersect 的新造面登记（S8；D3 起仅**集合差演化引擎**走这里——smlib）：
 * 按**几何**判新造，把没人认领的结果面记成 `gen:<op>:<i>`，并把「改型幸存」的
 * 同role新键补进原 role。occt/brepkit 的 cut/intersect 在 `booleanWithRoleTable`
 * 里走内容 hash 差集（权威演化），不经过本函数。
 *
 * 为什么不用 hash 差集：smlib 的 `subShapeHashes` 是 `ordinalHash(owner,index)`，
 * 跨 op 必变，hash 差集会把**每一个**结果面都判成新造，于是选择器在幸存面上
 * 反而查不到身份。为什么不能只标新造面、不管幸存面：面被削小后几何键变了，光靠
 * `refreshRoleGeomKeys` 从 hash 反推（smlib 上 hash 不可信）会补不上，必须在这里
 * 按「同族同向 + surfId 精确匹配（解析面）/锚点近（兜底）」把新键挂回原 role。
 *
 * 就地修改 `table`（由 `mergeRoleTablesLocal` 新建，是自己的副本，不动调用方）。
 *
 * @param kernel - the BREP kernel.
 * @param op - 'cut' | 'intersect'（fuse 走既有 `seam` 逻辑，不经过这里）.
 * @param a - the target shape.
 * @param b - the tool shape.
 * @param result - the boolean result.
 * @param table - the merged A/B role table (mutated in place).
 * @param outStmt - the boolean statement id (owner of the `gen:*` roles).
 */
function registerCutNewFacesByGeom(
  kernel: BrepEngineApi,
  op: 'cut' | 'intersect',
  a: BrepHandle,
  b: BrepHandle,
  result: BrepHandle,
  table: Map<unknown, unknown>,
  outStmt: string,
): void {
  const resultFaces = grabFaces(kernel, result)
  const inputFacesA = grabFaces(kernel, a)
  const inputFacesB = grabFaces(kernel, b)
  try {
    const resultObs = resultFaces.map((f) => observeFaceGeom(kernel, f))
    const resultKeys = assignFaceGeomKeys(resultObs)
    const inputObs = [...inputFacesA, ...inputFacesB].map((f) => observeFaceGeom(kernel, f))
    const inputKeys = assignFaceGeomKeys(inputObs)

    // 表里已有的几何键 → 拥有它的 (origin, role)。
    const keyOwner = new Map<string, { origin: unknown; role: string }>()
    for (const [origin, roles] of table) {
      for (const [role, value] of roles as ReadonlyMap<string, unknown>) {
        for (const key of roleGeomKeysOf(value)) {
          if (!keyOwner.has(key)) keyOwner.set(key, { origin, role })
        }
      }
    }

    /** 结果面下标 → 认领它的 (origin, role)（镜像 reconcileRoleTableByGeom 的两段判定）。 */
    const claimed = new Map<number, { origin: unknown; role: string }>()
    const usedInputKeys = new Set<string>()
    // 1. 原样幸存：几何键逐字相同。
    for (let i = 0; i < resultKeys.length; i++) {
      const key = resultKeys[i]
      if (key === undefined) continue
      const owner = keyOwner.get(key)
      if (owner) {
        claimed.set(i, owner)
        usedInputKeys.add(key)
      }
    }
    // 2. 改型幸存：同族同向 + surfId 精确匹配（解析面）或锚点近（兜底），一对一；
    //    命中的新键补回原 role。
    for (let i = 0; i < resultKeys.length; i++) {
      const key = resultKeys[i]
      if (key === undefined || claimed.has(i)) continue
      const best = nearestReshapedInput(resultObs[i]!, inputObs, inputKeys, usedInputKeys)
      if (best === undefined) continue
      const owner = keyOwner.get(best.key)
      if (!owner) continue
      claimed.set(i, owner)
      usedInputKeys.add(best.key)
      const roles = table.get(owner.origin) as Map<string, unknown> | undefined
      if (!roles) continue
      const prev = roles.get(owner.role)
      roles.set(owner.role, roleEntry(roleHashesOf(prev), [...new Set([...roleGeomKeysOf(prev), key])]))
    }

    // 3. 剩下没人认领的 = 本次布尔真新造的面。
    const gen = new Map<string, unknown>()
    let gi = 0
    for (let i = 0; i < resultKeys.length; i++) {
      const key = resultKeys[i]
      if (key === undefined || claimed.has(i)) continue
      gen.set(`gen:${op}:${gi}`, roleEntry([], [key]))
      gi++
    }
    if (gen.size > 0) mergeOriginRoles(table, outStmt, gen)
  } finally {
    releaseFaces(kernel, resultFaces)
    releaseFaces(kernel, inputFacesA)
    releaseFaces(kernel, inputFacesB)
  }
}

/** 合表（避免 naming/roles 循环依赖：本文件不 import naming，用结构等价实现）。 */
function mergeRoleTablesLocal(
  tableA: ReadonlyMap<unknown, unknown>,
  evoA: HashEvolution,
  tableB: ReadonlyMap<unknown, unknown>,
  evoB: HashEvolution,
  _outPart: string,
): ReadonlyMap<unknown, unknown> {
  const result = new Map<unknown, unknown>()
  for (const [origin, roles] of tableA) {
    result.set(origin, propagateOriginRoles(roles as ReadonlyMap<string, unknown>, evoA))
  }
  for (const [origin, roles] of tableB) {
    const existing = result.get(origin) as ReadonlyMap<string, unknown> | undefined
    const advanced = propagateOriginRoles(roles as ReadonlyMap<string, unknown>, evoB)
    if (existing) {
      const merged = new Map<string, unknown>()
      for (const [role, value] of existing) merged.set(role, value)
      for (const [role, value] of advanced) {
        const prev = merged.get(role)
        merged.set(
          role,
          prev
            ? roleEntry(
                [...new Set([...roleHashesOf(prev), ...roleHashesOf(value)])],
                [...new Set([...roleGeomKeysOf(prev), ...roleGeomKeysOf(value)])],
              )
            : value,
        )
      }
      result.set(origin, merged)
    } else {
      result.set(origin, advanced)
    }
  }
  // 3.6: void outPart removed — boolean seam faces are handled by the "three fates"
  // analysis (§4.4): cut has 0 new faces (§7 item 7), fuse seam faces are a Phase 4+ concern.
  // outPart retained for future kernel/byAdjacency on boolean generated faces.
  return result
}

/**
 * role 值的 hash 列表（裸数组与两态对象都兼容）。
 *
 * 本文件刻意不 import `naming/types`（避免循环依赖），结构与 `hashesOf` 等价。
 *
 * @param value - the role value (bare hash array or two-state entry).
 * @returns the hash list (empty when the entry carries no hashes).
 */
function roleHashesOf(value: unknown): readonly number[] {
  if (Array.isArray(value)) return value as readonly number[]
  const entry = value as { hashes?: readonly number[] } | null | undefined
  return entry?.hashes ?? []
}

/**
 * role 值的几何键列表（裸 hash 数组没有几何键 → 空）。
 *
 * @param value - the role value (bare hash array or two-state entry).
 * @returns the geom-key list (empty when the entry carries none).
 */
function roleGeomKeysOf(value: unknown): readonly string[] {
  if (Array.isArray(value)) return []
  const entry = value as { geomKeys?: readonly string[] } | null | undefined
  return entry?.geomKeys ?? []
}

/**
 * 造一个两态 role 值（空态不写），与 `naming/types.makeRoleValue` 结构等价。
 *
 * @param hashes - the successor hash list.
 * @param geomKeys - the geometrically stable key list (unchanged across a reshape).
 * @returns the role entry.
 */
function roleEntry(
  hashes: readonly number[],
  geomKeys: readonly string[],
): { hashes?: readonly number[]; geomKeys?: readonly string[] } {
  return {
    ...(hashes.length > 0 ? { hashes } : {}),
    ...(geomKeys.length > 0 ? { geomKeys } : {}),
  }
}

/**
 * 给一个新造面（`gen:*` / `hole:*` / `seam`）算 role 值：hash + 几何键（S4a）。
 *
 * 为什么新造面必须带几何键：smlib 的 hash 跨 op 必变，新造面若只有 hash，下一次
 * 选择器 / 批注引用它时就只能靠打分兜底（或直接 miss）。几何键是它们唯一可跨轮
 * 的身份。取不到几何键（退化面）就只落 hash——不编造。
 *
 * 句柄由调用方整组获取并负责释放；本函数只读。
 *
 * @param kernel - the BREP kernel.
 * @param resultFaces - the result solid's face handles (same order as `resultHashes`).
 * @param resultHashes - `subShapeHashes(result,'face')`.
 * @param hash - the new face's hash.
 * @returns the role entry for that face.
 */
function generatedRoleValue(
  kernel: BrepEngineApi,
  resultFaces: readonly BrepHandle[],
  resultHashes: readonly number[],
  hash: number,
): { hashes?: readonly number[]; geomKeys?: readonly string[] } {
  const idx = resultHashes.indexOf(hash)
  if (idx < 0 || idx >= resultFaces.length) return { hashes: [hash] }
  const geomKey = faceGeomKey(observeFaceGeom(kernel, resultFaces[idx]!))
  return geomKey !== undefined ? { hashes: [hash], geomKeys: [geomKey] } : { hashes: [hash] }
}

/**
 * 取结果实体的面句柄组，用完即释放（新造面看一眼几何就够，不留句柄）。
 *
 * @param kernel - the BREP kernel.
 * @param solid - the result solid handle.
 * @returns the face handles (caller must pass them to `releaseFaces`).
 */
function grabFaces(kernel: BrepEngineApi, solid: BrepHandle): BrepHandle[] {
  return kernel.getSubShapes(solid, 'face')
}

/**
 * 释放一组面句柄（最多释放一次；已释放的句柄释放失败即忽略）。
 *
 * @param kernel - the BREP kernel.
 * @param faces - the handles to release.
 */
function releaseFaces(kernel: BrepEngineApi, faces: readonly BrepHandle[]): void {
  for (const f of faces) {
    try {
      kernel.release(f)
    } catch {
      // 已释放
    }
  }
}

/** 单 origin 传播（结构等价于 naming/roles.propagateRoles，避免循环依赖）。 */
function propagateOriginRoles(
  roles: ReadonlyMap<string, unknown>,
  evolution: HashEvolution,
): ReadonlyMap<string, unknown> {
  const updated = new Map<string, unknown>()
  for (const [role, value] of roles) {
    const successors: number[] = []
    for (const hash of roleHashesOf(value)) {
      if (evolution.deleted.has(hash)) continue
      const modified = evolution.modified.get(hash)
      const targets = modified !== undefined && modified.length > 0 ? modified : [hash]
      for (const h of targets) if (!successors.includes(h)) successors.push(h)
    }
    const geomKeys = roleGeomKeysOf(value)
    // hash 后继为空仅表示「本轮该面消失」；几何键仍跨轮有效，保留（与 roles.ts 同口径）。
    if (successors.length > 0 || geomKeys.length > 0) updated.set(role, roleEntry(successors, geomKeys))
  }
  return updated
}

/**
 * Decode a BrepEvolutionData deleted array into the ordinal list of deleted faces.
 * @param kernel     - the OCCT kernel.
 * @param evo        - the BrepEvolutionData (from a *WithHistory API).
 * @param inputShape - the input shape (for the hash → ordinal mapping).
 * @returns the array of deleted face ordinals.
 */
export function decodeDeleted(
  kernel: BrepEngineApi,
  evo: BrepEvolutionData,
  inputShape: BrepHandle,
): number[] {
  const inputHashes = getFaceHashes(kernel, inputShape)
  const inputHashToOrdinal = new Map<number, number>()
  for (let i = 0; i < inputHashes.length; i++) {
    inputHashToOrdinal.set(inputHashes[i], i)
  }

  const deletedOrdinals: number[] = []
  for (const hash of evo.deleted) {
    const ordinal = inputHashToOrdinal.get(hash)
    if (ordinal !== undefined) {
      deletedOrdinals.push(ordinal)
    }
  }
  return deletedOrdinals
}

// ─── WithHistory 封装函数 ───

/**
 * cutWithHistory 封装：执行切割并返回结果 + 面演化映射。
 *
 * @param kernel OCCT 内核
 * @param a 基体
 * @param b 工具（从基体中减去）
 * @returns { result: 结果 BrepHandle, faceEvolution: 面演化映射 }
 */
export function cutWithHistoryBrep(
  kernel: BrepEngineApi,
  a: BrepHandle,
  b: BrepHandle,
): { result: BrepHandle; faceEvolution: FaceEvolution; hashEvolution: HashEvolution } {
  const inputHashes = getUnionFaceHashes(kernel, a, b).union
  const evo = kernel.cutWithHistory(a, b, inputHashes, HASH_UPPER_BOUND)
  const faceEvolution = decodeEvolution(kernel, evo, a, evo.result)
  return { result: evo.result, faceEvolution, hashEvolution: decodeHashEvolution(evo) }
}

/**
 * fuseWithHistory wrapper: performs the fuse and returns the result plus the face evolution mapping.
 * @param kernel - the OCCT kernel.
 * @param a - the base shape.
 * @param b - the tool shape to fuse into the base.
 * @returns the result BrepHandle plus the face evolution mapping.
 */
export function fuseWithHistoryBrep(
  kernel: BrepEngineApi,
  a: BrepHandle,
  b: BrepHandle,
): { result: BrepHandle; faceEvolution: FaceEvolution; hashEvolution: HashEvolution } {
  const inputHashes = getUnionFaceHashes(kernel, a, b).union
  const evo = kernel.fuseWithHistory(a, b, inputHashes, HASH_UPPER_BOUND)
  const faceEvolution = decodeEvolution(kernel, evo, a, evo.result)
  return { result: evo.result, faceEvolution, hashEvolution: decodeHashEvolution(evo) }
}

/**
 * intersectWithHistory wrapper: performs the intersection and returns the result plus the face evolution mapping.
 * @param kernel - the OCCT kernel.
 * @param a - the first input shape.
 * @param b - the second input shape.
 * @returns the result BrepHandle plus the face evolution mapping.
 */
export function intersectWithHistoryBrep(
  kernel: BrepEngineApi,
  a: BrepHandle,
  b: BrepHandle,
): { result: BrepHandle; faceEvolution: FaceEvolution; hashEvolution: HashEvolution } {
  const inputHashes = getUnionFaceHashes(kernel, a, b).union
  const evo = kernel.intersectWithHistory(a, b, inputHashes, HASH_UPPER_BOUND)
  const faceEvolution = decodeEvolution(kernel, evo, a, evo.result)
  return { result: evo.result, faceEvolution, hashEvolution: decodeHashEvolution(evo) }
}

// ─── 变换操作面演化 ───

/**
 * 构造恒等面演化映射（用于 translate/rotate/scale 等不改变拓扑的操作）。
 *
 * 变换操作不改变面的数量和顺序，每个面 ordinal i → [i]。
 * 避免调用 *WithHistory API（rotate/scale 的 WithHistory 签名与现有 Euler/Vec3 参数不兼容）。
 *
 * @param kernel OCCT 内核
 * @param shape 输入形状（用于获取面数量）
 * @returns 恒等 FaceEvolution
 */
export function identityEvolution(
  kernel: BrepEngineApi,
  shape: BrepHandle,
): FaceEvolution {
  const faceCount = getFaceHashes(kernel, shape).length
  const evolution: FaceEvolution = new Map()
  for (let i = 0; i < faceCount; i++) {
    evolution.set(i, [i])
  }
  return evolution
}

// ─── directEdit WithHistory 封装（fillet / chamfer：单输入） ───

/**
 * 单输入 directEdit（fillet/chamfer）+ roleTable 传播封装。
 *
 * 与 `booleanWithRoleTable`（双输入）对应：单输入只有一张输入 role 表，
 * 一次 `*WithHistory` 内核调用产出结果 + 面演化，沿 hash 演化推进所有 origin。
 *
 * generated 刻意不进 role 传播（§1.3 事实：generated hash 指向中间形，
 * 实测 0 存活），过渡面的命名由 DerivedFaceTopoRef 在 M2 处理。
 *
 * @param kernel          - the OCCT kernel.
 * @param op              - the directEdit operation ('fillet' | 'chamfer').
 * @param solid          - the input solid (single input, unlike boolean's a/b).
 * @param edgeHandles     - the resolved Edge handles to fillet/chamfer.
 * @param radius          - the fillet radius or chamfer distance (uniform only).
 * @param inputRoleTable  - the input's role table.
 * @param outPart         - the statement's LHS variable name (for new origin allocation).
 * @returns the result handle, ordinal evolution and propagated role table.
 */
export function directEditWithRoleTable(
  kernel: BrepEngineApi,
  op: 'fillet' | 'chamfer',
  solid: BrepHandle,
  edgeHandles: BrepHandle[],
  radius: number,
  inputRoleTable: ReadonlyMap<unknown, unknown>,
  outPart: string,
): { result: BrepHandle; faceEvolution: FaceEvolution; roleTable: ReadonlyMap<unknown, unknown>; evolution: BrepEvolutionData } {
  const inputHashes = getFaceHashes(kernel, solid)
  let evo: BrepEvolutionData
  if (op === 'fillet') {
    evo = kernel.filletWithHistory(solid, edgeHandles, radius, inputHashes, HASH_UPPER_BOUND)
  } else {
    // chamferWithHistory 是 occt-only（L1 无）→ 平台面 getOcctKernel（D3）。
    // BrepHandle（branded number）与 occt-wasm ShapeHandle 运行时同构，品牌转换
    // 只发生在平台边界。
    evo = getOcctKernel().chamferWithHistory(
      solid as unknown as ShapeHandle,
      edgeHandles as unknown as ShapeHandle[],
      radius,
      inputHashes,
      HASH_UPPER_BOUND,
    ) as unknown as BrepEvolutionData
  }

  const faceEvolution = decodeEvolution(kernel, evo, solid, evo.result)
  const hashEvo = decodeHashEvolution(evo)
  const propagated = propagateAllOriginsLocal(inputRoleTable, hashEvo)

  // 3.4: generated face naming — transition faces are neither input faces nor
  // modified outputs (§4.4 "三类命运": 原样幸存 / 改型幸存 / 新造).
  // Role format: `gen:<op>:<i>` (i = enumeration order among generated faces).
  // String formatted directly (no import of role-name.ts — avoids circular dep).
  const resultHashes = getFaceHashes(kernel, evo.result)
  const inputHashSet = new Set(inputHashes)
  const modifiedOutputHashes = new Set<number>()
  for (const outs of hashEvo.modified.values()) {
    for (const h of outs) modifiedOutputHashes.add(h)
  }
  const generatedHashes = resultHashes.filter(
    (h) => !inputHashSet.has(h) && !modifiedOutputHashes.has(h),
  )

  if (generatedHashes.length > 0) {
    const resultFaces = grabFaces(kernel, evo.result)
    try {
      const genRoles = new Map<string, unknown>()
      for (let i = 0; i < generatedHashes.length; i++) {
        const h = generatedHashes[i]!
        genRoles.set(`gen:${op}:${i}`, generatedRoleValue(kernel, resultFaces, resultHashes, h))
      }
      const roleTable = new Map(propagated)
      // 合并而非覆盖：内联调用的上游产物与本步同属一条语句（origin 相同）。
      mergeOriginRoles(roleTable, outPart, genRoles)
      // D3：`modifiedOutputHashes` 即触及集（本次改型的结果面 hash）。
      return { result: evo.result, faceEvolution, roleTable: refreshRoleGeomKeys(kernel, evo.result, roleTable, modifiedOutputHashes), evolution: evo }
    } finally {
      releaseFaces(kernel, resultFaces)
    }
  }

  return { result: evo.result, faceEvolution, roleTable: refreshRoleGeomKeys(kernel, evo.result, propagated, modifiedOutputHashes), evolution: evo }
}

/**
 * 单输入 directEdit 的便捷别名：fillet。
 *
 * @param kernel          - the OCCT kernel.
 * @param solid          - the input solid.
 * @param edgeHandles     - the resolved Edge handles.
 * @param radius          - the fillet radius (uniform).
 * @param inputRoleTable  - the input's role table.
 * @param outPart         - the statement's LHS variable name.
 * @returns the result handle, ordinal evolution and propagated role table.
 */
export function filletWithRoleTable(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  edgeHandles: BrepHandle[],
  radius: number,
  inputRoleTable: ReadonlyMap<unknown, unknown>,
  outPart: string,
): { result: BrepHandle; faceEvolution: FaceEvolution; roleTable: ReadonlyMap<unknown, unknown>; evolution: BrepEvolutionData } {
  return directEditWithRoleTable(kernel, 'fillet', solid, edgeHandles, radius, inputRoleTable, outPart)
}

/**
 * 单输入 directEdit 的便捷别名：chamfer。
 *
 * @param kernel          - the OCCT kernel.
 * @param solid          - the input solid.
 * @param edgeHandles     - the resolved Edge handles.
 * @param distance        - the chamfer distance (uniform).
 * @param inputRoleTable  - the input's role table.
 * @param outPart         - the statement's LHS variable name.
 * @returns the result handle, ordinal evolution and propagated role table.
 */
export function chamferWithRoleTable(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  edgeHandles: BrepHandle[],
  distance: number,
  inputRoleTable: ReadonlyMap<unknown, unknown>,
  outPart: string,
): { result: BrepHandle; faceEvolution: FaceEvolution; roleTable: ReadonlyMap<unknown, unknown>; evolution: BrepEvolutionData } {
  return directEditWithRoleTable(kernel, 'chamfer', solid, edgeHandles, distance, inputRoleTable, outPart)
}

/**
 * 钻孔 roleTable 传播：底孔（圆柱 cut）产生的新造面 = 孔壁，挂**消费它的那条语句**
 * 的 origin（§7.1：drill 的工具体是 op 内部临时件，无其他用户可见坐标可继承）。
 * 角色形态 `hole:<j>`（j = 新造面枚举序）。沿用 `directEditWithRoleTable` 的
 * 三类命运判定（原样幸存 / 改型幸存 / 新造），新造面才派生命名。
 *
 * @param kernel         - the OCCT kernel.
 * @param solid          - the input solid (the drilled part).
 * @param toolSolid      - the drill-bit tool solid (caller-built; released by caller).
 * @param inputRoleTable - the input's role table.
 * @param outStmt        - the drilling statement's StmtId (origin for new faces).
 * @returns the result handle, ordinal evolution and role table with `hole:<j>`.
 */
export function drillBrepWithRoleTable(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  toolSolid: BrepHandle,
  inputRoleTable: ReadonlyMap<unknown, unknown>,
  outStmt: string,
): { result: BrepHandle; faceEvolution: FaceEvolution; roleTable: ReadonlyMap<unknown, unknown>; evolution: BrepEvolutionData } {
  const inputHashes = getFaceHashes(kernel, solid)
  const evo = kernel.cutWithHistory(solid, toolSolid, inputHashes, HASH_UPPER_BOUND)
  const faceEvolution = decodeEvolution(kernel, evo, solid, evo.result)
  const hashEvo = decodeHashEvolution(evo)
  const propagated = propagateAllOriginsLocal(inputRoleTable, hashEvo)

  // 三类命运判定：新造面 = 结果 − 输入 − 改型后继（§4.4）。
  const resultHashes = getFaceHashes(kernel, evo.result)
  const inputHashSet = new Set(inputHashes)
  const modifiedOutputHashes = new Set<number>()
  for (const outs of hashEvo.modified.values()) {
    for (const h of outs) modifiedOutputHashes.add(h)
  }
  const generatedHashes = resultHashes.filter(
    (h) => !inputHashSet.has(h) && !modifiedOutputHashes.has(h),
  )

  const roleTable = new Map(propagated)
  if (generatedHashes.length > 0) {
    const resultFaces = grabFaces(kernel, evo.result)
    try {
      const genRoles = new Map<string, unknown>()
      for (let i = 0; i < generatedHashes.length; i++) {
        const h = generatedHashes[i]!
        genRoles.set(`hole:${i}`, generatedRoleValue(kernel, resultFaces, resultHashes, h))
      }
      // 合并而非覆盖：内联 drilled 输入的 origin 与本步同属一条语句。
      mergeOriginRoles(roleTable, outStmt, genRoles)
    } finally {
      releaseFaces(kernel, resultFaces)
    }
  }
  // D3：触及集 = 本次 cut 改型的结果面 hash（hashEvo.modified 值），hash 定向刷新。
  return { result: evo.result, faceEvolution, roleTable: refreshRoleGeomKeys(kernel, evo.result, roleTable, collectTouchedHashes(hashEvo)), evolution: evo }
}

/**
 * 用**几何差集**把输入 role 表对到结果实体上（S4b，两内核共用）。
 *
 * 为什么需要：没有原生面演化（native history）的路径（smlib 的裸 `kernel.chamfer`、
 * brepkit 的降级分支）拿不到 `modified/generated`，hash 差集在 smlib 上会把**每一个**
 * 结果面都判成「新造」（hash 全是新的），幸存面也丢了身份。真正的判据只能是几何：
 *
 * 1. **原样幸存**——输入面与结果面几何键相同；
 * 2. **改型幸存**——同类型族 + 同方向 + 解析面签名（surfId）精确匹配；surfId
 *    不可解析（`?`）时退到锚点距 ≤ `RESHAPE_ANCHOR_TOL`（10 µm）兜底。倒角/
 *    圆角/钻孔削小的原有面走这条，继承原 role（几何键换成结果面的新键——身份
 *    跟着几何走）。surfId 是 **trim 不变**的解析面签名（`geom-key.ts` D2）：面被
 *    削小/切短不改变解析面本身，故无需面积判据（面积来自曲面积分，键路径禁用）；
 * 3. **新造**——前两条都没认领的结果面，挂到 `outOrigin` 的 `<prefix>:<i>` 下。
 *
 * 判据全部可比、可复算；认领是**一对一**（先精确键、再最近质心），不吃顺序。
 * 取不到几何键的退化面**不进表**（不编身份），调用方以覆盖率为准看缺口。
 *
 * @param kernel - the BREP kernel.
 * @param inputSolid - the pre-op solid (survivors are matched against its faces).
 * @param resultSolid - the post-op solid.
 * @param inputTable - the input's role table (multi-origin after a boolean).
 * @param outOrigin - the origin key that owns newly created faces (statement id).
 * @param rolePrefix - the role-name prefix for created faces (`gen:chamfer` / `hole` / …).
 * @returns a role table whose `geomKeys` all point at result faces (hashes are dropped:
 *   the caller has no reliable hash mapping on this path).
 */
export function reconcileRoleTableByGeom(
  kernel: BrepEngineApi,
  inputSolid: BrepHandle,
  resultSolid: BrepHandle,
  inputTable: ReadonlyMap<unknown, unknown>,
  outOrigin: string,
  rolePrefix: string,
): ReadonlyMap<unknown, unknown> {
  const inputFaces = kernel.getSubShapes(inputSolid, 'face')
  const resultFaces = kernel.getSubShapes(resultSolid, 'face')
  try {
    const inputObs = inputFaces.map((f) => observeFaceGeom(kernel, f))
    const inputKeys = assignFaceGeomKeys(inputObs)
    const resultObs = resultFaces.map((f) => observeFaceGeom(kernel, f))
    const resultKeys = assignFaceGeomKeys(resultObs)

    // 输入几何键 → 拥有它的 (origin, role)。同一个键被多个 role 认领时取第一个
    // （链根建表时同键已由 `#k` 后缀消歧，正常不会撞）。
    const keyOwner = new Map<string, { origin: unknown; role: string }>()
    for (const [origin, roles] of inputTable) {
      for (const [role, value] of roles as ReadonlyMap<string, unknown>) {
        for (const key of roleGeomKeysOf(value)) {
          if (!keyOwner.has(key)) keyOwner.set(key, { origin, role })
        }
      }
    }

    /** 结果面下标 → 认领它的 (origin, role)。 */
    const claimed = new Map<number, { origin: unknown; role: string }>()
    // 1. 原样幸存：几何键逐字相同。
    for (let i = 0; i < resultKeys.length; i++) {
      const key = resultKeys[i]
      if (key === undefined) continue
      const owner = keyOwner.get(key)
      if (owner) claimed.set(i, owner)
    }
    // 2. 改型幸存：同族 + 同方向 + surfId 精确匹配 / 锚点近，取最近锚点，一对一。
    const usedInputKeys = new Set<string>()
    for (const owner of claimed.values()) {
      for (const [key, o] of keyOwner) {
        if (o === owner) usedInputKeys.add(key)
      }
    }
    for (let i = 0; i < resultKeys.length; i++) {
      const key = resultKeys[i]
      if (key === undefined || claimed.has(i)) continue
      const obs = resultObs[i]!
      const best = nearestReshapedInput(obs, inputObs, inputKeys, usedInputKeys)
      if (best === undefined) continue
      const owner = keyOwner.get(best.key)
      if (!owner) continue
      claimed.set(i, owner)
      usedInputKeys.add(best.key)
    }

    // 3. 重建表：每个 role 只保留在结果里认领到的几何键；hash 一律丢弃
    //    （这条路径没有可靠的 hash 映射，留着 stale hash 只会误导下游）。
    const keysByOwner = new Map<string, string[]>()
    for (const [i, owner] of claimed) {
      const key = resultKeys[i]
      if (key === undefined) continue
      const slot = `${String(owner.origin)}\u0000${owner.role}`
      const list = keysByOwner.get(slot)
      if (list) list.push(key)
      else keysByOwner.set(slot, [key])
    }
    const result = new Map<unknown, unknown>()
    for (const [origin, roles] of inputTable) {
      const sub = new Map<string, unknown>()
      for (const [role] of roles as ReadonlyMap<string, unknown>) {
        const keys = keysByOwner.get(`${String(origin)}\u0000${role}`)
        if (keys !== undefined && keys.length > 0) sub.set(role, roleEntry([], keys))
      }
      if (sub.size > 0) result.set(origin, sub)
    }
    // 4. 新造面：没人认领的结果面 → outOrigin 的 `<prefix>:<i>`。
    const gen = new Map<string, unknown>()
    let gi = 0
    for (let i = 0; i < resultKeys.length; i++) {
      const key = resultKeys[i]
      if (key === undefined || claimed.has(i)) continue
      gen.set(`${rolePrefix}:${gi}`, roleEntry([], [key]))
      gi++
    }
    if (gen.size > 0) result.set(outOrigin, gen)
    return result
  } finally {
    releaseFaces(kernel, inputFaces)
    releaseFaces(kernel, resultFaces)
  }
}

/**
 * 给一个「全新构造」的结果实体建 role 表：每个面都是 `gen:<prefix>:<i>`（P2-3）。
 *
 * 适用：没有可继承的输入面血统的构造 op（thicken / draftPrism / roof / 线框挤出等）——
 * 所有结果面都是本次语句新造的。与 `assignRoles` 的语义命名互补：语义名优先的
 * 基本体走 `assignRoles`，无语义词汇的构造面走本函数（生成面词汇）。
 *
 * 每个面同时落内核 hash 与几何键：naming 行（按 hash 反查）与选择器路径
 * （hash 精确 / 几何键跨内核兜底）都能命中。退化面没有几何键，只落 hash。
 *
 * @param kernel - the BREP kernel.
 * @param resultSolid - the freshly constructed solid.
 * @param outOrigin - the origin key that owns the new faces (statement id).
 * @param rolePrefix - the generated role-name prefix (`gen:thicken` / `gen:roof` / …).
 * @returns a role table keyed by `outOrigin` with `gen:<prefix>:<i>` for every face.
 */
export function constructRoleTable(
  kernel: BrepEngineApi,
  resultSolid: BrepHandle,
  outOrigin: string,
  rolePrefix: string,
): ReadonlyMap<unknown, unknown> {
  const resultFaces = grabFaces(kernel, resultSolid)
  try {
    const resultHashes = getFaceHashes(kernel, resultSolid)
    const resultObs = resultFaces.map((f) => observeFaceGeom(kernel, f))
    const resultKeys = assignFaceGeomKeys(resultObs)
    const gen = new Map<string, unknown>()
    for (let i = 0; i < resultFaces.length; i++) {
      const geomKey = resultKeys[i]
      gen.set(
        `${rolePrefix}:${i}`,
        roleEntry(
          resultHashes[i] !== undefined ? [resultHashes[i]!] : [],
          geomKey === undefined ? [] : [geomKey],
        ),
      )
    }
    const result = new Map<unknown, unknown>()
    if (gen.size > 0) result.set(outOrigin, gen)
    return result
  } finally {
    releaseFaces(kernel, resultFaces)
  }
}

/**
 * 多输入版 `reconcileRoleTableByGeom`，**保留结果面 hash**（P2-3）。
 *
 * 与 `reconcileRoleTableByGeom` 的差别：
 * - 接受多个输入实体（如 pocket = 基体 + 刀体；drill = 基体 + 钻头），各输入面几何键
 *   按各自的整组面计算——保证与输入 role 表里存的键（出生时按该实体整组算的）同口径；
 * - 认领到的旧角色与全部新造面都写入**结果面 hash**（naming 行按 hash 反查 role，
 *   只带几何键的表在 naming 上仍是 `role=null`）；每个面同时带几何键，选择器两条路都通；
 * - 新造面统一挂 `outOrigin` 的 `gen:<prefix>:<i>`（i 按结果面序连续编号，退化面也算位）；
 *   `rolePrefix` 传 `gen:<op>`。
 *
 * 匹配规则与单输入版一致（一对一）：① 原样幸存（几何键逐字相同）；② 改型幸存
 * （同族同向 + 解析面 surfId 精确 / 非解析面锚点 ≤ 10 µm）；③ 其余面为新造。
 *
 * @param kernel - the BREP kernel.
 * @param inputSolids - pre-op solids (survivors are matched against their faces).
 * @param inputTable - the inputs' merged role table (multi-origin allowed).
 * @param resultSolid - the post-op solid.
 * @param outOrigin - the origin key that owns newly created faces (statement id).
 * @param rolePrefix - the generated role-name prefix for created faces (`gen:drill` / …).
 * @returns a role table whose entries carry result-side hashes + geom keys.
 */
export function stampRoleTableByGeom(
  kernel: BrepEngineApi,
  inputSolids: readonly BrepHandle[],
  inputTable: ReadonlyMap<unknown, unknown>,
  resultSolid: BrepHandle,
  outOrigin: string,
  rolePrefix: string,
): ReadonlyMap<unknown, unknown> {
  const inputFaceGroups = inputSolids.map((s) => grabFaces(kernel, s))
  const inputFaces = inputFaceGroups.flat()
  const resultFaces = grabFaces(kernel, resultSolid)
  try {
    const inputObs: ReturnType<typeof observeFaceGeom>[] = []
    const inputKeys: (string | undefined)[] = []
    for (const group of inputFaceGroups) {
      const obs = group.map((f) => observeFaceGeom(kernel, f))
      const keys = assignFaceGeomKeys(obs)
      inputObs.push(...obs)
      inputKeys.push(...keys)
    }
    const resultObs = resultFaces.map((f) => observeFaceGeom(kernel, f))
    const resultKeys = assignFaceGeomKeys(resultObs)
    const resultHashes = getFaceHashes(kernel, resultSolid)

    const keyOwner = new Map<string, { origin: unknown; role: string }>()
    for (const [origin, roles] of inputTable) {
      for (const [role, value] of roles as ReadonlyMap<string, unknown>) {
        for (const key of roleGeomKeysOf(value)) {
          if (!keyOwner.has(key)) keyOwner.set(key, { origin, role })
        }
      }
    }

    const claimed = new Map<number, { origin: unknown; role: string }>()
    // 1. 原样幸存：几何键逐字相同。
    for (let i = 0; i < resultKeys.length; i++) {
      const key = resultKeys[i]
      if (key === undefined) continue
      const owner = keyOwner.get(key)
      if (owner) claimed.set(i, owner)
    }
    // 2. 改型幸存：同族同向 + surfId 精确 / 锚点近，一对一。
    const usedInputKeys = new Set<string>()
    for (const owner of claimed.values()) {
      for (const [key, o] of keyOwner) {
        if (o === owner) usedInputKeys.add(key)
      }
    }
    for (let i = 0; i < resultKeys.length; i++) {
      const key = resultKeys[i]
      if (key === undefined || claimed.has(i)) continue
      const best = nearestReshapedInput(resultObs[i]!, inputObs, inputKeys, usedInputKeys)
      if (best === undefined) continue
      const owner = keyOwner.get(best.key)
      if (!owner) continue
      claimed.set(i, owner)
      usedInputKeys.add(best.key)
    }

    // 3. 重建表：认领到的旧角色保留（换结果侧 hash + 几何键）。
    const entriesByOwner = new Map<string, Array<{ hash?: number; key?: string }>>()
    for (const [i, owner] of claimed) {
      const slot = `${String(owner.origin)}\u0000${owner.role}`
      const list = entriesByOwner.get(slot)
      const item = { hash: resultHashes[i], key: resultKeys[i] }
      if (list) list.push(item)
      else entriesByOwner.set(slot, [item])
    }
    const result = new Map<unknown, unknown>()
    for (const [origin, roles] of inputTable) {
      const sub = new Map<string, unknown>()
      for (const [role] of roles as ReadonlyMap<string, unknown>) {
        const items = entriesByOwner.get(`${String(origin)}\u0000${role}`)
        if (items === undefined || items.length === 0) continue
        sub.set(
          role,
          roleEntry(
            items.flatMap((it) => (it.hash === undefined ? [] : [it.hash])),
            items.flatMap((it) => (it.key === undefined ? [] : [it.key])),
          ),
        )
      }
      if (sub.size > 0) result.set(origin, sub)
    }
    // 4. 新造面：没人认领的结果面 → outOrigin 的 `gen:<prefix>:<i>`（含退化面：只落 hash）。
    const gen = new Map<string, unknown>()
    let gi = 0
    for (let i = 0; i < resultFaces.length; i++) {
      if (claimed.has(i)) continue
      const hash = resultHashes[i]
      const key = resultKeys[i]
      gen.set(
        `${rolePrefix}:${gi}`,
        roleEntry(hash === undefined ? [] : [hash], key === undefined ? [] : [key]),
      )
      gi++
    }
    if (gen.size > 0) result.set(outOrigin, gen)
    return result
  } finally {
    releaseFaces(kernel, inputFaces)
    releaseFaces(kernel, resultFaces)
  }
}

/** 改型幸存的锚点容差（mm）：10 µm。仅对 surfId 不可解析（`?`）的面兜底。 */
const RESHAPE_ANCHOR_TOL = 1e-2

/** 从几何键里取「类型族 + 方向」两段（键格式的唯一拆分点）。 */
function keyFamilyDir(key: string): string {
  const parts = key.split('|')
  return `${parts[1] ?? '?'}|${parts[2] ?? '?'}`
}

/**
 * 从几何键里取解析面签名段（v2 键第 5 段）。
 *
 * 消歧后缀 `#k` 挂在整键末尾（即第 5 段之后），这里剥掉再比——surfId 是
 * trim 不变量，不受消歧影响。
 */
function keySurfId(key: string): string {
  const last = key.split('|')[4] ?? '?'
  const hash = last.indexOf('#')
  return hash >= 0 ? last.slice(0, hash) : last
}

/** 两个三元组的欧氏距离（缺项返回 Infinity——不可比即不认。 */
function pointDistance(a: readonly number[] | undefined, b: readonly number[] | undefined): number {
  if (!a || !b || a.length !== 3 || b.length !== 3) return Number.POSITIVE_INFINITY
  return Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!)
}

/**
 * 给一个「未认领的结果面」找最近的改型源头（同族同向；解析面按 surfId 精确
 * 匹配，非解析面按锚点距 ≤ `RESHAPE_ANCHOR_TOL` 兜底；取最近锚点，一对一）。
 *
 * 为什么解析面不看锚点距离：surfId 是 trim 不变签名（`geom-key.ts` D2）——面被
 * 削掉一大半后锚点（UV 中点）会大幅移动，但解析面本身没变，surfId 精确相等就是
 * 同一张解析面的铁证；旧的「质心 ≤10 µm + 面积不增」判据反而会把削半的面误判成
 * 新造（质心随修剪漂移）。面积判据随曲面积分一起从键路径删除（D1）。
 *
 * @param obs - the result face observation.
 * @param inputObs - the input face observations.
 * @param inputKeys - the input face geom keys (aligned with `inputObs`).
 * @param excluded - input keys already claimed as exact survivors.
 * @returns the matched input key and distance, or undefined when nothing qualifies.
 */
function nearestReshapedInput(
  obs: ReturnType<typeof observeFaceGeom>,
  inputObs: readonly ReturnType<typeof observeFaceGeom>[],
  inputKeys: readonly (string | undefined)[],
  excluded: ReadonlySet<string>,
): { key: string; distance: number } | undefined {
  const target = faceGeomKey(obs)
  if (target === undefined) return undefined
  const famDir = keyFamilyDir(target)
  const targetSurf = keySurfId(target)
  let best: { key: string; distance: number } | undefined
  for (let j = 0; j < inputKeys.length; j++) {
    const key = inputKeys[j]
    if (key === undefined || excluded.has(key)) continue
    if (keyFamilyDir(key) !== famDir) continue
    const src = inputObs[j]!
    const distance = pointDistance(obs.anchor, src.anchor)
    if (targetSurf !== '?') {
      // 解析面：surfId（trim 不变签名）精确匹配即认定改型幸存。
      if (keySurfId(key) !== targetSurf) continue
    } else {
      // 非解析面：无签名可依，锚点距离容差兜底。
      if (distance > RESHAPE_ANCHOR_TOL) continue
    }
    if (best === undefined || distance < best.distance) best = { key, distance }
  }
  return best
}

/**
 * 用结果实体的现场几何**刷新** role 表里的几何键（S4b；D3 起 hash 定向）。
 *
 * 为什么需要：面演化只推进 hash，`geomKeys` 是输入那一刻的几何——面被削小
 * （倒角/圆角/钻孔）之后旧键在结果里不再存在，几何键路径（S3）断在改型面上。
 *
 * D3 hash 定向（记账路径禁全量观测）：只重算「触及 role」的键——
 * - **触及 role**（hashes 含 `touched` 中的 hash）：本次 op 改型过的面。只观测
 *   该 role 自己的 hash 面，从 hash 重建键（hash 派生键是权威），旧键丢弃。
 * - **未触及 role**（hashes 非空且不含 touched hash）：面未被本次 op 改动，
 *   occt 内容 hash ↔ 几何+位置一一对应 ⇒ hash 与旧键都仍有效，原样保留，零观测。
 * - **无 hash role**（降级/几何对账产物）：原样保留——geomKey 在 resolve 端
 *   自校验（只有结果面真有该键才命中），留着不比删掉差。
 *
 * 已知角落（如实记录，非断路）：键的 `#k` 消歧后缀依赖**全组面**一起排序，
 * 子集观测拿不到「组外撞键」的后缀；未触及面的旧后缀在撞键兄弟面消失后也不会
 * 刷新。两者都只影响 geomKey 兜底命中（同轮 occt 走 hash 精确命中），miss 时
 * resolve 落 hint 打分兜底。
 *
 * @param kernel  - the BREP kernel.
 * @param result  - the post-op solid.
 * @param table   - the role table whose hashes are valid for `result`.
 * @param touched - result-side hashes reshaped by this op (modified values);
 *                  roles without any touched hash keep their entries verbatim.
 * @returns the table with touched roles' `geomKeys` refreshed.
 */
function refreshRoleGeomKeys(
  kernel: BrepEngineApi,
  result: BrepHandle,
  table: ReadonlyMap<unknown, unknown>,
  touched: ReadonlySet<number>,
): ReadonlyMap<unknown, unknown> {
  // 结果 hash → 面下标（只查 hash 表，零几何观测）。
  const resultHashes = getFaceHashes(kernel, result)
  const hashToIndex = new Map<number, number>()
  for (let i = 0; i < resultHashes.length; i++) hashToIndex.set(resultHashes[i]!, i)

  // 需要观测的面：全部「触及 role」的 hash 面（该 role 未触及的同伴也要——
  // role 的键列表整表重建，不能只算 touched 那部分）。
  const wantedIndices = new Set<number>()
  for (const roles of table.values()) {
    for (const value of (roles as ReadonlyMap<string, unknown>).values()) {
      const hashes = roleHashesOf(value)
      if (hashes.length === 0 || !hashes.some((h) => touched.has(h))) continue
      for (const h of hashes) {
        const idx = hashToIndex.get(h)
        if (idx !== undefined) wantedIndices.add(idx)
      }
    }
  }

  const faces = grabFaces(kernel, result)
  try {
    // 只观测触及面（量级 = 本次改型的面数，不再全量）；`#k` 消歧只在这批面内
    // 进行（组外撞键的角落见函数头注释）。
    const indices = [...wantedIndices].sort((x, y) => x - y)
    const keys = assignFaceGeomKeys(indices.map((i) => observeFaceGeom(kernel, faces[i]!)))
    const hashToKey = new Map<number, string>()
    for (let j = 0; j < indices.length; j++) {
      const key = keys[j]
      if (key !== undefined) hashToKey.set(resultHashes[indices[j]!]!, key)
    }

    const out = new Map<unknown, unknown>()
    for (const [origin, roles] of table) {
      const sub = new Map<string, unknown>()
      for (const [role, value] of roles as ReadonlyMap<string, unknown>) {
        const hashes = roleHashesOf(value)
        if (hashes.length === 0) {
          // 无 hash（降级/几何对账产物）：geomKey 自校验，原样保留；空占位丢弃。
          if (roleGeomKeysOf(value).length > 0) sub.set(role, value)
          continue
        }
        if (!hashes.some((h) => touched.has(h))) {
          // 未触及：hash + 旧键均仍有效（内容 hash 前提），原样保留，零观测。
          sub.set(role, value)
          continue
        }
        // 触及：从 hash 重建键（hash 派生键是权威），非匹配旧键丢弃。
        const geomKeys = hashes
          .map((h) => hashToKey.get(h))
          .filter((k): k is string => k !== undefined)
        sub.set(role, roleEntry(hashes, geomKeys))
      }
      if (sub.size > 0) out.set(origin, sub)
    }
    return out
  } finally {
    releaseFaces(kernel, faces)
  }
}

/**
 * 把一个 origin 的新造 role 并进已有表（**合并**，不是覆盖）。 * 为什么必须合并：新造面的 origin 取「本语句 StmtId」，而**内联调用**时上游
 * 产物的 origin 也是同一个 StmtId（`cad.fillet(cad.chamfer(cad.box(...)))`
 * 三层同属一条语句）。直接 `set(origin, genRoles)` 会把上游继承下来的角色
 * 整片冲掉，下游选择器于是报 `resolved face ordinal N has no role lineage`。
 * 命名调用（每步一条语句）origin 各不相同，合并与覆盖等价——零回归。
 *
 * @param table - the mutable role table to merge into.
 * @param origin - the origin key (statement id) that owns the new roles.
 * @param roles - the newly generated face roles of this step.
 */
function mergeOriginRoles(
  table: Map<unknown, unknown>,
  origin: unknown,
  roles: ReadonlyMap<string, unknown>,
): void {
  const existing = table.get(origin)
  if (existing instanceof Map) {
    for (const [role, value] of roles) (existing as Map<string, unknown>).set(role, value)
    return
  }
  table.set(origin, new Map(roles))
}

/** 单输入 roleTable 传播（结构等价于 naming/roles.propagateAllOrigins，避免循环依赖）。 */
function propagateAllOriginsLocal(
  roles: ReadonlyMap<unknown, unknown>,
  evolution: HashEvolution,
): ReadonlyMap<unknown, unknown> {
  const result = new Map<unknown, unknown>()
  for (const [origin, originRoles] of roles) {
    result.set(origin, propagateOriginRoles(originRoles as ReadonlyMap<string, unknown>, evolution))
  }
  return result
}
