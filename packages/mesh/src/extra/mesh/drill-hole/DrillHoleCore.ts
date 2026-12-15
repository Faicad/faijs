import { Vec3, Mat4, Quat, Box3 } from '@faicad/faijs/math3d'
import type { Shape } from '@faicad/faijs/shape/types'
import { makeScrew } from '../../../mesh/primitives/screw'
import { getScrewSpec } from '@faicad/faijs/primitives/screw/screw-db'
import {
  computeBoolean,
  geoToManifoldMesh,
  manifoldMeshToGeo,
} from '../../../boolean/csg-backend'
import { deriveNormals } from '@faicad/faijs/display/deriveNormals'
import type { ManifoldMeshData } from '../../../boolean/csg-backend'
import { cylinderGeometry } from '../../../mesh/meshdata/parametric'
import { transformShape, translateShape } from '../../../mesh/meshdata/ops'
import type { DrillDirection, DrillHoleParams } from './drill-types'

/** Rotation matrix: +90° around X — converts Y-up vertex data to Z-up. */
const ROT_Y_TO_Z = new Mat4().makeRotationX(Math.PI / 2)

/**
 * 建模螺纹（`holeType:'screw'`）遇到管螺纹时的统一报错文本。
 *
 * 理由：锥管牙型（1:16 锥度）未实现，且 `makeScrew`/`getScrewSpec` 只认
 * metric/imperial（未知制式会静默落进 imperial 表）——静默降级比报错危险。
 */
const PIPE_MODELED_SCREW_MSG =
  "[drill-hole] 管螺纹（screwSystem:'pipe'）不支持 holeType:'screw'：锥管牙型（1:16 锥度）未实现，"
  + "改用 holeType:'tapped'（几何只钻底孔，螺纹由 PMI 表达）。"

/**
 * Build a Z-up hole geometry centered on the origin, with the axial direction
 * along Z.
 *
 * - simple: CylinderGeometry rotated to Z-up
 * - tapped: **与 simple 相同**——攻丝孔的实体几何只有底孔，螺纹信息进 PMI
 * - screw: makeScrew() already returns Z-up
 *
 * Tolerance is applied as a radial expansion (tolerance/2 on radius).
 *
 * @param params - drill-hole parameters (type, diameter, screw details, tolerance).
 * @param height - axial length of the hole in millimeters.
 * @returns the hole geometry as a Z-up Shape.
 */
export function buildHoleGeometry(
  params: DrillHoleParams,
  height: number,
): Shape {
  const toleranceRadius = params.tolerance / 2

  // ── simple / tapped: CylinderGeometry → rotate to Z-up ──
  // tapped 走这条分支是**契约**：攻丝孔的几何只有底孔（Φd × depth），
  // 螺纹不切牙——螺纹由 PmiThreadHole 标注表达（用户原则见方案 §2）。
  if (params.holeType === 'simple' || params.holeType === 'tapped') {
    const r = params.diameter / 2 + toleranceRadius
    const geo = cylinderGeometry(r, r, height, 32)
    return transformShape(geo, ROT_Y_TO_Z)
  }

  // ── screw: makeScrew() already returns Z-up ──
  if (params.holeType === 'screw') {
    // 管螺纹只支持 tapped：锥管牙型（1:16 锥度）未实现，且 makeScrew 只认
    // metric/imperial（未知制式会静默落进 imperial 表）——宁可报错。
    if (params.screwSystem === 'pipe') throw new Error(PIPE_MODELED_SCREW_MSG)
    let geo: Shape = makeScrew({
      system: params.screwSystem,
      specIdx: params.screwSpecIdx,
      thread: params.screwThread,
      pitchCustom: 0,
      length: height,
      head: params.screwHead,
      nRad: 32,
    })

    // Center the screw on origin. makeScrew extends from Z=0 to Z=height
    // for the body, plus headHeight = spec.dia for the head (if present).
    // The total length = height + headHeight, so center by half that.
    const spec = getScrewSpec(params.screwSystem, params.screwSpecIdx)
    const headHeight = params.screwHead !== 'none' ? spec.dia : 0
    const totalLength = height + headHeight
    geo = translateShape(geo, 0, 0, -totalLength / 2)

    // For screw with head: makeScrew places the head at the +Z end (top of
    // the screw), but for a drill hole the head must be at the -Z end — the
    // entry point at the surface. Reflect Z to put the head at the entry side,
    // and reverse triangle winding to maintain correct normals.
    if (params.screwHead !== 'none') {
      const pos = geo.positions
      for (let i = 2; i < pos.length; i += 3) {
        pos[i] = -pos[i]
      }

      // Fix winding order: reflection flips triangle orientation
      const arr = geo.indices
      for (let i = 0; i < arr.length; i += 3) {
        const tmp = arr[i + 1]
        arr[i + 1] = arr[i + 2]
        arr[i + 2] = tmp
      }
    }

    // Apply tolerance: scale radially (X and Y in Z-up space)
    const baseRadius = spec.dia / 2
    if (toleranceRadius > 0 && baseRadius > 0) {
      const scale = 1 + toleranceRadius / baseRadius
      const scaleMatrix = new Mat4().makeScale(scale, scale, 1)
      geo = transformShape(geo, scaleMatrix)
    }
    return geo
  }

  // Fallback (should not reach)
  const geo = cylinderGeometry(params.diameter / 2, params.diameter / 2, height, 32)
  return transformShape(geo, ROT_Y_TO_Z)
}

