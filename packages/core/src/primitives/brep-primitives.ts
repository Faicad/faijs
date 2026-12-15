/**
 * Primitive → CAD 实体转换。
 *
 * @platform occt — 本文件 import occt-kernel（meshReconstruct）：primitive 直接
 *   构造路径绑定 occt 构造函数（makeBox/makeSphere/...），平台原生面调用；
 *   守卫 R1 豁免、R2 无 defineOp 不适用。
 *
 * 将本项目的各种 primitive（cube, sphere, cylinder, cone, wedge, screw）
 * 转换为 OCCT CAD 实体（Solid），并支持导出为 BREP 格式的 STEP 文件。
 *
 * 两条路径：
 *
 * 1. **直接构造路径**（primitive path）：
 *    对于有 OCCT 直接对应的基本体（cube, sphere, cylinder, cone, wedge），
 *    直接调用 OCCT 构造函数（makeBox, makeSphere, makeCylinder, makeCone）
 *    或用 extrude 从 2D 轮廓构造（wedge）。
 *    产出精确 BREP——平面是 PLANE，圆柱面是 CYLINDRICAL_SURFACE，等。
 *
 * 2. **Mesh 重建路径**（mesh path）：
 *    对于无 OCCT 直接对应的复杂形状（screw, text），从 mesh Shape
 *    提取三角网格，经 meshReconstruct.ts 的多阶段愈合管线重建为 Solid。
 *    产出仍为 BREP，但曲面由多个小三角平面近似（faceted）。在本项目里，默认brep模型不包含此类近似的到的模型。
 *
 * 坐标系：本项目 primitive 为 Z-up（经过 ROT_Y_TO_Z 旋转），
 * OCCT 默认也是 Z-up，因此直接对应，无需额外轴转换。
 */


import type { BrepHandle } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'
import type { PrimitiveType } from './types'
import { reconstructSolidFromMesh } from '../occt-kernel/meshReconstruct'
import { ALIGN_BASE, ALIGN_CENTER_ALL, ALIGN_MIN_ALL, anchorShift, resolveAlign } from '../anchor'
import type {
  BoxParams,
  SphereParams,
  CylinderParams,
  ConeParams,
  WedgeParams,
  Shape,
} from '../shape/types'

// ─── 辅助：从 Shape 提取网格数据 ───

/**
 * Extract positions + indices from a Shape for the mesh reconstruction path.
 *
 * @param shape - the source Shape.
 * @returns the extracted positions and indices arrays.
 */
export function extractMeshData(shape: Shape): {
  positions: Float32Array
  indices: Uint32Array
} {
  return { positions: new Float32Array(shape.positions), indices: new Uint32Array(shape.indices) }
}

// ─── 直接构造路径 ───

/** 应用 center 偏移到 OCCT solid（如果有 center 参数）。 */
function applyCenter(kernel: BrepEngineApi, solid: BrepHandle, center?: [number, number, number]): BrepHandle {
  if (!center) return solid
  const translated = kernel.translate(solid, center[0], center[1], center[2])
  kernel.release(solid)
  return translated
}

/**
 * 用 OCCT 直接构造一个长方体 Solid（原 brepjs `box(width, depth, height,
 * {at?, align?, centered?})` 契约，§4.1 A 决策；与 mesh 路径逐点对齐）。
 *
 * 锚点（2026-11-03 起 `at` 与 `align` 正交，解析见 `src/anchor.ts`）：
 * - 默认（无 at、无 align、无 centered）：角点在原点，底面贴地（z∈[0,h]）；
 * - `at`：底面中心落在 at（BASE 语义，与 cylinder/cone 一致）；
 * - `align`：包围盒的哪一侧贴到 at（`min` 角点 / `center` 中心 / `max` 顶面，可逐轴）；
 * - `centered:true` ≡ `align:['center','center','center']`（与 `align` 同给报 `E_ANCHOR_CONFLICT`）。
 * 等价写法：`box(w, d, h)` ≡ `box(w, d, h, { at: [w/2, d/2, 0] })`。
 */
