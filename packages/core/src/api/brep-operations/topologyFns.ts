/**
 * Self-hosted compat-op implementations — topology transform family
 * (core-decouple Phase 3, §5.4).
 *
 * @platform occt
 *
 * Each export is a "brep-shaped" implementation consumed by the generated
 * compat-op projection (defineOp + D11 arg normalization). Inputs are the
 * normalized positional arguments of the op's params table; shapes arrive as
 * faijs Shapes (or raw handles) and results are returned as BREP handles
 * (wrapped by `wrapBrepOne` → `fromHandle`).
 *
 * Semantics mirror the early brepjs fns (`topology/transformFns.ts`,
 * `topology/shapeFns.ts`) with the brepjs object model (castResultShape,
 * metadata propagation, evolution tracking) dropped: occt-wasm handles only.
 */

import type { BrepEvolutionData, BrepHandle } from '../../brep/engine/types'
import {
  HASH_UPPER_BOUND,
  decodeEvolution,
  getFaceHashes,
  identityEvolution,
  mirrorWithHashEvolution,
  rotateWithHashEvolution,
} from '../../brep/face-evolution'
import { hasNativeHistory } from '../../brep/engine/native-history'
import { getBrepApi } from '../../brep/handle-bridge'
import { ok, err, type Result } from '../../result/result'
import { kernelError, validationError } from '../../result/errors'
import type { ArgSpec, FormClass } from '../internal/dual-form-args'
import { resolveArgs } from '../internal/dual-form-args'
import type { MatrixInput, Vec3 } from '../geom-types/types'
import { brepHandleOf, composeAffine, IDENTITY_3X4, rotationMatrix, translationMatrix } from './brepHelpers'
// 【缺省方向改造】平面法向提示：rotate / mirror 也带着它走（否则 hint 在变换后丢失）。
import { inputRoleTable, planeNormalOf } from '../../shape'
import { propagateAllOrigins } from '../../topology/naming/roles'
import type { RoleTable } from '../../topology/naming/types'
import type { Shape } from '../../shape/types'
import { rotateHintAxis, mirrorHint } from '../internal/plane-normal-hint'
import { applyAffineBrep } from '../../brep/brep-ops'
import { getOcctKernel } from '../../occt-kernel/occtKernel'
import { toOcctJoinType, type OcctJoinName } from '../../occt-kernel/join-type'

const VALIDATION_FAILED = 'E_VALIDATION_FAILED'

// ---------------------------------------------------------------------------
// Matrix input parsing (brepjs `parseMatrixInput` / `det3x3`)
// ---------------------------------------------------------------------------

type Linear3x3 = readonly [number, number, number, number, number, number, number, number, number]

function parseMatrixInput(
  input: MatrixInput,
): Result<{ linear: Linear3x3; translation: readonly [number, number, number] }> {
  if ('linear' in input) {
    return ok({ linear: input.linear, translation: input.translation })
  }
  const [r0, r1, r2, r3] = input
  const TOL = 1e-10
  if (Math.abs(r3[0]) > TOL || Math.abs(r3[1]) > TOL || Math.abs(r3[2]) > TOL || Math.abs(r3[3] - 1) > TOL) {
    return err(
      validationError(
        VALIDATION_FAILED,
        `applyMatrix: invalid bottom row [${String(r3[0])}, ${String(r3[1])}, ${String(r3[2])}, ${String(r3[3])}]. Must be [0, 0, 0, 1] for an affine transform.`,
        undefined,
        undefined,
        '底行必须是 [0, 0, 0, 1]：只支持仿射矩阵（平移写在每行第 4 列）。',
      ),
    )
  }
  return ok({
    linear: [r0[0], r0[1], r0[2], r1[0], r1[1], r1[2], r2[0], r2[1], r2[2]],
    translation: [r0[3], r1[3], r2[3]],
  })
}

function det3x3(m: Linear3x3): number {
  return (
    m[0] * (m[4] * m[8] - m[5] * m[7]) -
    m[1] * (m[3] * m[8] - m[5] * m[6]) +
    m[2] * (m[3] * m[7] - m[4] * m[6])
  )
}

// ---------------------------------------------------------------------------
// applyMatrix
// ---------------------------------------------------------------------------

const APPLY_MATRIX_PARAMS = { name: 'applyMatrix', params: ['shape', 'matrix'], formClass: 'A' as FormClass }