/**
 * Compute the through-hole height by raycasting against the target mesh's
 * bounding box. Returns { height, center } so the cylinder exactly spans the
 * model thickness along the drill direction, without extending outside.
 *
 * @param position - world-space position of the hole entry point.
 * @param direction - the drill direction (normalized internally).
 * @param bbox - world-space bounding box of the target mesh.
 * @returns the height and world-space center of the through hole.
 */
export function computeThroughHoleDimensions(
  position: Vec3,
  direction: Vec3,
  bbox: Box3,
): { height: number; center: Vec3 } {
  const dir = direction.clone().normalize()

  // Manual slab-method intersection: compute distances along dir to bbox entry/exit.
  // This handles edge cases where position is exactly on the bbox boundary
  // (Ray.intersectBox returns null in those cases).
  const p = position
  const d = dir
  let tNear = -Infinity
  let tFar = Infinity

  // X slab
  if (Math.abs(d.x) > 1e-12) {
    const t1 = (bbox.min.x - p.x) / d.x
    const t2 = (bbox.max.x - p.x) / d.x
    tNear = Math.max(tNear, Math.min(t1, t2))
    tFar = Math.min(tFar, Math.max(t1, t2))
  } else if (p.x < bbox.min.x || p.x > bbox.max.x) {
    // Parallel to X slab and outside — no intersection
    return { height: 0, center: position.clone() }
  }

  // Y slab
  if (Math.abs(d.y) > 1e-12) {
    const t1 = (bbox.min.y - p.y) / d.y
    const t2 = (bbox.max.y - p.y) / d.y
    tNear = Math.max(tNear, Math.min(t1, t2))
    tFar = Math.min(tFar, Math.max(t1, t2))
  } else if (p.y < bbox.min.y || p.y > bbox.max.y) {
    return { height: 0, center: position.clone() }
  }

  // Z slab
  if (Math.abs(d.z) > 1e-12) {
    const t1 = (bbox.min.z - p.z) / d.z
    const t2 = (bbox.max.z - p.z) / d.z
    tNear = Math.max(tNear, Math.min(t1, t2))
    tFar = Math.min(tFar, Math.max(t1, t2))
  } else if (p.z < bbox.min.z || p.z > bbox.max.z) {
    return { height: 0, center: position.clone() }
  }

  // Clamp: if position is inside or on boundary, tNear <= 0 <= tFar
  // Forward distance = tFar (exit point along +dir)
  // Backward distance = -tNear (exit point along -dir, i.e. behind us)
  const forwardDist = tFar > 0 ? tFar : 0
  const backwardDist = tNear < 0 ? -tNear : 0

  const height = forwardDist + backwardDist
  const center = position.clone()
    .add(dir.clone().multiplyScalar((forwardDist - backwardDist) / 2))

  return { height, center }
}

