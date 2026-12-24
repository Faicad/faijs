/**
 * 方案 §4.2.1 / §4.2.2（P2-1 工具箱层）：
 * - geometry-oracle 解析真值、Pappus、散度定理闭壳独立体积、欧拉示性数、tolFor、双坐标基准
 * - 7 组 MR 断言器接入 OCCT 真实 BREP 算子（box/cylinder/cone/sphere/torus/extrude/revolve/boolean/fillet/chamfer/mirror/transform）
 * - 注入式几何变异检出率测试（证明 oracle 与 MR 对「合法但错」的几何真的变红）
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import type { BrepEngineApi, OcctBrepEngineApi } from '../../src/brep/engine/primitives'
import type { BrepHandle } from '../../src/brep/engine/types'
import {
  DUAL_BASES,
  NON_ORIGIN_SHIFT,
  analyzeClosedMesh,
  assertAnalyticSolid,
  assertClose,
  boxTruth,
  coneTruth,
  cylinderTruth,
  divergenceTheoremVolume,
  ellipsoidTruth,
  eulerCharacteristic,
  pappusSurfaceArea,
  pappusVolume,
  partialAnnularRevolveTruth,
  sphereTruth,
  squareFrustumVolume,
  sphericalCapVolume,
  symmetricEigenvalues,
  tolFor,
  torusTruth,
  v3,
  vadd,
} from '../support/geometry-oracle'
import {
  assertBooleanIdempotentCommutative,
  assertDeMorganAndComplementCut,
  assertInclusionExclusion,
  assertLimitContinuity,
  assertMirrorInvolution,
  assertRigidBodyInvariance,
  assertRotationPeriodicity,
  assertUniformScalePowerLaw,
} from '../support/metamorphic'

/** 手造单位立方体（CCW 外法向，8 顶点 12 三角形）——纯数学基准不经过任何被测接口。 */
function unitCubeMesh() {
  const corners = [
    0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0,
    0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1,
  ]
  const faces = [
    0, 3, 2, 0, 2, 1,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    3, 7, 6, 3, 6, 2,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ]
  return { positions: new Float64Array(corners), indices: new Uint32Array(faces) }
}

function bboxCenter(kernel: BrepEngineApi, h: BrepHandle) {
  const b = kernel.getBoundingBox(h, true)
  return {
    min: v3(b.xmin, b.ymin, b.zmin),
    max: v3(b.xmax, b.ymax, b.zmax),
    center: v3((b.xmin + b.xmax) / 2, (b.ymin + b.ymax) / 2, (b.zmin + b.zmax) / 2),
  }
}

