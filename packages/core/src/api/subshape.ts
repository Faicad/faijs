/**
 * api subshape — OCCT-only FreeCAD 序号子形状查询：按 FreeCAD 同名拓扑序号取单条边 / 单张面 / 单个顶点
 *
 * 脚本面通过 OCCT 专属命名空间调用（`occt.faceN(shape, n)` / `occt.edgeN(shape, n)` / `occt.vertexN(shape, n)`），
 * TS 库面从 `@faicad/faijs/api` 具名导入（`faceN` / `edgeN` / `vertexN`）。
 * 本模块返回独立的几何子 `Shape`（空 mesh 载荷 + 子句柄），供接收几何 Shape 形参的算子
 * （如 `fillSurface` 的 `supportFace`）使用。建模 op 的拓扑实体槽（`fillet`/`chamfer`/
 * `shell`/`draft` 等）不接受独立几何子 Shape，请改用选择器字符串或 `cad.edge` / `cad.face` / `cad.faces` 返回的 `EntityRef` / `Selection`。
 *
 * 序号语义：1 起始，与 FreeCAD 的 `EdgeN` / `FaceN` / `VertexN` 同序号——
 * 即 `getSubShapes(handle, kind)[n - 1]`，由内核（OCCT `TopExp::MapShapes`）枚举序权威决定，
 * 不维护独立映射表。
 */

import { getBrepApi } from '../brep/handle-bridge'
import type { BrepHandle, BrepSubShapeType } from '../brep/engine/types'
import type { Shape } from '../shape/types'
import type { CurveShape } from '../shape'
import { brepOf, fromBrep, fromBrepCurve } from '../shape'
import { faijsError } from './faijs-error'

type SubShapeKind = Extract<BrepSubShapeType, 'edge' | 'face' | 'vertex'>

/** An empty mesh payload for shapes that only carry a BREP handle. */
const EMPTY_MESH: Shape = { positions: new Float32Array(0), indices: new Uint32Array(0) }

/**
 * 取 shape 的第 n 个子形状句柄（kind 由调用方固定，n 为 1 起始序号）。
 *
 * 校验顺序固定（静态错误码，不依赖内核状态）：
 * 1. n 必须是有限整数且 >= 1 → `E_SUBSHAPE_BAD_ORDINAL`
 * 2. shape 必须携带 BREP 句柄 → `E_SUBSHAPE_NO_BREP`
 * 3. n <= 子形状数量 → `E_SUBSHAPE_OUT_OF_RANGE`（message 含 kind / 请求 n / 有效范围）
 */
function nthSubShape(shape: Shape, n: number, kind: SubShapeKind, op: string): BrepHandle {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) {
    throw faijsError('E_SUBSHAPE_BAD_ORDINAL', `${op}: ordinal must be an integer >= 1 (got ${String(n)})`, {
      op,
      hint: `${op} 的序号是 1 起始整数（等于 FreeCAD 的 ${kind === 'edge' ? 'EdgeN' : kind === 'face' ? 'FaceN' : 'VertexN'}）。`,
    })
  }
  const handle = brepOf(shape) as BrepHandle | undefined
  if (handle === undefined) {
    throw faijsError('E_SUBSHAPE_NO_BREP', `${op}: shape has no BREP handle (mesh-only shape)`, {
      op,
      hint: `${op} 只接受携带 BREP 句柄的形状（cad 建模产物 / cad.import_brep），不接受纯网格。`,
    })
  }
  const list = getBrepApi().getSubShapes(handle, kind)
  if (n > list.length) {
    throw faijsError('E_SUBSHAPE_OUT_OF_RANGE', `${op}: ${kind} ordinal ${n} out of range [1, ${list.length}]`, {
      op,
      hint: `${op} 的序号超出该形状的 ${kind} 数量（有效范围 [1, ${list.length}]）。`,
    })
  }
  return list[n - 1]!
}

/**
 * 返回 shape 的第 n 条边（1 起始；n 与 FreeCAD 的 `EdgeN` 同序号）。仅支持 OCCT 内核；脚本面调用形态为 `occt.edgeN(shape, n)`。
 *
 * @param shape - 携带 BREP 句柄的 faijs Shape。
 * @param n - 边序号（1 起始，等于 FreeCAD 的 `EdgeN`）。
 * @returns 该边的几何 Edge Shape（空 mesh 载荷 + 子句柄），供几何形参用途；拓扑槽请用选择器字符串或 `EntityRef` / `Selection`。
 * @example
 * const edgeShape = occt.edgeN(part, 1)
 */
export function edgeN(shape: Shape, n: number): CurveShape {
  const sub = nthSubShape(shape, n, 'edge', 'edgeN')
  return fromBrepCurve(EMPTY_MESH, { solid: sub })
}

/**
 * 返回 shape 的第 n 张面（1 起始；n 与 FreeCAD 的 `FaceN` 同序号）。仅支持 OCCT 内核；脚本面调用形态为 `occt.faceN(shape, n)`。
 *
 * @param shape - 携带 BREP 句柄的 faijs Shape。
 * @param n - 面序号（1 起始，等于 FreeCAD 的 `FaceN`）。
 * @returns 该面的 Face Shape（空 mesh 载荷 + 子句柄），可作 `fillSurface` 的 `supportFace` 等几何形参用途。
 * @example
 * const faceShape = occt.faceN(part, 1)
 */
export function faceN(shape: Shape, n: number): Shape {
  const sub = nthSubShape(shape, n, 'face', 'faceN')
  return fromBrep(EMPTY_MESH, { solid: sub })
}

/**
 * 返回 shape 的第 n 个顶点（1 起始；n 与 FreeCAD 的 `VertexN` 同序号）。仅支持 OCCT 内核；脚本面调用形态为 `occt.vertexN(shape, n)`。
 *
 * @param shape - 携带 BREP 句柄的 faijs Shape。
 * @param n - 顶点序号（1 起始，等于 FreeCAD 的 `VertexN`）。
 * @returns 该顶点的 Vertex Shape（空 mesh 载荷 + 子句柄），供几何形参用途。
 * @example
 * const vertexShape = occt.vertexN(part, 1)
 */
export function vertexN(shape: Shape, n: number): Shape {
  const sub = nthSubShape(shape, n, 'vertex', 'vertexN')
  return fromBrep(EMPTY_MESH, { solid: sub })
}
