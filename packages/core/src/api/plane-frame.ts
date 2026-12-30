/**
 * api/plane-frame — pure-data sketch frames (P0-3/P0-4).
 *
 * - `cad.planeFrame(spec)` resolves a PlaneSpec (named plane + origin/offset or
 *   explicit frame) into `{ origin, normal, xAxis, yAxis }` without producing geometry.
 * - `cad.faceFrame({ on, face, xAxis?, flip? })` reads a planar face of an
 *   existing shape and returns the same frame shape, ready to pass to
 *   `cad.beginSketch(frame)`.
 *
 * Both are plain functions (not defineOp): their results are data, not Shapes.
 */
import type { Shape } from '../shape/types'
import type { FaceTopoRef } from '../topology/naming'
import { getBrepApi } from '../brep/handle-bridge'
import { resolveFaceHandle, type FaceSelector } from './sketch-on-face'
import { resolvePlane, type PlaneSpec } from './internal/sketch-plane-spec'
import { toVec3, type Vec3Input } from '../geometry2d/bridge/plane'
import { faijsError } from './faijs-error'

/** Plain-data sketch frame returned by planeFrame / faceFrame (all vectors are [x,y,z]). */
export interface PlaneFrame {
  origin: [number, number, number]
  normal: [number, number, number]
  xAxis: [number, number, number]
  yAxis: [number, number, number]
}

/** Parameters for `cad.faceFrame`. */
export interface FaceFrameParams {
  /** Host shape carrying the face. */
  on: Shape
  /** Face EntityRef, single face Selection, or face selector string (e.g. ">Z" / "top") resolved on `on`. */
  face: FaceSelector
  /** Desired in-plane X direction reference; projected onto the face plane. Auto-picked when omitted. */
  xAxis?: Vec3Input
  /** Reverse the normal and recompute yAxis right-handed. Default false. */
  flip?: boolean
}

type V3 = [number, number, number]

function v3(x: number, y: number, z: number): V3 {
  return [x, y, z]
}