describe('geometry-oracle 纯数学与解析闭式真值', () => {
  it('box / cylinder / cone / sphere / ellipsoid / torus / 球缺 / 棱台闭式公式自洽', () => {
    const b = boxTruth(2, 4, 6)
    expect(b.volume).toBe(48)
    expect(b.area).toBe(2 * (8 + 24 + 12))
    expect(symmetricEigenvalues(b.inertiaCentroid)[0]).toBeCloseTo((48 / 12) * (4 + 16), 10)

    // r1 = r2 时圆台退化为圆柱：体积、面积、形心、惯性矩阵全部一致
    const frustumCyl = coneTruth(7, 7, 13)
    const cyl = cylinderTruth(7, 13)
    expect(frustumCyl.volume).toBeCloseTo(cyl.volume, 9)
    expect(frustumCyl.area).toBeCloseTo(cyl.area, 9)
    expect(frustumCyl.centroid.z).toBeCloseTo(cyl.centroid.z, 10)
    for (let i = 0; i < 9; i++) {
      expect(frustumCyl.inertiaCentroid[i]).toBeCloseTo(cyl.inertiaCentroid[i], 7)
    }

    // r2 = 0 锐圆锥：形心距底 h/4，体积 πr²h/3
    const cone = coneTruth(9, 0, 12)
    expect(cone.volume).toBeCloseTo((Math.PI * 81 * 12) / 3, 9)
    expect(cone.centroid.z).toBeCloseTo(3, 10)

    const s = sphereTruth(3)
    expect(s.volume).toBeCloseTo((4 / 3) * Math.PI * 27, 10)
    expect(s.inertiaCentroid[0]).toBeCloseTo(0.4 * s.volume * 9, 10)

    const e = ellipsoidTruth(2, 3, 5)
    expect(e.volume).toBeCloseTo((4 / 3) * Math.PI * 30, 10)
    expect(e.area).toBeUndefined()

    // 球冠高 h = R 时即半球：体积 = 半球 (2/3)πR³（不是全球 4/3πR³）
    expect(sphericalCapVolume(10, 10)).toBeCloseTo((2 / 3) * Math.PI * 1000, 8)
    expect(squareFrustumVolume(4, 0, 9)).toBeCloseTo((16 * 9) / 3, 10)
  })

  it('Pappus 回转定理与圆环体积/面积精确互证', () => {
    const R = 20
    const r = 5
    const t = torusTruth(R, r)
    // 圆截面 A = πr²，形心距轴距离 R
    expect(pappusVolume(Math.PI * r * r, R)).toBeCloseTo(t.volume, 9)
    expect(pappusSurfaceArea(2 * Math.PI * r, R)).toBeCloseTo(t.area, 9)
  })

  it('tolFor 按量纲幂次与曲面类型分级：analytic < nurbs < mesh', () => {
    const L = 50
    for (const kind of ['length', 'centroid', 'area', 'volume', 'inertia'] as const) {
      expect(tolFor(kind, L, 'analytic')).toBeLessThan(tolFor(kind, L, 'nurbs'))
      expect(tolFor(kind, L, 'nurbs')).toBeLessThan(tolFor(kind, L, 'mesh'))
    }
    expect(tolFor('volume', 2 * L, 'analytic')).toBeCloseTo(8 * tolFor('volume', L, 'analytic'), 15)
    expect(tolFor('area', 2 * L, 'analytic')).toBeCloseTo(4 * tolFor('area', L, 'analytic'), 12)
    expect(tolFor('angle', 1, 'analytic')).toBe(tolFor('angle', 1e6, 'analytic'))
  })

  it('单位立方体手造网格：散度定理体积精确=1、惯性=1/6、欧拉示性数 χ=2、genus=0', () => {
    const m = unitCubeMesh()
    const vol = divergenceTheoremVolume(m)
    expect(Math.abs(vol - 1)).toBeLessThan(1e-12)
    const a = analyzeClosedMesh(m)
    expect(a.isClosedOriented).toBe(true)
    expect(a.eulerCharacteristic).toBe(2)
    expect(a.genus).toBe(0)
    expect(a.centroid.x).toBeCloseTo(0.5, 12)
    expect(a.centroid.y).toBeCloseTo(0.5, 12)
    expect(a.centroid.z).toBeCloseTo(0.5, 12)
    for (const eig of a.inertiaEigenvalues) expect(eig).toBeCloseTo(1 / 6, 12)
  })

  it('开壳、绕向不一致、整体反法向网格一律拒绝输出体积（E_OPEN_SHELL_VOLUME）', () => {
    const m = unitCubeMesh()

    // 1) 挖掉一个三角形 → 3 条边界边（开壳）
    const openTri = { positions: m.positions, indices: m.indices.slice(0, m.indices.length - 3) }
    const openAnalysis = analyzeClosedMesh(openTri)
    expect(openAnalysis.isClosedOriented).toBe(false)
    expect(openAnalysis.boundaryEdges).toBe(3)
    expect(() => divergenceTheoremVolume(openTri)).toThrowError(/E_OPEN_SHELL_VOLUME/)
    try {
      divergenceTheoremVolume(openTri)
      expect.unreachable('must throw on open shell')
    } catch (err) {
      expect((err as Error & { code?: string }).code).toBe('E_OPEN_SHELL_VOLUME')
    }

    // 2) 只翻转一个三角形 → 4 条同向半边（绕向不一致）
    const idxBadWind = Uint32Array.from(m.indices)
    const tmp = idxBadWind[1]
    idxBadWind[1] = idxBadWind[2]
    idxBadWind[2] = tmp
    const windAnalysis = analyzeClosedMesh({ positions: m.positions, indices: idxBadWind })
    expect(windAnalysis.boundaryEdges).toBe(0)
    expect(windAnalysis.inconsistentWindings).toBe(3)
    expect(windAnalysis.isClosedOriented).toBe(false)
    expect(() => divergenceTheoremVolume({ positions: m.positions, indices: idxBadWind })).toThrowError(/E_OPEN_SHELL_VOLUME/)

    // 3) 全部翻转 → 法向朝内、有向体积为负，拒绝当作正常正体积输出
    const idxInverted = Uint32Array.from(m.indices)
    for (let t = 0; t < idxInverted.length; t += 3) {
      const t1 = idxInverted[t + 1]
      idxInverted[t + 1] = idxInverted[t + 2]
      idxInverted[t + 2] = t1
    }
    expect(analyzeClosedMesh({ positions: m.positions, indices: idxInverted }).volume).toBeCloseTo(-1, 12)
    expect(() => divergenceTheoremVolume({ positions: m.positions, indices: idxInverted })).toThrowError(/E_OPEN_SHELL_VOLUME/)
  })
})

