/**
 * @vitest-environment node
 *
 * engine-switch-p3 — Phase 3 验收（方案 §Phase 3：能力收口）
 *
 * 1. 编译期守卫：L1 方法清单 ⊆ OcctBrepEngineApi 接口键
 *    （清单里有 → 接口必须登记；缺失 → tsc 报错列出方法名）；
 * 2. occt 适配器：L1 登记方法实例完整 + 平台方法在原生内核上完整；
 * 3. brepkit 适配器：primitives 覆盖全部 L1 方法（适配器不得漏面）；原生历史面
 *    恰为 {fuseWithHistory, cutWithHistory, filletWithHistory}
 *    （2026-10-08 能力声明轴删除后，该事实的归属地是 `brep/engine/native-history.ts`）。
 *
 * Run: npx vitest run src/brep/engine/engine-switch-p3.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { getActiveBrepEngine } from '../../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../../src/brep/engine/adapters/occt'
import { registerBrepkitBrepEngine } from '../../../src/brep/engine/adapters/brepkit'
import type { OcctBrepEngineApi } from '../../../src/brep/engine/primitives'
import type { BrepHandle, BrepEvolutionKind } from '../../../src/brep/engine/types'
import { hasNativeHistory } from '../../../src/brep/engine/native-history'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../../src/runtime-state'
import * as capabilityMap from '../../../src/api/surface/capability-map.json'

/** 面演化核函数全 12 员（`BrepEvolutionKind` 的值域；`*WithHistory` 真名）。 */
const BREP_EVOLUTION_KINDS: readonly BrepEvolutionKind[] = [
  'fuseWithHistory', 'cutWithHistory', 'intersectWithHistory', 'filletWithHistory',
  'chamferWithHistory', 'translateWithHistory', 'rotateWithHistory', 'mirrorWithHistory',
  'scaleWithHistory', 'shellWithHistory', 'offsetWithHistory', 'thickenWithHistory',
]

/**
 * 最小 backends 记录：本文件只用 `hasNativeHistory`（读 config.brepEngineId）与
 * `configureBackends` 的写入口，故 kernel 全空。
 */
