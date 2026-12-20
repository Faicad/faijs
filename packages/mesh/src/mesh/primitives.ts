/**
 * mesh 基本体 API — 从现有纯函数提取的统一接口
 *
 * 提取来源（§5.7）：
 * - box/sphere/cylinder/cone/wedge ← engine/primitives/mesh-primitives.ts (makePrimitiveGeo)
 * - screw ← engine/primitives/screw/screw.ts (makeScrew)
 *
 * `text` / `svgExtrude`（three 的 Shape / ExtrudeGeometry / SVGLoader 链）已随
 * B 组迁到 `core/src/extra` 的 `mesh/primitives.ts`，core 的 mesh 面不再
 * 承载 three 的非基础几何生成链。
 *
 * 所有函数返回 Shape (ManifoldMeshData)：parametric GeoData → geoToManifoldMesh 转换。
 * 坐标系：Z-up、毫米。
 */

import { Mat4 } from '@faicad/faijs/math3d'
import { boxGeometry, cylinderGeometry, coneGeometry, sphereGeometry, type GeoData } from './meshdata/parametric'
import { transformShape, translateShape } from './meshdata/ops'
import { geoToManifoldMesh } from '../boolean/csg-backend'
import type { Shape, BoxParams, SphereParams, CylinderParams, ConeParams, WedgeParams, SdfParams } from '@faicad/faijs/shape/types'
import { clampNRad } from '@faicad/faijs/shape/types'
import { rejectAlignParams, resolvePnt } from '@faicad/faijs/anchor'
import { resolveAnglePair } from '@faicad/faijs/units'

// ── 内部工具 ──

/** GeoData → Shape (ManifoldMeshData)；可选携带面结构元数据。 */
function geoToShape(geo: GeoData, faceRanges?: Shape['faceRanges']): Shape {
  const shape = geoToManifoldMesh(geo) as Shape
  if (faceRanges !== undefined) shape.faceRanges = faceRanges
  return shape
}

/** Y-up → Z-up rotation (rotateX by PI/2), same as three's `makeRotationX(Math.PI / 2)`. */
const ROT_Y_TO_Z = new Mat4().makeRotationX(Math.PI / 2)

// ── 创建 API ──

/**
 * Create a box solid.
 *
 * `box(width, depth, height)` — X=width, Y=depth, Z=height. Placement follows
 * FreeCAD `Part.makeBox`: `pnt` is the **min corner**, so a bare call spans
 * `0..width / 0..depth / 0..height` — the same vertex coordinates the brep chain
 * produces. `segments` is consumed by `clampNRad` when present.
 *
 * @param params - box parameters (width/depth/height, optional pnt/segments).
 * @returns the box shape.
 */
export function box(params: BoxParams): Shape {
  const { width, depth, height } = params
  // boxGeometry(width, height, depth) is Y-up (X=width, Y=height, Z=depth);
  // after the +90° rotateX the dims map to X=width, Y=depth, Z=height.
  const geo = boxGeometry(width, height, depth)
  const rotated = transformShape(geo, ROT_Y_TO_Z)
  rejectAlignParams('box', params as unknown as Record<string, unknown>)
  const pnt = resolvePnt({ op: 'box', pnt: params.pnt, legacy: params.at, legacyName: 'at' })
  // 生成器是 three 系（原点居中）⇒ 换算到契约帧要 +size/2。该换算**只在这一处**发生，
  // 且与 pnt 合并成一次平移：产物即 0..size 再整体落到 pnt。
  const tx = pnt[0] + width / 2
  const ty = pnt[1] + depth / 2
  const tz = pnt[2] + height / 2
  const translated = tx !== 0 || ty !== 0 || tz !== 0
    ? translateShape(rotated, tx, ty, tz)
    : rotated
  // 面结构（P4 面级）：BoxGeometry 12 三角形 = 6 面 × 2，顺序即
  // (+X, −X, +Y, −Y, +Z, −Z)；geoToManifoldMesh 焊接顶点保三角形序，故 faceRanges
  // 与 mesh 三角形同源。面号 = 本链面表行号（仅本执行/本链有效，非跨内核身份）：
  // 0=+X, 1=−X, 2=+Y, 3=−Y, 4=+Z, 5=−Z。setFaceColor 的 faceIds 即此号。
  const faceRanges: Shape['faceRanges'] = [
    { start: 0, count: 2 },
    { start: 2, count: 2 },
    { start: 4, count: 2 },
    { start: 6, count: 2 },
    { start: 8, count: 2 },
    { start: 10, count: 2 },
  ]
  return geoToShape(translated, faceRanges)
}

/**
 * Create a sphere centered at the origin (or the optional `center`).
 *
 * @param params - sphere parameters (radius, optional segments, optional center).
 * @returns the sphere shape.
 */