/**
 * Apply a 4×4 affine matrix (OpenSCAD `multmatrix` equivalent).
 *
 * The brepjs fn splits orthogonal (evolution-tracked) and non-orthogonal
 * (`gp_GTrsf`) paths; `applyMatrix` carries identity naming and needs no face
 * evolution, so the core path just needs the *right kernel path for the matrix
 * class* — that dispatch (and its two traps) lives in `applyAffineBrep`:
 *
 * GOTCHA (2026-09-25): occt-wasm's `located`/`generalTransform` return
 * TopLoc/GTrsf-referencing handles whose STEP export crashes ("memory access
 * out of bounds") — the affine `transform` (BRepBuilderAPI_Transform,
 * deep-copy) is the STEP-safe one.
 *
 * GOTCHA (2026-10-07, openscad example023 parity): routing a rigid rotation to
 * `generalTransform` silently corrupts the *tessellation* of an
 * already-meshed shape (top cap z 5 → 10, exact bbox unaffected). A rotation
 * printed to 7 decimals (`0.8660254`) used to be misclassified as
 * "non-similar" by an absolute 1e-9 tolerance and sent down that path.
 * Two independent fixes came out of it: (1) the classification now uses a
 * *relative* tolerance (`isSimilarityAffine`, engine-neutral); (2) occt's
 * residual GTrsf tessellation defect is absorbed in the occt **adapter**
 * (`occt-kernel/occt-primitives.ts#generalTransform`, copy-then-transform —
 * brepkit's GTrsf already clones internally, so it never had the defect).
 *
 * @param args - Resolved arguments (shape, matrix).
 * @returns The transformed shape as a `BrepHandle`.
 */
export function applyMatrixBrep(...args: unknown[]): Result<BrepHandle> {
  const [shape, matrix] = resolveArgs(args, APPLY_MATRIX_PARAMS)
  const parsed = parseMatrixInput(matrix as MatrixInput)
  if (!parsed.ok) return parsed
  const { linear, translation } = parsed.value
  if (Math.abs(det3x3(linear)) < 1e-12) {
    return err(
      validationError(
        VALIDATION_FAILED,
        'applyMatrix: singular matrix (determinant ≈0). Cannot apply a non-invertible transform.',
        undefined,
        undefined,
        '矩阵行列式不能为 0：检查缩放系数是否写成了 0，或矩阵是否退化。',
      ),
    )
  }
  const kernel = getBrepApi()
  try {
    const m12 = [
      linear[0], linear[1], linear[2], translation[0],
      linear[3], linear[4], linear[5], translation[1],
      linear[6], linear[7], linear[8], translation[2],
    ]
    return ok(applyAffineBrep(kernel, brepHandleOf(shape), m12))
  } catch (e) {
    return err(
      kernelError(
        'E_APPLY_MATRIX_FAILED',
        `applyMatrix: kernel transform failed: ${e instanceof Error ? e.message : String(e)}`,
        e,
        undefined,
        '检查矩阵是否有限数、输入是否为有效实体；可先用 isValid 校验输入形状。',
      ),
    )
  }
}

// ---------------------------------------------------------------------------
// clone
// ---------------------------------------------------------------------------

const CLONE_PARAMS = { name: 'clone', params: ['shape'], formClass: 'A' as FormClass }

/**
 * Deep-copy a shape (`kernel.copyShape`).
 *
 * @param args - Resolved arguments (shape).
 * @returns The cloned shape as a `BrepHandle`.
 */
export function cloneBrep(...args: unknown[]): Result<BrepHandle> {
  const [shape] = resolveArgs(args, CLONE_PARAMS)
  const kernel = getBrepApi()
  try {
    return ok(kernel.copyShape(brepHandleOf(shape)))
  } catch (e) {
    return err(
      kernelError(
        'E_CLONE_FAILED',
        `clone: kernel copy failed: ${e instanceof Error ? e.message : String(e)}`,
        e,
        undefined,
        '输入形状可能已失效或句柄已释放；重新建模后再 clone。',
      ),
    )
  }
}

// ---------------------------------------------------------------------------
// locate
// ---------------------------------------------------------------------------

const LOCATE_PARAMS = { name: 'locate', params: ['shape', 'placement'], formClass: 'A' as FormClass }

type TransformOp =
  | { readonly type: 'translate'; readonly v: Vec3 }
  | { readonly type: 'rotate'; readonly angle: number; readonly axis?: Vec3; readonly center?: Vec3 }

function opToMatrix(op: TransformOp): number[] {
  if (op.type === 'translate') return translationMatrix(op.v)
  const axis = op.axis ?? [0, 0, 1]
  const center = op.center ?? [0, 0, 0]
  return rotationMatrix(axis as Vec3, center as Vec3, op.angle)
}

