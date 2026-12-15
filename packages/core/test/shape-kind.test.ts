/**
 * shape-kind — 拓扑档位的唯一解析入口（方案 2026-12-14 §5.1/§5.2）
 *
 * 锁三件事：
 * 1. **八档全覆盖**：内核 `ShapeType`（含 smlib 的 `curve`/`surface` 方言与
 *    `TopAbs_SHAPE` 兜底）都要映射到一个确定档位，未知值按体积型保守处理；
 * 2. **三级解析序**：句柄 > 网格槽 > 字段快照；旧值 `'curve'`/`'shape2d'` 做兼容
 *    映射，不再作为 kind 产出；
 * 3. **isVolumetric 的 compound 语义**：结构 compound 按成员推、内核 compound 问
 *    子实体、空组算否——误判成"非体积"会让实体被当成草图隐藏，是本方案最大的坑。
 *
 * Run: npx vitest run test/shape-kind.test.ts
 */

import { describe, it, expect, afterEach } from 'vitest'
import {
  toShapeKind,
  getShapeKind,
  isVolumetric,
  displayChannel,
  volumetricOfValue,
  kindOfHandle,
  clearShapeKindCacheForTest,
  SHAPE_KINDS,
} from '../src/shape-kind'
import { solid, curve, fromBrep, fromBrepFace, fromMeshFace, compound, isWireLike } from '../src/shape'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../src/runtime-state'
import { createApiNamespaceWithEditorOps } from './support/editor-ops'
import type { Shape } from '../src/shape/types'
import type { ShapeType } from '../src/brep/engine/types'

/** 空载荷（只关心档位，不关心三角）。 */
function mesh(): Shape {
  return { positions: new Float32Array(), indices: new Uint32Array() }
}

/** 假内核：句柄本身就是 `{ type }`，只实现 shape-kind 用到的两个方法。 */
function fakeKernel() {
  return {
    shapeType: (h: never) => ((h as { type: ShapeType }).type),
    getSubShapes: (h: never) => ((h as { solids?: number }).solids ?? 0) > 0 ? [{}] : [],
  }
}

/** 装配假后端（未装配时 shape-kind 静默跳过句柄层，这是正常状态）。 */
function useFakeKernel(): void {
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { mode: 'brep' },
    kernel: { brep: fakeKernel() as never, csg: undefined, sdf: undefined },
    fonts: undefined, texture: undefined, assets: undefined, events: undefined,
    cad: {},
  } as unknown as Backends)
}

afterEach(() => {
  // 恢复未装配状态：本文件外不依赖假内核。
  configureBackends(undefined as unknown as Backends)
})

describe('toShapeKind（内核 ShapeType → 档位）', () => {
  it('八档全部一一对应', () => {
    expect(toShapeKind('vertex')).toBe('vertex')
    expect(toShapeKind('edge')).toBe('edge')
    expect(toShapeKind('wire')).toBe('wire')
    expect(toShapeKind('face')).toBe('face')
    expect(toShapeKind('shell')).toBe('shell')
    expect(toShapeKind('solid')).toBe('solid')
    expect(toShapeKind('compsolid')).toBe('compsolid')
    expect(toShapeKind('compound')).toBe('compound')
    expect([...SHAPE_KINDS]).toHaveLength(8)
  })

  it('smlib 方言 curve / surface 归一为 wire / face', () => {
    expect(toShapeKind('curve')).toBe('wire')
    expect(toShapeKind('surface')).toBe('face')
  })

  it('未知值 / TopAbs_SHAPE 兜底按体积型（solid）——宁可少隐藏', () => {
    expect(toShapeKind('shape')).toBe('solid')
    expect(toShapeKind('')).toBe('solid')
    expect(toShapeKind('something-new')).toBe('solid')
  })
})

describe('getShapeKind（三级解析序）', () => {
  it('① 句柄优先：字段写着 solid，内核说是 face → face', () => {
    useFakeKernel()
    const s = fromBrep(mesh(), { solid: { type: 'face' } })
    expect(getShapeKind(s)).toBe('face')
    // 字段快照也被构造器写成 face（有句柄时构造器直接问内核）
    expect((s as { kind: string }).kind).toBe('face')
  })

  it('① 内核 compound（union 多实体）仍是 compound，但承载体积', () => {
    useFakeKernel()
    const s = fromBrep(mesh(), { solid: { type: 'compound', solids: 2 } })
    expect(getShapeKind(s)).toBe('compound')
    expect(isVolumetric(s)).toBe(true)
  })

  it('② 网格槽：meshFace ⇒ face、meshSolid ⇒ solid（不靠字段）', () => {
    const f = fromMeshFace(mesh(), { meshFace: { tag: 'mf' } })
    expect(getShapeKind(f)).toBe('face')
    expect((f as { kind: string }).kind).toBe('face')
  })

  it('③ 字段快照 + 旧值兼容：curve → wire、shape2d → face', () => {
    expect(getShapeKind(curve(mesh()))).toBe('wire')
    expect(getShapeKind({ positions: new Float32Array(), kind: 'curve' } as never)).toBe('wire')
    expect(getShapeKind({ positions: new Float32Array(), kind: 'shape2d' } as never)).toBe('face')
  })

  it('③ 未知字段 / 无字段按体积型（裸 mesh 仍当实体）', () => {
    expect(getShapeKind({ positions: new Float32Array(), kind: 'weird' } as never)).toBe('solid')
    expect(getShapeKind({ positions: new Float32Array() } as never)).toBe('solid')
  })

  it('无引擎时 kindOfHandle 静默返回 undefined（未装配后端是正常状态）', () => {
    expect(kindOfHandle({ type: 'solid' })).toBeUndefined()
  })
})

