/**
 * anchor — 基元落位参数的唯一解析点（FreeCAD `Part.make*` 语义，2026-12-15 定）。
 *
 * 契约只有一条：**基元的落位参数是 `pnt`，它指该图元的构造原点**。
 *
 * | 图元 | `pnt` 指的位置 | 裸调包围盒 |
 * |:--|:--|:--|
 * | box / wedge | 最小角点 | `0..w / 0..d / 0..h` |
 * | cylinder / cone | 底面圆心 | `±r, ±r, 0..h` |
 * | sphere | 球心 | `±r, ±r, ±r` |
 *
 * 于是平移量就是 `pnt` 本身（`shift = pnt`）：几何一律按上表在原生帧里生成，
 * brep 与 mesh 两条链路因此**逐点相同**，不存在按链路分支的补偿。
 *
 * 没有默认对齐、没有逐轴 `min/center/max`、没有 `centered` 语法糖。要移动已建成的件，
 * 用 `cad.alignTo`（见 `api/align/index.ts`）——那是刚体平移，不是构造参数。
 *
 * 历史名（box/cylinder/cone 的 `at`、sphere 的 `center`）只在**运行时**兜底读取：
 * 类型面标 `@deprecated` 供人看，JSDoc / schema / 文档 / 提示词一律只写 `pnt`。
 *
 * @platform — 纯算术，无内核依赖。
 */

import { FaijsError } from './api/faijs-error'

/** 包围盒上被对齐的那个极值（`cad.alignTo` 的词表，与基元无关）。 */
export type AlignAnchor = 'min' | 'center' | 'max'

/** 三元坐标。 */
export type Vec3Tuple = [number, number, number]

/** 解析落位参数需要的入参（`op` 只用于错误前缀）。 */
export interface PntRequest {
  /** op 名（`box` / `cylinder` / `cone` / `sphere`）。 */
  op: string
  /** 正式名：图元构造原点。 */
  pnt?: unknown
  /**
   * 历史名的原始值（调用方从自己的参数对象里取，键名各图元不同）。
   * 仅运行时兜底，不进任何生成文档。
   */
  legacy?: unknown
  /** 历史名的键名，用于冲突报错时指认同一个参数。 */
  legacyName?: string
}

/** `[x,y,z]` 形态校验；失败返回 `undefined`（由调用方决定报什么）。 */
function asVec3(value: unknown): Vec3Tuple | undefined {
  if (!Array.isArray(value) || value.length !== 3) return undefined
  const [x, y, z] = value as unknown[]
  if (typeof x !== 'number' || typeof y !== 'number' || typeof z !== 'number') return undefined
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return undefined
  return [x, y, z]
}

/**
 * 解析基元的落位点。
 *
 * 判定顺序（写死）：
 * 1. `pnt` 与历史名都没给 → `[0,0,0]`；
 * 2. 只给 `pnt` → 校验后返回；
 * 3. 只给历史名 → 校验后返回（存量脚本照跑）；
 * 4. 两个都给 → 值相同则接受，不同报 `E_ARGS_DUP`（不猜谁优先）。
 *
 * @param request - op 名、`pnt` 原始值、历史名原始值与其键名。
 * @returns 落位点（长度 3，单位 mm）。
 */
export function resolvePnt(request: PntRequest): Vec3Tuple {
  const { op, pnt, legacy, legacyName } = request
  const p = pnt === undefined ? undefined : asVec3(pnt)
  if (pnt !== undefined && p === undefined) {
    throw new FaijsError(
      'E_INVALID_PNT',
      `[faijs/args] ${op}: E_INVALID_PNT: \`pnt\` must be [x, y, z] with three finite numbers, ` +
        `got ${JSON.stringify(pnt)}.`,
    { hint: '点参数必须是由三个有限数字组成的 [x, y, z] 数组。' })
  }
  const l = legacy === undefined ? undefined : asVec3(legacy)
  if (legacy !== undefined && l === undefined) {
    throw new FaijsError(
      'E_INVALID_PNT',
      `[faijs/args] ${op}: E_INVALID_PNT: \`${legacyName ?? 'legacy'}\` must be [x, y, z] ` +
        `with three finite numbers, got ${JSON.stringify(legacy)}. Use \`pnt\`.`,
    { hint: '点参数必须是由三个有限数字组成的 [x, y, z] 数组。' })
  }
  if (p !== undefined && l !== undefined) {
    if (p[0] !== l[0] || p[1] !== l[1] || p[2] !== l[2]) {
      throw new FaijsError(
        'E_ARGS_DUP',
        `[faijs/args] ${op}: E_ARGS_DUP: \`pnt\` and \`${legacyName ?? 'legacy'}\` are the same ` +
          `parameter with different values (pnt=${JSON.stringify(p)}, ` +
          `${legacyName ?? 'legacy'}=${JSON.stringify(l)}). Keep \`pnt\` only.`,
      { hint: '`pnt` 与旧别名 `point` 指向同一个参数，只传其中一个即可。' })
    }
    return p
  }
  return p ?? l ?? [0, 0, 0]
}

/**
 * 拒绝已删除的对齐参数（`align` / `centered`）。
 *
 * 为什么报错而不是忽略：静默忽略会让存量脚本"看起来还能跑、几何却变了"，
 * 这正是 2026-12-14 两次误判的复现条件。
 *
 * @param op - op 名（错误前缀）。
 * @param params - 原始 op 参数。
 */
export function rejectAlignParams(op: string, params: Record<string, unknown>): void {
  const given = (['align', 'centered'] as const).filter((k) => params[k] !== undefined)
  if (given.length === 0) return
  throw new Error(
    `[faijs/args] ${op}: E_ARGS_REMOVED: \`${given.join('` / `')}\` ` +
      `is no longer a primitive parameter. A primitive's origin is fixed by \`pnt\` ` +
      `(box: min corner, cylinder/cone: base center, sphere: center). ` +
      `To center a part or put it on a face, use ` +
      `\`cad.alignTo(shape, { x: ['center', 0], y: ['center', 0], z: ['min', 0] })\`.`,
  )
}