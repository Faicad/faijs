/**
 * Self-hosted compat-op implementations — compound feature family
 * (core-decouple Phase 3, §5.4; drill / pocket / boss / mirrorJoin).
 *
 * @platform occt
 *
 * Argument contract (post core-decouple; handle extraction lives in
 * `brepHelpers.ts`):
 *  - `options.face` supports an omitted default (highest-Z face) or an already
 *    constructed face handle (`{ wrapped }` / `{ id }`); a finder DSL is not
 *    supported.
 *  - `options.profile` must be an already constructed wire handle (`{ wrapped }` /
 *    `{ id }`); a drawing/sketch DSL is not supported (it is not a core data type).
 * Intermediates (tool/profile face/positioned face) are released after use.
 */

import type { BrepHandle } from '../../brep/engine/types'
import { getBrepApi } from '../../brep/handle-bridge'
import { ok, err, isErr, type Result } from '../../result/result'
import { kernelError, validationError } from '../../result/errors'
import type { FormClass } from '../internal/dual-form-args'
import { resolveArgs } from '../internal/dual-form-args'
import type { Vec3 } from '../geom-types/types'
import { brepHandleOf, composeAffine, rotationZTo, translationMatrix } from './brepHelpers'
import type { Shape } from '../../shape/types'
import { normalizeUpToTarget, resolveUpToPlane, trimToPlane } from '../up-to'

const DRILL_PARAMS = { name: 'drill', params: ['shape', 'options'], formClass: 'A' as FormClass }
const POCKET_PARAMS = { name: 'pocket', params: ['shape', 'options'], formClass: 'A' as FormClass }
const BOSS_PARAMS = { name: 'boss', params: ['shape', 'options'], formClass: 'A' as FormClass }
const MIRROR_JOIN_PARAMS = { name: 'mirrorJoin', params: ['shape', 'options'], formClass: 'A' as FormClass }

// ---------------------------------------------------------------------------
// Vec helpers
// ---------------------------------------------------------------------------

function vecIsZero(v: readonly number[]): boolean {
  return v[0] === 0 && v[1] === 0 && v[2] === 0
}

function vecNormalize(v: readonly [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2])
  return [v[0] / len, v[1] / len, v[2] / len]
}

function vecScale(v: readonly [number, number, number], k: number): [number, number, number] {
  return [v[0] * k, v[1] * k, v[2] * k]
}

// ---------------------------------------------------------------------------
// Face/profile helpers
// ---------------------------------------------------------------------------

/** 构造位于 pos、沿 dir 轴的 cylinder（radius × height），返回句柄（调用方负责释放/消费）。 */
function cylinderAt(
  kernel: ReturnType<typeof getBrepApi>,
  radius: number,
  height: number,
  pos: [number, number, number],
  dir: [number, number, number],
): BrepHandle {
  const base = kernel.makeCylinder(radius, height)
  const m = composeAffine(rotationZTo(dir), translationMatrix(pos))
  const placed = kernel.located(base, m as number[])
  kernel.release(base)
  return placed
}

/** 解析目标面：省略 → 最高 Z 面（faceCenter 最大）；Face（{wrapped}）→ 直取。 */
function resolveTargetFace(
  kernel: ReturnType<typeof getBrepApi>,
  shape: BrepHandle,
  faceSpec: unknown,
): Result<BrepHandle> {
  if (faceSpec === undefined || faceSpec === null) {
    const faces = kernel.getSubShapes(shape, 'face')
    if (faces.length === 0) {
      return err(validationError('COMPOUND_NO_FACES', 'compoundOps: shape has no faces', undefined, undefined, '输入形状没有面：传由面/实体构成的 BREP 形状。'))
    }
    let best = faces[0]
    let bestZ = kernel.surfaceCenterOfMass(best).z
    for (let i = 1; i < faces.length; i++) {
      const z = kernel.surfaceCenterOfMass(faces[i]).z
      if (z > bestZ) {
        best = faces[i]
        bestZ = z
      }
    }
    return ok(best)
  }
  if (typeof faceSpec === 'object') {
    try {
      return ok(brepHandleOf(faceSpec))
    } catch {
      return err(
        validationError('COMPOUND_FACE_NOT_FOUND', 'compoundOps: face spec must be a face handle or omitted', undefined, undefined, 'face 参数必须省略或传面形状（face handle）。'),
      )
    }
  }
  return err(validationError('COMPOUND_FACE_NOT_FOUND', 'compoundOps: face spec must be a face handle or omitted', undefined, undefined, 'face 参数必须省略或传面形状（face handle）。'))
}

