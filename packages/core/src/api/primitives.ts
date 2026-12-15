/**
 * api primitives — 基本体创建库函数（box/sphere/cylinder/cone/wedge）
 *
 *
 * dispatchPath 静态判定 brep/mesh，产物经 solid()/fromBrep() 构造器创建。
 */

import type { Shape } from '../shape/types'
import { clampNRad, BREP_TESS, BREP_LAZY_TESS } from '../shape/types'
// B3 correction (2026-10-06): no library-face cad aggregate — import the impl from its own module.
import * as meshPrimitives from '../mesh/primitives'
import { primitiveToBrepSolid } from '../primitives/brep-primitives'
import { resolveTessellationFor } from '../brep/effective-deflection'
import {
  getBackends, getCurrentStmt, getTessellation, getTessellationTiming,
  reportRuntimeNoticeOnce,
  setPendingMeshSolid, setPendingMeshTopology, type TessellationDensity,
} from '../runtime-state'
import type { MeshSolidBackend } from '../brep/mesh-solid'
import { normalizeMeshSolid } from '../brep/mesh-solid'
import { getBrepApi } from '../brep/handle-bridge'
import { fromBrep, fromMeshSolid } from '../shape'
import { assignRoles } from '../topology/naming/roles'
import type { BrepLazyTessDescriptor } from '../brep/deferred-tess'
import type { Provenance } from '../topology/naming/lineage'
import { asPartName } from '../identity'
import { defineOp } from '../sdk'
import { assertPositiveNumber, assertNonNegativeNumber } from './assert'
import { faijsError } from './faijs-error'
import { ALIGN_BASE, ALIGN_CENTER_ALL, ALIGN_MIN_ALL, resolveAlign, type ResolvedAlign } from '../anchor'
import type { BrepHandle } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'

// ── per-op 参数自校验（Phase 2.2；api 层被直接 import 时的防御层） ──

/**
 * 锚点参数自校验：`align` / `centered` 的冲突与值域在 api 层就报错（run 之前的第一道防线）。
 * 真正的平移量在 brep/mesh 两条路径里由同一套 `anchorShift` 计算，这里只做判定。
 *
 * @param op - op 名（错误前缀）。
 * @param params - 原始 op 参数。
 * @param anchor - 锚点落点（sphere 把 `center` 传进来，其余传 `at`）。
 * @param atAlign - 给了锚点、未给 align/centered 时的默认逐轴对齐。
 * @param nativeAlign - 该图元的原生锚点（`align:'none'` 与裸调用共用）。
 */
function assertAnchorParams(
  op: string,
  params: Record<string, unknown>,
  anchor: unknown,
  atAlign: ResolvedAlign,
  nativeAlign: ResolvedAlign,
): void {
  resolveAlign({
    op,
    at: anchor as readonly [number, number, number] | undefined,
    align: params.align,
    centered: params.centered,
    atAlign,
    nativeAlign,
  })

  // 2026-12-14：`at` 的**有无**会改默认对齐（有 at → atAlign，无 at → nativeAlign，
  // 见 anchor.ts `resolveAlign` 第 4 条）。box 的 `atAlign` 是 ['center','center','min']
  // 而 `nativeAlign` 是 ['min','min','min'] —— 于是 `box(10,10,10,{at:[0,0,0]})` 与
  // `box(10,10,10)` 相差半个 X/Y 尺寸。这条规则是设计（存量几何依赖它），但对调用方
  // 完全不可见，实测直接把“居中盒”读错、进而误判布尔结果。这里只报一次提示，不改几何。
  if (anchor !== undefined && params.align === undefined && params.centered === undefined
      && (atAlign[0] !== nativeAlign[0] || atAlign[1] !== nativeAlign[1] || atAlign[2] !== nativeAlign[2])) {
    reportRuntimeNoticeOnce(
      `${op}:at-default-align`,
      `[faijs] ${op}: \`at\` 已给但没给 \`align\` —— 默认逐轴对齐 ` +
      `[${atAlign.map((a) => `'${a}'`).join(',')}]（X/Y 居中、Z 底面）。` +
      `要三轴居中写 align:'center'；要包围盒某侧贴到 at 写 align:'min'|'max'。` +
      `注意：省略 \`at\` 时用的是原生锚点 [${nativeAlign.map((a) => `'${a}'`).join(',')}]，两者不等价。`,
      { code: 'W_ANCHOR_AT_DEFAULT', op },
    )
  }
}

