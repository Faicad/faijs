/**
 * outline/views — 观察方向语义 ↔ faijs 视图名，以及格位映射（方案 §1.3/§1.4/§2.3）。
 *
 * GOTCHA（2026-11-23 实测，方案 §1.4）：faijs 的视图名表达的是**投影面所在侧**，
 * 不是观察方向——`top` 的相机在 −Z（仰视）、`left` 的相机在 +X（右视图）。
 * 因此"观察方向语义"必须经 `OBSERVER_VIEW` 换一次名字，不能按名字直接取视图。
 */

import type { OrthoView, ProjectionSystem, ViewSlot } from './types'

/** 观察方向语义 → faijs 实际视图名（实测表见方案 §1.4）。 */
export const OBSERVER_VIEW: Record<OrthoView, OrthoView> = {
  front: 'front',
  back: 'back',
  top: 'bottom',
  bottom: 'top',
  left: 'right',
  right: 'left',
}

/** 默认投影体系：GB 优先第一角（GB/T 14692-2008）。 */
export const DEFAULT_PROJECTION_SYSTEM: ProjectionSystem = 'first-angle'

/** 六个观察方向语义名（运行时校验用；避免把 `iso`/`XY` 等规格漏进来）。 */
const ORTHO_VIEWS: readonly OrthoView[] = ['front', 'back', 'top', 'bottom', 'left', 'right']

/**
 * 是否为六个基本视图（观察方向语义）。
 *
 * @param value - 任意值。
 * @returns 是则收窄为 {@link OrthoView}。
 */
export function isOrthoView(value: unknown): value is OrthoView {
  return typeof value === 'string' && (ORTHO_VIEWS as readonly string[]).includes(value)
}

/**
 * 观察方向语义 → faijs 视图名（`OBSERVER_VIEW` 的取值函数，供内部使用）。
 *
 * @param view - 观察方向语义名。
 * @returns 实际传给内核的 faijs 视图名。
 */
export function faijsViewOf(view: OrthoView): OrthoView {
  return OBSERVER_VIEW[view]
}

/**
 * 格位 → 视图（观察方向语义）。
 *
 * 第一角：俯视图在主视图**下方**、左视图在**右侧**；第三角相反。体系只影响格位，
 * 不影响视图内容（方案 §1.3）。
 *
 * @param slot - 相对主视图的格位。
 * @param system - 投影体系；缺省 `first-angle`。
 * @returns 该格位应有的视图（观察方向语义）。
 */
export function viewAtSlot(slot: ViewSlot, system: ProjectionSystem = DEFAULT_PROJECTION_SYSTEM): OrthoView {
  switch (slot) {
    case 'center':
      return 'front'
    case 'below':
      return system === 'first-angle' ? 'top' : 'bottom'
    case 'above':
      return system === 'first-angle' ? 'bottom' : 'top'
    case 'right':
      return system === 'first-angle' ? 'left' : 'right'
    case 'left':
      return system === 'first-angle' ? 'right' : 'left'
  }
}