/**
 * Compute the blind-hole center: the hole entry is at the click point,
 * the hole extends inward by `depth`. The cylinder center is at
 * position + direction * (depth / 2).
 *
 * @param position - world-space hole entry point.
 * @param direction - the drill direction (normalized internally).
 * @param depth - blind-hole depth in millimeters.
 * @returns the world-space cylinder center.
 */
export function computeBlindHoleCenter(
  position: Vec3,
  direction: Vec3,
  depth: number,
): Vec3 {
  return position.clone().add(direction.clone().normalize().multiplyScalar(depth / 2))
}

/**
 * Orient and position a Z-up hole geometry (axial along Z) to world space.
 * Returns a new geometry with the transform baked in.
 *
 * @param geo - Z-up hole geometry centered on the origin.
 * @param direction - world-space axis the hole should point along.
 * @param center - world-space position of the hole center.
 * @returns a transformed clone of the input geometry.
 */
export function positionHoleGeometry(
  geo: Shape,
  direction: Vec3,
  center: Vec3,
): Shape {
  // Rotate Z axis to direction
  const quat = new Quat().setFromUnitVectors(
    new Vec3(0, 0, 1),
    direction.clone().normalize(),
  )
  const rotMatrix = new Mat4().makeRotationFromQuaternion(quat)
  let result = transformShape(geo, rotMatrix)
  // Translate to center
  result = translateShape(result, center.x, center.y, center.z)
  return result
}

/**
 * Resolve the drill direction based on params.direction and the face normal.
 *
 * - 'normal': inward direction = negated face normal
 * - 'x'/'y'/'z': axis-aligned, flipped to point INTO the material
 *   (i.e. opposite to the face normal)
 *
 * @param direction - requested drill-direction reference.
 * @param faceNormal - face normal at the drill position.
 * @returns the resolved unit drill direction.
 */
export function resolveDrillDirection(
  direction: DrillDirection,
  faceNormal: Vec3,
): Vec3 {
  if (direction === 'normal') {
    return faceNormal.clone().negate().normalize()
  }

  // Axis-aligned direction
  const axisDir = new Vec3(
    direction === 'x' ? 1 : 0,
    direction === 'y' ? 1 : 0,
    direction === 'z' ? 1 : 0,
  )

  // Flip to point INTO the material (opposite to face normal)
  if (axisDir.dot(faceNormal) > 0) {
    axisDir.negate()
  }
  return axisDir
}

/**
 * Drill a hole into a mesh in world space, returning the resulting
 * geometry in the mesh's local space.
 *
 * @param target - the target mesh-like object with geometry and world matrix.
 * @param params - drill-hole parameters.
 * @param position - world-space hole entry point.
 * @param faceNormal - world-space normal of the face at the entry point.
 * @returns the drilled geometry in mesh-local space.
 */
export async function executeDrillHole(
  target: { geometry: Shape; matrixWorld: Mat4 },
  params: DrillHoleParams,
  position: Vec3,
  faceNormal: Vec3,
): Promise<Shape> {
  return executeDrillHoleOnGeometry(
    target.geometry,
    target.matrixWorld,
    params,
    position,
    faceNormal,
  )
}

/**
 * Core drill computation that accepts geometry + world matrix directly.
 *
 * This avoids the need to temporarily swap mesh.geometry when the mesh
 * currently has a preview geometry on it. Callers that have the G0 geometry
 * in a separate Shape can use this directly.
 *
 * @param sourceGeometry - the base geometry to drill (mesh-local space).
 * @param worldMatrix - world transform of the source geometry.
 * @param params - drill-hole parameters.
 * @param position - world-space hole entry point.
 * @param faceNormal - world-space face normal at the entry point.
 * @returns the drilled geometry, transformed back into mesh-local space.
 */