/**
 * Placement-only rigid move (translate/rotate) via the kernel's cheap location
 * re-tag. Ops apply first-to-last (rotate then translate).
 *
 * @param args - Resolved arguments (shape, placement).
 * @returns The relocated shape as a `BrepHandle`.
 */
export function locateBrep(...args: unknown[]): Result<BrepHandle> {
  const [shape, placement] = resolveArgs(args, LOCATE_PARAMS)
  const isSingleOp = placement !== null && typeof placement === 'object' && !Array.isArray(placement) && 'type' in (placement as object)
  if (!isSingleOp && !Array.isArray(placement)) {
    return err(validationError('E_LOCATE_INVALID_ARGS', 'locate: placement must be a TransformOp or an array of TransformOp', undefined, undefined, 'locate 的 placement 必须是 TransformOp 对象或其数组。'))
  }
  const ops: readonly TransformOp[] = isSingleOp
    ? [placement as TransformOp]
    : (placement as readonly TransformOp[])
  const kernel = getBrepApi()
  try {
    let acc: number[] = [...IDENTITY_3X4]
    for (const op of ops) acc = composeAffine(acc, opToMatrix(op))
    return ok(kernel.locate(brepHandleOf(shape), acc))
  } catch (e) {
    return err(
      kernelError(
        'E_LOCATE_FAILED',
        `locate: kernel locate failed: ${e instanceof Error ? e.message : String(e)}`,
        e,
        undefined,
        '检查 placement 的 type/参数（平移/旋转/缩放）与输入句柄是否有效。',
      ),
    )
  }
}

// ---------------------------------------------------------------------------
// mirror
// ---------------------------------------------------------------------------

const MIRROR_PARAMS = { name: 'mirror', params: ['shape', 'options'], formClass: 'A' as FormClass }

/**
 * Mirror across a plane defined by `options.at` (origin) and `options.normal`.
 *
 * C5 实现面接入（静态双轨）：occt 原生有 `mirrorWithHistory` → 走权威面演化；
 * brepkit 没有 → 显式回退裸 `mirror`（**不报错**），镜像保面序故挂恒等序号演化。
 *
 * @param args - Resolved arguments (shape, mirror options).
 * @returns The mirrored shape plus its face evolution.
 */
export function mirrorBrep(...args: unknown[]): Result<{ solid: BrepHandle; faceEvolution: Map<number, number[]>; planeNormal?: Vec3; roleTable?: unknown }> {
  const [shape, options] = resolveArgs(args, MIRROR_PARAMS)
  const opts = (options ?? {}) as { normal?: Vec3; at?: Vec3 }
  const normal = opts.normal ?? [1, 0, 0]
  const at = opts.at ?? [0, 0, 0]
  const kernel = getBrepApi()
  const s = brepHandleOf(shape)
  // 【缺省方向改造】镜像下平面法向提示按 Householder 反射共变（最佳努力，随几何一起走）。
  const inHintM = planeNormalOf(shape as Shape)
  const hintM = inHintM ? mirrorHint(inHintM, normal) : undefined
  const hintFieldM = hintM ? { planeNormal: hintM } : {}
  try {
    if (hasNativeHistory('mirrorWithHistory')) {
      const r = mirrorWithHashEvolution(kernel, s, at, normal)
      // P2-3：镜像保面序/面数，沿权威 hash 演化传播输入 roleTable（语义角色随镜像走）。
      const inputTable = inputRoleTable(shape as Shape) as RoleTable | undefined
      const roleTable = inputTable && inputTable.size > 0 ? propagateAllOrigins(inputTable, r.evolution) : undefined
      return ok({ solid: r.result, faceEvolution: r.faceEvolution, ...(roleTable ? { roleTable } : {}), ...hintFieldM })
    }
    const h = kernel.mirror(s, { x: at[0], y: at[1], z: at[2] }, { x: normal[0], y: normal[1], z: normal[2] })
    return ok({ solid: h, faceEvolution: identityEvolution(kernel, h), ...hintFieldM })
  } catch (e) {
    return err(
      kernelError(
        'E_MIRROR_FAILED',
        `mirror: kernel mirror failed: ${e instanceof Error ? e.message : String(e)}`,
        e,
        undefined,
        '检查镜像平面法向 normal 是否为非零有限向量、at 是否为有限点。',
      ),
    )
  }
}