/** 面法向（uv 中心）。 */
function faceNormalAt(kernel: ReturnType<typeof getBrepApi>, face: BrepHandle): Vec3 {
  const b = kernel.uvBounds(face)
  const u = 0.5 * (b.uMin + b.uMax)
  const v = 0.5 * (b.vMin + b.vMax)
  const n = kernel.surfaceNormal(face, u, v)
  return [n.x, n.y, n.z]
}

/** 面质心。 */
function faceCenterAt(kernel: ReturnType<typeof getBrepApi>, face: BrepHandle): Vec3 {
  const c = kernel.surfaceCenterOfMass(face)
  return [c.x, c.y, c.z]
}

/**
 * profile（wire 句柄）→ face handle。
 *
 * 闭合性在**前门**判定（G5c）：封闭与否是结构性质，调用当刻就能知道，不必等布尔
 * 之后从体积反推。`makeFace` 对近闭合/退化的开口 wire 会造出非法面——实测
 * `pocket` 用一条三段的开口 wire 当截面，跑完得到一个 −27.73 mm³ 的实体，全程不报错。
 *
 * op 名与错误码由 `defineOp` 包装层统一加前缀（`[faijs/op] pocket: E_PROFILE_OPEN: …`），
 * 这里只写"发生了什么 + 怎么改"。
 *
 * @param kernel - BREP 引擎
 * @param profile - 截面 wire（句柄或 Shape）
 * @returns 面句柄；wire 开口或不是 wire 时返回错误
 */
function profileToFace(kernel: ReturnType<typeof getBrepApi>, profile: unknown): Result<BrepHandle> {
  try {
    const wire = brepHandleOf(profile)
    // 先判闭合再 makeFace：开放链能通过 makeFace，损失的是"面"的合法性，
    // 症状要到布尔之后才显形，且表现为一个负体积的坏实体。
    if (!kernel.curveIsClosed(wire)) {
      return err(
        validationError(
          'E_PROFILE_OPEN',
          'the profile is not a closed wire — use cad.wire(points, { closed: true }), ' +
            'or close the contour in the sketch; an open chain under as:"wire" is a spine/path, not a section',
        undefined, undefined, '轮廓不是闭合 wire：用 cad.wire(points, { closed: true }) 或在末尾闭合轮廓后再调用。'),
      )
    }
    return ok(kernel.makeFace(wire))
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    return err(
      validationError(
        'COMPOUND_PROFILE_INVALID',
        `compoundOps: profile must be a wire handle (${raw}) — use a closed wire, e.g. cad.wire(points, { closed: true })`,
      undefined, undefined, 'profile 必须是闭合 wire 形状：用 cad.wire(points, { closed: true }) 构造后再传。'),
    )
  }
}

// ---------------------------------------------------------------------------
// drill — cut a cylinder through the shape
// ---------------------------------------------------------------------------

/**
 * Drill — cut a cylinder through the shape.
 *
 * @param args - Resolved arguments (shape, drill options).
 * @returns The drilled shape as a `BrepHandle`.
 */
