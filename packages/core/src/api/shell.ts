/**
 * api shell — 抽壳：按面移除生成等厚薄壁（手写中立 op，Phase 5）
 *
 * 中立 op：L1 `shell(solid, facesToRemove, thickness, tolerance)` 在 occt 与
 * brepkit 两侧均有真实现（engine-method-map 实测 `dialect`）⇒ 走 `getBrepApi()`
 * （D12），不声明 kernel（中立 op：实现只经 L1 契约面）。相对现状是
 * 覆盖面扩大——旧版是 occt 平台 op（arg-spec `kernel: 'occt'`，skip）。
 *
 * 选面口径（设计原则 4）：`openFaces: FaceTopoRef[]`（`cad.faceRef` 产物），
 * 与 `fillet` 的 `EdgeTopoRef[]` / `extrude` 的 `upTo` 同族；不复刻旧
 * `Face[]` 句柄入参。解析在 op 内一处完成（`buildEdgeResolutionContext` 现场枚举
 * + `resolveTopoRef`）。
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
import type { FaceTopoRef } from '../topology/naming'
import { resolveTopoRef, TopoRefError } from '../topology/naming'
import type { Provenance } from '../topology/naming/part-lineage'
import { buildEdgeResolutionContext } from './topo-resolve'
import { resolveSelectorToFaceRefs } from './selectors-to-refs'
import { resolveStepHandles } from './cadquery-selectors/resolve'
import { FaijsError, faijsError } from './faijs-error'
import { journalOfShape } from '../topology/journal/shape-journal'
import { resolveOpOrigin } from '../topology/journal/origin-context'
import { attachJournal, attachNoTracking, propagateTrackedJournal } from './internal/topo-tracking'
import { decodeDirectEditHistory } from './internal/native-journal'
import type { SubShapeHistory } from '../topology/journal/overlay-journal'
import type { BrepEvolutionData } from '../brep/engine/types'

/**
 * 抽壳时移除的面选择器：精度链用 `FaceTopoRef`（UI 拾取产物）或 CadQuery 面选择器
 * 字符串（AI 生成，如 `">Z"` / `"|Z"` / `"%PLANE"`）；网格链也可用 1 起序号。
 */
export type ShellFaceSelector = number | FaceTopoRef | import('../topology/journal/types').TopoKey | string

/** Corner join style where offset walls move apart (`'arc'` rounds, `'intersection'` keeps sharp). */
export type ShellJoinType = 'arc' | 'intersection'

/** `cad.shell` 参数。 */
export interface ShellParams {
  /** 抽壳时移除的面：面选择器字符串（`">Z"` 等）、或 FaceTopoRef/序号/选择器字符串数组（空数组 = 全封闭薄壁）。 */
  openFaces: ShellFaceSelector[] | string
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
  originKey?: string
}

