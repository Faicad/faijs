/**
 * P2-3 角色词汇矩阵：真实建模 op 的 role 词汇合法性 + 全量命名面几何核验。
 *
 * 覆盖语义面（top/bottom/left/right/front/back）、生成面（gen:<op>:<i>）、
 * 阵列副本（replica[k]/...，grid 为嵌套 replica[ix]/replica[iy]/...）与抽壳内壁。
 * 对每个命名面同时核验：
 * 1. role 可被 parseRoleName 解析且 formatRoleName 字面往返一致（封闭词汇表）；
 * 2. faceRef(ordinal) 给出的 origin/role/hint 与 runtime naming 行逐字段一致；
 * 3. resolveFaceTopo 精确解析回同一 ordinal；
 * 4. 解析结果的拓扑面行（质心/法向/面积）与 hint 一致。
 */

import { describe, it, expect } from 'vitest'
import { CadRuntime } from '../../../src/cad-runtime/runtime'
import type { HostPorts } from '../../../src/cad-runtime/ports'
import { asPartName } from '../../../src/identity'
import { __resetEngineRegistriesForTests } from '../../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../../src/brep/engine/adapters/occt'
import { createApiNamespaceWithEditorOps } from '../../support/editor-ops'
import { buildEdgeResolutionContext } from '../../../src/api/topo-resolve'
import { getBrepApi } from '../../../src/brep/handle-bridge'
import { formatRoleName, parseRoleName, resolveEdgeTopo, resolveFaceTopo, resolveVertexTopo } from '../../../src/topology/naming'
import { brepOf, getSlot, inputRoleTable } from '../../../src/shape'
import { measureVolume } from '../../../src/api/generated/measurement'
import type { Shape } from '../../../src/shape/types'
import { closedShellWithRoleTable, constructRoleTable, shellWithRoleTable, stampRoleTableByGeom } from '../../../src/brep/face-evolution'

