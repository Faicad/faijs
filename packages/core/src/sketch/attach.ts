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
      // KERNEL: Folding requires two flat faces and computes a fold angle.
      // For now, if flatFace is available, use it; otherwise throw.
      if (!support.flatFace) throw new Error('E_ATTACH_INSUFFICIENT: Folding requires flatFace (full impl needs two faces)')
      return frameFromZ(support.flatFace.center, support.flatFace.normal)
    }
  }
}

/** Dot product of two 3D vectors. */
function dot(a: [number, number, number], b: [number, number, number]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