describe('geometry-oracle 与 7 组 MR 接入 OCCT 真实内核', () => {
  let kernel: BrepEngineApi

  beforeAll(async () => {
    await initOcctWasm()
    await registerOcctBrepEngine()
    kernel = (await getActiveBrepEngine()).primitives
  })

  it('解析 oracle：box / cylinder / cone / sphere / torus 体积、面积、质心、主惯性矩全部吻合', () => {
    const box = kernel.makeBox(10, 20, 30)
    try {
      const bb = bboxCenter(kernel, box)
      const truth = boxTruth(10, 20, 30, bb.center)
      const meshI = analyzeClosedMesh(kernel.meshShape(box, { linearDeflection: 0.005, angularDeflection: 0.05 })).inertiaEigenvalues
      assertAnalyticSolid(
        { volume: kernel.getVolume(box), area: kernel.getSurfaceArea(box), centroid: kernel.getCenterOfMass(box) },
        truth,
        { characteristicSize: 35, checkInertiaEigenvalues: meshI, label: 'box' },
      )
      expect(eulerCharacteristic(kernel.meshShape(box))).toBe(2)
    } finally {
      kernel.release(box)
    }

    const cyl = kernel.makeCylinder(8, 25)
    try {
      // makeCylinder(r,h) 底面圆心精确在原点 (0,0,0)：bbox 仅用于宽松确认朝向（OCCT Bnd_Box 自带微 padding，不进紧断言）
      const bb = bboxCenter(kernel, cyl)
      expect(Math.abs(bb.min.z)).toBeLessThan(0.01)
      expect(Math.abs(bb.center.x)).toBeLessThan(0.01)
      const truth = cylinderTruth(8, 25, v3(0, 0, 0))
      assertAnalyticSolid(
        { volume: kernel.getVolume(cyl), area: kernel.getSurfaceArea(cyl), centroid: kernel.getCenterOfMass(cyl) },
        truth,
        { characteristicSize: 25, label: 'cylinder' },
      )
    } finally {
      kernel.release(cyl)
    }

    const cone = kernel.makeCone(10, 4, 30)
    try {
      const truth = coneTruth(10, 4, 30, v3(0, 0, 0))
      assertAnalyticSolid(
        { volume: kernel.getVolume(cone), area: kernel.getSurfaceArea(cone), centroid: kernel.getCenterOfMass(cone) },
        truth,
        { characteristicSize: 32, surfaceKind: 'nurbs', label: 'cone' },
      )
    } finally {
      kernel.release(cone)
    }

    const sph = kernel.makeSphere(12)
    try {
      assertAnalyticSolid(
        { volume: kernel.getVolume(sph), area: kernel.getSurfaceArea(sph), centroid: kernel.getCenterOfMass(sph) },
        sphereTruth(12, v3(0, 0, 0)),
        { characteristicSize: 24, surfaceKind: 'nurbs', label: 'sphere' },
      )
    } finally {
      kernel.release(sph)
    }

    const tor = kernel.makeTorus(20, 5)
    try {
      assertAnalyticSolid(
        { volume: kernel.getVolume(tor), area: kernel.getSurfaceArea(tor), centroid: kernel.getCenterOfMass(tor) },
        torusTruth(20, 5, v3(0, 0, 0)),
        { characteristicSize: 50, label: 'torus' },
      )
      // 圆环面 genus = 1 → 欧拉示性数 0
      expect(eulerCharacteristic(kernel.meshShape(tor, { linearDeflection: 0.05, angularDeflection: 0.1 }))).toBe(0)
    } finally {
      kernel.release(tor)
    }
  })

  it('非原点双坐标基准（原点 + [1e4, -2e4, 3e4]）：独立散度体积与解析值一致，开壳不混入', () => {
    for (const offset of DUAL_BASES) {
      const cyl = kernel.makeCylinder(6, 14)
      const moved = kernel.translate(cyl, offset.x, offset.y, offset.z)
      kernel.release(cyl)
      try {
        const mesh = kernel.meshShape(moved, { linearDeflection: 0.005, angularDeflection: 0.05 })
        const vol = divergenceTheoremVolume(mesh)
        expect(Math.abs(vol - Math.PI * 36 * 14)).toBeLessThan(tolFor('volume', 18, 'mesh'))
        // 独立网格质心与内核质心都必须等于解析平移后质心 offset + (0, 0, 7)
        const ma = analyzeClosedMesh(mesh)
        const expectedC = vadd(offset, v3(0, 0, 7))
        expect(Math.hypot(ma.centroid.x - expectedC.x, ma.centroid.y - expectedC.y, ma.centroid.z - expectedC.z)).toBeLessThan(
          tolFor('centroid', 18, 'mesh'),
        )
        assertAnalyticSolid(
          { volume: kernel.getVolume(moved), area: kernel.getSurfaceArea(moved), centroid: kernel.getCenterOfMass(moved) },
          cylinderTruth(6, 14, offset),
          { characteristicSize: 18, label: `cyl@offset(${offset.x},${offset.y},${offset.z})` },
        )
      } finally {
        kernel.release(moved)
      }
    }
  })

  it('Pappus 定理对照 revolveVec：外部轴回转矩形 = 空心圆柱环，体积与总表面积双验证', () => {
    // makeRectangle(w=10, h=4) 在 XY 平面 x∈[0,10], y∈[0,4]（z=0）。
    // 绕平行于 y 轴、位于 x = -15 的轴旋转 2π → 内半径 15、外半径 25、高（y 向）4 的圆筒。
    const face = kernel.makeRectangle(10, 4)
    const solid = kernel.revolveVec(face, v3(-15, 0, 0), v3(0, 1, 0), 2 * Math.PI)
    try {
      const expectedV = pappusVolume(10 * 4, 15 + 5)
      const expectedA = pappusSurfaceArea(10, 15 + 5) * 2 + pappusSurfaceArea(4, 15) + pappusSurfaceArea(4, 25)
      expect(Math.abs(kernel.getVolume(solid) - expectedV)).toBeLessThan(tolFor('volume', 60, 'analytic'))
      expect(Math.abs(kernel.getSurfaceArea(solid) - expectedA)).toBeLessThan(tolFor('area', 60, 'analytic'))
    } finally {
      kernel.release(face)
      kernel.release(solid)
    }
  })

  it('MR1 刚体不变性：任意斜轴旋转 + 平移（含远离原点基准）保持 V/A/惯性特征值/面边类型计数，c\' = Rc + T', () => {
    for (const base of DUAL_BASES) {
      const raw = kernel.makeBox(13, 21, 34)
      const s = kernel.translate(raw, base.x + 3, base.y - 7, base.z + 11)
      kernel.release(raw)
      try {
        assertRigidBodyInvariance(kernel, s, {
          angleRad: 1.234,
          axisDirection: v3(0.3, 0.7, -0.64),
          axisPoint: v3(5, -3, 7),
          translation: v3(120, -45, 77),
        })
      } finally {
        kernel.release(s)
      }
    }
  })

  it('MR2 等比缩放幂律：s = 2.5 与 s = 0.4 下 V∝s³、A∝s²、边长∝s、质心∝s', () => {
    for (const offset of DUAL_BASES) {
      const raw = kernel.makeCylinder(7, 22)
      const s = kernel.translate(raw, offset.x + 4, offset.y, offset.z)
      kernel.release(raw)
      try {
        assertUniformScalePowerLaw(kernel, s, 2.5, v3(0, 0, 0), { characteristicSize: 30 })
        assertUniformScalePowerLaw(kernel, s, 0.4, v3(0, 0, 0), { characteristicSize: 30 })
      } finally {
        kernel.release(s)
      }
    }
  })

  function makeOverlappingPair() {
    const a0 = kernel.makeBox(20, 22, 24)
    const a = kernel.translate(a0, 0, 0, 0)
    kernel.release(a0)
    const b0 = kernel.makeBox(18, 18, 18)
    const b = kernel.translate(b0, 6, 4, 7)
    kernel.release(b0)
    return { a, b }
  }

  it('MR3 布尔幂等与交换 + MR4 包含-排斥（重叠实体，专抓重复累加）', () => {
    const { a, b } = makeOverlappingPair()
    try {
      assertBooleanIdempotentCommutative(kernel, a, b)
      assertInclusionExclusion(kernel, a, b)
      //  sanity：交集非空（确保不是退化的空交集测试）
      const inter = kernel.common(a, b)
      try {
        expect(kernel.getVolume(inter)).toBeGreaterThan(100)
      } finally {
        kernel.release(inter)
      }
    } finally {
      kernel.release(a)
      kernel.release(b)
    }
  })

  it('MR5 De Morgan 与补集差：A\\(B∪C) = (A\\B)\\C 且 A\\B = A\\(A∩B)', () => {
    const { a, b } = makeOverlappingPair()
    const c0 = kernel.makeCylinder(5, 60)
    const c = kernel.translate(c0, 10, 8, -20)
    kernel.release(c0)
    try {
      assertDeMorganAndComplementCut(kernel, a, b, c)
    } finally {
      kernel.release(a)
      kernel.release(b)
      kernel.release(c)
    }
  })

  it('MR6 极限连续性：fillet(r→0) 与 chamfer(d→0) 体积按 r² 单调逼近原形体', () => {
    const base = kernel.makeBox(30, 24, 20)
    const created: BrepHandle[] = []
    const track = (h: BrepHandle): BrepHandle => {
      created.push(h)
      return h
    }
    try {
      assertLimitContinuity(
        kernel,
        base,
        (eps) => track(kernel.fillet(base, kernel.getSubShapes(base, 'edge'), eps)),
        { epsilons: [0.4, 0.2, 0.08], characteristicSize: 30, order: 2 },
      )
      assertLimitContinuity(
        kernel,
        base,
        (eps) => track(kernel.chamfer(base, kernel.getSubShapes(base, 'edge'), eps)),
        { epsilons: [0.3, 0.15, 0.06], characteristicSize: 30, order: 2 },
      )
    } finally {
      for (const h of created) kernel.release(h)
      kernel.release(base)
    }
  })

  it('MR6 makeVariant 句柄不被 helper 释放（防双重释放）：测试自行释放句柄后仍有效', () => {
    const base = kernel.makeBox(20, 20, 20)
    const variants: BrepHandle[] = []
    try {
      assertLimitContinuity(
        kernel,
        base,
        (eps) => {
          const f = kernel.fillet(base, kernel.getSubShapes(base, 'edge'), eps)
          variants.push(f)
          return f
        },
        { epsilons: [0.5, 0.25], characteristicSize: 24, order: 2 },
      )
      for (const h of variants) expect(kernel.isValid(h)).toBe(true)
    } finally {
      for (const h of variants) kernel.release(h)
      kernel.release(base)
    }
  })

  it('MR7a 非对称体镜像对合：mirror(mirror(x)) 还原 bbox/体积/质心，单次镜像位置精确', () => {
    // 非对称 L 形组合体（x 方向凸台偏离中心，避免对称掩盖镜像偏移 bug）
    const b1 = kernel.makeBox(30, 20, 10)
    const b2raw = kernel.makeBox(10, 20, 25)
    const b2 = kernel.translate(b2raw, -12, 0, 10)
    kernel.release(b2raw)
    const lShape = kernel.fuse(b1, b2)
    try {
      assertMirrorInvolution(kernel, lShape, { point: v3(4, -3, 5), normal: v3(1, 2, 0.7) })
      assertMirrorInvolution(kernel, lShape, { point: vadd(NON_ORIGIN_SHIFT, v3(4, -3, 5)), normal: v3(-0.5, 1, 0.8) })
    } finally {
      kernel.release(b1)
      kernel.release(b2)
      kernel.release(lShape)
    }
  })

  it('MR7b 周期阵列对称：4 重对称十字绕 Z 转 π/2 与整圈 2π 均不变', () => {
    const bx0 = kernel.makeBox(40, 8, 10)
    const by0 = kernel.makeBox(8, 40, 10)
    const by = kernel.translate(by0, -4, -20, 0)
    kernel.release(by0)
    // makeBox 角点在原点：bx 位于 x∈[0,40]，把 x 平移到中心 -20
    const bx = kernel.translate(bx0, -20, -4, 0)
    kernel.release(bx0)
    const cross = kernel.fuse(bx, by)
    try {
      assertRotationPeriodicity(kernel, cross, { point: v3(0, 0, 0), direction: v3(0, 0, 1) }, Math.PI / 2, 1)
      assertRotationPeriodicity(kernel, cross, { point: v3(0, 0, 0), direction: v3(0, 0, 1) }, 2 * Math.PI, 1)
    } finally {
      kernel.release(bx)
      kernel.release(by)
      kernel.release(cross)
    }
  })
})

