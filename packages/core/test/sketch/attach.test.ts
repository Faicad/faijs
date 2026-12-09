/**
 * Phase 8 (G4-3): attachment MapMode tests.
 *
 * Verifies that all 16 attachment modes produce correct frames.
 */
import { describe, it, expect } from 'vitest'
import { attachTo, ALL_MAP_MODES } from '../../src/sketch/attach.js'
import type { SupportShape, Frame } from '../../src/sketch/attach.js'

/** Check that a frame's axes are orthonormal. */
function expectOrthonormal(f: Frame): void {
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
  const len = (a: number[]) => Math.hypot(a[0], a[1], a[2])
  expect(len(f.xAxis)).toBeCloseTo(1, 6)
  expect(len(f.yAxis)).toBeCloseTo(1, 6)
  expect(len(f.zAxis)).toBeCloseTo(1, 6)
  expect(dot(f.xAxis, f.yAxis)).toBeCloseTo(0, 6)
  expect(dot(f.xAxis, f.zAxis)).toBeCloseTo(0, 6)
  expect(dot(f.yAxis, f.zAxis)).toBeCloseTo(0, 6)
}

describe('ALL_MAP_MODES', () => {
  it('has exactly 16 modes', () => {
    expect(ALL_MAP_MODES).toHaveLength(16)
  })
})