// ---------------------------------------------------------------------------
// rotate — 绕轴旋转（brepjs topology/api.js#rotate + transformFns.ts#rotate）// ---------------------------------------------------------------------------

/**
 * rotate 的槽位声明（闸一：槽位类型校验，方案 2026-12-14-common-sense-gaps §5.3）。
 *
 * 三个槽都带类型，是为了让 `rotate(p, { axis, angle })` 这种"对象塞进角度槽"
 * 的误用在进内核之前被拒——否则 `Number(obj)` = `NaN`，OCCT 会挂死整个进程。
 * `usage` 是文案的一部分：作者要的是"那我该怎么写"，不是"类型错了"。
 */
const ROTATE_PARAMS: ArgSpec = {
  name: 'rotate',
  params: [
    { name: 'shape', type: 'shape' },
    { name: 'angle', type: 'angle' },
    { name: 'options', type: 'object' },
  ],
  usage: 'rotate(shape, 30, { axis: [0, 0, 1] })',
  formClass: 'A',
}

/**
 * Rotate the shape around an axis (brepjs topology/api.js#rotate + transformFns.ts#rotate).
 *
 * C5 实现面接入（静态双轨）：occt 原生有 `rotateWithHistory` → 走权威面演化
 * （`rotateWithHistory` 产物 STEP 导出安全，与原生 `rotate` 的 GOTCHA 无关）；
 * brepkit 没有 → 退回 Rodrigues 矩阵 + STEP-safe `transform`（**不报错**），
 * 挂恒等序号演化。
 *
 * @param args - Resolved arguments (shape, angle in radians, axis options).
 * @returns The rotated shape plus its face evolution.
 */
export function rotateBrep(...args: unknown[]): Result<{ solid: BrepHandle; faceEvolution: Map<number, number[]>; planeNormal?: Vec3; roleTable?: unknown }> {
  const [shape, angle, options] = resolveArgs(args, ROTATE_PARAMS)
  const s = brepHandleOf(shape)
  const { at = [0, 0, 0], axis = [0, 0, 1] } = (options ?? {}) as { at?: Vec3; axis?: Vec3 }
  const kernel = getBrepApi()
  const [ax, ay, az] = axis as readonly [number, number, number]
  const alen = Math.hypot(ax, ay, az)
  if (alen < 1e-12) {
    return err(validationError('E_INVALID_AXIS', `rotate: axis must be non-zero, got [${ax}, ${ay}, ${az}]`, undefined, undefined, 'axis 传非零向量，例如 [0, 0, 1] 表示绕 Z 轴旋转。'))
  }
  const nx = ax / alen, ny = ay / alen, nz = az / alen
  const theta = Number(angle)
  // 【缺省方向改造】产出平面法向提示随旋转共变（Rodrigues，与本函数同源公式）；
  // 经 defineOp 的 wrapBrepOne → fromBrep(holder=res) 自动挂到产物 slot。
  const inHint = planeNormalOf(shape as Shape)
  const hint = inHint ? rotateHintAxis(inHint, [nx, ny, nz], theta) : undefined
  const hintField = hint ? { planeNormal: hint } : {}
  try {
    if (hasNativeHistory('rotateWithHistory')) {
      const r = rotateWithHashEvolution(kernel, s, at, [nx, ny, nz], theta)
      // P2-3：旋转保面序/面数，沿权威 hash 演化传播输入 roleTable（语义角色随旋转走）。
      const inputTable = inputRoleTable(shape as Shape) as RoleTable | undefined
      const roleTable = inputTable && inputTable.size > 0 ? propagateAllOrigins(inputTable, r.evolution) : undefined
      return ok({ solid: r.result, faceEvolution: r.faceEvolution, ...(roleTable ? { roleTable } : {}), ...hintField })
    }
    // GOTCHA (2026-09-25): occt-wasm's native `rotate` returns a handle whose
    // STEP export crashes ("memory access out of bounds"). Rotation is affine,
    // so build the Rodrigues matrix and go through the STEP-safe `transform`.
    const c = Math.cos(theta), sTheta = Math.sin(theta), t = 1 - c
    const r00 = t * nx * nx + c,     r01 = t * nx * ny - nz * sTheta, r02 = t * nx * nz + ny * sTheta
    const r10 = t * nx * ny + nz * sTheta, r11 = t * ny * ny + c,     r12 = t * ny * nz - nx * sTheta
    const r20 = t * nx * nz - ny * sTheta, r21 = t * ny * nz + nx * sTheta, r22 = t * nz * nz + c
    const [px, py, pz] = at as readonly [number, number, number]
    const tx = px - (r00 * px + r01 * py + r02 * pz)
    const ty = py - (r10 * px + r11 * py + r12 * pz)
    const tz = pz - (r20 * px + r21 * py + r22 * pz)
    const m12 = [r00, r01, r02, tx, r10, r11, r12, ty, r20, r21, r22, tz]
    const h = kernel.transform(s, m12)
    return ok({ solid: h, faceEvolution: identityEvolution(kernel, h), ...hintField })
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    return err(kernelError('E_ROTATE_FAILED', `Rotate operation failed: ${raw}`, e, undefined, '检查角度/轴是否有限数，输入形状是否有效；可先 isValid 校验。'))
  }
}

