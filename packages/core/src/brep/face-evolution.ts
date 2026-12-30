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
import { recordRawHistory } from '../topology/evolution/capture'
import { getOcctKernel, type ShapeHandle } from '../occt-kernel/occtKernel'
import { toOcctJoinType, type OcctJoinName } from '../occt-kernel/join-type'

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
  recordRawHistory([{ shape, inputIndex: 0 }], evo)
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
  recordRawHistory([{ shape, inputIndex: 0 }], evo)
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
  recordRawHistory([{ shape, inputIndex: 0 }], evo)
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
  recordRawHistory([{ shape, inputIndex: 0 }], evo)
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
  recordRawHistory([{ shape: solid, inputIndex: 0 }], evo)
  return {
    result: evo.result,
    evolution: decodeHashEvolution(evo),
    faceEvolution: decodeEvolution(kernel, evo, solid, evo.result),
    nativeEvolution: evo,
  }
}

/**
 * 抽壳（OCCT `shellWithHistory` 路径）：返回结果、序号面演化与原生演化数据。
 *
 * @param kernel    - the OCCT BREP kernel.
 * @param solid     - the input solid.
 * @param faces     - live face handles removed by shelling.
 * @param thickness - shell wall thickness.
 * @param tolerance - kernel tolerance.
 * @param joinType  - how offset walls meet at corners (default `'arc'`).
 * @returns result handle, ordinal face evolution and native evolution data.
 */
export function shellWithHistory(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  faces: BrepHandle[],
  thickness: number,
  tolerance: number,
  joinType: OcctJoinName = 'arc',
): { result: BrepHandle; faceEvolution: FaceEvolution; evolution: BrepEvolutionData } {
  const { result, evolution: hashEvo, faceEvolution, nativeEvolution } = shellWithHashEvolution(
    kernel,
    solid,
    faces,
    thickness,
    tolerance,
    joinType,
  )
  void hashEvo
  return { result, faceEvolution, evolution: nativeEvolution }
}

/**
 * 全封闭抽壳（`openFaces: []`，OCCT 路径）：`cut(solid, offset(solid, ±t))`。
 *
 * occt-wasm 在「无移除面」时 `shell` 退化为 inward offset（返回内腔实心体，
 * 不是薄壁实体），因此改为 offset + cut 构造真正的薄壁实体。
 *
 * @param kernel    - the OCCT BREP kernel.
 * @param solid     - the input solid.
 * @param thickness - shell wall thickness (> 0).
 * @param tolerance - kernel tolerance.
 * @param joinType  - how offset walls meet at corners (default `'arc'`).
 * @param outward   - when true the walls grow outward from the original surface.
 * @returns thin-wall result, ordinal evolution, native evolution data and input counts.
 */
export function closedShellWithHistory(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  thickness: number,
  tolerance: number,
  joinType: OcctJoinName = 'arc',
  outward = false,
): {
  result: BrepHandle
  faceEvolution: FaceEvolution
  evolution: BrepEvolutionData
  evolutionInputCounts: [{ face: number; edge: number }, { face: number; edge: number }]
} {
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
    recordRawHistory([{ shape: base, inputIndex: 0 }, { shape: tool, inputIndex: 1 }], evo)
    const faceEvolution = decodeEvolution(kernel, evo, solid, evo.result)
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
      evolution: evo,
      evolutionInputCounts: [baseCounts, toolCounts],
    }
  } finally {
    try { kernel.release(offsetShape) } catch { /* already released */ }
  }
}

/**
 * Outward shell of an open solid (OCCT only, non-history `shell` with negative thickness).
 *
 * @param kernel    - the OCCT BREP kernel.
 * @param solid     - the input solid.
 * @param faces     - the face handles removed by the shell (non-empty).
 * @param thickness - shell wall thickness (> 0).
 * @param tolerance - kernel tolerance.
 * @param joinType  - how offset walls meet at corners (default `'arc'`).
 * @returns the shelled result handle.
 */
export function shellOutward(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  faces: readonly BrepHandle[],
  thickness: number,
  tolerance: number,
  joinType: OcctJoinName = 'arc',
): BrepHandle {
  void kernel
  return getOcctKernel().shell(
    solid as never,
    faces as never,
    -thickness,
    tolerance,
    toOcctJoinType(joinType),
  ) as never
}

/**
 * 双输入布尔（`*WithHistory` 内核调用）：返回结果、序号演化、hash 演化与边演化。
 *
 * @param kernel - the BREP kernel.
 * @param op     - the boolean operation ('fuse' | 'cut' | 'intersect').
 * @param a      - the target shape.
 * @param b      - the tool shape.
 * @returns result handle and evolution records.
 */
