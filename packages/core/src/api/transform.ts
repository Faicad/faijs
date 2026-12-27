/**
 * api transform — 变换对象库函数（translate/scale）
 *
 * 正式变换 API 分工（2026-12-25 统一）：
 * - `translate`：纯平移；
 * - `rotate`：纯旋转（generated/topology.ts，轴角 + 可选 at）；
 * - `scale`：纯缩放（标量等比 / vec3 三轴，可选 center）；
 * - `place`：刚体放置（旋转 + 平移，不含缩放）；
 * - `applyMatrix`：任意仿射兜底。
 *
 * 平台分层（narrowing plan Phase 5，D11 + 2026-09-28 D 批降级）：
 * - `translate` / `scale`：**中立 op**（不再声明 `kernel: 'occt'`）。BREP 路径按引擎
 *   事实**静态定轨**（读 `hasNativeHistory`——引擎身份是唯一判据，非运行时探测）：
 *   - occt（原生有 `translateWithHistory` / `scaleWithHistory`）→ 走 face-evolution.ts 的
 *     `translateWithHashEvolution` / `scaleWithHashEvolution` 权威面演化（历史路径），
 *     产 hash 面映射并传播 roleTable；
 *   - brepkit（无该二核函数，但裸 `kernel.translate` / `kernel.scale` 是真实现）→
 *     L1 `translateBrep` / `scaleBrep`：几何精确，**另加 identityHashEvolution**。
 *     变换不改变面数/顺序，恒等映射真实成立（非伪造）——挂恒等面演化并传播 roleTable，
 *     选面/命名在降级路径不丢（区别于 boolean/chamfer 这种毁面重造、严禁伪造的情形）。
 * - 三轴 `scale`：**中立 op**——内核无单次 WithHistory 可表达（非等比），
 *   走 `scaleBrep` + identity 面演化（只用 L1，跨引擎一致，不声明 kernel）。
 *
 * 单实现：BREP 路径用 brepOf(input) 取输入实体、fromBrep 登记输出实体。
 * 顶点烘焙的网格变换随网格面迁到 `@faicad/faijs-mesh`。
 */

import type { Shape, Vec3 } from '../shape/types'
import { translateBrep, scaleBrep, solidToShape } from '../brep/brep-ops'
import {
  identityEvolution,
  identityHashEvolution,
  scaleWithHashEvolution,
  translateWithHashEvolution,
} from '../brep/face-evolution'
import type { HashEvolution } from '../brep/face-evolution'
import { getBrepApi } from '../brep/handle-bridge'
import { hasNativeHistory } from '../brep/engine/native-history'
import { fromBrep, brepOf, inputRoleTable, planeNormalOf } from '../shape'
import { propagateAllOrigins } from '../topology/naming/roles'
import type { RoleTable } from '../topology/naming/types'
import type { Provenance } from '../topology/naming/lineage'
import { defineOp } from '../sdk'
import { assertVec3, assertPositiveNumber } from './assert'
import { scalingAffine, translationAffine } from './pmi/affine'
// 【缺省方向改造】平面法向提示随变换传播（translate/scale 同一漏斗）。
import { scaleHint } from './internal/plane-normal-hint'
import type { BrepHandle } from '../brep/engine/types'
import { FaijsError, faijsError } from './faijs-error'
import { attachJournal, propagateIdentityJournal } from './internal/topo-tracking'
import { setUntrackedJournal } from '../topology/journal/shape-journal'

/**
 * Validate translate parameters: `offset` must be a vec3.
 * @param params - the raw translate operation parameters.
 */
export function assertTranslateParams(params: Record<string, unknown>): void {
  assertVec3(params.offset, 'translate.offset')
}

/**
 * 校验一个正 vec3（缩放系数 / 中心点等）：必须是三个有限数且均 > 0。
 * @param value - the raw value to validate.
 * @param name - the parameter name used in error messages.
 */
function assertPositiveVec3(value: unknown, name: string): asserts value is Vec3 {
  assertVec3(value, name)
  const v = value as Vec3
  for (let i = 0; i < 3; i += 1) {
    if (v[i] <= 0) {
      throw faijsError('E_ARG_NOT_POSITIVE', `${name}[${i}] must be > 0, got ${v[i]}`, {
        op: name.split('.')[0],
        hint: `pass three positive numbers for ${name}`,
      })
    }
  }
}