// ---------------------------------------------------------------------------
// shell — 去面掏空（brepjs topology/api.js#shell + modifierFns.ts#shell）// ---------------------------------------------------------------------------

const SHELL_PARAMS = { name: 'shell', params: ['shape', 'faces', 'thickness', 'options'], formClass: 'A' as FormClass }

/**
 * Shell — hollow the shape by removing faces (brepjs topology/api.js#shell + modifierFns.ts#shell).
 *
 * @param args - Resolved arguments (shape, faces, thickness, options).
 * @returns The shelled (hollowed) shape as a `BrepHandle`.
 */
export function shellBrep(...args: unknown[]): Result<BrepHandle> {
  const [shape, faces, thickness, options] = resolveArgs(args, SHELL_PARAMS)
  const kernel = getBrepApi()
  const s = brepHandleOf(shape)
  const t = Number(thickness)
  if (t <= 0) {
    return err(validationError('E_INVALID_THICKNESS', 'Shell thickness must be positive', undefined, undefined, 'thickness 传正数（单位与模型一致），例如 1 或 0.5。'))
  }
  if (!Array.isArray(faces) || faces.length === 0) {
    return err(validationError('E_NO_FACES', 'At least one face must be specified for shell', undefined, undefined, '至少给一个开口面（面选择器字符串，或 cad.faceRef(...) / cad.topo(...) 得到的拓扑引用）；闭口抽壳请改用完整面集约定。'))
  }
  const faceHandles = (faces as unknown[]).map((f) => brepHandleOf(f))
  const tolerance = ((options ?? {}) as { tolerance?: number }).tolerance ?? 1e-3
  try {
    return ok(kernel.shell(s, faceHandles, t, tolerance))
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    return err(kernelError('E_SHELL_FAILED', `Shell operation failed: ${raw}`, e, undefined, '尝试减小 thickness，或检查开口面是否让内壁自交。'))
  }
}

// ---------------------------------------------------------------------------
// offset — 全表面偏移（brepjs topology/api.js#offset + modifierFns.ts#offset）// ---------------------------------------------------------------------------

const OFFSET_PARAMS = { name: 'offset', params: ['shape', 'distance', 'options'], formClass: 'A' as FormClass }

/** offset 缺省容差（与旧实现一致）。 */
const OFFSET_DEFAULT_TOLERANCE = 1e-6

/** 只接受普通对象（排除数组 / null / Shape 等实例）。 */
function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype
}

/**
 * 归一化 `cad.offset` 的 distance / options 入参（P1-2）：
 *   - `offset(shape, distance)`                             数值形态
 *   - `offset(shape, { distance, tolerance?, joinType? })`  对象形态
 *   - `offset(shape, distance, { tolerance?, joinType? })`  位置形态 + options
 *
 * `joinType` 取 `'arc'`（默认，圆角过渡）或 `'intersection'`（尖角相交）。
 * 旧实现直接 `Number(distance)`：对象形态得到 NaN 并被当作正常距离送进内核，
 * 产出 invalid 壳且面积不变。现在显式解析并校验：distance 必须是有限数值，
 * tolerance 必须是正有限数值，未知键直接拒绝（不静默忽略）。
 */