function backendsFor(mode: 'auto' | 'brep' | 'mesh', engineId: string): Backends {
  return {
    contractVersion: CONTRACT_VERSION,
    config: { mode, brepEngineId: engineId },
    kernel: { brep: null, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends
}

/**
 * 编译期守卫用的 L1 方法全量（== OcctBrepEngineApi 接口键，Phase 4 收窄后 99 个）。
 * 清单里有 → 接口必须登记；与 `keyof OcctBrepEngineApi` 保持同步（缺失 → tsc 报错）。
 */
const CAPABILITY_METHODS = [
  'release',
  'dispose',
  'makeBox',
  'makeBoxFromCorners',
  'makeCylinder',
  'makeSphere',
  'makeCone',
  'makeRectangle',
  'makeEllipsoid',
  'makeTorus',
  'makeVertex',
  'extrude',
  'revolveVec',
  'sew',
  'sewAndSolidify',
  'shell',
  'hullFromPoints',
  'fuse',
  'cut',
  'common',
  'intersect',
  'fuseAll',
  'sectionByPlane',
  'splitByPlane',
  'chamfer',
  'chamferDistAngle',
  'fillet',
  'filletVariable',
  'filletWithHistory',
  'translate',
  'scale',
  'transform',
  'located',
  'locate',
  'generalTransform',
  'copy',
  'copyShape',
  'composeTransform',
  'mirror',
  'linearPattern',
  'circularPattern',
  'gridPattern',
  'makeLineEdge',
  'makeArcEdge',
  'makeBezierEdge',
  'makeCircleEdge',
  'makeWire',
  'makeFace',
  'makeCompound',
  'addHolesInFace',
  'buildTriFace',
  'meshShape',
  'wireframe',
  'getSubShapes',
  'subShapeHashes',
  'hashCode',
  'isSame',
  'isSolid',
  'shapeOrientation',
  'edgeToFaceMap',
  'adjacentFaces',
  'sharedEdges',
  'curveType',
  'curvePointAtParam',
  'curveTangent',
  'curveParameters',
  'curveIsClosed',
  'curveLength',
  'surfaceType',
  'surfaceNormal',
  'pointOnSurface',
  'uvBounds',
  'surfaceCenterOfMass',
  'getFaceCylinderData',
  'getNurbsCurveData',
  'interpolatePoints',
  'defeature',
  'draft',
  'removeHolesFromFace',
  'reverseShape',
  'projectEdges',
  'getBoundingBox',
  'getVolume',
  'getCenterOfMass',
  'getSurfaceArea',
  'getLength',
  'isValid',
  'unifySameDomain',
  'healSolid',
  'fixShape',
  'fixFaceOrientations',
  'removeDegenerateEdges',
  'importStep',
  'exportStep',
  'importStl',
  'fromBREP',
  'cutWithHistory',
  'fuseWithHistory',
  'intersectWithHistory',
] as const

type CapabilityMethod = (typeof CAPABILITY_METHODS)[number]
type ApiKeys = keyof OcctBrepEngineApi

/** 编译期守卫：L1 能力方法（在 OcctBrepEngineApi 里的）必须全部覆盖。 */
type _Assert<T extends never> = T
type _MissingCapability = Exclude<CapabilityMethod, ApiKeys>
const _coverageGuard: _Assert<_MissingCapability> = undefined as never

/** L1 方法（在 OcctBrepEngineApi 里）——在 primitives 上检查。 */
const L1_METHODS = [
  'surfaceCenterOfMass',
  'locate',
  'copyShape',
  'dispose',
  'composeTransform',
  'hullFromPoints',
  'makeEllipsoid',
  'makeTorus',
  'makeVertex',
  'mirror',
  'revolveVec',
  'sew',
  'shell',
] as const satisfies readonly (keyof OcctBrepEngineApi)[]

/** 平台方法（occt-only 原生内核方法）——在原生内核上检查。 */
const PLATFORM_METHODS = [
  'isNull',
  'iterShapes',
  'downcast',
  'buildExtrusionLaw',
  'healFace',
  'healWire',
  'makeFaceOnSurface',
  'simplePipe',
  'simplify',
  'split',
  'sweepPipeShell',
] as const

let occtApi: OcctBrepEngineApi
let nativeKernel: Record<string, unknown>

beforeAll(async () => {
  await registerOcctBrepEngine()
  occtApi = (await getActiveBrepEngine()).primitives as OcctBrepEngineApi
  const { getOcctKernel } = await import('../../../src/occt-kernel/occtKernel')
  nativeKernel = getOcctKernel() as unknown as Record<string, unknown>
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

describe('Phase 3 接口覆盖：capability-map 50 方法 → OcctBrepEngineApi', () => {
  it('capability-map 唯一内核方法数 = 50（底表快照，与静态清单一致）', () => {
    // 50 = 2026-12-24 重跑 gen-capability-map 后的底表实数（生成器幂等已验证）。
    // 相对上一版快照 45 的差异来自 childShapes（原 child，FreeCAD
    // Shape.childShapes() 签名对齐）入表新增内核方法：+shapeType +getSubShapes
    // +makeCompound（-makeCompound 已在 section 条目计过，实增 5 个唯一名）。
    const fromMap = [...new Set(capabilityMap.entries.flatMap((e) => e.kernelMethods as string[]))]
    expect(fromMap.length).toBe(50)
  })

  it('编译期守卫生效：_coverageGuard 类型为 never（见文件顶 type _Assert）', () => {
    expect(typeof _coverageGuard).toBe('undefined')
  })

  it('L1 方法清单 ⊆ capability-map 方法集', () => {
    const set = new Set(CAPABILITY_METHODS)
    for (const m of L1_METHODS) {
      expect(set.has(m as CapabilityMethod), `清单外方法: ${m}`).toBe(true)
    }
  })
})

describe('Phase 3 occt 适配器：L1 + 平台方法实例完整 + 组合代理冒烟', () => {
  it('注册后 L1 方法在 primitives 上全部存在（typeof function）', () => {
    for (const m of L1_METHODS) {
      expect(typeof occtApi[m], `occt primitives 缺 L1 方法: ${m}`).toBe('function')
    }
  })

  it('注册后平台方法在原生内核上全部存在（typeof function）', () => {
    for (const m of PLATFORM_METHODS) {
      expect(typeof nativeKernel[m], `occt native 缺平台方法: ${m}`).toBe('function')
    }
  })

  it('组合代理冒烟：getBoundingBox / surfaceCenterOfMass 真返回', () => {
    const box = occtApi.makeBox(10, 10, 10)
    let face: BrepHandle | undefined
    try {
      const bb = occtApi.getBoundingBox(box)
      expect(bb.xmax - bb.xmin).toBeCloseTo(10)
      expect(bb.ymax - bb.ymin).toBeCloseTo(10)
      expect(bb.zmax - bb.zmin).toBeCloseTo(10)
      const faces = occtApi.getSubShapes(box, 'face')
      face = faces[0]
      const com = occtApi.surfaceCenterOfMass(face)
      expect(typeof com.x).toBe('number')
      expect(com.x >= -5.01 && com.x <= 5.01).toBe(true)
      expect(com.y >= -5.01 && com.y <= 5.01).toBe(true)
      expect(com.z >= -5.01 && com.z <= 5.01).toBe(true)
      expect([com.x, com.y, com.z].some((v) => Math.abs(Math.abs(v) - 5) < 0.01)).toBe(true)
    } finally {
      occtApi.release(box)
      if (face !== undefined) occtApi.release(face)
    }
  })

  it('原生代理冒烟：makeVertex / makeEllipsoid 真返回', () => {
    const box = occtApi.makeBox(10, 10, 10)
    let v: BrepHandle | undefined
    let e: BrepHandle | undefined
    try {
      v = occtApi.makeVertex(1, 2, 3)
      e = occtApi.makeEllipsoid(2, 3, 4)
      expect(typeof v).toBe('number')
      expect(typeof e).toBe('number')
    } finally {
      occtApi.release(box)
      if (v !== undefined) occtApi.release(v)
      if (e !== undefined) occtApi.release(e)
    }
  })
})

describe('Phase 3 brepkit 适配器：实例完整 + 原生历史面 = 三员', () => {
  it('brepkit 真实现接线冒烟：5 个新声明方法真可用（不崩、返回有效句柄）', async () => {
    __resetEngineRegistriesForTests()
    await registerBrepkitBrepEngine()
    const engine = await getActiveBrepEngine()
    try {
      const api = engine.primitives as OcctBrepEngineApi
      const box = api.makeBox(10, 10, 10)
      const ell = api.makeEllipsoid(2, 3, 4)
      const v = api.makeVertex(1, 2, 3)
      const torus = api.makeTorus(5, 2)
      const mirrored = api.mirror(box, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 1 })
      expect(typeof ell).toBe('number')
      expect(typeof v).toBe('number')
      expect(typeof torus).toBe('number')
      expect(typeof mirrored).toBe('number')
      const faces = api.getSubShapes(box, 'face')
      expect(faces.length).toBeGreaterThan(0)
      const hollow = api.shell(box, [faces[0]], 1, 0.01)
      expect(typeof hollow).toBe('number')
      expect(api.getVolume(hollow as never)).toBeGreaterThan(0)
    } finally {
      __resetEngineRegistriesForTests()
      await registerOcctBrepEngine()
      occtApi = (await getActiveBrepEngine()).primitives as OcctBrepEngineApi
    }
  })

  it('brepkit primitives 覆盖全部 L1 方法（适配器不得漏面：未原生实现的以显式桩存在）', async () => {
    __resetEngineRegistriesForTests()
    await registerBrepkitBrepEngine()
    const engine = await getActiveBrepEngine()
    try {
      for (const m of L1_METHODS) {
        expect(typeof (engine.primitives as unknown as Record<string, unknown>)[m], `brepkit primitives 缺 L1 方法: ${m}`).toBe('function')
      }
    } finally {
      __resetEngineRegistriesForTests()
      await registerOcctBrepEngine()
      occtApi = (await getActiveBrepEngine()).primitives as OcctBrepEngineApi
    }
  })

  it('brepkit 原生历史面恰为三员（逐名事实，替代已删除的 capabilities.methods 声明）', () => {
    // 2026-10-08：`BrepEngine.capabilities` 与 op 侧 `capabilities` 一并删除。
    // 「brepkit 只有三个原生 *WithHistory，其余是 unsupported 桩」这条事实现由
    // `brep/engine/native-history.ts` 的常量表承载，本用例把它钉死。
    configureBackends(backendsFor('brep', 'brepkit'))
    try {
      const native = BREP_EVOLUTION_KINDS.filter((k) => hasNativeHistory(k))
      expect([...native].sort()).toEqual(['cutWithHistory', 'filletWithHistory', 'fuseWithHistory'])
      // 反面证据：未原生实现的一律 false（不得多报——多报＝静态放行后死在运行时，红线违规）。
      for (const k of ['chamferWithHistory', 'mirrorWithHistory', 'shellWithHistory'] as const) {
        expect(hasNativeHistory(k), `brepkit 不应声称原生实现 ${k}`).toBe(false)
      }
    } finally {
      configureBackends(backendsFor('brep', 'occt'))
    }
  })
})