export function drillBrep(...args: unknown[]): Result<BrepHandle> {
  const [shape, options] = resolveArgs(args, DRILL_PARAMS)
  const kernel = getBrepApi()
  const s = brepHandleOf(shape)
  const { at, radius, axis, depth, upTo, baseFeature, offset } = options as {
    at: Vec3 | [number, number]
    radius: number
    axis?: Vec3
    depth?: number
    upTo?: unknown
    baseFeature?: Shape
    offset?: number
  }
  const ax = (axis ?? [0, 0, 1]) as Vec3

  if (radius <= 0) return err(validationError('DRILL_INVALID_RADIUS', 'Drill radius must be positive', undefined, undefined, '钻孔半径必须大于 0。'))
  if (vecIsZero(ax)) return err(validationError('DRILL_ZERO_AXIS', 'Drill axis cannot be zero', undefined, undefined, '钻孔轴向量不能为零向量，传非零方向。'))
  if (depth !== undefined && upTo !== undefined) {
    return err(validationError('E_DRILL_DEPTH_UPTO', 'drill: depth and upTo are mutually exclusive', undefined, undefined, 'depth 与 upTo 只能二选一：传深度（正长度）或指定终止面。'))
  }

  const dir = vecNormalize([ax[0], ax[1], ax[2]])
  const pos: [number, number, number] = at.length === 2 ? [at[0], at[1], 0] : [at[0], at[1], at[2]]

  let tool: BrepHandle | undefined
  try {
    if (upTo !== undefined) {
      // Up-to drilling: resolve the target plane, build an over-long tool from
      // `at` along `dir`, then trim it against the plane keeping the `at` side.
      const target = normalizeUpToTarget(upTo)
      const plane = resolveUpToPlane(target, {
        kernel,
        base: baseFeature ?? (shape as Shape),
        origin: pos,
        direction: dir,
        offset,
      })
      const parallel = Math.abs(
        dir[0] * plane.normal[0] + dir[1] * plane.normal[1] + dir[2] * plane.normal[2],
      )
      if (parallel < 1e-6) {
        return err(validationError(
          'E_DRILL_UPTO_AXIS',
          'drill: upTo termination plane is parallel to the drilling axis',
        undefined, undefined, 'upTo 终止面与钻孔轴平行，二者无法相交：换一个不与轴平行的终止面，或改用 depth。'))
      }
      const bb = kernel.getBoundingBox(s)
      const diag = Math.hypot(bb.xmax - bb.xmin, bb.ymax - bb.ymin, bb.zmax - bb.zmin)
      const longTool = cylinderAt(kernel, radius, diag * 3 + Math.abs(offset ?? 0) * 2 + 10, pos, dir)
      tool = trimToPlane(kernel, longTool, plane, pos, dir, diag + Math.abs(offset ?? 0) + 1)
    } else if (depth !== undefined) {
      tool = cylinderAt(kernel, radius, depth, pos, dir)
    } else {
      // Through-all: project bounding box onto the drill axis, add overshoot.
      const bb = kernel.getBoundingBox(s)
      const corners: [number, number, number][] = [
        [bb.xmin, bb.ymin, bb.zmin],
        [bb.xmax, bb.ymin, bb.zmin],
        [bb.xmin, bb.ymax, bb.zmin],
        [bb.xmax, bb.ymax, bb.zmin],
        [bb.xmin, bb.ymin, bb.zmax],
        [bb.xmax, bb.ymin, bb.zmax],
        [bb.xmin, bb.ymax, bb.zmax],
        [bb.xmax, bb.ymax, bb.zmax],
      ]
      let tMin = Infinity
      let tMax = -Infinity
      for (const c of corners) {
        const t = (c[0] - pos[0]) * dir[0] + (c[1] - pos[1]) * dir[1] + (c[2] - pos[2]) * dir[2]
        if (t < tMin) tMin = t
        if (t > tMax) tMax = t
      }
      const overshoot = 1
      tMin -= overshoot
      tMax += overshoot
      const d = tMax - tMin
      const startPos: [number, number, number] = [
        pos[0] + dir[0] * tMin,
        pos[1] + dir[1] * tMin,
        pos[2] + dir[2] * tMin,
      ]
      tool = cylinderAt(kernel, radius, d, startPos, dir)
    }
    return ok(kernel.cut(s, tool))
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    return err(kernelError('DRILL_FAILED', `drill failed: ${raw}`, e, undefined, '钻孔失败：检查目标实体有效、钻孔圆柱与实体相交且半径/深度合理。'))
  } finally {
    if (tool !== undefined) kernel.release(tool)
  }
}