function cross(a: V3, b: V3): V3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function dot(a: V3, b: V3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

function normalize(v: V3): V3 | undefined {
  const len = Math.hypot(v[0], v[1], v[2])
  if (!Number.isFinite(len) || len < 1e-12) return undefined
  return [v[0] / len, v[1] / len, v[2] / len]
}

/**
 * Resolve a plane specification into pure data (no geometry created).
 *
 * Accepts a named plane string, `{ plane, origin?, offset? }` (legacy
 * `{ name }` also accepted), or an explicit `{ origin, normal, xAxis? }` frame.
 * `offset` shifts the origin along the plane's positive normal (mm).
 *
 * @group 查询
 * @inputs 0
 * @async false
 * @qual ok
 * @name planeFrame
 * @returns PlaneFrame 草图坐标系纯数据 `{ origin, normal, xAxis, yAxis }`（数组形式，可直接交给 beginSketch）。
 * @param plane - 平面名（'XY'/'XZ'/'ZX'…）或 PlaneSpec `{ plane, origin?, offset? }` / `{ origin, normal, xAxis? }`。type:string|PlaneSpec required:true
 * @example
 * const f = cad.planeFrame({ plane: 'XZ', offset: 5 })
 * // origin=(0,-5,0), normal=(0,-1,0), xAxis=(1,0,0), yAxis=(0,0,1)
 */
export function planeFrame(plane: PlaneSpec | string): PlaneFrame {
  const p = resolvePlane(plane)
  return {
    origin: v3(p.origin.x, p.origin.y, p.origin.z),
    normal: v3(p.zDir.x, p.zDir.y, p.zDir.z),
    xAxis: v3(p.xDir.x, p.xDir.y, p.xDir.z),
    yAxis: v3(p.yDir.x, p.yDir.y, p.yDir.z),
  }
}

/**
 * Derive a sketch frame from an existing planar face.
 *
 * The origin is the face center and the normal follows the face normal. When
 * `xAxis` is given it is projected onto the face plane; if it is parallel to
 * the face normal, `E_FACE_FRAME_XAXIS_PARALLEL` is thrown. With `flip:true`
 * the normal is reversed and `yAxis` is recomputed right-handed.
 *
 * @group 查询
 * @inputs 1
 * @async false
 * @qual ok
 * @name faceFrame
 * @returns PlaneFrame 草图坐标系纯数据 `{ origin, normal, xAxis, yAxis }`（可直接交给 beginSketch）。
 * @param params.on - 宿主形状。type:Shape required:true
 * @param params.face - 面 EntityRef、单元素 face Selection 或面选择器字符串（如 ">Z"）。type:EntityRef|Selection|string required:true
 * @param params.xAxis - 希望的面内 X 方向参考（投影到面平面）；缺省自动取与法向不平行的世界轴。type:[x,y,z] required:false
 * @param params.flip - true 时反转法向并按右手系重算 yAxis。type:boolean required:false
 * @example
 * const frame = cad.faceFrame({ on: part0, face: '>Z' })
 * const hole = cad.beginSketch(frame).circle(5, { hole: true }).extrude({ length: -20, combine: 'cut', baseFeature: part0 })
 */
export function faceFrame(params: FaceFrameParams): PlaneFrame {
  if (!params || typeof params !== 'object') {
    throw faijsError('E_FACE_FRAME_BAD_PARAMS', 'faceFrame expects { on, face, xAxis?, flip? }', { hint: 'faceFrame 需要 { on, face, xAxis?, flip? }：传 host 形状与 cad.faces(shape) 的面引用。' })
  }
  if (params.on === undefined) {
    throw faijsError('E_FACE_FRAME_BAD_PARAMS', 'faceFrame requires `on` (host shape)', { hint: 'faceFrame 需要 { on, face, xAxis?, flip? }：传 host 形状与 cad.faces(shape) 的面引用。' })
  }
  if (params.face === undefined) {
    throw faijsError('E_FACE_FRAME_BAD_PARAMS', 'faceFrame requires `face` (face EntityRef, face Selection, or selector string)', { hint: 'faceFrame 需要 { on, face, xAxis?, flip? }：传 host 形状与 cad.face(shape, ...) 的面引用。' })
  }
  const kernel = getBrepApi()
  const handle = resolveFaceHandle(kernel, params.on, params.face as FaceSelector, 'faceFrame.face')
  let surfaceType = ''
  try { surfaceType = kernel.surfaceType(handle) } catch { /* best effort */ }
  if (surfaceType && surfaceType !== 'plane') {
    throw faijsError('E_FACE_FRAME_NOT_PLANAR', `faceFrame requires a planar face, got surfaceType="${surfaceType}" — use cad.sketchOnSurface for curved faces`, { hint: 'faceFrame 只支持平面面：非平面面请改用 cad.sketchOnSurface 等方式。' })
  }
  let center: V3 | undefined
  try {
    const c = kernel.surfaceCenterOfMass(handle)
    if (Number.isFinite(c.x) && Number.isFinite(c.y) && Number.isFinite(c.z)) center = v3(c.x, c.y, c.z)
  } catch { /* fall through */ }
  let normal: V3 | undefined
  try {
    const uv = kernel.uvBounds(handle)
    const n = kernel.surfaceNormal(handle, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2)
    normal = normalize(v3(n.x, n.y, n.z))
  } catch { /* fall through */ }
  if (!center || !normal) {
    throw faijsError('E_FACE_FRAME_NO_GEOMETRY', 'faceFrame could not read the face center/normal', { hint: 'faceFrame 无法读取面的中心/法向：确认面引用有效且几何非退化。' })
  }

  let xAxis: V3
  if (params.xAxis !== undefined) {
    const ref = toVec3(params.xAxis)
    const refV = v3(ref.x, ref.y, ref.z)
    const d = dot(refV, normal)
    const proj = v3(refV[0] - d * normal[0], refV[1] - d * normal[1], refV[2] - d * normal[2])
    const n = normalize(proj)
    if (!n) {
      throw faijsError('E_FACE_FRAME_XAXIS_PARALLEL', `xAxis reference (${refV.join(', ')}) is parallel to the face normal (${normal.join(', ')}) — give an in-plane direction`, { hint: 'faceFrame 的 xAxis 参考方向不能与面法向平行；改传一个位于面内的方向。' })
    }
    xAxis = n
  } else {
    // Pick the world axis least aligned with the normal and project it into the plane.
    const ax = Math.abs(normal[0]), ay = Math.abs(normal[1]), az = Math.abs(normal[2])
    const cand: V3 = ax <= ay && ax <= az ? [1, 0, 0] : ay <= az ? [0, 1, 0] : [0, 0, 1]
    const d = dot(cand, normal)
    const proj = v3(cand[0] - d * normal[0], cand[1] - d * normal[1], cand[2] - d * normal[2])
    const n = normalize(proj)
    if (!n) throw faijsError('E_FACE_FRAME_XAXIS_PARALLEL', 'failed to derive an in-plane X axis from the face normal', { hint: 'faceFrame 的 xAxis 参考方向不能与面法向平行；改传一个位于面内的方向。' })
    xAxis = n
  }

  let n = normal
  if (params.flip === true) n = v3(-n[0], -n[1], -n[2])
  const yAxis = normalize(cross(n, xAxis))
  if (!yAxis) throw faijsError('E_FACE_FRAME_XAXIS_PARALLEL', 'xAxis is parallel to the face normal', { hint: 'faceFrame 的 xAxis 参考方向不能与面法向平行；改传一个位于面内的方向。' })
  return { origin: center, normal: n, xAxis, yAxis }
}

export type { FaceTopoRef }