/** 参数共校验（两条路径共用；`openFaces` 为空数组合法 = 全封闭薄壁）。 */
function assertShellParams(params: ShellParams): void {
  const { openFaces, thickness, joinType, outward } = params ?? ({} as ShellParams)
  const openFacesOk =
    typeof openFaces === 'string' ||
    (Array.isArray(openFaces) &&
      openFaces.every(
        (s) =>
          typeof s === 'string' ||
          typeof s === 'number' ||
          (!!s && typeof s === 'object' && (s as { kind?: unknown }).kind === 'face'),
      ))
  if (!openFacesOk) {
    throw faijsError('E_SHELL_BAD_OPEN_FACES', 'shell.openFaces must be a face selector string, or an array of FaceTopoRef / ordinal / selector string', { hint: 'shell.openFaces 必须是面选择器字符串、FaceRef 数组或面序号数组；检查面引用来自 cad.faces(shape)。' })
  }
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

/**
 * 展开 `openFaces` 到 `FaceTopoRef` 列表（BREP 路径）：选择器字符串 → 桥解析；
 * `FaceTopoRef` 原样保留；**序号在精度链抛错**（BREP 面身份是 `(origin, role)`，
 * 序号只是本次枚举序，见 shellBrep 原注释）。
 */
function expandShellFaceRefs(input: Shape, openFaces: ShellFaceSelector[] | string): Array<FaceTopoRef | import('../topology/journal/types').TopoKey> {
  if (typeof openFaces === 'string') return resolveSelectorToFaceRefs(input, openFaces)
  return openFaces.flatMap((sel) => {
    if (typeof sel === 'string') return resolveSelectorToFaceRefs(input, sel)
    if (typeof sel === 'number') {
      throw new FaijsError("E_SHELL_BAD_OPEN_FACES",
        'E_SHELL_BAD_OPEN_FACES: an ordinal face selector is only available on the mesh chain — ' +
          'a precision-chain face is identified by its role line (cad.faceRef) or a selector string',
      { hint: 'shell.openFaces 必须是面选择器字符串、FaceRef 数组或面序号数组；检查面引用来自 cad.faces(shape)。' })
    }
    if (!sel || (sel as { kind?: unknown }).kind !== 'face') {
      throw faijsError('E_SHELL_BAD_OPEN_FACES', 'every openFaces entry must be a FaceTopoRef (cad.faceRef) or a selector string', { hint: 'shell.openFaces 必须是面选择器字符串、FaceRef 数组或面序号数组；检查面引用来自 cad.faces(shape)。' })
    }
    return [sel]
  })
}

/** BREP 路径：解析面引用 → L1 shell → 收养。 */
function shellBrep(input: Shape, params: ShellParams): Shape {
  assertShellParams(params)
  const { openFaces, thickness, tolerance, joinType = 'arc', outward = false } = params ?? ({} as ShellParams)
  assertShellEngineForOptions(joinType, outward)
  const kernel = getBrepApi()
  const solid = brepOf(input) as BrepHandle | undefined
  if (solid === undefined) throw faijsError('E_SHELL_NO_BREP', 'shell input is not BREP', { hint: 'shell 需要 BREP 实体作为输入：请传入 BREP 实体或带 BREP 句柄的形状。' })
  const ctx = buildEdgeResolutionContext(kernel, input as object)
  if (!ctx) throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', 'shell: input has no BREP naming context')
  const sourceJournal = journalOfShape(input)
  const tracked = sourceJournal !== undefined && sourceJournal.noTracking !== true
  let faceHandles: BrepHandle[]
  if (!tracked) {
    // Untracked (anonymous/nested temporary) input: selector strings and
    // TopoKey refs still resolve geometrically to live face handles.
    const entries = typeof openFaces === 'string' ? [openFaces] : openFaces
    faceHandles = entries.flatMap((sel) => {
      if (typeof sel === 'string') return resolveStepHandles(solid, 'face', sel) as BrepHandle[]
      if (typeof sel === 'number') {
        throw new FaijsError('E_SHELL_BAD_OPEN_FACES',
          'E_SHELL_BAD_OPEN_FACES: an ordinal face selector is only available on the mesh chain',
          { hint: 'shell.openFaces 必须是面选择器字符串、FaceRef 数组或面序号数组；检查面引用来自 cad.faces(shape)。' })
      }
      const r = resolveTopoRef(sel, ctx)
      if (r.handle === undefined) {
        throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', 'shell: face resolved without handle')
      }
      return [r.handle as BrepHandle]
    })
  } else {
    const faceRefs = expandShellFaceRefs(input, openFaces)
    faceHandles = faceRefs.map((ref) => {
      const r = resolveTopoRef(ref, ctx)
      if (r.handle === undefined) {
        throw new TopoRefError('E_TOPO_NOT_FOUND', 'face', `shell: face resolved without handle (${ref.origin}/${ref.role})`)
      }
      return r.handle as BrepHandle
    })
  }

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
      attachShellJournal(kernel, input, out, 'shell', params.originKey, {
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
    attachShellJournal(kernel, input, out, 'shell', params.originKey, { solid })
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
      attachShellJournal(kernel, input, out, 'shell', params.originKey, {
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
    attachShellJournal(kernel, input, out, 'shell', params.originKey, { evo: r.evolution, solid })
    return out
  }
  const result = kernel.shell(solid, faceHandles, thickness, tolerance ?? 1e-6)
  const out = fromBrep(solidToShape(kernel, result), { solid: result })
  attachShellJournal(kernel, input, out, 'shell', params.originKey, { solid })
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
  originKey?: unknown,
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
  const origin = resolveOpOrigin(undefined, originKey)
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
    explicitOriginKey: originKey,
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
 *       组装成壳的正门是 `cad.sew`（缝合）。精度链按 role 线路选面（TopoRef
 *       字面量或 CadQuery 面选择器字符串）；**禁止 `cad.faceRef` 序号**——
 *       序号跨内核不可移植。网格链没有 role 层，序号是唯一无歧义的指认方式
 *       （仅当前内核快照），选择器字符串只服务精度链。
 * @returns Shape 抽壳后的薄壁体（实体）。
 * @param input - 目标几何。type:Shape required:true
 * @param params.openFaces - 要移除的面：面选择器字符串（如 ">Z"，AI 生成）或 FaceTopoRef[]（UI 拾取产物字面量；禁止 cad.faceRef 序号；网格链可用 1 起序号）。type:ShellFaceSelector[]|string required:true
 * @param params.thickness - 壁厚（mm，>0；始终为正值）。type:number required:true
 * @param params.tolerance - 容差（mm）。type:number required:false
 * @param params.joinType - 拐角连接方式：'arc'（默认，圆角）或 'intersection'（尖角相交）；仅 occt 支持非默认值。type:'arc'|'intersection' required:false
 * @param params.outward - 是否向外偏置（默认 false 向内）；仅 occt 支持 true。type:boolean required:false
 * @example
 * // openFaces 取 UI 拾取产物的 FaceTopoRef 字面量（origin/role 由命名层分配，不手写）；
 * // ❌ 不要用 cad.faceRef 序号——跨内核不可移植
 * const sh = part0.shell({ openFaces: pickedFaces, thickness: 2 })
 * // 尖角过渡 + 向外增厚（occt）：原实体表面成为内壁，外壁外扩 2mm
 * const shOut = part0.shell({ openFaces: ">Z", thickness: 2, joinType: "intersection", outward: true })
 * // AI 生成可写 CadQuery 面选择器字符串（"|Z" 法向平行 Z 的面、"top" 命名视图）
 * const sh2 = part0.shell({ openFaces: "|Z", thickness: 2 })
 * // 网格链（3MF mesh-solid）：无 role 层，序号是唯一无歧义指认（仅当前内核快照）
 * const sm = meshPart.shell({ openFaces: [4], thickness: 2 })
 */
export const shell = defineOp({
  brep(input: Shape, params: ShellParams) {
    return shellBrep(input, params)
  },
  naming: { kind: 'kernel', newFaces: { via: 'byAdjacency' } } as Provenance,

  paramDims: { thickness: 'length', tolerance: 'length' },
})