function cubeToCadSolid(kernel: BrepEngineApi, params: BoxParams): BrepHandle {
  const w = params.width
  const d = params.depth
  const h = params.height
  // OCCT makeBoxFromCorners 原生角点在原点 ⇒ nativeMin = (0,0,0)，与 mesh 侧
  // nativeMin = −size/2 代入同一条 shift 公式后包围盒逐点相同。
  const align = resolveAlign({
    op: 'box',
    at: params.at,
    align: params.align,
    centered: params.centered,
    atAlign: ALIGN_BASE,
    nativeAlign: ALIGN_MIN_ALL,
  })
  const [dx, dy, dz] = anchorShift({
    size: [w, d, h],
    nativeMin: [0, 0, 0],
    align,
    at: params.at,
  })
  // 角点实体 (0,0,0)-(w,d,h)，按解析出的锚点整体平移。
  const solid = kernel.makeBoxFromCorners(
    { x: 0, y: 0, z: 0 },
    { x: w, y: d, z: h },
  )
  if (dx !== 0 || dy !== 0 || dz !== 0) {
    const translated = kernel.translate(solid, dx, dy, dz)
    kernel.release(solid)
    return translated
  }
  return solid
}

/**
 * 用 OCCT 直接构造一个球体 Solid。
 *
 * 接收完整 SphereParams：radius 是球体半径，segments 不影响 BREP（仅影响 mesh 离散化）。
 * 锚点：OCCT makeSphere 以原点为球心 ⇒ nativeMin = (−r,−r,−r)；`center`/`at` 是锚点落点，
 * `align` 可把包围盒某一侧贴到该点（球四面对称，故 `center` 与缺省等价）。
 */
function sphereToCadSolid(kernel: BrepEngineApi, params: SphereParams): BrepHandle {
  const r = params.radius
  const align = resolveAlign({
    op: 'sphere',
    at: params.center,
    align: params.align,
    atAlign: ALIGN_CENTER_ALL,
    nativeAlign: ALIGN_CENTER_ALL,
  })
  const [dx, dy, dz] = anchorShift({
    size: [2 * r, 2 * r, 2 * r],
    nativeMin: [-r, -r, -r],
    align,
    at: params.center,
  })
  const solid = kernel.makeSphere(r)
  if (dx !== 0 || dy !== 0 || dz !== 0) {
    const translated = kernel.translate(solid, dx, dy, dz)
    kernel.release(solid)
    return translated
  }
  return solid
}

/**
 * 用 OCCT 直接构造一个圆柱体 Solid（原 brepjs `cylinder(radius, height, {
 * at, align, centered })` 契约，§4.3 A 决策；与 mesh 路径逐点对齐）。
 *
 * 锚点（2026-11-03 起 `at`/`align` 正交，解析见 `src/anchor.ts`）：OCCT makeCylinder
 * 原生从 z=0 沿 +Z 建高、XY 以原点为轴心 ⇒ nativeMin = (−r,−r,0)；
 * `at` 是锚点落点（默认锚点 = 底面轴心，即 BASE 语义）。
 */
function cylinderToCadSolid(kernel: BrepEngineApi, params: CylinderParams): BrepHandle {
  const solid = kernel.makeCylinder(params.radius, params.height)
  const align = resolveAlign({
    op: 'cylinder',
    at: params.at,
    align: params.align,
    centered: params.centered,
    atAlign: ALIGN_BASE,
    nativeAlign: ALIGN_BASE,
  })
  const [dx, dy, dz] = anchorShift({
    size: [2 * params.radius, 2 * params.radius, params.height],
    nativeMin: [-params.radius, -params.radius, 0],
    align,
    at: params.at,
  })
  if (dx !== 0 || dy !== 0 || dz !== 0) {
    const translated = kernel.translate(solid, dx, dy, dz)
    kernel.release(solid)
    return translated
  }
  return solid
}

/**
 * 用 OCCT 直接构造一个圆锥体 Solid（原 brepjs `cone(bottomRadius, topRadius,
 * height, { at, align, centered })` 契约，§4.1 P 决策；与 mesh 路径逐点对齐）。
 *
 * 锚点：OCCT makeCone 原生从 z=0 沿 +Z 建高、XY 以原点为轴心 ⇒ nativeMin = (−r,−r,0)；
 * `at` 是锚点落点（默认锚点 = 底面轴心）。解析与 cylinder 同一套（`src/anchor.ts`）。
 */
function coneToCadSolid(kernel: BrepEngineApi, params: ConeParams): BrepHandle {
  const solid = kernel.makeCone(params.radiusBottom, params.radiusTop, params.height)
  const align = resolveAlign({
    op: 'cone',
    at: params.at,
    align: params.align,
    centered: params.centered,
    atAlign: ALIGN_BASE,
    nativeAlign: ALIGN_BASE,
  })
  const r = Math.max(params.radiusBottom, params.radiusTop)
  const [dx, dy, dz] = anchorShift({
    size: [2 * r, 2 * r, params.height],
    nativeMin: [-r, -r, 0],
    align,
    at: params.at,
  })
  if (dx !== 0 || dy !== 0 || dz !== 0) {
    const translated = kernel.translate(solid, dx, dy, dz)
    kernel.release(solid)
    return translated
  }
  return solid
}