/**
 * Validate box parameters (brepjs contract, §4.1 A 决策): `width`, `depth` and
 * `height` must be positive numbers. The legacy `{ size }` object form is
 * removed — any call still passing `size` throws an explicit `E_ARGS_FORM`
 * error pointing at the new signature (error hint ≠ compatibility).
 * @param params - the raw box operation parameters.
 */
export function assertBoxParams(params: Record<string, unknown>): void {
  if (params.size !== undefined) {
    // 带 code 抛（`FaijsError`）：裸 `Error` 到脚本面只剩 `E_OP_FAILED`，调用方与 CI
    // 都读不到到底是哪种参数形态错（2026-12-14 实测：`toOpFailure` 只认 `.code`）。
    throw faijsError(
      'E_ARGS_FORM',
      '[faijs/args] box: the `box({ size })` object form is removed. ' +
      'box now uses `box(width, depth, height, { at?, centered?, segments? })`.',
      {
        hint: '位置形态：cad.box(10 * MM, 20 * MM, 30 * MM, { at: [0, 0, 0] })。' +
          '选项对象只作**尾参**，不替代前三个尺寸。',
        docsRef: '#box',
      },
    )
  }
  assertPositiveNumber(params.width, 'box.width')
  assertPositiveNumber(params.depth, 'box.depth')
  assertPositiveNumber(params.height, 'box.height')
  assertAnchorParams('box', params, params.at, ALIGN_BASE, ALIGN_MIN_ALL)
}

/**
 * Validate sphere parameters: `radius` must be a positive number.
 * 锚点：`center`（`at` 同义）是锚点落点，`align` 可把包围盒某一侧贴到该点。
 * @param params - the raw sphere operation parameters.
 */
export function assertSphereParams(params: Record<string, unknown>): void {
  assertPositiveNumber(params.radius, 'sphere.radius')
  assertAnchorParams('sphere', params, params.at ?? params.center, ALIGN_CENTER_ALL, ALIGN_CENTER_ALL)
}

/**
 * Validate cylinder parameters (brepjs contract, §4.3 A 决策): `radius` and
 * `height` must be positive. The legacy `{ center }` object key is removed — any
 * call still passing `center` throws an explicit `E_ARGS_FORM` error pointing at
 * the new signature (error hint ≠ compatibility, 裁决 3).
 * @param params - the raw cylinder operation parameters.
 */
export function assertCylinderParams(params: Record<string, unknown>): void {
  if (params.center !== undefined || params.size !== undefined) {
    throw new Error(
      '[faijs/args] cylinder: E_ARGS_FORM: the legacy object form is removed. ' +
      'cylinder now uses `cylinder(radius, height, { at?, centered?, segments? })`.',
    )
  }
  assertPositiveNumber(params.radius, 'cylinder.radius')
  assertPositiveNumber(params.height, 'cylinder.height')
  assertAnchorParams('cylinder', params, params.at, ALIGN_BASE, ALIGN_BASE)
}

/**
 * Validate cone parameters (brepjs contract, §4.1 P 决策): `radiusBottom` and
 * `height` must be positive, `radiusTop` must be non-negative. The legacy
 * `{ center }` object key is removed — any call still passing `center` throws an
 * explicit `E_ARGS_FORM` error pointing at the new signature (error hint ≠
 * compatibility, 裁决 3).
 * @param params - the raw cone operation parameters.
 */
