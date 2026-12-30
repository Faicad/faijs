/**
 * api shell — 抽壳：按面移除生成等厚薄壁（手写中立 op，Phase 5）
 *
 * 中立 op：L1 `shell(solid, facesToRemove, thickness, tolerance)` 在 occt 与
 * brepkit 两侧均有真实现（engine-method-map 实测 `dialect`）⇒ 走 `getBrepApi()`
 * （D12），不声明 kernel（中立 op：实现只经 L1 契约面）。相对现状是
 * 覆盖面扩大——旧版是 occt 平台 op（arg-spec `kernel: 'occt'`，skip）。
 *
 * 选面口径（拓扑重构方案 §2.5）：BREP 链 `openFaces` 统一为 `EntityInput`
 * （面 `EntityRef` / face `Selection` / 非空选择器字符串 / 它们的递归数组），
 * 空数组 `[]` 生成全封闭薄壁；由 `resolveEntityInputToHandles` 在 op 内一处解析，
 * 不再接受 1 基序号、`FaceTopoRef` 或独立几何 Face Shape。
 *
 * 网格链（方案 2026-10-01 §4 Phase 4 / B3 批）：`mesh:` 实现走网格后端，面按
 * **序号或 FaceTopoRef** 解析（近似拓扑没有 role 层），产物是新的网格零件。
 */

import type { Shape } from '../shape/types'
import type { BrepHandle } from '../brep/engine/types'
import { solidToShape } from '../brep/brep-ops'
import { getBrepApi } from '../brep/handle-bridge'
import { closedShellWithHistory, shellOutward, shellWithHistory } from '../brep/face-evolution'
import { BrepUnsupportedError, getBackends } from '../runtime-state'
import { brepOf, fromBrep } from '../shape'
import { defineOp } from '../sdk'
import { hasNativeHistory } from '../brep/engine/native-history'
import type { EntityRef } from '../topology/entity/types'
import type { Provenance } from '../topology/naming/part-lineage'
import { faijsError } from './faijs-error'
import type { Selection } from './selection'
import { resolveEntityInputToHandles, type EntityInput } from './internal/resolve-entity-inputs'
import { journalOfShape } from '../topology/journal/shape-journal'
import { resolveOpBirthOrigin } from '../topology/journal/origin-context'
import { attachJournal, attachNoTracking, propagateTrackedJournal } from './internal/topo-tracking'
import { decodeDirectEditHistory } from './internal/native-journal'
import type { SubShapeHistory } from '../topology/journal/overlay-journal'
import type { BrepEvolutionData } from '../brep/engine/types'

/**
 * 抽壳时移除的面选择器：BREP 精度链用面 `EntityRef`、face `Selection` 或 CadQuery 面选择器
 * 字符串（AI 生成，如 `">Z"` / `"|Z"` / `"%PLANE"`）；`shell.openFaces` 类型本身另含数组。
 */
export type ShellFaceSelector = EntityRef | Selection | string

/** Corner join style where offset walls move apart (`'arc'` rounds, `'intersection'` keeps sharp). */
export type ShellJoinType = 'arc' | 'intersection'

/** `cad.shell` 参数。 */
export interface ShellParams {
  /** 抽壳时移除的面：EntityRef / face Selection / 面选择器字符串或它们的数组（空数组 = 全封闭薄壁）。 */
  openFaces: EntityInput
  /** 壁厚（mm，>0，始终为正数；方向由 `outward` 控制）。 */
  thickness: number
  /** 容差（mm，可选；默认走内核约定值）。 */
  tolerance?: number
  /**
   * 拐角连接方式（可选，默认 `'arc'`）：`'arc'` 圆角过渡，`'intersection'` 延伸相交保持尖角。
   * 仅 occt 引擎支持非默认值。
   */
  joinType?: ShellJoinType
  /**
   * 抽壳方向（可选，默认 `false`）：`false` 向内偏置（常规抽壳），`true` 向外偏置（在原实体外侧增厚）。
   * 仅 occt 引擎支持 `true`。
   */
  outward?: boolean
  /** 显式持久身份键（R2.4；不传则继承源 origin）。 */
}

/** 参数共校验（openFaces 结构合法性由 resolveEntityInput 统一判定；空数组 = 全封闭薄壁）。 */
function assertShellParams(params: ShellParams): void {
  const { thickness, joinType, outward } = params ?? ({} as ShellParams)
  if (typeof thickness !== 'number' || !Number.isFinite(thickness) || thickness <= 0) {
    throw faijsError('E_SHELL_BAD_THICKNESS', 'shell.thickness must be a positive number', { hint: 'shell.thickness 必须为正有限数：请传入大于 0 的壁厚（mm）。' })
  }
  if (joinType !== undefined && joinType !== 'arc' && joinType !== 'intersection') {
    throw faijsError('E_SHELL_BAD_JOIN_TYPE', "shell.joinType must be 'arc' or 'intersection'", { hint: "shell.joinType 只能是 'arc' 或 'intersection'。" })
  }
  if (outward !== undefined && typeof outward !== 'boolean') {
    throw faijsError('E_SHELL_BAD_OUTWARD', 'shell.outward must be a boolean', { hint: 'shell.outward 必须是布尔值。' })
  }
}