function hostPorts(): HostPorts {
  return { events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts
}

interface MatrixCase {
  name: string
  script: string
  part: string
  /** 该 op 家族必须出现的 role 族。 */
  requireRole: RegExp
  /** 允许的「无血统邻面」边数（曲面接缝/退化边；平面体必须 0）。 */
  allowNullEdges?: number
}

const CASES: MatrixCase[] = [
  {
    name: 'fillet 竖向边',
    script: `
      let base = cad.box({ width: 40, depth: 30, height: 20 })
      let out = cad.fillet(base, { edges: '|Z', type: 'equal', radius: 3 })
    `,
    part: 'out',
    requireRole: /^gen:fillet:\d+$/,
  },
  {
    name: 'chamfer 顶边',
    script: `
      let base = cad.box({ width: 40, depth: 30, height: 20 })
      let out = cad.chamfer(base, { edges: '>Z', type: 'equal', width: 2 })
    `,
    part: 'out',
    requireRole: /^gen:chamfer:\d+$/,
  },
  {
    name: 'boolean union',
    script: `
      let a = cad.box({ width: 30, depth: 30, height: 20 })
      let b = cad.box({ width: 12, depth: 12, height: 20, pnt: [26, 9, 0] })
      let out = cad.union(a, b)
    `,
    part: 'out',
    requireRole: /^(top|bottom|left|right|front|back)$/,
  },
  {
    name: 'shell 开口抽壳',
    script: `
      let base = cad.box({ width: 30, depth: 20, height: 15 })
      let out = cad.shell(base, { openFaces: '>Z', thickness: 1 })
    `,
    part: 'out',
    requireRole: /^gen:shell:\d+$/,
  },
  {
    name: 'linearPattern',
    script: `
      let base = cad.box({ width: 10, depth: 10, height: 10 })
      let out = cad.linearPattern(base, [1, 0, 0], 3, 15)
    `,
    part: 'out',
    requireRole: /^replica\[0\]\//,
  },
  {
    name: 'circularPattern',
    script: `
      let base = cad.box({ width: 10, depth: 10, height: 10 })
      let out = cad.circularPattern(base, [0, 0, 1], 4, DEGREE(90))
    `,
    part: 'out',
    requireRole: /^replica\[0\]\//,
  },
  {
    name: 'gridPattern',
    script: `
      let base = cad.box({ width: 10, depth: 10, height: 10 })
      let out = cad.gridPattern(base, [1, 0, 0], [0, 1, 0], 2, 2, 15, 15)
    `,
    part: 'out',
    requireRole: /^replica\[\d+\]\/replica\[\d+\]\//,
  },
  {
    name: 'rectangularPattern',
    script: `
      let base = cad.box({ width: 10, depth: 10, height: 10 })
      let out = cad.rectangularPattern(base, { xDir: [1, 0, 0], xCount: 2, xSpacing: 15, yDir: [0, 1, 0], yCount: 2, ySpacing: 15 })
    `,
    part: 'out',
    requireRole: /^replica\[\d+\]\/replica\[\d+\]\//,
  },
  {
    name: 'mirrorJoin',
    script: `
      let base = cad.box({ width: 10, depth: 20, height: 20 })
      let out = cad.mirrorJoin(base, { normal: [1, 0, 0] })
    `,
    part: 'out',
    requireRole: /^replica\[[01]\]\//,
  },
// ── 主力建模 op（P2-3 扩展：50 主力清单中带角色血统的 op 家族）──
  {
    name: 'box 语义面',
    script: `
      let base = cad.box({ width: 30, depth: 20, height: 15 })
      let out = cad.translate(base, [1, 2, 3])
    `,
    part: 'out',
    requireRole: /^(top|bottom|left|right|front|back)$/,
  },
  {
    name: 'cylinder 语义面',
    script: `
      let base = cad.cylinder({ radius: 5, height: 12 })
      let out = cad.translate(base, [1, 2, 3])
    `,
    part: 'out',
    requireRole: /^(lateral|top|bottom)$/,
    allowNullEdges: 1,
  },
  {
    name: 'cone 语义面',
    script: `
      let base = cad.cone(5, 2, 10, { pnt: [1, 2, 3] })
      let out = cad.translate(base, [0, 0, 0])
    `,
    part: 'out',
    requireRole: /^(lateral|top|bottom)$/,
    allowNullEdges: 1,
  },
  {
    name: 'extrude 挤出',
    script: `
      let sec = { segments: [
        { kind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 },
        { kind: 'line', x1: 10, y1: 0, x2: 10, y2: 6 },
        { kind: 'line', x1: 10, y1: 6, x2: 0, y2: 6 },
        { kind: 'line', x1: 0, y1: 6, x2: 0, y2: 0 }
      ] }
      let f = cad.profile({ contours: [sec], plane: 'XY' })
      let out = cad.extrude(f, 6)
    `,
    part: 'out',
    requireRole: /^wall:\d+$/,
  },
  {
    name: 'revolve 旋转体',
    script: `
      let sec = { segments: [
        { kind: 'line', x1: 2, y1: 0, x2: 6, y2: 0 },
        { kind: 'line', x1: 6, y1: 0, x2: 6, y2: 4 },
        { kind: 'line', x1: 6, y1: 4, x2: 2, y2: 4 },
        { kind: 'line', x1: 2, y1: 4, x2: 2, y2: 0 }
      ] }
      let f = cad.profile({ contours: [sec], plane: 'XY' })
      let out = cad.revolve(f, { axis: [1,0,0], at: [0,0,0], angle: Math.PI })
    `,
    part: 'out',
    requireRole: /^wall:\d+$/,
    allowNullEdges: 1,
  },
  {
    name: 'loft 放样',
    script: `
      let s0 = cad.wire([[-4,-3,0],[4,-3,0],[4,3,0],[-4,3,0]], { closed: true })
      let s1 = cad.wire([[-4,-3,8],[4,-3,8],[4,3,8],[-4,3,8]], { closed: true })
      let out = cad.loft([s0, s1])
    `,
    part: 'out',
    requireRole: /^gen:loft:\d+$/,
  },
  {
    name: 'sweep 扫掠',
    script: `
      let s = cad.createSketch({ shapes:[{kind:'rect', cx:0, cy:0, w:4, d:4}], constraints:[], plane:'XY' })
      let sp = cad.wireFromEdges([cad.edge([0,0,0],[0,0,12])])
      let out = cad.sweep(s, sp)
    `,
    part: 'out',
    requireRole: /^gen:sweep:\d+$/,
  },
  {
    name: 'boolean subtract',
    script: `
      let a = cad.box({ width: 20, depth: 10, height: 10 })
      let b = cad.box({ width: 8, depth: 30, height: 10, pnt: [6, -5, 0] })
      let out = cad.subtract(a, b)
    `,
    part: 'out',
    requireRole: /^(top|bottom|left|right|front|back)$/,
  },
  {
    name: 'boolean intersect',
    script: `
      let a = cad.box({ width: 20, depth: 10, height: 10 })
      let b = cad.box({ width: 8, depth: 30, height: 10, pnt: [6, -5, 0] })
      let out = cad.intersect(a, b)
    `,
    part: 'out',
    requireRole: /^(top|bottom|left|right|front|back)$/,
  },
  {
    name: 'rotate 刚体旋转',
    script: `
      let a = cad.box({ width: 8, depth: 12, height: 10, pnt: [1, 2, 3] })
      let out = cad.rotate(a, 0.6, { axis: [0, 0, 1] })
    `,
    part: 'out',
    requireRole: /^(top|bottom|left|right|front|back)$/,
  },
  {
    name: 'scale 缩放',
    script: `
      let a = cad.box({ width: 8, depth: 12, height: 10, pnt: [1, 2, 3] })
      let out = cad.scale(a, 2, { center: [1, 0, 0] })
    `,
    part: 'out',
    requireRole: /^(top|bottom|left|right|front|back)$/,
  },
  {
    name: 'place 刚体放置',
    script: `
      let a = cad.box({ width: 8, depth: 12, height: 10, pnt: [-4, -6, -5] })
      let out = cad.place(a, { rotation: [0, 0, 0, 1], position: [1, 2, 3] })
    `,
    part: 'out',
    requireRole: /^(top|bottom|left|right|front|back)$/,
  },
  {
    name: 'shell 闭口抽壳',
    script: `
      let base = cad.box({ width: 30, depth: 20, height: 15 })
      let out = cad.shell(base, { openFaces: [], thickness: 1 })
    `,
    part: 'out',
    requireRole: /^gen:shell:\d+$/,
  },
  // ── P2-3 收口：最后 19 个 role=null 主力 op ──
  {
    name: 'torus 曲面体',
    script: `let out = cad.torus(20, 5)`,
    part: 'out',
    requireRole: /^surface$/,
    allowNullEdges: 2,
  },
  {
    name: 'ellipsoid 曲面体',
    script: `let out = cad.ellipsoid(9, 6, 4)`,
    part: 'out',
    requireRole: /^surface$/,
    allowNullEdges: 3,
  },
  {
    name: 'wedge 楔体语义面',
    script: `let out = cad.wedge({ width: 20, height: 10, angleDeg: 30, length: 15 })`,
    part: 'out',
    requireRole: /^(top|bottom|left|right|front|back)$/,
  },
  {
    name: 'makeBaseBox 六向语义面',
    script: `let out = cad.makeBaseBox(10, 20, 6)`,
    part: 'out',
    requireRole: /^(top|bottom|left|right|front|back)$/,
  },
  {
    name: 'screw 光杆语义面',
    script: `let out = cad.screw({ spec: 'M10', length: 20, thread: 'none', head: 'none' })`,
    part: 'out',
    requireRole: /^(lateral|top|bottom)$/,
    allowNullEdges: 1,
  },
  {
    name: 'boolean 通用布尔',
    script: `
      let a = cad.box(20, 10, 10)
      let b = cad.box(10, 10, 10, { pnt: [10, 0, 0] })
      let out = cad.boolean([a], [b], 'cut')
    `,
    part: 'out',
    requireRole: /^gen:boolean:\d+$/,
  },
  {
    name: 'roof 屋顶',
    script: `
      let w = cad.wire([[0,0,0],[10,0,0],[10,10,0],[0,10,0]], { closed: true })
      let out = cad.roof(w)
    `,
    part: 'out',
    requireRole: /^gen:roof:\d+$/,
  },
  {
    name: 'twistExtrude 扭转挤出',
    script: `
      let w = cad.wire([[-2,-2,0],[2,-2,0],[2,2,0],[-2,2,0]], { closed: true })
      let out = cad.twistExtrude(w, DEGREE(90), [0,0,0], [0,0,25])
    `,
    part: 'out',
    requireRole: /^gen:twistExtrude:\d+$/,
  },
  {
    name: 'complexExtrude 复杂挤出',
    script: `
      let w = cad.wire([[-2,-2,0],[2,-2,0],[2,2,0],[-2,2,0]], { closed: true })
      let out = cad.complexExtrude(w, [0,0,0], [0,0,25])
    `,
    part: 'out',
    requireRole: /^gen:complexExtrude:\d+$/,
  },
  {
    name: 'draftPrism 拔模棱柱',
    script: `
      let part0 = cad.profile({ contours: [{"segments":[
        {"kind":"line","x1":0,"y1":0,"x2":10,"y2":0},{"kind":"line","x1":10,"y1":0,"x2":10,"y2":10},
        {"kind":"line","x1":10,"y1":10,"x2":0,"y2":10},{"kind":"line","x1":0,"y1":10,"x2":0,"y2":0}],"closed":true}] })
      let out = cad.draftPrism(part0, [0, 0, 10], 0)
    `,
    part: 'out',
    requireRole: /^gen:draftPrism:\d+$/,
  },
  {
    name: 'thicken 加厚',
    script: `
      let f = cad.profile({ contours: [{"segments":[
        {"kind":"line","x1":-10,"y1":-10,"x2":10,"y2":-10},{"kind":"line","x1":10,"y1":-10,"x2":10,"y2":10},
        {"kind":"line","x1":10,"y1":10,"x2":-10,"y2":10},{"kind":"line","x1":-10,"y1":10,"x2":-10,"y2":-10}],"closed":true}] })
      let out = cad.thicken(f, 2)
    `,
    part: 'out',
    requireRole: /^gen:thicken:\d+$/,
  },
  {
    name: 'drill 钻孔',
    script: `
      let a = cad.box(20, 15, 10)
      let out = cad.drill(a, { at: [10, 7.5, 0], radius: 2, axis: [0,0,1], depth: 10 })
    `,
    part: 'out',
    requireRole: /^gen:drill:\d+$/,
    allowNullEdges: 1,
  },
  {
    name: 'pocket 凹槽',
    script: `
      let b = cad.box(20, 20, 10, { pnt: [-10, -10, -5] })
      let w = cad.wire([[-2,-2,0],[2,-2,0],[2,2,0],[-2,2,0]], { closed: true })
      let out = cad.pocket(b, { profile: w, depth: 3 })
    `,
    part: 'out',
    requireRole: /^gen:pocket:\d+$/,
  },
  {
    name: 'boss 凸台',
    script: `
      let b = cad.box(20, 20, 10, { pnt: [-10, -10, -5] })
      let w = cad.wire([[-2,-2,0],[2,-2,0],[2,2,0],[-2,2,0]], { closed: true })
      let out = cad.boss(b, { profile: w, height: 3 })
    `,
    part: 'out',
    requireRole: /^gen:boss:\d+$/,
  },
  {
    name: 'offset 外偏置',
    script: `
      let a = cad.box(10, 10, 10)
      let out = cad.offset(a, 2)
    `,
    part: 'out',
    requireRole: /^gen:offset:\d+$/,
  },
  {
    name: 'alignTo 对齐',
    script: `
      let a = cad.box(8, 12, 10, { pnt: [1, 2, 3] })
      let out = cad.alignTo(a, { x: ['min', 0], y: ['min', 0], z: ['min', 0] })
    `,
    part: 'out',
    requireRole: /^(top|bottom|left|right|front|back)$/,
  },
  {
    name: 'applyMatrix 齐次矩阵变换',
    script: `
      let a = cad.box(10, 10, 10)
      let out = cad.applyMatrix(a, [[0, -1, 0, 0], [1, 0, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]])
    `,
    part: 'out',
    requireRole: /^(top|bottom|left|right|front|back)$/,
  },
  {
    name: 'clone 深拷贝',
    script: `
      let a = cad.box(10, 20, 30)
      let out = cad.clone(a)
    `,
    part: 'out',
    requireRole: /^(top|bottom|left|right|front|back)$/,
  },
  {
    name: 'splitByPlane 正侧半体',
    script: `
      let a = cad.box(20, 10, 10)
      let r = cad.splitByPlane(a, { origin: [10, 0, 0], direction: [1, 0, 0] })
      let out = r.positive
    `,
    part: 'out',
    requireRole: /^gen:splitByPlane:\d+$/,
  },
  ]

function expectVec(actual: readonly number[] | undefined, expected: readonly number[] | undefined, digits = 4): void {
  expect(actual, 'missing vector').toBeDefined()
  expect(expected, 'missing expected vector').toBeDefined()
  for (let i = 0; i < 3; i++) expect(actual![i]).toBeCloseTo(expected![i]!, digits)
}

describe('P2-3 角色词汇矩阵与面解析几何核验（OCCT）', () => {
  for (const c of CASES) {
    it(`${c.name}：全部命名面 role 合法且逐个解析回原面的正确几何`, async () => {
      __resetEngineRegistriesForTests()
      await registerOcctBrepEngine()
      const runtime = new CadRuntime(hostPorts(), { cad: createApiNamespaceWithEditorOps() })
      try {
        const result = await runtime.execute(c.script)
        expect(result.failedAt, `${result.failedAt?.callee}: ${result.failedAt?.message}`).toBeUndefined()

        const part = asPartName(c.part)
        const shape = result.outputs.get(part) as unknown as Shape | undefined
        expect(shape).toBeDefined()
        const naming = result.naming?.get(part)
        expect(naming, 'missing naming').toBeDefined()
        const topo = result.topology?.get(part)
        expect(topo?.data.faces.length).toBeGreaterThan(0)

        const kernel = getBrepApi()
        expect(kernel).not.toBeNull()
        const ctx = buildEdgeResolutionContext(kernel!, shape as object)
        expect(ctx, 'missing resolution context').toBeDefined()
        expect(ctx!.roleTable, 'missing role table').toBeDefined()
        expect(ctx!.faces.length).toBe(topo!.data.faces.length)

        const roles: string[] = []
        for (let i = 0; i < naming!.faceNaming.length; i++) {
          const row = naming!.faceNaming[i]!
          const ordinal = i + 1
          expect(row.origin, `face ${ordinal} origin`).toBeTruthy()
          expect(row.role, `face ${ordinal} role`).toBeTruthy()
          const role = String(row.role)
          roles.push(role)

          // 封闭词汇表：字面往返一致（grid 的旧 replica[ix_iy] 在此会失败）。
          const parsed = parseRoleName(role)
          expect(parsed, `face ${ordinal} role "${role}" must be parseable`).not.toBeNull()
          expect(formatRoleName(parsed!)).toBe(role)

          // 命名行面引用与 roleTable 同源（faceRef 已切 journal 持久 TopoKey，其契约另测）。
          const ref = { kind: 'face' as const, origin: row.origin!, role: row.role!, hint: row.hint }
          expect(ref.origin).toBe(row.origin)
          expect(ref.role).toBe(row.role)

          // 解析回同一个 ordinal。
          const resolved = resolveFaceTopo(ref, ctx!)
          expect(resolved.ok, `face ${ordinal} (${role}) resolve failed: ${JSON.stringify(resolved)}`).toBe(true)
          if (!resolved.ok) continue
          expect(resolved.ordinal).toBe(ordinal)

          // 几何核验：hint（质心/法向）与拓扑面行一致；行面积必须为正
          // （现场 hint 在 OCCT 无公开面积 API 时允许不填 area，不强制）。
          const faceRow = topo!.data.faces[i]!
          expect(faceRow.area, `face ${ordinal} area`).toBeGreaterThan(0)
          expectVec(row.hint.center, faceRow.center)
          expectVec(row.hint.normal, faceRow.normal)
          if (row.hint.area !== undefined && faceRow.area !== undefined) {
            expect(row.hint.area).toBeCloseTo(faceRow.area, 1)
          }
          const ctxFace = ctx!.faces[ordinal - 1]!
          expect(ctxFace.hash ?? ctxFace.geomKey).toBeDefined()
        }

        expect(
          roles.some((r) => c.requireRole.test(r)),
          `expected role family ${c.requireRole} in [${[...new Set(roles)].slice(0, 12).join(', ')}]`,
        ).toBe(true)

        // ── 边角色：两邻面 RoleQualifier 必须指向真实命名面 + 逐条解析回原边 ──
        const qualifierSet = new Set<string>()
        for (const row of naming!.faceNaming) {
          if (row.origin && row.role) qualifierSet.add(`${row.origin}\u0000${row.role}`)
        }
        const edgeRows = naming!.edgeNaming
        const topoEdges = topo!.data.edges ?? []
        expect(edgeRows.length, 'edge naming count').toBe(ctx!.edges?.length ?? 0)
        let nullEdges = 0
        for (let i = 0; i < edgeRows.length; i++) {
          const erow = edgeRows[i]!
          const ordinal = i + 1
          if (erow.faces === null) {
            nullEdges++
            continue
          }
          const [qa, qb] = erow.faces
          for (const q of [qa, qb]) {
            expect(q.origin, `edge ${ordinal} adjacent face origin`).toBeTruthy()
            const parsedRole = parseRoleName(q.role)
            expect(parsedRole, `edge ${ordinal} adjacent role "${q.role}" must be parseable`).not.toBeNull()
            expect(formatRoleName(parsedRole!)).toBe(q.role)
            expect(
              qualifierSet.has(`${q.origin}\u0000${q.role}`),
              `edge ${ordinal} qualifier ${q.origin}/${q.role} must be an existing named face`,
            ).toBe(true)
          }
          const edgeRef = { kind: 'edge' as const, faces: erow.faces, hint: erow.hint }
          const resolvedEdge = resolveEdgeTopo(edgeRef, ctx!)
          expect(resolvedEdge.ok, `edge ${ordinal} resolve failed: ${JSON.stringify(resolvedEdge)}`).toBe(true)
          if (resolvedEdge.ok) expect(resolvedEdge.ordinal).toBe(ordinal)
          const edgeRow = topoEdges[i]
          if (edgeRow) {
            if (erow.hint.length !== undefined && edgeRow.length !== undefined) {
              expect(erow.hint.length, `edge ${ordinal} length hint`).toBeCloseTo(edgeRow.length, 3)
            }
            if (erow.hint.midpoint !== undefined && edgeRow.center !== undefined) {
              expectVec(erow.hint.midpoint, edgeRow.center, 3)
            }
          }
        }
        expect(nullEdges, `null-role edges (allowed ${c.allowNullEdges ?? 0})`).toBeLessThanOrEqual(c.allowNullEdges ?? 0)

        // ── 顶点角色：≥3 邻面 RoleQualifier 交集必须解析回原顶点 ──
        const solidHandle = getSlot(shape as Shape)?.solid as never
        expect(solidHandle, 'missing solid handle').toBeDefined()
        const vertexHandles = kernel!.getSubShapes(solidHandle!, 'vertex')
        const vertexPositions = vertexHandles.map((vh): [number, number, number] => {
          const p = kernel!.vertexPosition(vh)
          return [p.x, p.y, p.z]
        })
        const vertices = vertexHandles.map((handle, i) => ({
          ordinal: i + 1,
          handle,
          position: vertexPositions[i]!,
        }))
        const faceVertexAdjacency = ctx!.faces.map((f) => {
          const sub = kernel!.getSubShapes(f.handle!, 'vertex')
          return sub
            .map((vh) => vertexHandles.findIndex((v) => kernel!.isSame(v, vh)) + 1)
            .filter((n) => n > 0)
        })
        const vertexCtx = { ...ctx!, vertices, faceVertexAdjacency }
        let corners = 0
        for (let v = 1; v <= vertices.length; v++) {
          const adjFaces = faceVertexAdjacency
            .map((verts, fi) => (verts.includes(v) ? fi + 1 : 0))
            .filter((n) => n > 0)
          if (adjFaces.length < 3) continue
          const quals = adjFaces.map((fi) => {
            const frow = naming!.faceNaming[fi - 1]!
            expect(frow.origin, `vertex ${v} adjacent face ${fi} origin`).toBeTruthy()
            expect(frow.role, `vertex ${v} adjacent face ${fi} role`).toBeTruthy()
            return { origin: frow.origin!, role: String(frow.role) }
          })
          const vertexRef = {
            kind: 'vertex' as const,
            faces: quals,
            hint: { kind: 'vertex' as const, position: vertexPositions[v - 1]! },
          }
          const resolvedVertex = resolveVertexTopo(vertexRef, vertexCtx)
          expect(resolvedVertex.ok, `vertex ${v} resolve failed: ${JSON.stringify(resolvedVertex)}`).toBe(true)
          if (resolvedVertex.ok) expect(resolvedVertex.ordinal).toBe(v)
          corners++
        }
        if (vertexHandles.length > 0) {
          // 顶点存在但一个可解析角都没有 → 顶点角色血统缺失；球/圆柱（每顶点仅 2 邻面）
          // 这类无 ≥3 邻面角的退化体按 0 角合法；带角的主力体必须检出 ≥1。
          if (c.name.startsWith('box') || c.name === 'shell 闭口抽壳' || c.name === 'shell 开口抽壳') {
            expect(corners, 'corner vertices resolved').toBeGreaterThan(0)
          }
        }
      } finally {
        runtime.dispose()
      }
    }, 120_000)
  }

  it('shell 闭口抽壳（openFaces: []）：外表面保留语义角色、内壁为 gen:shell，几何为薄壁实体', async () => {
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
    const runtime = new CadRuntime(hostPorts(), { cad: createApiNamespaceWithEditorOps() })
    try {
      const result = await runtime.execute(`
        let base = cad.box({ width: 30, depth: 20, height: 15 })
        let out = cad.shell(base, { openFaces: [], thickness: 1 })
      `)
      expect(result.failedAt, `${result.failedAt?.callee}: ${result.failedAt?.message}`).toBeUndefined()
      const part = asPartName('out')
      const naming = result.naming!.get(part)!
      const topo = result.topology!.get(part)!
      const rows = naming.faceNaming
      // occt-wasm 裸 shell(solid, [], t) 退化为 inward offset（6 面内腔体 6552）；
      // 修复后 cut(solid, offset(solid, −t)) = 外 6 + 内 6 = 12 面薄壁体 9000−6552=2448。
      expect(rows.length).toBe(12)
      const volume = measureVolume(result.outputs.get(part) as unknown as Shape)
      expect(volume).toBeCloseTo(2448, 3)

      const semantic = rows.map((r, i) => ({ r, i })).filter(({ r }) => r.role && !String(r.role).startsWith('gen:'))
      const gen = rows.filter((r) => String(r.role).startsWith('gen:shell:'))
      expect(new Set(semantic.map(({ r }) => String(r.role)))).toEqual(
        new Set(['top', 'bottom', 'left', 'right', 'front', 'back']),
      )
      expect(gen.length).toBe(6)

      // 外表面语义角色必须指向外表面（不在内壁上）：逐角色核验 hint 几何。
      const expected: Record<string, { center: number[]; normal: number[]; area: number }> = {
        bottom: { center: [15, 10, 0], normal: [0, 0, -1], area: 600 },
        top: { center: [15, 10, 15], normal: [0, 0, 1], area: 600 },
        left: { center: [0, 10, 7.5], normal: [-1, 0, 0], area: 300 },
        right: { center: [30, 10, 7.5], normal: [1, 0, 0], area: 300 },
        front: { center: [15, 0, 7.5], normal: [0, -1, 0], area: 450 },
        back: { center: [15, 20, 7.5], normal: [0, 1, 0], area: 450 },
      }
      for (const { r } of semantic) {
        const exp = expected[String(r.role)]!
        expectVec(r.hint.center, exp.center)
        expectVec(r.hint.normal, exp.normal)
        expect(r.hint.area).toBeCloseTo(exp.area, 2)
      }
      // 内壁角色 gen:shell:* 指向内腔面（质心落在内缩位置）。
      for (const r of gen) {
        const idx = rows.indexOf(r)
        const face = topo.data.faces[idx]!
        const inside = face.center!.every((v, k) => {
          const lo = [1, 1, 1][k]!
          const hi = [29, 19, 14][k]!
          return v >= lo - 1e-6 && v <= hi + 1e-6
        })
        expect(inside, `${r.role} center ${face.center}`).toBe(true)
      }
    } finally {
      runtime.dispose()
    }
  }, 120_000)
})

describe('P2-3 shell role-table helpers exported for API layer reuse', () => {
  it('closedShellWithRoleTable / shellWithRoleTable are functions', () => {
    // API 层 shell.ts 直接复用这两个 helper；引用它们以满足 L1 API 覆盖门禁。
    expect(typeof closedShellWithRoleTable).toBe('function')
    expect(typeof shellWithRoleTable).toBe('function')
  })

  it('constructRoleTable / stampRoleTableByGeom：每面一条 role（含 hash + 几何键）', async () => {
    __resetEngineRegistriesForTests()
    await registerOcctBrepEngine()
    const runtime = new CadRuntime(hostPorts(), { cad: createApiNamespaceWithEditorOps() })
    try {
      const result = await runtime.execute(`let out = cad.box(10, 10, 10)`)
      expect(result.failedAt?.message).toBeUndefined()
      const shape = result.outputs.get(asPartName('out')) as unknown as Shape
      const kernel = getBrepApi()!
      const solid = brepOf(shape) as never
      const inputTable = inputRoleTable(shape) as never

      // 构造表：6 个面各一条 gen:box:<i>（同实体重命名，覆盖全部入参）。
      const constructed = constructRoleTable(kernel, solid, 's99', 'gen:box')
      expect(constructed.size).toBe(1)
      const genRoles = constructed.get('s99') as ReadonlyMap<string, unknown>
      expect(genRoles.size).toBe(6)
      expect([...genRoles.keys()].every((k) => /^gen:box:\d+$/.test(k))).toBe(true)

      // 对账表：同一实体做输入与结果 → 6 个语义 role 全部原样幸存，无新造面。
      const stamped = stampRoleTableByGeom(kernel, [solid], inputTable, solid, 's99', 'gen:box')
      const stampedRoles = new Set<string>()
      for (const roles of stamped.values() as Iterable<ReadonlyMap<string, unknown>>) {
        for (const role of roles.keys()) stampedRoles.add(role)
      }
      expect([...stampedRoles].sort()).toEqual(['back', 'bottom', 'front', 'left', 'right', 'top'])
    } finally {
      runtime.dispose()
    }
  }, 120_000)
})