export function sphere(params: SphereParams): Shape {
  const segs = clampNRad(params.nRad ?? params.segments)
  const geo = sphereGeometry(params.radius, segs, segs)
  const rotated = transformShape(geo, ROT_Y_TO_Z)
  // 球心即原点 ⇒ 生成器帧与契约帧一致，无需换算；`pnt` 直接就是平移量。
  rejectAlignParams('sphere', params as unknown as Record<string, unknown>)
  const pnt = resolvePnt({ op: 'sphere', pnt: params.pnt, legacy: params.center, legacyName: 'center' })
  const [tx, ty, tz] = pnt
  const translated = tx !== 0 || ty !== 0 || tz !== 0
    ? translateShape(rotated, tx, ty, tz)
    : rotated
  return geoToShape(translated)
}

/**
 * Create a cylinder along +Z (`cylinder(radius, height, { at?, centered?,
 * segments? })` brepjs 契约，§4.3 A 决策；与 brep 路径逐点对齐）。
 *
 * 锚点：`at` 是**底面轴心**（BASE）语义（默认 [0,0,0]，底面在原点、+Z 延伸）；
 * `centered:true` 指底面落到 −h/2（无 at 时居中到原点）——与 `at` 同给时以
 * `at` 为中心。`segments` 经 clampNRad 消费（P0 §5）。
 *
 * @param params - cylinder parameters (radius, height, optional at/centered/segments).
 * @returns the cylinder shape.
 */
export function cylinder(params: CylinderParams): Shape {
  const segs = clampNRad(params.nRad ?? params.segments)
  const geo = cylinderGeometry(params.radius, params.radius, params.height, segs)
  const rotated = transformShape(geo, ROT_Y_TO_Z)
  // 生成器 XY 以轴心为原点、轴向 ±h/2（three 默认居中）⇒ 要落成「pnt = 底面轴心」，
  // 平移量是 (pnt.x, pnt.y, pnt.z + h/2)：XY 不加 r（契约里 r 本来就是半径的偏移）。
  rejectAlignParams('cylinder', params as unknown as Record<string, unknown>)
  const pnt = resolvePnt({ op: 'cylinder', pnt: params.pnt, legacy: params.at, legacyName: 'at' })
  const tx = pnt[0]
  const ty = pnt[1]
  const tz = pnt[2] + params.height / 2
  const translated = translateShape(rotated, tx, ty, tz)
  // 面结构（P4 面级）：CylinderGeometry 三角形布局稳定——侧面 2*segs（tri 0..2segs-1）、
  // 顶盖 segs、底盖 segs。面号（本链行号）：0=侧面, 1=顶, 2=底。
  const faceRanges: Shape['faceRanges'] = [
    { start: 0, count: 2 * segs },
    { start: 2 * segs, count: segs },
    { start: 3 * segs, count: segs },
  ]
  return geoToShape(translated, faceRanges)
}

/**
 * Create a cone, or a frustum when the top and bottom radii differ
 * (`cone(bottomRadius, topRadius, height, { at?, centered?, segments? })` brepjs
 * 契约，§4.1 P 决策；与 brep 路径逐点对齐）。
 *
 * 锚点：`at` 是**底面轴心**（BASE）语义（默认 [0,0,0]，底面在原点、+Z 延伸）；
 * `centered:true` 指底面落到 −h/2（无 at 时居中到原点）——与 `at` 同给时以
 * `at` 为中心。`segments` 经 clampNRad 消费（P0 §5）。
 *
 * @param params - cone parameters (radiusBottom, radiusTop, height, optional at/centered/segments).
 * @returns the cone shape.
 */
export function cone(params: ConeParams): Shape {
  const segs = clampNRad(params.nRad ?? params.segments)
  // radiusTop === 0 → 尖锥（coneGeometry 顶点在顶）；其余（含 radiusTop ===
  // radiusBottom 的等径圆柱/圆台）用 cylinderGeometry（radiusTop/bottom 各就各位）。
  let geo: GeoData
  if (params.radiusTop === 0) {
    geo = coneGeometry(Math.max(params.radiusBottom, params.radiusTop), params.height, segs)
  } else {
    geo = cylinderGeometry(params.radiusTop, params.radiusBottom, params.height, segs)
  }
  const rotated = transformShape(geo, ROT_Y_TO_Z)
  // 同 cylinder：生成器 XY 以轴心为原点、轴向 ±h/2 ⇒ 平移量 (pnt.x, pnt.y, pnt.z + h/2)。
  rejectAlignParams('cone', params as unknown as Record<string, unknown>)
  const pnt = resolvePnt({ op: 'cone', pnt: params.pnt, legacy: params.at, legacyName: 'at' })
  const tx = pnt[0]
  const ty = pnt[1]
  const tz = pnt[2] + params.height / 2
  const translated = translateShape(rotated, tx, ty, tz)
  // 面结构（P4 面级）：radiusTop=0 的 ConeGeometry 只有 2 面——侧面（segs 个
  // 三角扇）+ 底盖（segs 个）；radiusTop>0 的圆台 CylinderGeometry 3 面
  // （侧面 2*segs、顶、底，同 cylinder 布局）。面号（本链行号）：0=侧面, 1=底
  // （尖锥）；0=侧面, 1=顶, 2=底（圆台）。
  const faceRanges: Shape['faceRanges'] =
    params.radiusTop === 0
      ? [
          { start: 0, count: segs },
          { start: segs, count: segs },
        ]
      : [
          { start: 0, count: 2 * segs },
          { start: 2 * segs, count: segs },
          { start: 3 * segs, count: segs },
        ]
  return geoToShape(translated, faceRanges)
}