/**
 * 非默认拐角连接方式 / 向外抽壳走 occt-wasm 专属包装（`JoinType` 参数与向外偏置
 * 仅 occt 提供）——在触碰内核前静态拒绝其他引擎。
 */
function assertShellEngineForOptions(joinType: ShellJoinType, outward: boolean): void {
  if (joinType === 'arc' && !outward) return
  const current = getBackends().config.brepEngineId
  if (current === 'occt') return
  throw new BrepUnsupportedError(
    `E_BREP_UNSUPPORTED: op 'shell' with joinType='${joinType}' / outward=${outward} requires engine occt (current=${current ?? '<none>'})`,
    undefined,
    '该 joinType/outward 组合只支持 OCCT 内核：切换到 OCCT 引擎，或改用默认的 joinType/outward。',
  )
}

/** BREP 路径：经公共解析器解析 openFaces → L1 shell → 收养。 */
function shellBrep(input: Shape, params: ShellParams): Shape {
  assertShellParams(params)
  const { openFaces, thickness, tolerance, joinType = 'arc', outward = false } = params ?? ({} as ShellParams)
  assertShellEngineForOptions(joinType, outward)
  const kernel = getBrepApi()
  const solid = brepOf(input) as BrepHandle | undefined
  if (solid === undefined) throw faijsError('E_SHELL_NO_BREP', 'shell input is not BREP', { hint: 'shell 需要 BREP 实体作为输入：请传入 BREP 实体或带 BREP 句柄的形状。' })
  const faceHandles = resolveEntityInputToHandles(openFaces, {
    name: 'shell.openFaces',
    kind: 'face',
    targetShape: input,
    allowEmpty: true,
    allowAll: false,
  }, kernel)

  // C5 实现面接入（静态双轨，无运行时 try-catch）：
  // - occt 原生有 `shellWithHistory` → 走权威面演化（血缘更准）；
  // - brepkit 没有 → 显式回退裸 L1 `shell`（**不报错**），不伪造面演化
  //   （抽壳是毁面重造，恒等映射不真实）。
  // 向外抽壳：occt-wasm 的 `shellWithHistory` 没有向外兜底（凹边处报错），
  // 开口面走非历史 `shell(..., -thickness)`（负偏置 = 向外）；全封闭走
  // `offset(solid, +t)` 减 `solid`（closedShellWithHistory outward）。
  if (outward) {
    if (faceHandles.length === 0) {
      const r = closedShellWithHistory(
        kernel,
        solid,
        thickness,
        tolerance ?? 1e-6,
        joinType,
        true,
      )
      const out = fromBrep(solidToShape(kernel, r.result), { solid: r.result })
      attachShellJournal(kernel, input, out, 'shell', {
        evo: r.evolution,
        inputCounts: r.evolutionInputCounts,
        journalInputIndex: 1,
        solid,
      })
      return out
    }
    const result = shellOutward(
      kernel,
      solid,
      faceHandles,
      thickness,
      tolerance ?? 1e-6,
      joinType,
    )
    const out = fromBrep(solidToShape(kernel, result), { solid: result })
    attachShellJournal(kernel, input, out, 'shell', { solid })
    return out
  }
  if (hasNativeHistory('shellWithHistory')) {
    if (faceHandles.length === 0) {
      // 全封闭抽壳：occt-wasm `shell(solid, [], t)` 退化为 inward offset（只返回内腔
      // 实心体），改用 `cut(solid, offset(solid, −t))` 构造真正的薄壁实体。
      const r = closedShellWithHistory(
        kernel,
        solid,
        thickness,
        tolerance ?? 1e-6,
        joinType,
      )
      const out = fromBrep(solidToShape(kernel, r.result), { solid: r.result })
      attachShellJournal(kernel, input, out, 'shell', {
        evo: r.evolution,
        inputCounts: r.evolutionInputCounts,
        journalInputIndex: 0,
        solid,
      })
      return out
    }
    const r = shellWithHistory(
      kernel,
      solid,
      faceHandles,
      thickness,
      tolerance ?? 1e-6,
      joinType,
    )
    const out = fromBrep(solidToShape(kernel, r.result), { solid: r.result })
    attachShellJournal(kernel, input, out, 'shell', { evo: r.evolution, solid })
    return out
  }
  const result = kernel.shell(solid, faceHandles, thickness, tolerance ?? 1e-6)
  const out = fromBrep(solidToShape(kernel, result), { solid: result })
  attachShellJournal(kernel, input, out, 'shell', { solid })
  return out
}