export function assertConeParams(params: Record<string, unknown>): void {
  if (params.center !== undefined || params.size !== undefined) {
    throw new Error(
      '[faijs/args] cone: E_ARGS_FORM: the legacy object form is removed. ' +
      'cone now uses `cone(bottomRadius, topRadius, height, { at?, centered?, segments? })`.',
    )
  }
  assertPositiveNumber(params.radiusBottom, 'cone.radiusBottom')
  assertNonNegativeNumber(params.radiusTop, 'cone.radiusTop')
  assertPositiveNumber(params.height, 'cone.height')
  assertAnchorParams('cone', params, params.at, ALIGN_BASE, ALIGN_BASE)
}

/**
 * Validate wedge parameters: `width`, `height`, `angle`, and `length` must be
 * positive numbers.
 * @param params - the raw wedge operation parameters.
 */
export function assertWedgeParams(params: Record<string, unknown>): void {
  assertPositiveNumber(params.width, 'wedge.width')
  assertPositiveNumber(params.height, 'wedge.height')
  assertPositiveNumber(params.angle, 'wedge.angle')
  assertPositiveNumber(params.length, 'wedge.length')
}

/** BREP 路径：OCCT 精确构造 + 三角化 + fromBrep 登记（基本体无面演化；链根建 roleTable）。 */
function primitiveBrep(op: string, params: Record<string, unknown>): Shape {  const kernel = getBrepApi()
  const type = op === 'box' ? 'cube' : op
  const result = primitiveToBrepSolid(kernel, type as 'cube' | 'sphere' | 'cylinder' | 'cone' | 'wedge', params as never)
  // §3.2：链根建表——语义命名器按 op 类型给面命名（semantic 'top'/'lateral' 等，
  // Phase 1.7 已删 'box:' 前缀与位置兜底）。
  // Phase 1.6：origin 用链根语句的 StmtId（当前语句 id，§2.2/§4.1）——变量名会被
  // 改名/复用，StmtId 全局唯一，保证多个同类型 primitive 不撞 origin。
  const origin = String(getCurrentStmt()?.id ?? op)
  const roles = assignRoles(kernel, result.solid, op)
  // Explicit segments/nRad wins ($fn override); otherwise derive from the global
  // tessellation knob (proposal 2026-10-07) — default still 2π/64 ≈ 64 segments.
  const rawSegments = (params.nRad ?? params.segments) as number | undefined
  const global = getTessellation()
  // LOD（方案 2026-10-28）：段数由旋钮给（缺省 2π/16 → 16 段），linear 的来源模式
  // 单独由 `linearMode` 决定。**显式 segments 时整个全局档让位**（linear 回落绝对
  // 缺省 0.1mm）——脚本钉了段数的零件不能被 LOD 悄悄变粗（§7.3 不变量 3）。
  // 只有「用户没钉段数」的零件才走 bbox-relative。
  const fallback: Required<TessellationDensity> = rawSegments !== undefined
    ? { ...global, linearMode: 'absolute' }
    : global
  const segments = clampNRad(rawSegments ?? (2 * Math.PI) / global.angularDeflection)
  // P4 面级：brep 链基本体挂 faceRanges（编辑器默认 brep 链——setFaceColor 必须可用）。
  // faceRanges 直接取 meshShape 的 faceGroups（内核枚举序、索引单位 /3 → 三角形单位），
  // **不重排 indices**：显示 mesh 的三角形顺序与拓扑面表行序因此同源同序（I2/I3）。
  // 面身份跨内核是 FaceTopoRef{origin, role}；数字面号只是"本次执行、本内核的面表行号"，
  // 既不承诺方向也不承诺跨内核（方案 2026-10-20 §1 规则三 / I5）。
  const { shape, faceRanges } = brepPrimitiveMesh(kernel, result.solid, op, segments, fallback)
  if (faceRanges) shape.faceRanges = faceRanges
  return fromBrep(
    shape,
    { solid: result.solid, roleTable: new Map([[asPartName(origin), roles]]) },
  )
}