/**
 * Create a wedge (ramp) solid, fully parameterized and Z-up.
 *
 * @param params - wedge parameters (width, height, angleDeg/angleRad mutually exclusive, length, optional center).
 * @returns the wedge shape.
 */
export function wedge(params: WedgeParams): Shape {
  const width = params.width
  const height = params.height
  const length = params.length

  const angleRad = resolveAnglePair(params, 'angle', { required: true, label: 'wedge' })!
  const halfExtrude = length / 2
  const hw = width / 2
  const halfTopWidth = Math.max(0, hw - height / Math.tan(angleRad))
  // 顶边塌缩（斜坡已在宽度内到顶）→ 三角棱柱（与 brep wedge 的退化处理一致，
  // 保证 mesh/brep 同参数 bbox 一致；零面积三角形会破坏 manifold）。
  const degenerate = halfTopWidth <= 1e-12

  const positions = degenerate
    ? new Float32Array([
        -halfExtrude, -hw, 0,
        -halfExtrude,  hw, 0,
        -halfExtrude,   0, height,
         halfExtrude, -hw, 0,
         halfExtrude,  hw, 0,
         halfExtrude,   0, height,
      ])
    : new Float32Array([
        -halfExtrude, -hw, 0,
        -halfExtrude,  hw, 0,
        -halfExtrude,  halfTopWidth, height,
        -halfExtrude, -halfTopWidth, height,
         halfExtrude, -hw, 0,
         halfExtrude,  hw, 0,
         halfExtrude,  halfTopWidth, height,
         halfExtrude, -halfTopWidth, height,
      ])

  const indices = degenerate
    ? new Uint32Array([
        0, 1, 2,  3, 5, 4,
        0, 3, 4,  0, 4, 1,
        0, 2, 5,  0, 5, 3,
        1, 4, 5,  1, 5, 2,
      ])
    : new Uint32Array([
        0, 1, 2,  0, 2, 3,
        4, 6, 5,  4, 7, 6,
        0, 4, 5,  0, 5, 1,
        3, 2, 6,  3, 6, 7,
        0, 3, 7,  0, 7, 4,
        1, 5, 6,  1, 6, 2,
      ])

  const geo: GeoData = { positions, indices }

  const translated = params.center
    ? translateShape(geo, params.center[0], params.center[1], params.center[2])
    : geo
  return geoToShape(translated)
}

/**
 * Create a screw (threaded) geometry.
 *
 * @param params - screw parameters (system, specIdx, thread, length, head, optional pitchCustom and nRad).
 * @returns the screw shape.
 */
export async function screw(params: {
  system: 'metric' | 'imperial'
  specIdx: number
  thread: 'coarse' | 'fine' | 'custom' | 'none'
  pitchCustom?: number
  length: number
  head: 'hex' | 'chc' | 'none'
  nRad?: number
}): Promise<Shape> {
  const { makeScrew } = await import('./primitives/screw')
  const geo = makeScrew({
    system: params.system,
    specIdx: params.specIdx,
    thread: params.thread,
    pitchCustom: params.pitchCustom ?? 0,
    length: params.length,
    head: params.head,
    nRad: clampNRad(params.nRad),
  })
  return geoToShape(geo)
}

/**
 * Create a mesh from SDF (signed distance field) code, sampling the field with
 * marching cubes.
 *
 * @param params - SDF parameters (code, optional bounds, params, resolution).
 * @returns the sampled shape.
 */
export async function sdf(params: SdfParams): Promise<Shape> {
  const { runSdf } = await import('../sdf/sdf-runner')
  const box = params.box ?? [[-10, -10, -10], [10, 10, 10]]
  const bounds: [number, number, number, number, number, number] = [
    box[0][0], box[0][1], box[0][2],
    box[1][0], box[1][1], box[1][2],
  ]
  const mesh = await runSdf(
    params.code,
    params.params ?? {},
    bounds,
    params.resolution ?? 1.0,
  )
  return { positions: mesh.positions, indices: mesh.indices }
}