/**
 * 归一化 `scale` 因子：
 * - `number` → 等比标量；
 * - `[sx, sy, sz]` 且三分量精确相等 → 等比标量（保证 `scale(p, [s,s,s])` 与 `scale(p, s)` 同路径）；
 * - 其他正 vec3 → 三轴缩放；
 * - 非正 / 非有限 / 非 vec3 一律抛稳定 `E_ARG_*` 码。
 * @param factor - the raw `factor` parameter.
 * @returns normalized uniform/scalar or per-axis/vector factor.
 */
function normalizeScaleFactor(factor: unknown): { uniform: true; scalar: number } | { uniform: false; vec: Vec3 } {
  if (typeof factor === 'number') {
    assertPositiveNumber(factor, 'scale.factor')
    return { uniform: true, scalar: factor }
  }
  if (Array.isArray(factor)) {
    assertPositiveVec3(factor, 'scale.factor')
    const vec = factor as Vec3
    if (vec[0] === vec[1] && vec[1] === vec[2]) return { uniform: true, scalar: vec[0] }
    return { uniform: false, vec }
  }
  // 缺失 / 非数字 / 非数组：复用既有 positive-number 守卫给出稳定 E_ARG_NOT_FINITE_NUMBER。
  assertPositiveNumber(factor, 'scale.factor')
  return { uniform: true, scalar: factor as number }
}

/**
 * Validate `scale` parameters: `factor` is a positive number or a positive
 * vec3; optional `center` must be a vec3. `[s, s, s]` normalizes to uniform.
 * @param params - the raw scale operation parameters.
 */
export function assertScaleParams(params: Record<string, unknown>): void {
  normalizeScaleFactor(params.factor)
  if (params.center !== undefined && params.center !== null) {
    assertVec3(params.center, 'scale.center')
  }
}

/**
 * BREP 路径：变换 solid + 面演化 + roleTable 传播 + 三角化 + fromBrep 登记。
 *
 * 静态双轨：
 * - 引擎声明 `translateWithHistory` / `scaleWithHistory`（occt）→ 权威历史路径
 *   （`translateWithHashEvolution` / `scaleWithHashEvolution`），产内核给出的面映射 + roleTable。
 * - 引擎只声明裸方法（brepkit：裸 `translate`/`scale` 是真实现，但无 `*WithHistory`）→
 *   L1 裸调用 + identityHashEvolution。变换是刚体变换、面数/顺序保持不变，恒等映射
 *   **真实成立**（非伪造；由 brep/face-evolution.ordering.test.ts 钉住）——因此 brepkit
 *   降级路径保留恒等面演化与 roleTable 传播，选面/命名不因降级而丢失。
 * 三轴 `scale` 走 `scaleBrep` + identity 面演化（既有语义，跨引擎中性）。
 * @param op - the transform operation name.
 * @param input - the input geometry.
 * @param params - the operation parameters.
 * @returns the transformed Shape.
 */
/**
 * 读一个 vec3 参数（缺省/非法 → `undefined`）。
 *
 * 只在 `pmiRemap` 里用：那条路径跑在 impl **之后**，参数基本都已校验过；这里仍
 * 做一次守卫，是因为 `pmiRemap` 的唯一消费者是显示层（PMI 摆放），为它抛错不划算。
 * @param v - the raw parameter value.
 * @returns the vec3, or undefined when it is not three finite numbers.
 */
function vec3Param(v: unknown): Vec3 | undefined {
  if (!Array.isArray(v) || v.length !== 3) return undefined
  const xs = v as unknown[]
  if (!xs.every((n) => typeof n === 'number' && Number.isFinite(n))) return undefined
  return [xs[0] as number, xs[1] as number, xs[2] as number]
}

/**
 * 缩放 op 的 PMI 裸坐标补偿：同时支持标量与 vec3 因子。
 * @param p - raw scale parameters.
 * @returns the PMI affine, or undefined when factor is invalid.
 */
function scalePmiRemap(p: Record<string, unknown>): readonly number[] | undefined {
  const center = vec3Param(p.center)
  const f = p.factor
  if (typeof f === 'number' && Number.isFinite(f)) return scalingAffine([f, f, f], center)
  const v = vec3Param(f)
  return v === undefined ? undefined : scalingAffine(v, center)
}