/**
 * 三角化基本体，把同一份三角化结果挂到 shape 的内部 {@link BREP_TESS} 槽，
 * 并按 `faceGroups` 直接透传 faceRanges（**不做任何重排**）。
 *
 * faceGroups 三元组 = [triStart, triCount, faceHash]，前两元是索引单位
 * （brep-ops.ts 注释）→ 三角形单位 = 索引/3。faceRanges 与拓扑面表
 * （`faceRuns.faceRow`）同源同序，因此：
 * - 显示 mesh 的三角形区间 ↔ 拓扑面表行区间一致（I2/I3）；
 * - 跨内核身份是 FaceTopoRef{origin, role}，数字面号只是本执行/本内核的行号。
 *
 * 挂 BREP_TESS 后，runtime 用**这一份**三角化结果构建拓扑，不再二次 meshShape
 * （否则显式 `segments` 会让两次三角化不同源 → 面行区间与显示 mesh 错位）。
 */
function brepPrimitiveMesh(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  op: string,
  segments: number,
  fallback: Required<TessellationDensity>,
): { shape: Shape; faceRanges?: Shape['faceRanges'] } {
  const angularDeflection = (2 * Math.PI) / Math.max(3, segments)
  // LOD（方案 2026-10-28）：与 solidToShape 同一密度解析路径。段数由调用方钉好
  // （来自脚本或全局旋钮），这里只解析 **linear 的来源**。
  const density = resolveTessellationFor(kernel, solid, fallback)
  // 延迟三角化（'defer'，方案 2026-10-21-weapp-tessellation-defer-plan §2）：基本体
  // 与 solidToShape 同一时机语义——产出不三角化，挂 BREP_LAZY_TESS 描述符（物化参数
  // 与 eager 分支一致），由 runtime 在收尾时对终端物化；物化时按 primitiveOp 补挂
  // faceRanges（面白名单与下方 eager 分支一致）。
  if (getTessellationTiming() === 'defer') {
    const shape: Shape = { positions: new Float32Array(0), indices: new Uint32Array(0) }
    ;(shape as unknown as Record<symbol, unknown>)[BREP_LAZY_TESS] = {
      kernel,
      solid,
      linearDeflection: density.linearDeflection,
      angularDeflection,
      ...(op === 'box' || op === 'cylinder' || op === 'cone' ? { primitiveOp: op } : {}),
    } satisfies BrepLazyTessDescriptor
    return { shape }
  }
  const mesh = kernel.meshShape(solid, {
    linearDeflection: density.linearDeflection,
    angularDeflection,
  })
  // 显示 mesh 与挂载给拓扑的三角化结果共用同一份 positions/indices（零额外拷贝）——
  // 规则 1 的字面落实：拓扑只能由用户看到的这份 mesh 生成。
  const positions = new Float32Array(mesh.positions)
  const indices = new Uint32Array(mesh.indices)
  const shape: Shape = { positions, indices, normals: new Float32Array(mesh.normals) }
  ;(shape as unknown as Record<symbol, unknown>)[BREP_TESS] = {
    positions,
    indices,
    normals: new Float32Array(mesh.normals),
    vertexCount: mesh.vertexCount,
    triangleCount: mesh.triangleCount,
    ...(mesh.faceGroups ? { faceGroups: new Int32Array(mesh.faceGroups) } : {}),
    ...(mesh.faceCount !== undefined ? { faceCount: mesh.faceCount } : {}),
  }
  const fg = mesh.faceGroups
  if (!fg) return { shape }
  // 面结构完整（面数 ≥ 2）的参数化基本体挂 faceRanges；box/cylinder/cone 是当前
  // setFaceColor 的可用面集（sphere/wedge 面结构尚未建模，保持不挂）。
  if (op !== 'box' && op !== 'cylinder' && op !== 'cone') return { shape }
  const faceRanges: NonNullable<Shape['faceRanges']> = []
  for (let f = 0; f * 3 + 2 < fg.length; f++) {
    faceRanges.push({ start: fg[f * 3] / 3, count: fg[f * 3 + 1] / 3 })
  }
  return { shape, faceRanges }
}

