/**
 * api surface — 点阵插值 B 样条曲面 + 极点/节点精确 NURBS 曲面，
 * 平台 op：`kernel: 'occt'`（L1 无对应曲面构造成员）。
 *
 * @platform occt — 本文件 import occt-kernel（getOcctKernel 直调原生 bsplineSurface），
 * 守卫①要求平台 import 自证身份。
 *
 * 两类语义严格分开：
 * - `interpolateSurface`：行优先点阵 → B 样条面（走 occt-wasm `bsplineSurface`）；
 * - `surface`：旧名兼容壳，行为与 `interpolateSurface` 相同，已 deprecated。
 *
 * 极点+节点精确构造在 `./nurbs-surface.ts`（`cad.nurbsSurface`），不要与本文件的
 * 点阵入口混用。
 */

import type { Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import { solidToShape } from '../brep/brep-ops'
import { getBrepApi } from '../brep/handle-bridge'
import { fromBrepFace } from '../shape'
import { defineOp } from '../sdk'
import type { Provenance } from '../topology/naming/lineage'
import { getOcctKernel } from '../occt-kernel/occtKernel'
import { FaijsError } from './faijs-error'

/** `cad.interpolateSurface` / `cad.surface` 参数（行优先点阵）。 */
export interface SurfaceOptions {
  /** 行优先点阵（`rows * cols` 个 `[x, y, z]`，按行展开；不是控制极点）。 */
  points: readonly (readonly [number, number, number])[]
  /** 点阵行数（整数 >= 2）。 */
  rows: number
  /** 点阵列数（整数 >= 2）。 */
  cols: number
}

/** `cad.interpolateSurface` 参数别名。 */
export type InterpolateSurfaceOptions = SurfaceOptions

/** 共享 BREP 实现：点阵校验 + occt `bsplineSurface` + 面产物收养。 */
function interpolateSurfaceBrep(opts: SurfaceOptions, op: string, code: string): Shape {
  const { points, rows, cols } = opts ?? ({} as SurfaceOptions)
  if (!Array.isArray(points) || points.length === 0) {
    throw new FaijsError(`E_${code}_NO_POINTS`, `E_${code}_NO_POINTS: ${op} requires a non-empty point grid`, { hint: '曲面点阵不能为空：按 rows×cols 提供非空点集。' })
  }
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 2 || cols < 2) {
    throw new FaijsError(`E_${code}_BAD_SHAPE`, `E_${code}_BAD_SHAPE: ${op}.rows / ${op}.cols must be integers >= 2`, { hint: 'rows/cols 必须是 >= 2 的整数。' })
  }
  if (points.length !== rows * cols) {
    throw new FaijsError(`E_${code}_POINT_COUNT`,
      `E_${code}_POINT_COUNT: expected rows*cols = ${rows * cols} points, got ${points.length}`,
    { hint: '点数必须等于 rows*cols，补齐或调整 rows/cols。' })
  }
  for (const p of points) {
    if (!Array.isArray(p) || p.length !== 3 || !p.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      throw new FaijsError(`E_${code}_BAD_POINT`, `E_${code}_BAD_POINT: each point must be a finite [x, y, z] triple`, { hint: '每个点必须是有限 [x,y,z] 三元组。' })
    }
  }
  const kernel = getBrepApi()
  const occt = getOcctKernel()
  const handle = occt.bsplineSurface(
    points.map(([x, y, z]) => ({ x, y, z })),
    rows,
    cols,
  ) as unknown as BrepHandle
  return fromBrepFace(solidToShape(kernel, handle), { solid: handle }) as Shape
}

/**
 * 由行优先点阵生成 B 样条曲面（插值/经过点阵路线，不是极点+节点精确构造）。
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name interpolateSurface
 * @note 平台 op：`kernel: 'occt'`（原生 bsplineSurface）；非 occt 引擎执行前报 E_BREP_UNSUPPORTED。
 *       需要极点、权重、节点、重数精确构造曲面时使用 `cad.nurbsSurface`。
 * @returns Shape 曲面（面产物，可作 thicken/sweep 的输入）。
 * @param options - 点阵参数 `{ points, rows, cols }`。type:InterpolateSurfaceOptions required:true
 * @example
 * const s = cad.interpolateSurface({ points: [[-5,-5,0],[5,-5,0],[-5,5,0],[5,5,0]], rows: 2, cols: 2 })
 */
export const interpolateSurface = defineOp({
  name: 'interpolateSurface',
  brep(opts: SurfaceOptions) {
    return interpolateSurfaceBrep(opts, 'interpolateSurface', 'INTERPOLATE_SURFACE')
  },
  kernel: 'occt',
  naming: { kind: 'unmodeled', reason: 'bspline-surface face vocabulary not defined' } as Provenance,
  paramDims: { points: 'length', rows: 'plain', cols: 'plain' },
})

/**
 * 由行优先点阵构造 B 样条曲面（旧入口，兼容壳）。
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name surface
 * @deprecated Use `cad.interpolateSurface({ points, rows, cols })` instead.
 * @note 平台 op：`kernel: 'occt'`；保留旧签名与 `E_SURFACE_*` 错误码，内部转调
 *       `interpolateSurface` 的共享实现。
 * @returns Shape 曲面（面产物）。
 * @param options - 点阵参数 `{ points, rows, cols }`。type:SurfaceOptions required:true
 * @example
 * const s = cad.surface({ points: [[-5,-5,0],[5,-5,0],[-5,5,0],[5,5,0]], rows: 2, cols: 2 })
 */
export const surface = defineOp({
  name: 'surface',
  brep(opts: SurfaceOptions) {
    return interpolateSurfaceBrep(opts, 'surface', 'SURFACE')
  },
  engines: ['occt'],
  deprecated: 'cad.surface is deprecated; use cad.interpolateSurface({ points, rows, cols })',
  naming: { kind: 'unmodeled', reason: 'bspline-surface face vocabulary not defined' } as Provenance,

  paramDims: { rows: 'plain', cols: 'plain' },
})