/**
 * 用 OCCT 从 2D 梯形轮廓拉伸构造楔形体 Solid。
 *
 * 支持全参数（width/height/angle/length），向后兼容旧式 { size: number }。
 *
 * 参数（来自 WedgePanel.buildWedgeGeometry）：
 * - 底边宽度 width（沿 Y）
 * - 高度 height（沿 Z）
 * - 底边与斜边的夹角 angleDeg
 * - 拉伸总长 length（沿 X，从 -length/2 到 +length/2）
 *
 * 构造步骤：
 * 1. 在 YZ 平面创建梯形 wire（4 个顶点，4 条边）
 * 2. 从 wire 创建 planar face
 * 3. 沿 X 轴拉伸
 * 4. 平移使 X 方向居中
 */
function wedgeToCadSolid(kernel: BrepEngineApi, params: WedgeParams): BrepHandle {
  const width = params.width                    // 底边长度（沿 Y）
  const height = params.height                  // 梯形高（沿 Z）
  const angleDeg = params.angle                 // 底边与斜边的夹角
  const length = params.length                  // 拉伸总长（沿 X）
  const angleRad = (angleDeg * Math.PI) / 180
  const halfExtrude = length / 2
  const hw = width / 2

  // 上边半宽 = 底边半宽 - 高 / tan(角度)
  const halfTopWidth = Math.max(0, hw - height / Math.tan(angleRad))

  // 在 YZ 平面创建梯形 wire（X=0）。顶边塌缩（halfTopWidth≈0，斜坡已在宽度内到顶）
  // 时退化为三角棱柱——不能再保留零长顶边（两个重合顶点会让 OCCT makeLineEdge
  // 报 CONSTRUCTION_FAILED，即 P23 实测的 wedge 退化参数失败）。
  const edges: BrepHandle[] = []
  if (halfTopWidth > 1e-12) {
    // 梯形：底边 (±hw,0) + 上边 (±halfTopWidth,height)
    edges.push(
      kernel.makeLineEdge({ x: 0, y: -hw, z: 0 }, { x: 0, y: hw, z: 0 }),
      kernel.makeLineEdge({ x: 0, y: hw, z: 0 }, { x: 0, y: halfTopWidth, z: height }),
      kernel.makeLineEdge({ x: 0, y: halfTopWidth, z: height }, { x: 0, y: -halfTopWidth, z: height }),
      kernel.makeLineEdge({ x: 0, y: -halfTopWidth, z: height }, { x: 0, y: -hw, z: 0 }),
    )
  } else {
    // 三角棱柱：(−hw,0) → (hw,0) → (0,height)
    edges.push(
      kernel.makeLineEdge({ x: 0, y: -hw, z: 0 }, { x: 0, y: hw, z: 0 }),
      kernel.makeLineEdge({ x: 0, y: hw, z: 0 }, { x: 0, y: 0, z: height }),
      kernel.makeLineEdge({ x: 0, y: 0, z: height }, { x: 0, y: -hw, z: 0 }),
    )
  }

  const wire = kernel.makeWire(edges)
  const face = kernel.makeFace(wire)
  const extruded = kernel.extrude(face, 2 * halfExtrude, 0, 0)
  // 平移使 X 方向居中
  const centered = kernel.translate(extruded, -halfExtrude, 0, 0)

  // 释放中间句柄
  for (const e of edges) kernel.release(e)
  kernel.release(wire)
  kernel.release(face)
  kernel.release(extruded)

  return applyCenter(kernel, centered, params.center)
}

// ─── 统一入口 ───

/**
 * Conversion result: the CAD solid handle and the construction path used.
 */
export interface PrimitiveToBrepResult {
  /** CAD solid handle (the caller is responsible for releasing it). */
  solid: BrepHandle
  /** The construction path used. */
  path: 'primitive' | 'mesh'
  /** The primitive type. */
  type: PrimitiveType | 'screw' | 'text'
}

/** Union type of the primitive parameter objects. */
export type PrimitiveParams = BoxParams | SphereParams | CylinderParams | ConeParams | WedgeParams

/**
 * 将旧的 size 数字转换为对应类型的完整 params（向后兼容）。
 *
 * - cube: { size: size }
 * - wedge:   { width: size, height: size/2, angle: 60, length: 50 }
 * - sphere:     { radius: size / 2 }
 * - cylinder:   { radius: size / 2, height: size }
 * - cone:       { radiusBottom: size / 2, radiusTop: 0, height: size }
 */