describe('attachTo', () => {
  it('Deactivated returns identity frame', () => {
    const f = attachTo({}, 'Deactivated')
    expect(f.origin).toEqual([0, 0, 0])
    expect(f.xAxis).toEqual([1, 0, 0])
    expect(f.yAxis).toEqual([0, 1, 0])
    expect(f.zAxis).toEqual([0, 0, 1])
  })

  it('Translate moves origin to flatFace center', () => {
    const support: SupportShape = {
      flatFace: { center: [5, 10, 3], normal: [0, 0, 1] },
    }
    const f = attachTo(support, 'Translate')
    expect(f.origin).toEqual([5, 10, 3])
    // Axes remain world-aligned.
    expect(f.xAxis).toEqual([1, 0, 0])
  })

  it('ObjectXY returns the object frame', () => {
    const objFrame: Frame = {
      origin: [1, 2, 3],
      xAxis: [1, 0, 0],
      yAxis: [0, 1, 0],
      zAxis: [0, 0, 1],
    }
    const f = attachTo({ objectFrame: objFrame }, 'ObjectXY')
    expect(f).toEqual(objFrame)
  })

  it('ObjectXZ swaps Y and Z', () => {
    const objFrame: Frame = {
      origin: [0, 0, 0],
      xAxis: [1, 0, 0],
      yAxis: [0, 1, 0],
      zAxis: [0, 0, 1],
    }
    const f = attachTo({ objectFrame: objFrame }, 'ObjectXZ')
    expect(f.xAxis).toEqual([1, 0, 0])
    expect(f.yAxis).toEqual([0, 0, 1]) // Z→Y
    expectOrthonormal(f)
  })

  it('ObjectYZ swaps X and Y', () => {
    const objFrame: Frame = {
      origin: [0, 0, 0],
      xAxis: [1, 0, 0],
      yAxis: [0, 1, 0],
      zAxis: [0, 0, 1],
    }
    const f = attachTo({ objectFrame: objFrame }, 'ObjectYZ')
    expect(f.xAxis).toEqual([0, 1, 0]) // Y→X
    expect(f.yAxis).toEqual([0, 0, 1]) // Z→Y
    expectOrthonormal(f)
  })

  it('FlatFace produces frame with Z = face normal', () => {
    const support: SupportShape = {
      flatFace: { center: [5, 5, 0], normal: [0, 0, 1] },
    }
    const f = attachTo(support, 'FlatFace')
    expect(f.origin).toEqual([5, 5, 0])
    expect(f.zAxis).toEqual([0, 0, 1])
    expectOrthonormal(f)
  })

  it('FlatFace with tilted normal', () => {
    const support: SupportShape = {
      flatFace: { center: [0, 0, 0], normal: [1, 0, 1] },
    }
    const f = attachTo(support, 'FlatFace')
    expect(f.zAxis[0]).toBeCloseTo(1 / Math.sqrt(2), 6)
    expect(f.zAxis[2]).toBeCloseTo(1 / Math.sqrt(2), 6)
    expectOrthonormal(f)
  })

  it('TangentPlane produces frame with Z = axis', () => {
    const support: SupportShape = {
      axisFace: { axis: [0, 0, 1], point: [5, 0, 0], radius: 3 },
    }
    const f = attachTo(support, 'TangentPlane')
    expect(f.origin).toEqual([5, 0, 0])
    expect(f.zAxis).toEqual([0, 0, 1])
    expectOrthonormal(f)
  })

  it('NormalToPath produces frame at path point', () => {
    const support: SupportShape = {
      path: {
        points: [[0, 0, 0], [5, 5, 5], [10, 0, 0]],
        tangents: [[1, 1, 1], [1, 0, -1], [1, -1, 0]],
        normals: [[0, 0, 1], [0, 1, 0], [0, 0, 1]],
        binormals: [[-1, 1, 0], [-1, 0, 1], [1, 0, 1]],
        parameter: 0,
      },
    }
    const f = attachTo(support, 'NormalToPath')
    expect(f.origin).toEqual([0, 0, 0])
    expectOrthonormal(f)
  })

  it('Concentric produces frame at axis point', () => {
    const support: SupportShape = {
      axisFace: { axis: [0, 1, 0], point: [3, 0, 5], radius: 2 },
    }
    const f = attachTo(support, 'Concentric')
    expect(f.origin).toEqual([3, 0, 5])
    expect(f.zAxis).toEqual([0, 1, 0])
    expectOrthonormal(f)
  })

  it('RevolutionSection produces frame perpendicular to axis', () => {
    const support: SupportShape = {
      revolution: { axis: [0, 0, 1], point: [0, 0, 0] },
    }
    const f = attachTo(support, 'RevolutionSection')
    expect(f.zAxis).toEqual([0, 0, 1])
    expectOrthonormal(f)
  })

  it('ThreePointsPlane produces frame from three points', () => {
    const support: SupportShape = {
      threePoints: {
        a: [0, 0, 0],
        b: [10, 0, 0],
        c: [0, 10, 0],
      },
    }
    const f = attachTo(support, 'ThreePointsPlane')
    expect(f.origin).toEqual([10 / 3, 10 / 3, 0])
    expect(f.zAxis).toEqual([0, 0, 1])
    expectOrthonormal(f)
  })

  it('ThreePointsNormal produces frame with Z = a→b direction', () => {
    const support: SupportShape = {
      threePoints: {
        a: [0, 0, 0],
        b: [0, 0, 10],
        c: [5, 0, 0],
      },
    }
    const f = attachTo(support, 'ThreePointsNormal')
    expect(f.origin).toEqual([0, 0, 0])
    expect(f.zAxis).toEqual([0, 0, 1])
    expectOrthonormal(f)
  })

  it('Folding computes fold angle and produces orthonormal frame', () => {
    // Simple folding test: two perpendicular axes in the XY plane.
    // origin at (0,0,0), axisA = X direction, axisB = Y direction,
    // edgeA = Z direction (perpendicular to axisA), edgeB = Z direction.
    const support: SupportShape = {
      folding: {
        origin: [0, 0, 0],
        edgeA: [0, 0, 1],
        axisA: [1, 0, 0],
        axisB: [0, 1, 0],
        edgeB: [0, 0, 1],
      },
    }
    const f = attachTo(support, 'Folding')
    expect(f.origin).toEqual([0, 0, 0])
    // X axis = axisA.
    expect(f.xAxis[0]).toBeCloseTo(1, 6)
    expectOrthonormal(f)
  })

  it('Folding throws on parallel axes', () => {
    const support: SupportShape = {
      folding: {
        origin: [0, 0, 0],
        edgeA: [0, 1, 0],
        axisA: [1, 0, 0],
        axisB: [1, 0, 0], // parallel to axisA
        edgeB: [0, 1, 0],
      },
    }
    expect(() => attachTo(support, 'Folding')).toThrow()
  })

  it('Folding throws on insufficient support', () => {
    expect(() => attachTo({ flatFace: { center: [0, 0, 5], normal: [0, 0, 1] } }, 'Folding')).toThrow()
  })

  it('throws on insufficient support for Translate', () => {
    expect(() => attachTo({}, 'Translate')).toThrow()
  })

  it('throws on insufficient support for FlatFace', () => {
    expect(() => attachTo({}, 'FlatFace')).toThrow()
  })

  it('throws on insufficient support for ThreePointsPlane', () => {
    expect(() => attachTo({}, 'ThreePointsPlane')).toThrow()
  })

  it('FrenetNB produces orthonormal frame', () => {
    const support: SupportShape = {
      path: {
        points: [[0, 0, 0]],
        tangents: [[1, 0, 0]],
        normals: [[0, 1, 0]],
        binormals: [[0, 0, 1]],
        parameter: 0,
      },
    }
    const f = attachTo(support, 'FrenetNB')
    expect(f.origin).toEqual([0, 0, 0])
    expectOrthonormal(f)
  })

  it('FrenetTN produces orthonormal frame', () => {
    const support: SupportShape = {
      path: {
        points: [[0, 0, 0]],
        tangents: [[1, 0, 0]],
        normals: [[0, 1, 0]],
        binormals: [[0, 0, 1]],
        parameter: 0,
      },
    }
    const f = attachTo(support, 'FrenetTN')
    expectOrthonormal(f)
  })

  it('FrenetTB produces orthonormal frame', () => {
    const support: SupportShape = {
      path: {
        points: [[0, 0, 0]],
        tangents: [[1, 0, 0]],
        normals: [[0, 1, 0]],
        binormals: [[0, 0, 1]],
        parameter: 0,
      },
    }
    const f = attachTo(support, 'FrenetTB')
    expectOrthonormal(f)
  })
})