/**
 * 网格实体基本体（2026-10-22 weapp mesh 链）：已装配网格后端时，把同一份确定性
 * 三角数据（`meshPrimitives.*` 产物——纯 JS 参数化几何：mm、Z-up、BASE 锚点，与
 * manifold 路径**同源**）规范化成**网格实体**（显示 mesh == 拓扑 mesh，规则 1）。
 *
 * 未装配网格后端 → 原样返回 manifold 网格数据（web/manifold 宿主历史行为）。
 * 这是**装配事实**（宿主装了什么在 execute 前已定），不是运行时回退：分派已按模式
 * 选定 mesh 实现，本函数只按「后端是否装配」决定产物形态（与 load.ts 的
 * `buildMeshPart` 同一条口径）。
 *
 * 句柄 + 近似拓扑经 pending 通道登记（同 load/boolean），引擎在语句执行后收编。
 *
 * @param params - the (asserted) primitive params.
 * @param make - 构造确定性三角数据（meshPrimitives 对应函数）。
 * @returns the mesh solid shape (or manifold mesh data when no mesh backend is assembled).
 */
function meshSolidPrimitive(params: Record<string, unknown>, make: () => Shape): Shape {
  const backend = getBackends().kernel.meshSolid as MeshSolidBackend | undefined
  if (!backend) return make()
  const tri = make()
  const result = normalizeMeshSolid(backend, { positions: tri.positions, indices: tri.indices })
  const part = getCurrentStmt()?.outputs[0]
  if (part) {
    setPendingMeshSolid(part, result.solid)
    setPendingMeshTopology(part, backend.buildTopologyData(result))
  }
  return fromMeshSolid(
    { positions: result.mesh.positions, indices: result.mesh.indices },
    { meshSolid: result.solid },
  )
}

/**
 * 创建长方体（brepjs 契约）。
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name box
 * @returns Shape 长方体几何，可作为后续 op 的输入。
 * @param params.width - X 方向边长（mm）。type:number required:true
 * @param params.depth - Y 方向边长（mm）。type:number required:true
 * @param params.height - Z 方向边长（mm）。type:number required:true
 * @param params.at - 锚点落点：box 的 `at` 是**底面中心**，逐轴 `['center','center','min']`，不是三轴居中；省略 `at` 时改用原生锚点，`at:[0,0,0]` 与省略 `at` 不等价。type:[x,y,z] 可选
 * @param params.align - 包围盒哪一侧贴到 at：'min'|'center'|'max'|'none'，或 [X,Y,Z] 逐轴。type:string|string[]? 默认：有 at 时 ['center','center','min']，无 at 时 'none'（角点在原点）
 * @param params.centered - `align:['center','center','center']` 的语法糖（与 align 同给报 E_ANCHOR_CONFLICT）。type:boolean 默认 false
 * @param params.segments - 细分度（影响三角化）。type:number 默认 64（= brepjs standard 等效）
 * @example
 * const part0 = cad.box(10 * MM, 20 * MM, 30 * MM)
 * const part1 = cad.box(30 * MM, 20 * MM, 10 * MM, { at: [15 * MM, 10 * MM, 0], segments: 64 })
 *
 * 位置原生：`box(width, depth, height)` 与 `box(10 * MM, 20 * MM, 30 * MM, { at: [1, 2, 3] })`
 * 有量纲位必须写单位字面量（基准单位亦然，`10` 这类裸数字会被拒）。
 * 两种写法归一到同一对象（位置→对象 + 尾参 options 合并）。旧 `{ size }` 对象形态已废弃，
 * 传入会抛 `E_ARGS_FORM`（错误提示 ≠ 兼容）。
 * 锚点：默认角点在原点、底面贴地，`box(w, d, h)` ≡ `box(w, d, h, { at: [w/2, d/2, 0] })`。
 * `at` 与 `align` 正交：`at` 只管"锚点落在哪"，`align` 只管"包围盒哪一侧贴上去"
 * （`align:'min'` = 角点落在 at，`['center','center','max']` = 顶面落在 at）。
   */
