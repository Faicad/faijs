/**
 * extra/split-math — 分割的纯数学部分（法向基底、包围盒对角线、分离位移）。
 *
 * 归属：**两侧共用**。BREP 的 `fai_split` op 与 mesh 的 split 实现必须用同一份公式，
 * 否则「按包围盒 2% 分开」这类相对位移会在两侧各长一份实现并慢慢漂移。
 *
 * 本文件只做向量/标量运算，不 import 任何几何引擎（`mesh/**`、`brep/**`、`sdf/**`）。
 */

import type { Vec3 } from '../shape/types'

/**
 * Compute the in-plane basis for a cutting plane from its normal.
 *
 * Euler XYZ decomposition is recovered from the normal, then the rz rotation
 * is applied.
 *
 * normal = [sin(ry), -sin(rx)*cos(ry), cos(rx)*cos(ry)]
 *   ry = asin(normal[0])
 *   rx = atan2(-normal[1], normal[2])  (when cos(ry) !== 0)
 * @param normal - cutting-plane unit normal.
 * @param inPlaneAngle - in-plane rotation about the normal, in degrees.
 * @returns the in-plane width and depth directions.
 */
export function computeBasisFromNormal(
  normal: Vec3,
  inPlaneAngle: number,
): { widthDir: Vec3; depthDir: Vec3 } {
  const sinRy = Math.max(-1, Math.min(1, normal[0]))
  const ry = Math.asin(sinRy)
  const cosRy = Math.cos(ry)

  let rx: number
  if (Math.abs(cosRy) < 1e-10) {
    // 万向锁：ry = ±90°，rx 与 rz 耦合，设 rx = 0
    rx = 0
  } else {
    rx = Math.atan2(-normal[1], normal[2])
  }

  const rz = (inPlaneAngle * Math.PI) / 180

  // R = RX(rx) · RY(ry)（不含 rz 的部分）
  // widthDir = R · (cos(rz), sin(rz), 0)
  // depthDir = R · (-sin(rz), cos(rz), 0)
  const cr = Math.cos(ry), sr = Math.sin(ry)
  const cx = Math.cos(rx), sx = Math.sin(rx)
  const cosRz = Math.cos(rz), sinRz = Math.sin(rz)

  const widthDir: Vec3 = [
    cr * cosRz,
    sx * sr * cosRz + cx * sinRz,
    -cx * sr * cosRz + sx * sinRz,
  ]

  const depthDir: Vec3 = [
    -cr * sinRz,
    -sx * sr * sinRz + cx * cosRz,
    cx * sr * sinRz + sx * cosRz,
  ]

  return { widthDir, depthDir }
}

/**
 * 包围盒对角线长度（`bboxSize` 三分量的欧氏长度）。
 *
 * 是 separationRatio 的乘数基准 —— 抽成一个导出函数是为了让 brep 路径与 mesh
 * 路径用同一份公式，避免「按环绕盒 2%」这类相对位移在两侧各自长出一份实现。
 * @param bboxSize - 包围盒三边尺寸。
 * @returns 对角线长度。
 */
export function bboxDiagonal(bboxSize: Vec3): number {
  return Math.sqrt(bboxSize[0] * bboxSize[0] + bboxSize[1] * bboxSize[1] + bboxSize[2] * bboxSize[2])
}

/** separationOffset 需要的参数子集（`separationRatio` / `separation`）。 */
export interface SeparationParamSource {
  separationRatio?: number
  separation?: number
}

/**
 * 分割后的**单侧**位移量 V：front 沿法向正侧移 +V，back 移 −V。
 *
 * 由调用方给出的两部分相加（都缺省 0 ⇒ 不分开）：
 *   `V = separationRatio * diagonal(bboxSize) + separation`
 *
 * 比例项的基准（bbox 对角线）留在本层换算是刻意的：宿主要算它得先知道 bbox 尺寸，
 * 而某些宿主入口（小程序 toolSeedValues）压根不预填 —— 让调用方只报比率，
 * 基准由本层从 `bboxSize`（缺失时从输入几何推导）取。
 *
 * @param input - 分离参数来源（`separationRatio` / `separation`）。
 * @param bboxSize - 包围盒尺寸（比例项的乘数基准）。
 * @returns 单侧位移量；0 表示不分开。
 */
export function separationOffset(
  input: SeparationParamSource,
  bboxSize: Vec3,
): number {
  const ratio = typeof input.separationRatio === 'number' ? input.separationRatio : 0
  const absolute = typeof input.separation === 'number' ? input.separation : 0
  return ratio * bboxDiagonal(bboxSize) + absolute
}