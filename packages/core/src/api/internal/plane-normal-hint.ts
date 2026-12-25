/**
 * plane-normal hint — 平面法向提示的变换传播（extrude 缺省方向改造配套）。
 *
 * 背景：`cad.extrude` 的缺省拉伸方向改为「面法向」后，为消除轮廓绕向导致的
 * 符号翻转，`profile` / `sketchOnPlane` 在产物 Shape 上挂 `slot.planeNormal`
 * （产出平面的 zDir）。该提示只在「面」上有意义；当用户先变换（translate /
 * rotate / scale）再拉伸时，提示必须随变换一起走，否则退化为内核 surfaceNormal
 * 的绕向相关结果（实测 box_wires 重建体积偏 4.36%）。
 *
 * 本模块只做法向量的线性部分变换（平移不变、旋转共变、缩放逆置换乘）：
 * - translate：方向不变。
 * - rotate（欧拉 XYZ / 轴角）：与几何同一旋转矩阵。
 * - scale / scale3d：法向按逆置换乘（S⁻ᵀ·n 归一化）；等比正缩放方向不变。
 * - mirror：对镜像平面法向做 Householder 反射。
 *
 * @module
 */
import { Mat4, Euler, Quat } from '../../math3d'
import type { Vec3 } from '../../shape/types'

/** 3×4 行主序矩阵的线性部分作用于向量（列向量约定 p' = M·p）。 */
function applyLinear3(n: readonly number[], m12: number[]): Vec3 | undefined {
  const x = n[0]
  const y = n[1]
  const z = n[2]
  const rx = m12[0] * x + m12[1] * y + m12[2] * z
  const ry = m12[4] * x + m12[5] * y + m12[6] * z
  const rz = m12[8] * x + m12[9] * y + m12[10] * z
  return normalize3([rx, ry, rz])
}

/** 归一化 vec3；长度退化返回 undefined。 */
function normalize3(v: readonly number[]): Vec3 | undefined {
  const len = Math.hypot(v[0], v[1], v[2])
  if (!Number.isFinite(len) || len < 1e-12) return undefined
  return [v[0] / len, v[1] / len, v[2] / len]
}

/**
 * 欧拉角（XYZ，弧度）旋转：矩阵与 `brep-ops.rotateBrep` 完全同源（three Mat4/Euler）。
 *
 * @param n - 输入方向。
 * @param anglesRad - XYZ 欧拉角（弧度）。
 * @returns 旋转后的单位方向或 undefined。
 */
export function rotateHintEuler(n: readonly number[], anglesRad: readonly number[]): Vec3 | undefined {
  const e = new Euler(anglesRad[0], anglesRad[1], anglesRad[2])
  const m = new Mat4().makeRotationFromEuler(e)
  const el = m.elements // column-major
  return applyLinear3(n, [
    el[0], el[4], el[8], 0,
    el[1], el[5], el[9], 0,
    el[2], el[6], el[10], 0,
  ])
}

/**
 * 四元数旋转（与 `place` 同源）：与几何同一旋转矩阵。
 *
 * @param n - 输入方向。
 * @param q - 四元数 `[x, y, z, w]`。
 * @returns 旋转后的单位方向或 undefined。
 */
export function rotateHintQuat(n: readonly number[], q: readonly number[]): Vec3 | undefined {
  const m = new Mat4().makeRotationFromQuaternion(new Quat(q[0], q[1], q[2], q[3]))
  const el = m.elements
  return applyLinear3(n, [
    el[0], el[4], el[8], 0,
    el[1], el[5], el[9], 0,
    el[2], el[6], el[10], 0,
  ])
}

/**
 * 轴角旋转（Rodrigues，与 `topologyFns.rotateBrep` 的 fallback 矩阵同源）。
 *
 * @param n - 输入方向。
 * @param axis - 旋转轴（自动单位化）。
 * @param angleRad - 旋转角（弧度）。
 * @returns 旋转后的单位方向或 undefined。
 */
export function rotateHintAxis(n: readonly number[], axis: readonly number[], angleRad: number): Vec3 | undefined {
  let [ux, uy, uz] = axis
  const alen = Math.hypot(ux, uy, uz)
  if (alen < 1e-12) return undefined
  ux /= alen
  uy /= alen
  uz /= alen
  const theta = angleRad
  const c = Math.cos(theta)
  const s = Math.sin(theta)
  const t = 1 - c
  const x = n[0]
  const y = n[1]
  const z = n[2]
  // v' = v·c + (k×v)·s + k·(k·v)·t
  const kdotv = ux * x + uy * y + uz * z
  const cx = uy * z - uz * y
  const cy = uz * x - ux * z
  const cz = ux * y - uy * x
  return normalize3([
    x * c + cx * s + ux * kdotv * t,
    y * c + cy * s + uy * kdotv * t,
    z * c + cz * s + uz * kdotv * t,
  ])
}

/**
 * 镜像（对平面法向 m 的 Householder 反射 R = I − 2·m̂m̂ᵀ）。
 *
 * @param n - 输入方向。
 * @param normal - 镜像平面法向（自动单位化）。
 * @returns 反射后的单位方向或 undefined。
 */
export function mirrorHint(n: readonly number[], normal: readonly number[]): Vec3 | undefined {
  let [mx, my, mz] = normal
  const mlen = Math.hypot(mx, my, mz)
  if (mlen < 1e-12) return undefined
  mx /= mlen
  my /= mlen
  mz /= mlen
  const dot = mx * n[0] + my * n[1] + mz * n[2]
  return normalize3([
    n[0] - 2 * dot * mx,
    n[1] - 2 * dot * my,
    n[2] - 2 * dot * mz,
  ])
}

/**
 * 缩放（等比或非等比）后的法向：逆置换乘 S⁻ᵀ·n 归一化。
 * 等比正缩放下方向不变（数值上仍走同一公式，容差内一致）。
 *
 * @param n - 输入方向。
 * @param factor - 标量（等比）或 vec3（非等比）。
 * @returns 缩放后的单位方向或 undefined。
 */
export function scaleHint(n: readonly number[], factor: number | readonly number[]): Vec3 | undefined {
  const f = typeof factor === 'number' ? [factor, factor, factor] : factor
  if (!Array.isArray(f) || f.length !== 3 || f.some((q) => !Number.isFinite(q) || Math.abs(q) < 1e-12)) {
    return undefined
  }
  return normalize3([n[0] / f[0], n[1] / f[1], n[2] / f[2]])
}
