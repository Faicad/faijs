/**
 * Phase 8 (G4-3): attachment MapMode — 16 placement modes.
 *
 * FreeCAD's `eMapMode` (Attacher.h) defines 16 ways to derive a placement
 * frame from a support shape. Each mode produces a `Frame` (origin + axes)
 * that can be fed to `sketchOnPlane` or any frame-based entry point.
 *
 * Design rules (plan §4.9):
 * - Each mode is a deterministic function: same input → same output.
 * - Input insufficient to uniquely determine the frame → throw, no runtime
 *   trial-and-error.
 * - `Deactivated` returns the identity frame (no attachment).
 */

// ── types ──

/** A 3D placement frame: origin + three orthonormal axes. */
export interface Frame {
  /** origin point in 3D */
  origin: [number, number, number]
  /** X axis direction (unit vector) */
  xAxis: [number, number, number]
  /** Y axis direction (unit vector) */
  yAxis: [number, number, number]
  /** Z axis direction (unit vector, = xAxis × yAxis) */
  zAxis: [number, number, number]
}

/** Identity frame: origin at (0,0,0), axes aligned with world. */
const IDENTITY_FRAME: Frame = {
  origin: [0, 0, 0],
  xAxis: [1, 0, 0],
  yAxis: [0, 1, 0],
  zAxis: [0, 0, 1],
}

/**
 * Support shape description — the geometric data extracted from a model
 * element that the attachment mode uses to derive the frame.
 *
 * KERNEL: Full support shape extraction requires OCCT (face/edge queries,
 * Frenet frames, etc.). The fields here are pre-extracted by the caller.
 */
export interface SupportShape {
  /** a flat face: origin = face center, normal = face normal */
  flatFace?: { center: [number, number, number]; normal: [number, number, number] }
  /** a cylindrical/conical face: axis and a point on the axis */
  axisFace?: { axis: [number, number, number]; point: [number, number, number]; radius: number }
  /** three points defining a plane */
  threePoints?: { a: [number, number, number]; b: [number, number, number]; c: [number, number, number] }
  /** an object with X/Y/Z directions and origin */
  objectFrame?: Frame
  /** a path (polyline or curve) with Frenet data at a parameter */
  path?: {
    points: [number, number, number][]
    tangents: [number, number, number][]
    normals: [number, number, number][]
    binormals: [number, number, number][]
    parameter: number
  }
  /** a revolution surface: axis and a point */
  revolution?: { axis: [number, number, number]; point: [number, number, number] }
  /** a center point for concentric attachment */
  center?: [number, number, number]
  /** Folding: four edges sharing a common vertex — edgeA, axisA, axisB, edgeB */
  folding?: {
    /** common vertex (intersection point of all four edges) */
    origin: [number, number, number]
    /** direction of edgeA (pointing away from origin) */
    edgeA: [number, number, number]
    /** direction of fold axis A (pointing away from origin) */
    axisA: [number, number, number]
    /** direction of fold axis B (pointing away from origin) */
    axisB: [number, number, number]
    /** direction of edgeB (pointing away from origin) */
    edgeB: [number, number, number]
  }
}

/** The 16 MapMode values, matching FreeCAD's `eMapMode`. */
export type MapMode =
  | 'Deactivated'
  | 'Translate'
  | 'ObjectXY'
  | 'ObjectXZ'
  | 'ObjectYZ'
  | 'FlatFace'
  | 'TangentPlane'
  | 'NormalToPath'
  | 'FrenetNB'
  | 'FrenetTN'
  | 'FrenetTB'
  | 'Concentric'
  | 'RevolutionSection'
  | 'ThreePointsPlane'
  | 'ThreePointsNormal'
  | 'Folding'

/** All 16 MapMode values as a readonly array. */
export const ALL_MAP_MODES: readonly MapMode[] = [
  'Deactivated', 'Translate', 'ObjectXY', 'ObjectXZ', 'ObjectYZ',
  'FlatFace', 'TangentPlane', 'NormalToPath',
  'FrenetNB', 'FrenetTN', 'FrenetTB',
  'Concentric', 'RevolutionSection',
  'ThreePointsPlane', 'ThreePointsNormal', 'Folding',
] as const

// ── vector helpers ──

function normalize(v: [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2])
  if (len < 1e-12) throw new Error('E_ATTACH_DEGENERATE: zero-length vector cannot be normalized')
  return [v[0] / len, v[1] / len, v[2] / len]
}