describe('P2-1 扩展 oracle：椭球 / 部分角回转 / 矩形挤出 + MR', () => {
  let kernel: OcctBrepEngineApi

  beforeAll(async () => {
    await initOcctWasm()
    await registerOcctBrepEngine()
    kernel = (await getActiveBrepEngine()).primitives as OcctBrepEngineApi
  })

  it('makeEllipsoid 解析体积/质心/网格体积 + MR1/MR2', () => {
    for (const offset of DUAL_BASES) {
      const raw = kernel.makeEllipsoid(9, 6, 4)
      const s = kernel.translate(raw, offset.x, offset.y, offset.z)
      kernel.release(raw)
      try {
        const truth = ellipsoidTruth(9, 6, 4, offset)
        assertAnalyticSolid(
          { volume: kernel.getVolume(s), area: kernel.getSurfaceArea(s), centroid: kernel.getCenterOfMass(s) },
          truth,
          { characteristicSize: 18, surfaceKind: 'nurbs', label: `ellipsoid@(${offset.x},${offset.y},${offset.z})` },
        )
        // 椭球极点三角化存在 2 个零面积退化三角形（OCCT 极点扇面），
        // 不把严格闭壳流形守卫放宽；这里只校验网格散度体积与解析值的相对误差。
        const ma = analyzeClosedMesh(kernel.meshShape(s, { linearDeflection: 0.01, angularDeflection: 0.05 }))
        expect(Math.abs(ma.volume - truth.volume)).toBeLessThan(tolFor('volume', 18, 'mesh'))
        if (offset === DUAL_BASES[0]) {
          assertRigidBodyInvariance(kernel, s, {
            angleRad: 0.85,
            axisDirection: v3(-0.4, 0.5, 0.768),
            axisPoint: v3(3, -2, 5),
            translation: v3(40, -15, 25),
          })
          assertUniformScalePowerLaw(kernel, s, 1.6, v3(0, 0, 0), { characteristicSize: 18 })
        }
      } finally {
        kernel.release(s)
      }
    }
  })

  it('revolveVec 部分角回转（π/2、π、2π）解析 V/A/质心与角度可加性 MR', () => {
    const innerR = 15
    const outerR = 25
    const height = 4
    const axisX = -15
    const revolve = (angleRad: number) => {
      const face = kernel.makeRectangle(outerR - innerR, height)
      // makeRectangle 在 XY 平面 x∈[0, w], y∈[0, h] → 平移到 [axisX+innerR, axisX+outerR]
      const moved = kernel.translate(face, axisX + innerR, 0, 0)
      kernel.release(face)
      const solid = kernel.revolveVec(moved, v3(axisX, 0, 0), v3(0, 1, 0), angleRad)
      kernel.release(moved)
      return solid
    }
    const angles = [Math.PI / 2, Math.PI, 2 * Math.PI]
    const volumes: number[] = []
    for (const angle of angles) {
      const s = revolve(angle)
      try {
        const truth = partialAnnularRevolveTruth(innerR, outerR, height, axisX, angle)
        assertAnalyticSolid(
          { volume: kernel.getVolume(s), area: kernel.getSurfaceArea(s), centroid: kernel.getCenterOfMass(s) },
          truth,
          { characteristicSize: 60, surfaceKind: 'analytic', label: `revolve(angle=${angle.toFixed(3)})` },
        )
        volumes.push(kernel.getVolume(s))
      } finally {
        kernel.release(s)
      }
    }
    // 变形关系：V(θ) ∝ θ 且 V(π/2) + V(π/2) = V(π)、V(π) + V(π) = V(2π)
    assertClose(volumes[0]! + volumes[0]!, volumes[1]!, tolFor('volume', 60, 'analytic'), 'MR: V(π/2)+V(π/2)=V(π)')
    assertClose(volumes[1]! + volumes[1]!, volumes[2]!, tolFor('volume', 60, 'analytic'), 'MR: V(π)+V(π)=V(2π)')
  })

  it('makeRectangle + extrude 矩形棱柱解析 V/A/质心 + MR2', () => {
    const face = kernel.makeRectangle(10, 4)
    const box = kernel.extrude(face, 0, 0, 7)
    kernel.release(face)
    try {
      assertAnalyticSolid(
        { volume: kernel.getVolume(box), area: kernel.getSurfaceArea(box), centroid: kernel.getCenterOfMass(box) },
        boxTruth(10, 4, 7, v3(5, 2, 3.5)),
        { characteristicSize: 14, label: 'rect-extrude' },
      )
      assertUniformScalePowerLaw(kernel, box, 2.2, v3(0, 0, 0), { characteristicSize: 14 })
    } finally {
      kernel.release(box)
    }
  })
})