// ---------------------------------------------------------------------------
// pocket — extrude a profile inward and cut
// ---------------------------------------------------------------------------

/**
 * 全部实体体积之和（布尔结果守门用）。
 *
 * @param kernel - 现行 BREP 引擎
 * @param handle - 要量的实体/复合体
 * @returns 体积之和（mm³）；结果不合法时可能是 0 / 负数 / NaN，调用方负责判定
 */
function solidVolume(kernel: ReturnType<typeof getBrepApi>, handle: BrepHandle): number {
  const solids = kernel.getSubShapes(handle, 'solid')
  let sum = 0
  for (const solid of solids) sum += Number(kernel.getVolume(solid))
  return sum
}

/**
 * 布尔结果的体积守门（G5b，方案 2026-12-14-common-sense-gaps §5.5）。
 *
 * 为什么必须有：布尔工具是"用户给的轮廓 + 猜出来的方向"，猜错时 OCCT **不报错**，
 * 它返回原形状或一个坏实体——`pocket` 静默不切、甚至给出**负体积**的结果
 * （实测：把开口轮廓当截面，`pocket` 返回 volume = −27.7 的实体，全程无异常）。
 * "什么都没发生"是最坏的失败：用户以为建好了。所以 `pocket` / `boss` 在返回前
 * 各量一次体积，方向不对就报错。
 *
 * 判据只两条，不猜几何：
 * - 结果不合法（负数 / NaN）→ `*_INVALID_RESULT`（多半是截面不是闭合轮廓）；
 * - 体积没有按预期方向变化（pocket 不减少 / boss 不增加）→ `*_NO_MATERIAL`。
 *
 * @param op - `pocket`（应减少材料）或 `boss`（应增加材料）
 * @param before - 操作前体积
 * @param after - 操作后体积
 * @returns `undefined` 表示体积按预期变化；否则返回应上报的错误
 */
export function volumeGuard(
  op: 'pocket' | 'boss',
  before: number,
  after: number,
): ReturnType<typeof validationError> | undefined {
  const tol = Math.max(1e-9, Math.abs(before) * 1e-9)
  if (!Number.isFinite(after) || after < 0) {
    const code = op === 'pocket' ? 'E_POCKET_INVALID_RESULT' : 'E_BOSS_INVALID_RESULT'
    return validationError(
      code,
      `${op}: the Boolean returned an invalid solid (volume ${after} mm³, before ${before} mm³) — ` +
        'the profile is usually not a closed wire. Close it before calling ' +
        `${op} (cad.wire(points, { closed: true }), or a sketch built from a closed contour).`,
    undefined, undefined, '布尔结果无效（体积异常）：输入几何可能共面或共线退化，先轻微偏移或修复实体后重试。')
  }
  if (op === 'pocket' ? after >= before - tol : after <= before + tol) {
    const code = op === 'pocket' ? 'E_POCKET_NO_MATERIAL' : 'E_BOSS_NO_MATERIAL'
    const effect = op === 'pocket' ? 'removed no material' : 'added no material'
    const next = op === 'pocket'
      ? 'check that depth/upTo point into the body, and that "face" is the face you meant ' +
        '(the default is the highest-Z face)'
      : 'check that height > 0 points away from the body, and that "face" is the face you meant ' +
        '(the default is the highest-Z face)'
    return validationError(
      code,
      `${op}: the ${op === 'pocket' ? 'cut' : 'fuse'} ${effect} (volume ${before} → ${after} mm³) — ` +
        `the tool sits outside the body; ${next}.`,
    undefined, undefined, '布尔结果体积变化不符合预期：检查刀具体是否真的与目标相交，或几何是否退化。')
  }
  return undefined
}

/**
 * Pocket — extrude a profile inward and cut it from the shape.
 *
 * @param args - Resolved arguments (shape, pocket options).
 * @returns The pocketed shape as a `BrepHandle`.
 */