export const box = defineOp({
  name: 'box',
  mesh: (params: Record<string, unknown>) => {
    assertBoxParams(params)
    return meshSolidPrimitive(params, () => meshPrimitives.box(params as never))
  },
  brep: (params: Record<string, unknown>) => {
    assertBoxParams(params)
    return primitiveBrep('box', params)
  },
  // schema feeds codegen/UI parameter panels.
  schema: {
    width: 'number',
    depth: 'number',
    height: 'number',
    at: 'vec3?',
    align: 'string|string[]?',
    centered: 'boolean?',
    segments: 'number?',
  },
  // D11 位置→对象（§4.1/§6.2）：三个标量装箱成 { width, depth, height }，尾参
  // options 经 dual-form-args 的尾参合并（§6.2）并入。
  slotMap: { keys: ['width', 'depth', 'height'] },
  paramDims: { width: 'length', depth: 'length', height: 'length', segments: 'plain' },
  naming: { kind: 'construct', newFaces: { via: 'explicit', vocab: [{ kind: 'semantic', name: 'top' }, { kind: 'semantic', name: 'bottom' }, { kind: 'semantic', name: 'front' }, { kind: 'semantic', name: 'back' }, { kind: 'semantic', name: 'left' }, { kind: 'semantic', name: 'right' }] } } as Provenance,
})

/**
 * 创建球体。
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name sphere
 * @returns Shape 球体几何，可作为后续 op 的输入。
 * @param params.radius - 半径（mm）。type:number required:true
 * @param params.segments - 细分度（影响面数）。type:number 默认 64（= brepjs standard 等效）
 * @param params.center - 球心位置（at 的同义别名）。type:[x,y,z] 默认 [0,0,0]（原点）。
 * @param params.at - 球心位置（center 的同义别名，brepjs 契约；双形态合法）。
 * @param params.align - 包围盒哪一侧贴到球心位置：'min'|'center'|'max'|'none'，或 [X,Y,Z]。type:string|string[]? 默认 'center'（球心落在该点）
 * @example
 * const r = cad.sphere({ radius: 10 })
 * const r = cad.sphere(10, { at: [0, 0, 10], segments: 64 })
 * const r = cad.sphere({ radius: 10, segments: 64, center: [0,0,10] })
 */
export const sphere = defineOp({
  name: 'sphere',
  mesh: (params: Record<string, unknown>) => {
    assertSphereParams(params)
    return meshSolidPrimitive(params, () => meshPrimitives.sphere(centerParams(params) as never))
  },
  brep: (params: Record<string, unknown>) => {
    assertSphereParams(params)
    return primitiveBrep('sphere', centerParams(params))
  },
  schema: { radius: 'number', segments: 'number?', center: 'vec3?', at: 'vec3?', align: 'string|string[]?' },
  // D11: `sphere(10)` == `sphere({ radius: 10 })`; 尾参 options（{at, segments}）
  // 经 dual-form-args 的尾参合并规则归一（裁决 4，§6.2）。
  slotMap: { keys: ['radius'] },
  paramDims: { radius: 'length', segments: 'plain' },
  naming: { kind: 'unmodeled', reason: 'sphere face vocabulary pending Phase 3' } as Provenance,
})

/**
 * 位置归一：把 brepjs 契约的 `at`（= faijs 的 `center`，球心语义）归一为一个
 * `center` 输入，mesh/brep 两条消费路径共用（裁决 1/4，§4.2）。
 */
