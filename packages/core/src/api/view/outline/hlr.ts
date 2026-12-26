/**
 * outline/hlr — HLR 投影 → `visibleSharp ∪ visibleOutline` 边集（方案 §2.1/§2.2）。
 *
 * 为什么必须取并集：一根圆柱的外轮廓一半落在 `visibleSharp`（端面圆）、一半落在
 * `visibleOutline`（侧面转向线）——只取一组就是"半个圆"（方案 §1.2）。
 *
 * 句柄生命周期：HLR 输出 6 个 compound 句柄，边是 compound 的子句柄。回调在
 * compound 释放**之前**执行（采样必须在句柄存活期内完成），回调结束即释放 compound；
 * 输入 shape 不被消费。
 *
 * 引擎：只支持 occt（`sharp/smooth/outline` 三组细分由 OCCT `HLRBRep_HLRToShape`
 * 给出）；brepkit 只有 visible/hidden 两组，无法区分"真实棱边"与"曲面剪影"，故直接
 * 报 `E_ENGINE_UNSUPPORTED`，不做静默降级（方案 §1.5-3）。
 */

import type { Shape } from '../../../shape/types'
import { brepOf } from '../../../shape'
import { getOcctBrepApi } from '../../../brep/handle-bridge'
import type { BrepHandle } from '../../../brep/engine/types'
import type { BrepEngineApi } from '../../../brep/engine/primitives'
import { getBackends } from '../../../runtime-state'
import { cameraFromPlane, type Camera } from '../cameraFns'
import { ok, err, unwrap, type Result } from '../../../result/result'
import { validationError, unsupportedError } from '../../../result/errors'
import { faijsViewOf } from './views'
import type { OrthoView } from './types'

/** 参与比对的两组边（其余四组——`visibleSmooth` 与全部 `hidden`——不进契约）。 */
export interface SharpOutlineEdgeSets {
  /** 真实可见棱边（G1 不连续）。 */
  readonly sharp: BrepHandle[]
  /** 曲面剪影（圆柱母线等，曲面上并不存在的线）。 */
  readonly outline: BrepHandle[]
}

/** 回调可见的 HLR 上下文：内核面 + 边集 + 相机轴。 */
export interface SharpOutlineFrame {
  readonly api: BrepEngineApi
  readonly edges: SharpOutlineEdgeSets
  /** 投影平面水平轴（模型坐标）。 */
  readonly uAxis: readonly [number, number, number]
  /** 投影平面垂直轴（模型坐标）。 */
  readonly vAxis: readonly [number, number, number]
}

/** `projectEdges` 的返回结构（occt 方言：6 组 compound 的 arena id，0 = 空）。 */
interface ProjectEdgesResult {
  visibleSharp: number
  visibleSmooth: number
  visibleOutline: number
  hiddenSharp: number
  hiddenSmooth: number
  hiddenOutline: number
}

/** 参与取边的两组（数组顺序即报告顺序）。 */
const TAKEN_GROUPS = ['visibleSharp', 'visibleOutline'] as const

/** 句柄统一转成 BrepHandle（occt 方言的 compound id 是 number）。 */
function toHandle(id: number): BrepHandle {
  return id as unknown as BrepHandle
}

/**
 * 在 `visibleSharp ∪ visibleOutline` 边集存活期内执行回调。
 *
 * @param shape - 待投影的 faijs Shape（必须带 BREP 槽）。
 * @param view - 观察方向语义名（内部换成 faijs 名后取相机）。
 * @param body - 回调：拿边集采样或做别的只读消费；返回前 compound 尚未释放。
 * @returns 回调结果；输入不合法/引擎不支持时返回结构化错误。
 */
export function withSharpOutlineEdges<T>(
  shape: Shape,
  view: OrthoView,
  body: (frame: SharpOutlineFrame) => T,
): Result<T> {
  const solid = brepOf(shape) as BrepHandle | undefined
  if (solid === undefined) {
    return err(
      validationError(
        'E_BREP_ONLY_INPUT',
        '[faijs/view-outline] E_BREP_ONLY_INPUT: operation requires a BREP-backed shape ' +
          '(mesh-only input cannot be projected)',
      undefined, undefined, '视图轮廓需要 BREP 形状，纯网格输入不支持。'),
    )
  }
  const engineId = getBackends().config.brepEngineId
  if (engineId !== 'occt') {
    return err(
      unsupportedError(
        'E_ENGINE_UNSUPPORTED',
        `[faijs/view-outline] E_ENGINE_UNSUPPORTED: view outline needs sharp/outline groups, ` +
          `which only the occt engine reports (current engine '${engineId}')`,
        undefined,
        undefined,
        '视图轮廓需要 occt 内核提供的锐边/轮廓分组：切换到 OCCT 引擎后再生成视图轮廓。',
      ),
    )
  }

  const faijsView = faijsViewOf(view)
  const camResult = cameraFromPlane(faijsView)
  if (!camResult.ok) return err(camResult.error)
  const cam: Camera = unwrap(camResult)

  const api = getOcctBrepApi()
  const r = api.projectEdges(
    solid,
    { x: cam.position[0], y: cam.position[1], z: cam.position[2] },
    { x: cam.direction[0], y: cam.direction[1], z: cam.direction[2] },
    { x: cam.xAxis[0], y: cam.xAxis[1], z: cam.xAxis[2] },
    true,
    0.1,
  ) as ProjectEdgesResult

  const compounds: BrepHandle[] = []
  const sets: { sharp: BrepHandle[]; outline: BrepHandle[] } = { sharp: [], outline: [] }
  try {
    for (const key of TAKEN_GROUPS) {
      const id = r[key]
      if (typeof id !== 'number' || id === 0) continue
      const compound = toHandle(id)
      compounds.push(compound)
      const edges = api.getSubShapes(compound, 'edge')
      if (key === 'visibleSharp') sets.sharp.push(...edges)
      else sets.outline.push(...edges)
    }
    const frame: SharpOutlineFrame = {
      api,
      edges: sets,
      uAxis: cam.xAxis,
      vAxis: cam.yAxis,
    }
    return ok(body(frame))
  } finally {
    for (const compound of compounds) {
      try {
        api.release(compound)
      } catch {
        // 已释放（幂等）
      }
    }
  }
}