export function pocketBrep(...args: unknown[]): Result<BrepHandle> {
  const [shape, options] = resolveArgs(args, POCKET_PARAMS)
  const kernel = getBrepApi()
  const s = brepHandleOf(shape)
  const { profile, depth: rawDepth, upTo, baseFeature, offset } = options as {
    profile: unknown
    depth?: number
    face?: unknown
    upTo?: unknown
    baseFeature?: Shape
    offset?: number
  }

  if (upTo !== undefined && rawDepth !== undefined) {
    return err(validationError(
      'E_POCKET_DEPTH_UPTO',
      'pocket: depth and upTo are mutually exclusive — pass depth (a positive length) or upTo (a face ' +
        'to stop at), not both',
    undefined, undefined, 'pocket 的 depth 与 upTo 只能二选一。'))
  }
  if (upTo === undefined && (rawDepth === undefined || rawDepth <= 0)) {
    return err(validationError('POCKET_INVALID_DEPTH', 'Pocket depth must be positive', undefined, undefined, '型腔深度必须大于 0。'))
  }
  let depth = rawDepth ?? 0

  const faceRes = resolveTargetFace(kernel, s, (options as { face?: unknown }).face)
  if (isErr(faceRes)) return faceRes
  const face = faceRes.value
  const normal = faceNormalAt(kernel, face)
  const center = faceCenterAt(kernel, face)

  if (upTo !== undefined) {
    // Pocket cuts inward = -outward face normal. Resolve the target plane and
    // derive depth from the face center along that direction.
    const nn = vecNormalize([normal[0], normal[1], normal[2]])
    const inward: [number, number, number] = [-nn[0], -nn[1], -nn[2]]
    const origin: [number, number, number] = [center[0], center[1], center[2]]
    const plane = resolveUpToPlane(normalizeUpToTarget(upTo), {
      kernel,
      base: baseFeature ?? (shape as Shape),
      origin,
      direction: inward,
      offset,
    })
    const denom =
      inward[0] * plane.normal[0] + inward[1] * plane.normal[1] + inward[2] * plane.normal[2]
    if (Math.abs(denom) < 1e-9) {
      return err(validationError('E_UP_TO_PARALLEL', 'pocket direction is parallel to the target face plane', undefined, undefined, '型腔方向与目标面平行：方向应沿目标面法向并指向实体内部。'))
    }
    const t =
      ((plane.point[0] - origin[0]) * plane.normal[0] +
       (plane.point[1] - origin[1]) * plane.normal[1] +
       (plane.point[2] - origin[2]) * plane.normal[2]) / denom
    if (!Number.isFinite(t) || t <= 0) {
      return err(validationError('E_UP_TO_NO_INTERSECTION', 'target face is not in the pocket direction', undefined, undefined, '目标面不在型腔方向上：检查方向向量与目标面位置，确认沿方向可从起始面投影到目标面。'))
    }
    depth = t
  }

  const profRes = profileToFace(kernel, profile)
  if (isErr(profRes)) return profRes
  const profFace = profRes.value

  let positioned: BrepHandle | undefined
  let tool: BrepHandle | undefined
  try {
    positioned = kernel.translate(profFace, center[0], center[1], center[2])
    kernel.release(profFace)
    const nn = vecNormalize([normal[0], normal[1], normal[2]])
    const extDir = vecScale(nn, -depth)
    tool = kernel.extrude(positioned, extDir[0], extDir[1], extDir[2])
    kernel.release(positioned)
    positioned = undefined
    const before = solidVolume(kernel, s)
    const out = kernel.cut(s, tool)
    // 体积守门（G5b）：布尔不报错但没切掉材料（甚至给出坏实体）时，用户看到的
    // 是"建好了"——必须在返回前拦下。
    const guard = volumeGuard('pocket', before, solidVolume(kernel, out))
    if (guard !== undefined) {
      kernel.release(out)
      return err(guard)
    }
    return ok(out)
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    return err(kernelError('POCKET_FAILED', `pocket failed: ${raw}`, e, undefined, '型腔操作失败：检查目标实体与轮廓有效，且轮廓落在实体面上。'))
  } finally {
    if (tool !== undefined) kernel.release(tool)
    if (positioned !== undefined) kernel.release(positioned)
  }
}