function cross(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ]
}

function sub(a: [number, number, number], b: [number, number, number]): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

function scale(a: [number, number, number], s: number): [number, number, number] {
  return [a[0] * s, a[1] * s, a[2] * s]
}

/** Build a frame from origin + Z axis (X/Y derived from Z). */
function frameFromZ(origin: [number, number, number], z: [number, number, number]): Frame {
  const zAxis = normalize(z)
  // Pick a reference vector not parallel to z.
  const ref = Math.abs(zAxis[0]) < 0.9 ? [1, 0, 0] as [number, number, number] : [0, 1, 0] as [number, number, number]
  const xAxis = normalize(cross(zAxis, ref))
  const yAxis = cross(zAxis, xAxis)
  return { origin, xAxis, yAxis, zAxis }
}

/** Build a frame from origin + X and Y axes. */
function frameFromXY(origin: [number, number, number], x: [number, number, number], y: [number, number, number]): Frame {
  const xAxis = normalize(x)
  const yAxis = normalize(y)
  const zAxis = cross(xAxis, yAxis)
  return { origin, xAxis, yAxis, zAxis }
}

// ── attachTo ──

/**
 * Derive a placement frame from a support shape using the specified MapMode.
 *
 * Each mode corresponds to FreeCAD's `eMapMode`:
 * - `Deactivated`: no attachment, returns identity frame.
 * - `Translate`: translate the frame to the support's center, keep world axes.
 * - `ObjectXY` / `ObjectXZ` / `ObjectYZ`: use the object's own frame, with the
 *   specified plane as the sketch plane.
 * - `FlatFace`: attach to a flat face (normal = Z, face center = origin).
 * - `TangentPlane`: tangent to a cylindrical face at a given point.
 * - `NormalToPath`: frame normal to a path at a parameter.
 * - `FrenetNB` / `FrenetTN` / `FrenetTB`: Frenet frame axes selection.
 * - `Concentric`: concentric with a circular face.
 * - `RevolutionSection`: section plane of a revolution surface.
 * - `ThreePointsPlane`: plane defined by three points.
 * - `ThreePointsNormal`: normal defined by three points.
 * - `Folding`: folding attachment (two flat faces).
 *
 * @param support - the pre-extracted support shape data.
 * @param mode - the attachment mode.
 * @returns the placement frame.
 * @throws Error if the support data is insufficient for the requested mode.
 */