function centerParams(params: Record<string, unknown>): Record<string, unknown> {
  if (params.at !== undefined) return { ...params, center: params.at }
  return params
}

/**
 * 创建圆柱体（brepjs 契约）。
 * 锚点：`at` 只表"锚点落在哪"（默认锚点 = **底面轴心**，BASE 语义，底面在原点、+Z 延伸）；
 * `align` 表"包围盒哪一侧贴上去"，`centered:true` ≡ `align:['center','center','center']`。
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name cylinder
 * @returns Shape 圆柱体几何，可作为后续 op 的输入。
 * @param params.radius - 底面半径（mm）。type:number required:true
 * @param params.height - 高度（mm），沿 +Z 轴。type:number required:true
 * @param params.at - 锚点落点：底面轴心，逐轴 `['center','center','min']`。type:[x,y,z] 可选
 * @param params.align - 包围盒哪一侧贴到 at：'min'|'center'|'max'|'none'，或 [X,Y,Z] 逐轴。type:string|string[]? 默认 ['center','center','min']
 * @param params.centered - `align:['center','center','center']` 的语法糖（与 align 同给报 E_ANCHOR_CONFLICT）。type:boolean 默认 false
 * @param params.segments - 细分度（影响三角化）。type:number 默认 64（= brepjs standard 等效）
 * @example
 * const c = cad.cylinder(5, 40)
 * const c = cad.cylinder(5, 40, { at: [0, 0, 20], segments: 64 })
 *
 * 位置原生：`cylinder(5, 40)` 与 `cylinder(5, 40, { at: [0, 0, 20] })`
 * 归一到同一对象（位置→装箱 + 尾参 options 合并）。旧 `{ center }` 对象形态已废弃，
 * 传入会抛 `E_ARGS_FORM`（错误提示 ≠ 兼容）。
  */
export const cylinder = defineOp({
  name: 'cylinder',
  mesh: (params: Record<string, unknown>) => {
    assertCylinderParams(params)
    return meshSolidPrimitive(params, () => meshPrimitives.cylinder(params as never))
  },
  brep: (params: Record<string, unknown>) => {
    assertCylinderParams(params)
    return primitiveBrep('cylinder', params)
  },
  schema: { radius: 'number', height: 'number', at: 'vec3?', align: 'string|string[]?', centered: 'boolean?', segments: 'number?' },
  // D11（§4.1/§6.2）：`cylinder(5, 40)` 两个标量装箱成 { radius, height }；尾参 options
  // 经 dual-form-args 尾参合并并入。
  slotMap: { keys: ['radius', 'height'] },
  paramDims: { radius: 'length', height: 'length', segments: 'plain' },
  naming: { kind: 'construct', newFaces: { via: 'explicit', vocab: [{ kind: 'semantic', name: 'top' }, { kind: 'semantic', name: 'bottom' }, { kind: 'semantic', name: 'lateral' }] } } as Provenance,
})

/**
 * 创建圆锥体（brepjs 契约）。radiusTop 等于 radiusBottom 时即圆柱，0 为尖锥。
 * 锚点：`at` 只表"锚点落在哪"（默认锚点 = **底面轴心**，BASE 语义，底面在原点、+Z 延伸）；
 * `align` 表"包围盒哪一侧贴上去"，`centered:true` ≡ `align:['center','center','center']`。
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name cone
 * @returns Shape 圆锥体几何，可作为后续 op 的输入。
 * @param params.radiusBottom - 底半径（mm）。type:number required:true
 * @param params.radiusTop - 顶半径（mm），0 为尖锥，非负，等于 radiusBottom 得圆柱。type:number required:true
 * @param params.height - 高度（mm），沿 +Z 轴。type:number required:true
 * @param params.at - 锚点落点：底面轴心，逐轴 `['center','center','min']`。type:[x,y,z] 可选
 * @param params.align - 包围盒哪一侧贴到 at：'min'|'center'|'max'|'none'，或 [X,Y,Z] 逐轴。type:string|string[]? 默认 ['center','center','min']
 * @param params.centered - `align:['center','center','center']` 的语法糖（与 align 同给报 E_ANCHOR_CONFLICT）。type:boolean 默认 false
 * @param params.segments - 细分度（影响三角化）。type:number 默认 64（= brepjs standard 等效）
 * @example
 * const c = cad.cone(10, 4, 30)
 * const c = cad.cone(10, 0, 30, { at: [0, 0, 20], segments: 64 })
 * 位置原生：`cone(10, 4, 30)` 与 `cone(10, 4, 30, { at: [0, 0, 20] })`
 * 归一到同一对象（位置→装箱 + 尾参 options 合并）。旧 `{ center }`/`{ size }` 对象形态
 * 已废弃，传入会抛 E_ARGS_FORM（错误提示 ≠ 兼容）。
  */