function transformBrep(op: string, input: Shape, params: Record<string, unknown>): Shape {
  // L1 面：translateBrep/rotateBrep/scaleBrep/identityHashEvolution 只用 L1（D12）。
  const kernel = getBrepApi()
  const inputSolid = brepOf(input) as BrepHandle | undefined
  if (inputSolid === undefined) throw new FaijsError('E_TRANSFORM_NO_BREP', '[api/transform] input is not BREP', { hint: '变换输入必须是 BREP 形状（cad 建模产物）。' })

  // 静态双轨（无运行时 try-catch 回退——按引擎事实在执行前定轨）：
  // - occt（原生有 *WithHistory）→ 权威历史路径（产内核面映射 + roleTable）。
  // - brepkit（裸 translate/scale 是真实现，无 *WithHistory）→ L1 裸调用 + identityHashEvolution。
  //   变换不改变面数/顺序，恒等映射真实成立（非伪造），故仍挂恒等面演化与 roleTable 传播。
  const hasTranslateHistory = hasNativeHistory('translateWithHistory')
  const hasScaleHistory = hasNativeHistory('scaleWithHistory')

  let resultSolid: BrepHandle
  // 面演化（hash 键）：权威路径用内核映射，降级/中立路径用 identity 恒等映射。
  let historyEvolution: HashEvolution

  if (op === 'translate') {
    if (hasTranslateHistory) {
      // 权威映射：内核 translateWithHistory（1:1 全覆盖，实测见 evolution-bindings.test.ts）
      const r = translateWithHashEvolution(kernel, inputSolid, params.offset as Vec3)
      resultSolid = r.result
      historyEvolution = r.evolution
    } else {
      // brepkit 降级：L1 裸 translate（几何精确）+ identity（变换保面序，真实正确）。
      resultSolid = translateBrep(kernel, inputSolid, params.offset as Vec3)
      historyEvolution = identityHashEvolution(kernel, inputSolid, resultSolid)
    }
  } else if (op === 'scale') {
    const normalized = normalizeScaleFactor(params.factor)
    const center = (params.center as Vec3 | undefined) ?? [0, 0, 0]
    if (normalized.uniform) {
      if (hasScaleHistory) {
        // 权威映射：内核 scaleWithHistory（仅均匀）
        const r = scaleWithHashEvolution(kernel, inputSolid, center, normalized.scalar)
        resultSolid = r.result
        historyEvolution = r.evolution
      } else {
        // brepkit 降级：L1 裸 scale（几何精确）+ identity（变换保面序，真实正确）。
        resultSolid = scaleBrep(kernel, inputSolid, normalized.scalar, center)
        historyEvolution = identityHashEvolution(kernel, inputSolid, resultSolid)
      }
    } else {
      // 三轴非等比：内核无单次 WithHistory 可表达 → L1 scale + identity 面演化。
      resultSolid = scaleBrep(kernel, inputSolid, normalized.vec, center)
      historyEvolution = identityHashEvolution(kernel, inputSolid, resultSolid)
    }
  } else {
    throw faijsError('E_TRANSFORM_UNKNOWN_OP', `[api/transform] unknown transform op '${op}'`, {
      op: 'transform',
      hint: 'use translate or scale',
    })
  }

  // 变换面 1:1 保留——沿演化传播 roleTable（所有 origin），跨引擎一致（含 brepkit 降级路径）。
  const inputTable = inputRoleTable(input) as RoleTable | undefined
  let roleTable: RoleTable | undefined
  if (inputTable && inputTable.size > 0) {
    roleTable = propagateAllOrigins(inputTable, historyEvolution)
  }

  // 【缺省方向改造】平面法向提示随变换共变：平移不变、旋转共变、缩放逆置换乘。
  // 缺省拉伸方向（面法向）依赖它穿过 translate/rotate 到达 cad.extrude；
  // 丢失即退化为内核 surfaceNormal，轮廓绕向会翻转符号（实测 box_wires 4.36%）。
  const inHint = planeNormalOf(input)
  let planeNormal: Vec3 | undefined
  if (inHint) {
    if (op === 'translate') {
      planeNormal = inHint
    } else {
      planeNormal = scaleHint(inHint, params.factor as number | Vec3)
    }
  }

  const out = fromBrep(solidToShape(kernel, resultSolid), {
    solid: resultSolid,
    // 变换维护拓扑，面 ordinal 不变 → 挂 identity 面演化（供显示/选面，跨引擎一致）。
    faceEvolution: identityEvolution(kernel, resultSolid),
    roleTable,
    ...(planeNormal ? { planeNormal } : {}),
  })
  // R2.1: non-uniform scale has no authoritative identity channel — explicit noTracking.
  if (op === 'scale' && !normalizeScaleFactor(params.factor).uniform) {
    setUntrackedJournal(out)
    return out
  }
  const journal = propagateIdentityJournal(kernel, input, out, op, params.originKey)
  if (journal) attachJournal(out, journal)
  return out
}