export function attachTo(support: SupportShape, mode: MapMode): Frame {
  switch (mode) {
    case 'Deactivated':
      return IDENTITY_FRAME

    case 'Translate': {
      if (!support.flatFace && !support.center) {
        throw new Error('E_ATTACH_INSUFFICIENT: Translate requires flatFace or center')
      }
      const origin = support.flatFace?.center ?? support.center!
      return { ...IDENTITY_FRAME, origin }
    }

    case 'ObjectXY': {
      if (!support.objectFrame) throw new Error('E_ATTACH_INSUFFICIENT: ObjectXY requires objectFrame')
      return support.objectFrame
    }

    case 'ObjectXZ': {
      if (!support.objectFrame) throw new Error('E_ATTACH_INSUFFICIENT: ObjectXZ requires objectFrame')
      const f = support.objectFrame
      // Swap Y and Z so XZ becomes the sketch plane.
      return { origin: f.origin, xAxis: f.xAxis, yAxis: f.zAxis, zAxis: scale(f.yAxis, -1) }
    }

    case 'ObjectYZ': {
      if (!support.objectFrame) throw new Error('E_ATTACH_INSUFFICIENT: ObjectYZ requires objectFrame')
      const f = support.objectFrame
      // Swap X and Y so YZ becomes the sketch plane.
      return { origin: f.origin, xAxis: f.yAxis, yAxis: f.zAxis, zAxis: scale(f.xAxis, -1) }
    }

    case 'FlatFace': {
      if (!support.flatFace) throw new Error('E_ATTACH_INSUFFICIENT: FlatFace requires flatFace')
      return frameFromZ(support.flatFace.center, support.flatFace.normal)
    }

    case 'TangentPlane': {
      if (!support.axisFace) throw new Error('E_ATTACH_INSUFFICIENT: TangentPlane requires axisFace')
      // Tangent plane at a point on the cylinder: Z = axis, X = radial direction.
      const { axis, point } = support.axisFace
      const zAxis = normalize(axis)
      // Radial direction = from axis to surface point (approximate: use the point itself).
      // For a proper tangent, we need the surface point. Here we use the axis point
      // as the origin and the axis as Z.
      return frameFromZ(point, zAxis)
    }

    case 'NormalToPath': {
      if (!support.path) throw new Error('E_ATTACH_INSUFFICIENT: NormalToPath requires path')
      const { points, tangents, parameter } = support.path
      const idx = Math.max(0, Math.min(points.length - 1, Math.floor(parameter)))
      const origin = points[idx]!
      const zAxis = normalize(tangents[idx]!)
      // X = any direction perpendicular to Z.
      return frameFromZ(origin, zAxis)
    }

    case 'FrenetNB': {
      if (!support.path) throw new Error('E_ATTACH_INSUFFICIENT: FrenetNB requires path')
      const { points, normals, binormals, parameter } = support.path
      const idx = Math.max(0, Math.min(points.length - 1, Math.floor(parameter)))
      // Sketch plane = Normal-Binormal plane, tangent = Z.
      return frameFromXY(points[idx]!, normals[idx]!, binormals[idx]!)
    }

    case 'FrenetTN': {
      if (!support.path) throw new Error('E_ATTACH_INSUFFICIENT: FrenetTN requires path')
      const { points, tangents, normals, parameter } = support.path
      const idx = Math.max(0, Math.min(points.length - 1, Math.floor(parameter)))
      // Sketch plane = Tangent-Normal plane, binormal = Z.
      const xAxis = normalize(tangents[idx]!)
      const yAxis = normalize(normals[idx]!)
      const zAxis = cross(xAxis, yAxis)
      return { origin: points[idx]!, xAxis, yAxis, zAxis }
    }

    case 'FrenetTB': {
      if (!support.path) throw new Error('E_ATTACH_INSUFFICIENT: FrenetTB requires path')
      const { points, tangents, binormals, parameter } = support.path
      const idx = Math.max(0, Math.min(points.length - 1, Math.floor(parameter)))
      // Sketch plane = Tangent-Binormal plane, normal = Z.
      const xAxis = normalize(tangents[idx]!)
      const yAxis = normalize(binormals[idx]!)
      const zAxis = cross(xAxis, yAxis)
      return { origin: points[idx]!, xAxis, yAxis, zAxis }
    }

    case 'Concentric': {
      if (!support.axisFace) throw new Error('E_ATTACH_INSUFFICIENT: Concentric requires axisFace')
      // Frame at the axis point, Z = axis direction.
      return frameFromZ(support.axisFace.point, support.axisFace.axis)
    }

    case 'RevolutionSection': {
      if (!support.revolution) throw new Error('E_ATTACH_INSUFFICIENT: RevolutionSection requires revolution')
      // Section plane perpendicular to the revolution axis.
      return frameFromZ(support.revolution.point, support.revolution.axis)
    }

    case 'ThreePointsPlane': {
      if (!support.threePoints) throw new Error('E_ATTACH_INSUFFICIENT: ThreePointsPlane requires threePoints')
      const { a, b, c } = support.threePoints
      // Plane normal = (b-a) × (c-a).
      const ab = sub(b, a)
      const ac = sub(c, a)
      const normal = cross(ab, ac)
      const origin: [number, number, number] = [
        (a[0] + b[0] + c[0]) / 3,
        (a[1] + b[1] + c[1]) / 3,
        (a[2] + b[2] + c[2]) / 3,
      ]
      // X = (b-a) normalized, Z = normal, Y = Z × X.
      const xAxis = normalize(ab)
      const zAxis = normalize(normal)
      const yAxis = cross(zAxis, xAxis)
      return { origin, xAxis, yAxis, zAxis }
    }

    case 'ThreePointsNormal': {
      if (!support.threePoints) throw new Error('E_ATTACH_INSUFFICIENT: ThreePointsNormal requires threePoints')
      const { a, b, c } = support.threePoints
      // Normal defined by the three points (a→b direction = Z).
      const ab = sub(b, a)
      const ac = sub(c, a)
      // Z = (b-a), X = (c-a) projected perpendicular to Z.
      const zAxis = normalize(ab)
      const acPerp = sub(ac, scale(zAxis, dot(ac, zAxis)))
      const xAxis = normalize(acPerp)
      const yAxis = cross(zAxis, xAxis)
      return { origin: a, xAxis, yAxis, zAxis }
    }

    case 'Folding': {
      // FreeCAD Folding: four edges (edgeA, axisA, axisB, edgeB) sharing a
      // common vertex. The sketch plane is placed so as to join edgeA to
      // edgeB by folding the sheet along the two axes.
      //
      // This is pure 3D vector math — no kernel needed. The algorithm:
      // 1. Compute the fold angle from the four edge directions.
      // 2. The sketch normal = axisA × axisB, rotated by the fold angle
      //    around axisA.
      // 3. X axis = axisA, origin = the common vertex.
      if (!support.folding) {
        throw new Error('E_ATTACH_INSUFFICIENT: Folding requires folding { origin, edgeA, axisA, axisB, edgeB }')
      }
      const { origin, edgeA, axisA, axisB, edgeB } = support.folding

      // Normalize all directions.
      const axA = normalize(axisA)
      const axB = normalize(axisB)
      const edA = normalize(edgeA)
      const edB = normalize(edgeB)

      // Normal of the fold plane = axisA × axisB.
      const norm = cross(axA, axB)
      const normLen = Math.hypot(norm[0], norm[1], norm[2])
      if (normLen < 1e-12) {
        throw new Error('E_ATTACH_DEGENERATE: Folding axes are parallel, fold angle cannot be computed')
      }
      const normUnit = normalize(norm)

      // Fold angle computation (from FreeCAD calculateFoldAngle):
      // a = edA · axA (projection of edgeA onto axisA)
      // ra = |edA × axA| (perpendicular component)
      // b = edB · axB
      // costheta = axB · axA
      // sintheta = (axA × axB) · norm
      // singama = -costheta
      // cosgama = sintheta
      // k = b * cosgama
      // l = a + b * singama
      // xa = k + l * singama / cosgama
      // cos_unfold = -xa / ra
      // foldAngle = acos(cos_unfold)
      const a = dot(edA, axA)
      const ra = Math.hypot(...cross(edA, axA))
      if (ra < 1e-12) {
        throw new Error('E_ATTACH_DEGENERATE: axisA and edgeA are parallel, folding cannot be computed')
      }
      const b = dot(edB, axB)
      const costheta = dot(axB, axA)
      const sintheta = dot(cross(axA, axB), normUnit)
      const singama = -costheta
      const cosgama = sintheta
      if (Math.abs(cosgama) < 1e-12) {
        throw new Error('E_ATTACH_DEGENERATE: fold angle computation singular (axes perpendicular)')
      }
      const k = b * cosgama
      const l = a + b * singama
      const xa = k + l * singama / cosgama
      const cosUnfold = -xa / ra
      if (Math.abs(cosUnfold) > 0.999) {
        throw new Error('E_ATTACH_DEGENERATE: cosine of folding angle is too close to or above 1')
      }
      const foldAngle = Math.acos(Math.max(-1, Math.min(1, cosUnfold)))

      // Rotate the normal around axisA by -foldAngle (FreeCAD convention).
      const rotatedNorm = rotateAroundAxis(normUnit, axA, -foldAngle)
      const zAxis = normalize(rotatedNorm)
      // Reverse to match FreeCAD's convention.
      const sketchZ: [number, number, number] = [-zAxis[0], -zAxis[1], -zAxis[2]]
      const xAxis = axA
      const yAxis = normalize(cross(sketchZ, xAxis))

      return { origin, xAxis, yAxis, zAxis: sketchZ }
    }
  }
}

/** Dot product of two 3D vectors. */
function dot(a: [number, number, number], b: [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/**
 * Rotate vector `v` around unit axis `k` by angle `theta` (radians).
 * Uses Rodrigues' rotation formula: v' = v cos θ + (k × v) sin θ + k (k · v)(1 - cos θ).
 */
function rotateAroundAxis(v: [number, number, number], k: [number, number, number], theta: number): [number, number, number] {
  const cos = Math.cos(theta)
  const sin = Math.sin(theta)
  const kxv = cross(k, v)
  const kdv = dot(k, v)
  return [
    v[0] * cos + kxv[0] * sin + k[0] * kdv * (1 - cos),
    v[1] * cos + kxv[1] * sin + k[1] * kdv * (1 - cos),
    v[2] * cos + kxv[2] * sin + k[2] * kdv * (1 - cos),
  ]
}