export const cone = defineOp({
  name: 'cone',
  mesh: (params: Record<string, unknown>) => {
    assertConeParams(params)
    return meshSolidPrimitive(params, () => meshPrimitives.cone(params as never))
  },
  brep: (params: Record<string, unknown>) => {
    assertConeParams(params)
    return primitiveBrep('cone', params)
  },
  schema: {
    radiusBottom: 'number',
    radiusTop: 'number',
    height: 'number',
    at: 'vec3?',
    align: 'string|string[]?',
    centered: 'boolean?',
    segments: 'number?',
  },
  // D11（§4.1/§6.2）: `cone(10, 4, 30)` 三个标量装箱成 { radiusBottom, radiusTop, height }。
  // 尾参 options（{at, centered, segments}）经 dual-form-args 尾参合并并入。
  slotMap: { keys: ['radiusBottom', 'radiusTop', 'height'] },
  paramDims: { radiusBottom: 'length', radiusTop: 'length', height: 'length', segments: 'plain' },
  naming: { kind: 'construct', newFaces: { via: 'explicit', vocab: [{ kind: 'semantic', name: 'top' }, { kind: 'semantic', name: 'bottom' }, { kind: 'semantic', name: 'lateral' }] } } as Provenance,
})

/**
 * 创建楔形体。唯一契约是 width/height/angle/length（width/height/angle 为正数，length 沿切割方向），
 * 旧文档的 size 形态已废弃，传 { size } 会抛错。
 * @group 创建
 * @inputs 0
 * @async false
 * @qual ok
 * @name wedge
 * @note 曾与 UI 面板的 `size` 形态并存并写入文档，但断言层确认唯一合法契约是 width/height/angle/length；传 `{ size }` 直接抛错。已按真源收敛。
 * @returns Shape 楔形体几何，可作为后续 op 的输入。
 * @param params.width - 底面宽度（mm）。type:number required:true
 * @param params.height - 高度（mm）。type:number required:true
 * @param params.angle - 楔形角度（度）。type:number required:true
 * @param params.length - 沿切割方向的长度（mm）。type:number required:true
 * @example
 * const w = cad.wedge({ width: 30, height: 20, angle: 45, length: 10 })
  */
export const wedge = defineOp({
  name: 'wedge',
  mesh: (params: Record<string, unknown>) => {
    assertWedgeParams(params)
    return meshSolidPrimitive(params, () => meshPrimitives.wedge(params as never))
  },
  brep: (params: Record<string, unknown>) => {
    assertWedgeParams(params)
    return primitiveBrep('wedge', params)
  },
  // D11: `wedge(30, 20, 45, 10)` == `wedge({ width: 30, height: 20, angle: 45, length: 10 })`.
  slotMap: { keys: ['width', 'height', 'angle', 'length'] },
  paramDims: { width: 'length', height: 'length', angle: 'angle', length: 'length' },
  naming: { kind: 'unmodeled', reason: 'wedge face vocabulary pending Phase 3' } as Provenance,
})