describe('isVolumetric（派生表 1）', () => {
  it('solid / compsolid 是体积型，其余档位不是', () => {
    useFakeKernel()
    expect(isVolumetric(solid(mesh()))).toBe(true)
    expect(isVolumetric(fromBrep(mesh(), { solid: { type: 'compsolid' } }))).toBe(true)
    expect(isVolumetric(fromBrepFace(mesh(), { solid: { type: 'face' } }))).toBe(false)
    expect(isVolumetric(fromBrep(mesh(), { solid: { type: 'shell' } }))).toBe(false)
    expect(isVolumetric(curve(mesh()))).toBe(false)
    expect(isVolumetric(fromBrep(mesh(), { solid: { type: 'edge' } }))).toBe(false)
    expect(isVolumetric(fromBrep(mesh(), { solid: { type: 'vertex' } }))).toBe(false)
  })

  it('结构 compound：成员全体积才算体积型；空组算否', () => {
    expect(isVolumetric(compound([solid(mesh()), solid(mesh())]))).toBe(true)
    expect(isVolumetric(compound([solid(mesh()), { positions: new Float32Array(), kind: 'face' } as never]))).toBe(false)
    expect(isVolumetric(compound([]))).toBe(false)
  })

  it('内核 compound：按子实体探针；无子实体（游离草图）算否', () => {
    useFakeKernel()
    expect(isVolumetric(fromBrep(mesh(), { solid: { type: 'compound', solids: 1 } }))).toBe(true)
    expect(isVolumetric(fromBrep(mesh(), { solid: { type: 'compound', solids: 0 } }))).toBe(false)
  })

  it('非对象一律 false（不抛错）', () => {
    expect(isVolumetric(null)).toBe(false)
    expect(isVolumetric(undefined)).toBe(false)
    expect(isVolumetric(42)).toBe(false)
  })
})

describe('displayChannel（派生表 2）', () => {
  it('1D 走 wireframe，其余走 mesh', () => {
    useFakeKernel()
    expect(displayChannel(fromBrep(mesh(), { solid: { type: 'wire' } }))).toBe('wireframe')
    expect(displayChannel(fromBrep(mesh(), { solid: { type: 'edge' } }))).toBe('wireframe')
    expect(displayChannel(fromBrepFace(mesh(), { solid: { type: 'face' } }))).toBe('mesh')
    expect(displayChannel(solid(mesh()))).toBe('mesh')
  })
})

describe('volumetricOfValue（消费判定的共用入口）', () => {
  it('非几何值 / 不可判定 → undefined（调用方按体积型保守处理）', () => {
    expect(volumetricOfValue(undefined)).toBeUndefined()
    expect(volumetricOfValue(null)).toBeUndefined()
    expect(volumetricOfValue(3)).toBeUndefined()
    expect(volumetricOfValue({ foo: 1 })).toBeUndefined()
  })

  it('几何值 → true / false', () => {
    useFakeKernel()
    expect(volumetricOfValue(solid(mesh()))).toBe(true)
    expect(volumetricOfValue(fromBrepFace(mesh(), { solid: { type: 'face' } }))).toBe(false)
  })
})

describe('缓存与兼容入口', () => {
  it('kind 结果进 WeakMap：同一对象第二次解析不再问内核', () => {
    let asked = 0
    const kernel = {
      shapeType: () => {
        asked += 1
        return 'solid' as ShapeType
      },
      getSubShapes: () => [],
    }
    configureBackends({
      contractVersion: CONTRACT_VERSION,
      config: { mode: 'brep' },
      kernel: { brep: kernel as never, csg: undefined, sdf: undefined },
      fonts: undefined, texture: undefined, assets: undefined, events: undefined, cad: {},
    } as unknown as Backends)
    const s = fromBrep(mesh(), { solid: { type: 'solid' } })
    expect(getShapeKind(s)).toBe('solid')
    const afterFirst = asked
    expect(getShapeKind(s)).toBe('solid')
    expect(asked).toBe(afterFirst)
    // GOTCHA：形状不可变，缓存本身不需要失效；这个出口只给测试模拟"同一对象换句柄"用。
    clearShapeKindCacheForTest(s)
    expect(getShapeKind(s)).toBe('solid')
    expect(asked).toBeGreaterThan(afterFirst)
  })

  it('isWireLike 是 isCurveShape 的兼容入口：wire / edge / 旧 curve 快照都算', () => {
    useFakeKernel()
    expect(isWireLike(fromBrep(mesh(), { solid: { type: 'wire' } }))).toBe(true)
    expect(isWireLike(fromBrep(mesh(), { solid: { type: 'edge' } }))).toBe(true)
    expect(isWireLike({ positions: new Float32Array(), kind: 'curve' } as never)).toBe(true)
    expect(isWireLike(fromBrepFace(mesh(), { solid: { type: 'face' } }))).toBe(false)
    expect(isWireLike(solid(mesh()))).toBe(false)
  })
})

describe('面产物不挂建模 verb（决策 4 的运行时面）', () => {
  it('实体有 fillet / chamfer，面没有', () => {
    // 命名空间构建会注册 modeling attacher（生产路径同款装配）。
    createApiNamespaceWithEditorOps()
    useFakeKernel()
    const box = fromBrep(mesh(), { solid: { type: 'solid' } }) as unknown as Record<string, unknown>
    const face = fromBrepFace(mesh(), { solid: { type: 'face' } }) as unknown as Record<string, unknown>
    expect(typeof box.fillet).toBe('function')
    expect(face.fillet).toBeUndefined()
    // 外观方法两边都有（面能上色、能写 meta）。
    expect(typeof face.setColor).toBe('function')
  })
})