/**
 * 纯平移几何体（不改旋转/缩放）。`offset` 为平移向量（mm）；支持向量简写、
 * 对象形态 `{ offset }` 与三分量位置形态 `translate(p, x, y, z)`。
 * @group 变换
 * @inputs 1
 * @async false
 * @qual ok
 * @name translate
 * @returns Shape 平移后的几何。
 * @param input - 目标几何。type:Shape required:true
 * @param offset - 平移向量（mm）。type:[x,y,z] required:true
 * @example
 * const p1 = cad.translate(part0, [10, 0, 0])
 * const p2 = cad.translate(part0, { offset: [10, 0, 0] })
 */
export const translate = defineOp({
  name: 'translate',
  brep: (input: Shape, params: Record<string, unknown>) => {
    if (!input) throw new FaijsError('E_TRANSLATE_NO_INPUT', '[api/translate] no input geometry', { hint: 'translate 缺少输入几何。' })
    assertTranslateParams(params)
    return transformBrep('translate', input, params)
  },
  // D11: `translate(p, [10, 0, 0])` / `translate(p, 10, 0, 0)` == `translate(p, { offset: [10, 0, 0] })`;
  // `offset` is a vec3 slot sitting after the single leading Shape argument.
  slotMap: { keys: ['offset'], vec3Keys: ['offset'], shapeArity: 1 },
  paramDims: { offset: 'length' },
  naming: { kind: 'kernel', newFaces: { via: 'byAdjacency' } } as Provenance,
  // PMI 裸世界坐标补偿：`PmiLocalNote.anchor` / `PmiThreadHole.axis` 不随几何自动跟随，
  // 登记平移矩阵后由聚合侧施加（数据零改动，见 api/pmi/affine.ts）。
  pmiRemap: (p) => {
    const o = vec3Param(p.offset)
    return o === undefined ? undefined : translationAffine(o)
  },
})

/**
 * 缩放几何体（正式入口）。`factor` 可以是：
 * - 正标量：等比缩放；
 * - 正 vec3 `[sx, sy, sz]`：三轴独立缩放；三分量精确相等时按等比路径执行；
 * - 对象形态 `{ factor, center }` 与尾参 `{ center }` 均支持。
 * `center` 为不动点（缺省原点）；不支持负因子（反射请用 `cad.mirror`）。
 * @group 变换
 * @inputs 1
 * @async false
 * @qual ok
 * @name scale
 * @returns Shape 缩放后的几何。
 * @param input - 目标几何。type:Shape required:true
 * @param factor - 等比缩放系数或三轴系数（均 > 0）。type:number | [x,y,z] required:true
 * @param options.center - 缩放不动点（p 保持不动）。type:[x,y,z] 默认 [0,0,0]（原点）
 * @example
 * const p1 = cad.scale(part0, 2)
 * const p2 = cad.scale(part0, [2, 1.5, 0.5], { center: [10, 0, 0] })
 * const p3 = cad.scale(part0, { factor: 2, center: [10, 0, 0] })
 */
export const scale = defineOp({
  name: 'scale',
  brep: (input: Shape, params: Record<string, unknown>) => {
    if (!input) throw new FaijsError('E_SCALE_NO_INPUT', '[api/scale] no input geometry', { hint: 'scale 缺少输入几何。' })
    assertScaleParams(params)
    return transformBrep('scale', input, params)
  },
  // L3 schema: factor/center for codegen/UI panels.
  schema: { factor: 'number | [number, number, number]', center: 'vec3?' },
  // D11：`scale(p, 2)` / `scale(p, [2,1,0.5])` == 对象形态 `scale(p, { factor })`；
  // 尾参 options（{center}）经 dual-form-args 尾参合并并入。
  slotMap: { keys: ['factor'], vec3Keys: ['factor'], shapeArity: 1 },
  naming: { kind: 'kernel', newFaces: { via: 'byAdjacency' } } as Provenance,
  paramDims: { factor: 'plain', center: 'length' },
  pmiRemap: scalePmiRemap,
})