describe('geometry-oracle 与 MR 注入式定向变异检出（防假绿断言器）', () => {
  let kernel: BrepEngineApi

  beforeAll(async () => {
    await initOcctWasm()
    await registerOcctBrepEngine()
    kernel = (await getActiveBrepEngine()).primitives
  })

  it('oracle 拦截 12 种常见几何错误变体（尺寸对调、半径平方漏乘、质心偏移、单位缩放错等）', () => {
    const truth = boxTruth(10, 20, 30, v3(1, 2, 3))
    const L = 30
    const good = { volume: truth.volume, area: truth.area!, centroid: truth.centroid }
    // 基线不抛错
    assertAnalyticSolid(good, truth, { characteristicSize: L })

    const mutations: Array<{ name: string; v: { volume: number; area: number; centroid: { x: number; y: number; z: number } } }> = [
      { name: '体积多乘 1.05（5% 重叠累加错）', v: { ...good, volume: good.volume * 1.05 } },
      { name: '体积乘错 mm→cm（1000 倍）', v: { ...good, volume: good.volume * 1000 } },
      { name: '表面积少算两个面', v: { ...good, area: good.area! - 2 * 200 } },
      { name: '质心 x 偏移 0.5mm（半格偏移）', v: { ...good, centroid: v3(good.centroid.x + 0.5, good.centroid.y, good.centroid.z) } },
      { name: '质心漏施放 z 平移', v: { ...good, centroid: v3(good.centroid.x, good.centroid.y, 0) } },
      { name: '交换 x/y 尺寸（体积同、长宽换）作用于非方盒真值', v: { ...good, volume: boxTruth(20, 10, 30).volume + 1 } },
      { name: '圆柱体积漏 π', v: { ...good, volume: 81 * 12 } },
      { name: '球体积少算 4/3 系数', v: { ...good, volume: Math.PI * 27 } },
      { name: '缩放律平方误立方（面积按 s³ 缩）', v: { ...good, area: good.area! * 8 } },
      { name: 'NaN 几何结果被当作成功', v: { ...good, volume: Number.NaN } },
      { name: 'Infinity 坐标被当作成功', v: { ...good, centroid: v3(Number.POSITIVE_INFINITY, 0, 0) } },
      { name: '负体积（法向反）被当作成功', v: { ...good, volume: -truth.volume } },
    ]
    for (const m of mutations) {
      expect(() => assertAnalyticSolid(m.v, truth, { characteristicSize: L }), m.name).toThrowError(/geometry-oracle/)
    }
  })

  it('MR 断言器对内核级定向变异（并集体积虚增 15%、旋转角放大 2.1×、并集吞掉第二操作数、镜像漏平移）100% 变红', () => {
    const a = kernel.makeBox(20, 22, 24)
    const braw = kernel.makeBox(18, 18, 18)
    const b = kernel.translate(braw, 6, 4, 7)
    kernel.release(braw)
    const craw = kernel.makeCylinder(5, 40)
    const c = kernel.translate(craw, 8, 6, -5)
    kernel.release(craw)

    // 变体 1：仅 union 结果体积被多计 15%（模拟并集重叠部分重复累加；线性恒等式对全局统一缩放免疫，
    // 所以变异必须是「并集相对交集的错重」而非所有 getVolume 同乘常数）
    const unionHandles = new Set<BrepHandle>()
    const badVolKernel = new Proxy(kernel, {
      get(target, prop, receiver) {
        if (prop === 'fuse') {
          return (x: BrepHandle, y: BrepHandle) => {
            const h = target.fuse(x, y)
            unionHandles.add(h)
            return h
          }
        }
        if (prop === 'getVolume') {
          return (h: BrepHandle) => (unionHandles.has(h) ? target.getVolume(h) * 1.15 : target.getVolume(h))
        }
        return Reflect.get(target, prop, receiver)
      },
    }) as BrepEngineApi

    // 变体 2：rotate 时把 angleRad 乘 2.1（模拟角度单位 deg/rad 混用或矩阵错）
    const badRotateKernel = new Proxy(kernel, {
      get(target, prop, receiver) {
        if (prop === 'rotate') {
          return (shape: BrepHandle, axis: Parameters<BrepEngineApi['rotate']>[1], ang: number) =>
            target.rotate(shape, axis, ang * 2.1)
        }
        return Reflect.get(target, prop, receiver)
      },
    }) as BrepEngineApi

    // 变体 3：fuse 忽略第二个参数直接返回 a（模拟「漏第 2 刀 / 布尔吞掉工具体」）
    const badFuseKernel = new Proxy(kernel, {
      get(target, prop, receiver) {
        if (prop === 'fuse') {
          return (x: BrepHandle) => target.fuse(x, x)
        }
        return Reflect.get(target, prop, receiver)
      },
    }) as BrepEngineApi

    // 变体 4：mirror 忽略 plane.point（假装总过原点）
    const badMirrorKernel = new Proxy(kernel, {
      get(target, prop, receiver) {
        if (prop === 'mirror') {
          return (shape: BrepHandle, _p: Parameters<BrepEngineApi['mirror']>[1], n: Parameters<BrepEngineApi['mirror']>[2]) =>
            target.mirror(shape, v3(0, 0, 0), n)
        }
        return Reflect.get(target, prop, receiver)
      },
    }) as BrepEngineApi

    try {
      expect(() => assertInclusionExclusion(badVolKernel, a, b)).toThrowError(/metamorphic|geometry-oracle/)
      expect(() =>
        assertRigidBodyInvariance(badRotateKernel, a, { angleRad: 0.7, axisDirection: v3(1, 2, 3), translation: v3(3, -4, 5) }),
      ).toThrowError(/metamorphic|geometry-oracle/)
      expect(() => assertDeMorganAndComplementCut(badFuseKernel, a, b, c)).toThrowError(/metamorphic|geometry-oracle/)
      expect(() =>
        assertMirrorInvolution(badMirrorKernel, a, { point: v3(15, 20, 25), normal: v3(0, 0, 1) }),
      ).toThrowError(/metamorphic|geometry-oracle/)
    } finally {
      kernel.release(a)
      kernel.release(b)
      kernel.release(c)
    }
  })
})