export function booleanWithHistory(
  kernel: BrepEngineApi,
  op: 'fuse' | 'cut' | 'intersect',
  a: BrepHandle,
  b: BrepHandle,
): {
  result: BrepHandle
  faceEvolution: FaceEvolution
  hashEvolution: HashEvolution
  edges?: EdgeSubShapeEvolution
  evolution: BrepEvolutionData
} {
  const { union: inputHashes } = getUnionFaceHashes(kernel, a, b)
  let evo: BrepEvolutionData
  if (op === 'fuse') evo = kernel.fuseWithHistory(a, b, inputHashes, HASH_UPPER_BOUND)
  else if (op === 'cut') evo = kernel.cutWithHistory(a, b, inputHashes, HASH_UPPER_BOUND)
  else evo = kernel.intersectWithHistory(a, b, inputHashes, HASH_UPPER_BOUND)
  recordRawHistory([{ shape: a, inputIndex: 0 }, { shape: b, inputIndex: 1 }], evo)

  const faceEvolution = decodeEvolution(kernel, evo, a, evo.result)
  const hashEvolution = decodeHashEvolution(evo)
  let edges: EdgeSubShapeEvolution | undefined
  if (evo.edgeModifiedIndexed !== undefined || evo.edgeGeneratedIndexed !== undefined || evo.edgeDeletedIndexed !== undefined) {
    edges = decodeSubShapeEvolution(kernel, evo, [
      { shape: a, inputIndex: 0 },
      { shape: b, inputIndex: 1 },
    ]).edges
  }
  return {
    result: evo.result,
    faceEvolution,
    hashEvolution,
    ...(edges !== undefined ? { edges } : {}),
    evolution: evo,
  }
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
 * 单输入 directEdit（fillet/chamfer）：一次 `*WithHistory` 内核调用返回结果与演化。
 *
 * @param kernel      - the OCCT kernel.
 * @param op          - 'fillet' | 'chamfer'.
 * @param solid       - the input solid.
 * @param edgeHandles - the resolved edge handles.
 * @param radius      - the fillet radius or chamfer distance (uniform).
 * @returns result handle, ordinal face evolution and native evolution data.
 */
export function directEditWithHistory(
  kernel: BrepEngineApi,
  op: 'fillet' | 'chamfer',
  solid: BrepHandle,
  edgeHandles: BrepHandle[],
  radius: number,
): { result: BrepHandle; faceEvolution: FaceEvolution; evolution: BrepEvolutionData } {
  const inputHashes = getFaceHashes(kernel, solid)
  let evo: BrepEvolutionData
  if (op === 'fillet') {
    evo = kernel.filletWithHistory(solid, edgeHandles, radius, inputHashes, HASH_UPPER_BOUND)
  } else {
    evo = getOcctKernel().chamferWithHistory(
      solid as unknown as ShapeHandle,
      edgeHandles as unknown as ShapeHandle[],
      radius,
      inputHashes,
      HASH_UPPER_BOUND,
    ) as unknown as BrepEvolutionData
  }
  recordRawHistory([{ shape: solid, inputIndex: 0 }], evo)
  return { result: evo.result, faceEvolution: decodeEvolution(kernel, evo, solid, evo.result), evolution: evo }
}

/**
 * 单输入 directEdit 的便捷别名：fillet。
 *
 * @param kernel      - the OCCT kernel.
 * @param solid       - the input solid.
 * @param edgeHandles - the resolved edge handles.
 * @param radius      - the fillet radius (uniform).
 * @returns result handle, ordinal face evolution and native evolution data.
 */
export function filletWithHistory(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  edgeHandles: BrepHandle[],
  radius: number,
): { result: BrepHandle; faceEvolution: FaceEvolution; evolution: BrepEvolutionData } {
  return directEditWithHistory(kernel, 'fillet', solid, edgeHandles, radius)
}

/**
 * 单输入 directEdit 的便捷别名：chamfer。
 *
 * @param kernel      - the OCCT kernel.
 * @param solid       - the input solid.
 * @param edgeHandles - the resolved edge handles.
 * @param distance    - the chamfer distance (uniform).
 * @returns result handle, ordinal face evolution and native evolution data.
 */
export function chamferWithHistory(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  edgeHandles: BrepHandle[],
  distance: number,
): { result: BrepHandle; faceEvolution: FaceEvolution; evolution: BrepEvolutionData } {
  return directEditWithHistory(kernel, 'chamfer', solid, edgeHandles, distance)
}

/**
 * 钻孔（`cutWithHistory`）：返回结果与演化。
 *
 * @param kernel    - the OCCT kernel.
 * @param solid     - the input solid.
 * @param toolSolid - the drill-bit tool solid.
 * @returns result handle, ordinal face evolution and native evolution data.
 */
export function drillBrepWithHistory(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  toolSolid: BrepHandle,
): { result: BrepHandle; faceEvolution: FaceEvolution; evolution: BrepEvolutionData } {
  const inputHashes = getFaceHashes(kernel, solid)
  const evo = kernel.cutWithHistory(solid, toolSolid, inputHashes, HASH_UPPER_BOUND)
  return { result: evo.result, faceEvolution: decodeEvolution(kernel, evo, solid, evo.result), evolution: evo }
}