function sizeToParams(type: PrimitiveType | 'screw' | 'text', size: number): PrimitiveParams {
  switch (type) {
    case 'cube':
    case 'box':
      return { width: size, depth: size, height: size }
    case 'sphere':
      return { radius: size / 2 }
    case 'cylinder':
      return { radius: size / 2, height: size }
    case 'cone':
      return { radiusBottom: size / 2, radiusTop: 0, height: size }
    case 'wedge':
      return { width: size, height: size / 2, angle: 60, length: 50 }
    default:
      throw new Error(`sizeToParams does not support primitive type "${type}" (use geometry data)`)
  }
}

/**
 * Convert a project primitive to an OCCT CAD solid.
 *
 * - cube, sphere, cylinder, cone, wedge: constructed directly with OCCT (exact BREP)
 * - screw, text: use the mesh reconstruction path (faceted BREP)
 *
 * @param kernel - the initialized OCCT kernel.
 * @param type - the primitive type.
 * @param params - a full parameter object (BoxParams etc.), or a size number (backwards-compatible, default 20mm).
 * @returns the CAD solid plus path information.
 */
export function primitiveToBrepSolid(
  kernel: BrepEngineApi,
  type: PrimitiveType | 'screw' | 'text',
  params?: PrimitiveParams | number,
): PrimitiveToBrepResult {
  const fullParams = typeof params === 'number' || params === undefined
    ? sizeToParams(type, params ?? 20)
    : params

  switch (type) {
    case 'cube':
    case 'box':
      return { solid: cubeToCadSolid(kernel, fullParams as BoxParams), path: 'primitive', type }

    case 'sphere':
      return { solid: sphereToCadSolid(kernel, fullParams as SphereParams), path: 'primitive', type }

    case 'cylinder':
      return { solid: cylinderToCadSolid(kernel, fullParams as CylinderParams), path: 'primitive', type }

    case 'cone':
      return { solid: coneToCadSolid(kernel, fullParams as ConeParams), path: 'primitive', type }

    case 'wedge':
      return { solid: wedgeToCadSolid(kernel, fullParams as WedgeParams), path: 'primitive', type }

    case 'screw':
    case 'text': {
      // Mesh 重建路径：从 THREE.js 几何体提取网格数据
      // 对于 screw/text，调用方应使用 geometryToBrepSolid
      throw new Error(
        `${type} requires geometry data — use geometryToBrepSolid() instead`,
      )
    }

    default:
      throw new Error(`Unsupported primitive type: ${type}`)
  }
}

/**
 * Create a CAD solid from a Shape via the mesh reconstruction path.
 *
 * Suitable for complex shapes that cannot be constructed directly
 * (screw, text, SVG extrusion, etc.).
 *
 * @param kernel - the initialized OCCT kernel.
 * @param shape - the mesh Shape.
 * @returns the CAD solid plus path information.
 */
export function geometryToBrepSolid(
  kernel: BrepEngineApi,
  shape: Shape,
): PrimitiveToBrepResult {
  const { positions, indices } = extractMeshData(shape)
  const solid = reconstructSolidFromMesh(kernel, positions, indices)
  return { solid, path: 'mesh', type: 'screw' }
}

/**
 * Export a CAD solid as a BREP-format STEP string.
 *
 * OCCT's exportStep produces a standard ISO-10303-21 STEP file using
 * ADVANCED_FACE with exact surfaces (PLANE, CYLINDRICAL_SURFACE, etc.)
 * rather than a faceted representation (POLYGONAL_FACE).
 *
 * @param kernel - the initialized OCCT kernel.
 * @param solid - the CAD solid handle.
 * @returns the STEP file content as a string.
 */
export function brepSolidToStep(kernel: BrepEngineApi, solid: BrepHandle): string {
  return kernel.exportStep(solid)
}

/**
 * Convenience method: convert a primitive directly to a STEP string.
 *
 * Internally calls primitiveToBrepSolid + brepSolidToStep and manages the
 * handle lifecycle automatically.
 *
 * @param kernel - the initialized OCCT kernel.
 * @param type - the primitive type.
 * @param params - a full parameter object, or a size number (backwards-compatible, default 20mm).
 * @returns the STEP file content string plus the path used.
 */
export function primitiveToBrepStep(
  kernel: BrepEngineApi,
  type: PrimitiveType,
  params?: PrimitiveParams | number,
): { step: string; path: 'primitive' | 'mesh' } {
  const result = primitiveToBrepSolid(kernel, type, params)
  try {
    const step = brepSolidToStep(kernel, result.solid)
    return { step, path: result.path }
  } finally {
    kernel.release(result.solid)
  }
}
