/**
 * naming/mesh-primitive.test.ts — M4 mesh/primitive 兼容测试（§5）
 *
 * Phase 1.8（D6）后的形态：
 * - **assignPrimitiveFaceRoles 已删除**——primitive 假拓扑不再派生 role
 *   （拓扑身份是 BREP 专有能力）。本文件改为钉住「primitive/mesh 行只填 hint、
 *   origin/role 显式 null」这一新契约。
 * - mesh hint-only：origin=null、role=null（GOTCHA：曾是 `role=''` + origin=part 名，
 *   1.8 后空串兜底已删，消费方不得再期待非空 role）。
 * - 链切换降级（§5.4）：BREP 面 hint 快照在解析时走 geometric-fallback
 */

import { describe, it, expect } from 'vitest'
import { asPartName } from '../../../src/identity'
import { buildPartNaming } from '../../../src/topology/naming/build-naming'
import { resolveFaceTopo, type ResolutionContext } from '../../../src/topology/naming/resolve-face'
import { resolveTopoRef } from '../../../src/topology/naming/resolver'
import type { FaceTopoRef } from '../../../src/topology/naming/types'

// ── cube 固定面序（与 3d_editor lib/primitives-topology/cube.ts 一致：+X,-X,+Y,-Y,+Z,-Z）──

const cubeFaceRows = [
  { surfaceType: 'plane', normal: [1, 0, 0], center: [5, 5, 5], area: 100 },
  { surfaceType: 'plane', normal: [-1, 0, 0], center: [0, 5, 5], area: 100 },
  { surfaceType: 'plane', normal: [0, 1, 0], center: [5, 5, 5], area: 100 },
  { surfaceType: 'plane', normal: [0, -1, 0], center: [5, 0, 5], area: 100 },
  { surfaceType: 'plane', normal: [0, 0, 1], center: [5, 5, 10], area: 100 },
  { surfaceType: 'plane', normal: [0, 0, -1], center: [5, 5, 0], area: 100 },
]

// ── fake kernel（BREP assignRoles 对照用，可枚举面描述）──

// ── primitive 假拓扑已删（Phase 1.8 / D6）──
// GOTCHA：assignPrimitiveFaceRoles 曾按「固定面序 + 面行几何」给 primitive 面
// 派生语义 role（'box:top' 等）——那是 mesh 侧的伪拓扑：不跨 op 传播、不抗参数
// 变化，且与 roles.ts 的 ROLE_ASSIGNERS 是同一词汇表的第二次手抄。Phase 1.8
// 整体删除：primitive/mesh 的 naming 行只填 hint，origin/role 显式 null。
// 与预期不一致的消费方式（期待非空 role）必须改为按 null 显式分支。

describe('buildPartNaming primitive（Phase 1.8 后：无身份，只填 hint）', () => {
  it('emits origin=null / role=null rows for primitive parts (D6)', () => {
    const naming = buildPartNaming({
      source: 'primitive',
      partName: asPartName('cube1'),
      faces: cubeFaceRows,
      edges: [],
    })
    expect(naming.faceNaming).toHaveLength(cubeFaceRows.length)
    for (const row of naming.faceNaming) {
      expect(row.origin).toBeNull()
      expect(row.role).toBeNull()
      expect(row.hint.surfaceType).toBe('plane')
    }
  })
})

// ── mesh hint-only（§5.3）──

describe('mesh hint-only naming（§5.3 + Phase 1.8）', () => {
  it('fills only hints with origin=null / role=null for mesh parts (GOTCHA: was role="")', () => {
    const naming = buildPartNaming({
      source: 'mesh',
      partName: asPartName('stl1'),
      faces: [{ surfaceType: 'plane', normal: [0, 0, 1], center: [5, 5, 10], area: 42 }],
      edges: [{ length: 10, center: [0, 0, 10] }],
    })
    // Phase 1.8：role='' 静默兜底已删——无身份是显式 null，消费方按 null 分支
    expect(naming.faceNaming[0].role).toBeNull()
    expect(naming.faceNaming[0].origin).toBeNull()
    expect(naming.edgeNaming[0].faces).toBeNull() // 无邻接
  })

  it('captures a hint-only FaceTopoRef from a mesh naming row and resolves by geometry', () => {
    // STL 选面 → 几何兜底解析（§5.3）。身份字段为 null 的行不能构造 TopoRef——
    // 这里直接以 hint 构造 ref 验证「mesh 只能几何兜底」的解析路径仍可用。
    const naming = buildPartNaming({
      source: 'mesh',
      partName: asPartName('stl1'),
      faces: [{ surfaceType: 'plane', normal: [0, 0, 1], center: [5, 5, 10], area: 42 }],
      edges: [],
    })
    const ref: FaceTopoRef = {
      kind: 'face',
      origin: 's0' as never, // 无真实 StmtId 语境：只走几何兜底，origin 不参与匹配
      role: '',
      hint: { kind: 'face', surfaceType: 'plane', normal: [0, 0, 1], center: [5, 5, 10], area: 42 },
    }
    // 解析走「面 hint 快照」geometric-fallback（无 roleTable）
    const ctx: ResolutionContext = {
      kernel: null,
      faces: [{ ordinal: 1, row: naming.faceNaming[0].hint }],
    }
    const res = resolveFaceTopo(ref, ctx)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.ordinal).toBe(1)
      expect(res.confidence).toBe('geometric-fallback')
    }
  })
})

// ── 链切换降级（§5.4）──

describe('链切换降级（§5.4 reference-resolution degradation）', () => {
  it('resolves a BREP-face TopoRef through the face-hint snapshot after the chain drops to mesh', () => {
    // 切换点：solid 句柄消失、hash 血缘终止，但 {origin,role} 与 hint 作为纯数据保留。
    // 该 part 的 roleTable 不再更新/不再适用（mesh 快照无 hash）→ 解析走面 hint 快照几何兜底。
    const ref: FaceTopoRef = {
      kind: 'face',
      origin: 's_box' as never,
      role: 'top',
      hint: { kind: 'face', surfaceType: 'plane', normal: [0, 0, 1], center: [5, 5, 10], area: 100 },
    }
    const hintSnapshot = { surfaceType: 'plane', normal: [0, 0, 1], center: [5, 5, 10], area: 100 }
    const ctx: ResolutionContext = {
      kernel: null,
      faces: [{ ordinal: 3, row: hintSnapshot }],
      // 链切换后 roleTable 不适用于 mesh 快照：缺省（不传）→ 只走几何兜底
    }
    const res = resolveFaceTopo(ref, ctx)
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.ordinal).toBe(3)
      expect(res.confidence).toBe('geometric-fallback')
    }
  })

  it('reports not-found when the degraded hint matches nothing (explicit, no silent ordinal)', () => {
    const ref: FaceTopoRef = {
      kind: 'face',
      origin: 's_box' as never,
      role: 'top',
      hint: { kind: 'face', surfaceType: 'plane', normal: [0, 0, 1], center: [5, 5, 10], area: 100 },
    }
    const ctx: ResolutionContext = {
      kernel: null,
      faces: [{ ordinal: 1, row: { surfaceType: 'cylinder', center: [100, 100, 100] } }],
    }
    try {
      resolveTopoRef(ref, ctx)
      expect.unreachable('should have thrown')
    } catch (e) {
      expect((e as { code?: string }).code).toBe('E_TOPO_NOT_FOUND')
    }
  })
})