// ---------------------------------------------------------------------------
// boss — extrude a profile outward and fuse
// ---------------------------------------------------------------------------

/**
 * Boss — extrude a profile outward and fuse it onto the shape.
 *
 * @param args - Resolved arguments (shape, boss options).
 * @returns The shape with the boss fused as a `BrepHandle`.
 */
export function bossBrep(...args: unknown[]): Result<BrepHandle> {
  const [shape, options] = resolveArgs(args, BOSS_PARAMS)
  const kernel = getBrepApi()
  const s = brepHandleOf(shape)
  const { profile, height } = options as { profile: unknown; height: number; face?: unknown }

  if (height <= 0) return err(validationError('BOSS_INVALID_HEIGHT', 'Boss height must be positive', undefined, undefined, '凸台高度必须大于 0。'))

  const faceRes = resolveTargetFace(kernel, s, (options as { face?: unknown }).face)
  if (isErr(faceRes)) return faceRes
  const face = faceRes.value
  const normal = faceNormalAt(kernel, face)
  const center = faceCenterAt(kernel, face)

  const profRes = profileToFace(kernel, profile)
  if (isErr(profRes)) return profRes
  const profFace = profRes.value

  let positioned: BrepHandle | undefined
  let tool: BrepHandle | undefined
  try {
    positioned = kernel.translate(profFace, center[0], center[1], center[2])
    kernel.release(profFace)
    const nn = vecNormalize([normal[0], normal[1], normal[2]])
    const extDir = vecScale(nn, height)
    tool = kernel.extrude(positioned, extDir[0], extDir[1], extDir[2])
    kernel.release(positioned)
    positioned = undefined
    const before = solidVolume(kernel, s)
    const out = kernel.fuse(s, tool)
    // 体积守门（G5b）：与 pocket 同构——fuse 没加上材料说明工具在体内或方向反了。
    const guard = volumeGuard('boss', before, solidVolume(kernel, out))
    if (guard !== undefined) {
      kernel.release(out)
      return err(guard)
    }
    return ok(out)
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    return err(kernelError('BOSS_FAILED', `boss failed: ${raw}`, e, undefined, '凸台操作失败：检查基体与轮廓有效，且轮廓位于基体表面。'))
  } finally {
    if (tool !== undefined) kernel.release(tool)
    if (positioned !== undefined) kernel.release(positioned)
  }
}

// ---------------------------------------------------------------------------
// mirrorJoin — mirror and fuse in one step
// ---------------------------------------------------------------------------

/**
 * Mirror the shape across a plane and fuse the mirrored copy to the original.
 *
 * @param args - Resolved arguments (shape, mirror options).
 * @returns The shape joined with its mirror as a `BrepHandle`.
 */
export function mirrorJoinBrep(...args: unknown[]): Result<BrepHandle> {
  const [shape, options] = resolveArgs(args, MIRROR_JOIN_PARAMS)
  const kernel = getBrepApi()
  const s = brepHandleOf(shape)
  const { normal, at } = (options ?? {}) as { normal?: Vec3; at?: Vec3 }
  const n = (normal ?? [1, 0, 0]) as Vec3

  if (vecIsZero(n)) return err(validationError('MIRROR_ZERO_NORMAL', 'Mirror plane normal cannot be zero', undefined, undefined, '镜像平面法向不能为零向量，传非零法向。'))

  const origin = (at ?? [0, 0, 0]) as Vec3
  let mirrored: BrepHandle | undefined
  try {
    mirrored = kernel.mirror(
      s,
      { x: origin[0], y: origin[1], z: origin[2] },
      { x: n[0], y: n[1], z: n[2] },
    )
    return ok(kernel.fuse(s, mirrored))
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    return err(kernelError('MIRROR_JOIN_FAILED', `mirrorJoin failed: ${raw}`, e, undefined, '镜像并融合失败：确认源实体有效，镜像后与原体有接触或重叠；也可先镜像再手动 union。'))
  } finally {
    if (mirrored !== undefined) kernel.release(mirrored)
  }
}