/**
 * Propagates the input TopoJournal through a shell result.
 *
 * Uses native face + edge `*Indexed` history when available; engines without
 * authoritative history emit explicit noTracking (never fabricated roles).
 */
function attachShellJournal(
  kernel: ReturnType<typeof getBrepApi>,
  input: Shape,
  outputShape: Shape,
  op: string,
  options?: {
    solid?: BrepHandle
    evo?: BrepEvolutionData
    inputCounts?: readonly { face: number; edge: number }[]
    journalInputIndex?: number
  },
): void {
  const source = journalOfShape(input)
  if (source === undefined || source.noTracking === true) {
    attachNoTracking(outputShape)
    return
  }
  const origin = resolveOpBirthOrigin(outputShape)
  let history: SubShapeHistory | undefined
  if (options?.evo !== undefined && options.solid !== undefined) {
    history = decodeDirectEditHistory({
      kernel,
      inputSolids: [options.solid],
      outputSolid: brepOf(outputShape) as BrepHandle,
      evo: options.evo,
      ...(options.journalInputIndex !== undefined ? { journalInputIndex: options.journalInputIndex } : {}),
      ...(options.inputCounts !== undefined ? { inputCountOverrides: options.inputCounts } : {}),
    })
    if (history === undefined) {
      attachNoTracking(outputShape)
      return
    }
  }
  const journal = propagateTrackedJournal({
    kernel,
    inputs: [input],
    outputShape,
    ...(history !== undefined ? { history } : {}),
    ...(origin ? { origin } : {}),
    lastOp: { op },
  })
  if (journal !== undefined) attachJournal(outputShape, journal)
  else attachNoTracking(outputShape)
}

/**
 * 网格实体路径：按序号或几何选出要开口的面，交网格后端抽壳。
 *
 * 与 BREP 路径同一条 L1 契约面（`shell(solid, faces, thickness, tolerance)`），
 * 差别只在选面方式：近似拓扑没有 role 层，面靠**序号**（拓扑 `faces` 数组下标 + 1）
 * 或 `FaceTopoRef` 的几何匹配（法向/中心/面积）指认。产物是新网格零件，
 * 近似拓扑由 `meshSolidProduct` 重建。
 *
 * @param input - the mesh-solid input.
 * @param params - the shell parameters.
 * @returns the shelled mesh solid as a new mesh part.
 */
/**
 * 抽壳/薄壁：移除指定面并把余下面偏置成等厚薄壁（产物仍是**实体**，不是壳——壳构造走 `cad.sew`）。
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name shell
 * @note 中立 op：L1 shell 两引擎同实现。`openFaces` 为空数组时生成全封闭薄壁。
 *       **`cad.shell` ≠ 壳构造**：输入实体、产物也是实体（薄壁体）；把面/壳
 *       组装成壳的正门是 `cad.sew`（缝合）。BREP 精度链用面 EntityRef、face
 *       Selection 或 CadQuery 面选择器字符串；不接受 1 基数字序号与 FaceTopoRef。
 * @returns Shape 抽壳后的薄壁体（实体）。
 * @param input - 目标几何。type:Shape required:true
 * @param params.openFaces - 要移除的面：面 EntityRef / face Selection / 面选择器字符串（如 "top"、"|Z"）或它们的数组（空数组 [] = 全封闭薄壁）。type:EntityInput required:true
 * @param params.thickness - 壁厚（mm，>0；始终为正值）。type:number required:true
 * @param params.tolerance - 容差（mm）。type:number required:false
 * @param params.joinType - 拐角连接方式：'arc'（默认，圆角）或 'intersection'（尖角相交）；仅 occt 支持非默认值。type:'arc'|'intersection' required:false
 * @param params.outward - 是否向外偏置（默认 false 向内）；仅 occt 支持 true。type:boolean required:false
 * @example
 * const sh = part0.shell({ openFaces: cad.face(part0, "top"), thickness: 2 })
 * // 尖角过渡 + 向外增厚（occt）：原实体表面成为内壁，外壁外扩 2mm
 * const shOut = part0.shell({ openFaces: ">Z", thickness: 2, joinType: "intersection", outward: true })
 * // AI 生成可写 CadQuery 面选择器字符串（"|Z" 法向平行 Z 的面、"top" 命名视图）
 * const sh2 = part0.shell({ openFaces: "top", thickness: 2 })
 */
export const shell = defineOp({
  brep(input: Shape, params: ShellParams) {
    return shellBrep(input, params)
  },
  naming: { kind: 'kernel', newFaces: { via: 'byAdjacency' } } as Provenance,

  paramDims: { thickness: 'length', tolerance: 'length' },
})