function parseOffsetParams(
  distance: unknown,
  options: unknown,
): Result<{ distance: number; tolerance: number; joinType: OcctJoinName }> {
  let rawDistance: unknown = distance
  let rawTolerance: unknown
  let rawJoinType: unknown
  if (isPlainRecord(distance)) {
    for (const k of Object.keys(distance)) {
if (k !== 'distance' && k !== 'tolerance' && k !== 'joinType') {
        return err(validationError('E_INVALID_OFFSET_OPTION', `offset: unknown option "${k}" (allowed: distance, tolerance, joinType)`, undefined, undefined, '对象形态只接受 distance 与可选 tolerance、joinType。'))
      }
    }
    rawDistance = distance.distance
    rawTolerance = distance.tolerance
    rawJoinType = distance.joinType
  }
  if (options !== undefined && options !== null) {
    if (!isPlainRecord(options)) {
return err(validationError('E_INVALID_OFFSET_OPTION', 'offset: options must be an object like { tolerance, joinType }', undefined, undefined, '第三个参数传对象，例如 { tolerance: 1e-3 } 或 { joinType: "intersection" }。'))
    }
    for (const k of Object.keys(options)) {
      if (k !== 'tolerance' && k !== 'joinType') {
        return err(validationError('E_INVALID_OFFSET_OPTION', `offset: unknown option "${k}" (allowed: tolerance, joinType)`, undefined, undefined, 'options 对象只接受 tolerance 与 joinType。'))
      }
    }
    if (options.tolerance !== undefined) rawTolerance = options.tolerance
    if (options.joinType !== undefined) rawJoinType = options.joinType
  }
  if (typeof rawDistance !== 'number' || !Number.isFinite(rawDistance)) {
    return err(validationError('E_INVALID_DISTANCE', `offset: distance must be a finite number (got ${rawDistance === undefined ? 'undefined' : String(rawDistance)})`, undefined, undefined, 'distance 传有限数值（偏移距离，可负）；不要传字符串/NaN/undefined。'))
  }
  let tolerance = OFFSET_DEFAULT_TOLERANCE
  if (rawTolerance !== undefined) {
    if (typeof rawTolerance !== 'number' || !Number.isFinite(rawTolerance) || rawTolerance <= 0) {
      return err(validationError('E_INVALID_TOLERANCE', `offset: tolerance must be a positive finite number (got ${String(rawTolerance)})`, undefined, undefined, 'tolerance 传正有限数（如 1e-3）。'))
    }
    tolerance = rawTolerance
  }
  let joinType: OcctJoinName = 'arc'
  if (rawJoinType !== undefined) {
    if (rawJoinType !== 'arc' && rawJoinType !== 'intersection') {
      return err(validationError('E_INVALID_JOIN_TYPE', `offset: joinType must be 'arc' or 'intersection' (got ${String(rawJoinType)})`, undefined, undefined, 'joinType 只接受 "arc"（圆角）或 "intersection"（尖角）。'))
    }
    joinType = rawJoinType
  }
  return ok({ distance: rawDistance, tolerance, joinType })
}

/**
 * Offset all faces of the shape (brepjs topology/api.js#offset + modifierFns.ts#offset).
 *
 * C5 实现面接入：occt 提供 `offsetWithHistory` ⇒ 用权威面演化，不用无历史 `offset`。
 * `offset` 是 occt-only 平台 op（arg-spec `kernel: 'occt'`），brepkit 侧本就不支持，
 * 不存在「有裸方法却因无 history 而报错」的回退分支。
 *
 * @param args - Resolved arguments (shape, distance, options); distance 可以是数值或 `{ distance, tolerance? }`。
 * @returns The offset shape plus its face evolution.
 */
export function offsetBrep(...args: unknown[]): Result<{ solid: BrepHandle; faceEvolution: Map<number, number[]> }> {
  const [shape, distanceArg, options] = resolveArgs(args, OFFSET_PARAMS)
  const s = brepHandleOf(shape)
  const parsed = parseOffsetParams(distanceArg, options)
  if (!parsed.ok) return parsed
  const { distance: d, tolerance, joinType } = parsed.value
  if (Math.abs(d) < 1e-10) {
    return err(validationError('E_ZERO_OFFSET', 'Offset distance cannot be zero', undefined, undefined, 'distance=0 不会产生偏移；需要偏移时传非零距离。'))
  }
  try {
    const kernel = getBrepApi()
    const inputHashes = getFaceHashes(kernel, s)
    const evo = getOcctKernel().offsetWithHistory(
      s as never,
      d,
      tolerance,
      inputHashes,
      HASH_UPPER_BOUND,
      toOcctJoinType(joinType),
    ) as unknown as BrepEvolutionData
    const solid = evo.result
    const faceEvolution = decodeEvolution(kernel, evo, s, solid)
    return ok({ solid, faceEvolution })
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    return err(kernelError('E_OFFSET_FAILED', `Offset operation failed: ${raw}`, e, undefined, '尝试减小 distance，或检查输入是否为有效实体。'))
  }
}