export async function executeDrillHoleOnGeometry(
  sourceGeometry: Shape,
  worldMatrix: Mat4,
  params: DrillHoleParams,
  position: Vec3,
  faceNormal: Vec3,
): Promise<Shape> {
  // 1. Compute drill direction based on params.direction
  const direction = resolveDrillDirection(params.direction, faceNormal)

  // 2. Compute bbox from the source geometry (in world space)
  const bbox = new Box3()
  const v = new Vec3()
  for (let i = 0; i < sourceGeometry.positions.length; i += 3) {
    v.set(sourceGeometry.positions[i], sourceGeometry.positions[i + 1], sourceGeometry.positions[i + 2])
    v.applyMatrix4(worldMatrix)
    bbox.expandByPoint(v)
  }
  const bboxSize = bbox.getSize(new Vec3())
  const bboxMax = Math.max(bboxSize.x, bboxSize.y, bboxSize.z)

  // 3. Clamp depth to valid range: [0, bboxMax]
  const safeDepth = Math.max(0, Math.min(params.depth, bboxMax))

  // 4. Compute hole height and center
  let holeHeight: number
  let holeCenter: Vec3

  if (safeDepth === 0) {
    // Through hole: clip to bbox
    const dims = computeThroughHoleDimensions(position, direction, bbox)
    // Add epsilon on both ends for clean CSG cut
    holeHeight = dims.height + 0.2 // 0.1mm each side
    holeCenter = dims.center
  } else {
    // Blind hole
    holeHeight = safeDepth
    holeCenter = computeBlindHoleCenter(position, direction, safeDepth)

    // For screw with head: the geometry is centered at (height + headHeight)/2,
    // so the entry (-totalLength/2) must map to position.  Adjust holeCenter
    // by direction * headHeight/2 to compensate.
    if (params.holeType === 'screw' && params.screwHead !== 'none') {
      // 规格表只有 metric/imperial：管螺纹走到这里必须先拒（见 PIPE_MODELED_SCREW_MSG）。
      if (params.screwSystem === 'pipe') throw new Error(PIPE_MODELED_SCREW_MSG)
      const spec = getScrewSpec(params.screwSystem, params.screwSpecIdx)
      const headHeight = spec.dia
      holeCenter.add(direction.clone().normalize().multiplyScalar(headHeight / 2))
    }
  }

  // 5. Build hole geometry (Z-up, centered on origin)
  const holeGeo = buildHoleGeometry(params, holeHeight)

  // 6. Position hole geometry to world space
  const holeGeoWorld = positionHoleGeometry(holeGeo, direction, holeCenter)

  // 7. Transform source geometry to world space
  const targetGeo = transformShape(sourceGeometry, worldMatrix)

  // 8. Convert to ManifoldMeshData
  const targetManifold: ManifoldMeshData = geoToManifoldMesh(targetGeo)
  const holeManifold: ManifoldMeshData = geoToManifoldMesh(holeGeoWorld)

  // 9. Execute CSG subtract
  const result = await computeBoolean([targetManifold, holeManifold], 'subtract')

  // 10. Convert back to Shape
  const resultGeo = manifoldMeshToGeo(result)

  // 11. Transform back to mesh local space
  const invMatrix = new Mat4().copy(worldMatrix).invert()
  const transformedGeo = transformShape(resultGeo, invMatrix)

  // Derive creased normals on the committed result so sharp edges stay sharp
  // (the old computeVertexNormals() averaged on the welded shared-vertex
  // topology and rounded them off). toCreasedNormals transforms correctly with
  // applyMatrix4 above, but we re-derive to guarantee the final geometry uses
  // the unified creased-normal logic regardless of the manifold output topology.
  const finalGeo = deriveNormals(transformedGeo)

  return finalGeo
}
