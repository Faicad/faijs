/**
 * shape-kind — Shape 拓扑类型的**唯一入口**（本仓 `getShapeKind`）。
 *
 * 为什么单独一个文件：解析要问内核（`brepOf` + `getBrepApi`），而 `brep/` 已经
 * 反向依赖 `shape.ts`；把解析写进 `shape.ts` 会成环（`npx madge --circular` 红）。
 * 本文件只依赖 `runtime-state`（零依赖）与类型，`shape.ts` 可以安全地反向引用它。
 *
 * 解析顺序（brepjs `getShapeKind` 同款：形状不可变，结果可缓存）：
 * 1. **BREP 句柄**：`kernel.shapeType(handle)` 是同步的（`brep/engine/primitives.ts`），
 *    它是唯一权威——同一个面在 occt / brepkit 上都回答 `'face'`；
 * 2. **网格槽**：`meshFace` ⇒ `face`，`meshSolid` ⇒ `solid`（槽语义由构造器写入，
 *    不靠 op 声明）；
 * 3. **字段快照**：`shape.kind`（构造时写一次，用于跨 worker / 存盘后无句柄无槽的
 *    情况）。旧值 `'curve'` / `'shape2d'` 在这里做兼容映射。
 *
 * 字段 `kind` **不是**权威：有句柄或槽时一律以解析结果覆盖它（§5.2）。运行时任何
 * 「这是不是实体」的判定都必须走 {@link isVolumetric}，不得读 `shape.kind` 字面量。
 *
 * 未知/无法判定的输入一律按**体积型**处理（宁可少隐藏，不可把实体当成 2D 免消费）。
 */

import type { Shape } from './shape/types'
import { getRuntimeState } from './runtime-state'
import type { BrepHandle, ShapeType } from './brep/engine/types'

/**
 * Occt `TopAbs_ShapeEnum` 对齐的拓扑档位（`brepjs/src/core/shapeTypes.ts` 同款）。
 *
 * 八档全部进类型：第三方 op、导入的模型、旧存盘都可能送来 `shell` / `compsolid`，
 * 类型里缺它等于让类型说谎。`'curve'` / `'shape2d'` 已退役——它们不是拓扑类型
 * （`curve` 同时覆盖 wire 与 edge；`shape2d` 只是"非体积"的聚合），只作为旧数据的
 * 兼容输入存在（见 {@link LEGACY_KIND}）。
 */
export type ShapeKind =
  | 'vertex'
  | 'edge'
  | 'wire'
  | 'face'
  | 'shell'
  | 'solid'
  | 'compsolid'
  | 'compound'

/** 全部合法档位（运行时判定用；顺序与 OCCT 枚举一致）。 */
export const SHAPE_KINDS: readonly ShapeKind[] = [
  'vertex', 'edge', 'wire', 'face', 'shell', 'solid', 'compsolid', 'compound',
]

/** 旧存盘 / 旧 JSON 的兼容映射：`curve` → `wire`、`shape2d` → `face`。 */
const LEGACY_KIND: Readonly<Record<string, ShapeKind>> = {
  curve: 'wire',
  shape2d: 'face',
}

/** 承载体积的拓扑档位（派生表 1 的正集）。 */
const VOLUMETRIC: ReadonlySet<ShapeKind> = new Set<ShapeKind>(['solid', 'compsolid'])

/**
 * 内核 `ShapeType`（含 smlib 方言）→ `ShapeKind`。
 *
 * `curve` / `surface` 是 smlib 的 1D / 2D 产物名（BREP 主链不返回），按同义归一到
 * `wire` / `face`；`shape`（`TopAbs_SHAPE`，只说"有个形状"）与任何未知方言都
 * 保守判成 `solid`（体积型），因为把实体误判成 2D 的代价远大于反面。
 *
 * @param type - `kernel.shapeType()` 的返回值（只允许小写，方言在适配器归一）。
 * @returns 对应的拓扑档位。
 */
export function toShapeKind(type: ShapeType | string): ShapeKind {
  switch (type) {
    case 'vertex':
      return 'vertex'
    case 'edge':
      return 'edge'
    case 'wire':
    case 'curve':
      return 'wire'
    case 'face':
    case 'surface':
      return 'face'
    case 'shell':
      return 'shell'
    case 'solid':
      return 'solid'
    case 'compsolid':
      return 'compsolid'
    case 'compound':
      return 'compound'
    default:
      // 'shape' / 未知方言：保守按体积型处理（见文件头）。
      return 'solid'
  }
}

/** 当前 BREP 引擎的 L1 面（未装配 / 只走网格链时 undefined）。 */
function brepEngine(): { shapeType(h: BrepHandle): ShapeType; getSubShapes(h: BrepHandle, t: 'solid'): BrepHandle[] } | undefined {
  // 未装配后端是**正常**状态（纯网格宿主 / 单元测试）：`getBackends()` 是硬抛，
  // 这里必须自己探。后端在装配前就调用构造器是合法路径（op 产物随后才被调度）。
  const kernel = getRuntimeState().backends?.kernel.brep as unknown as
    | { shapeType(h: BrepHandle): ShapeType; getSubShapes(h: BrepHandle, t: 'solid'): BrepHandle[] }
    | undefined
  return kernel
}

/**
 * 句柄 → 拓扑档位（问内核；无引擎 / 句柄异常时 undefined）。
 *
 * 构造器用它写字段快照（`fromBrep` / `fromBrepCurve` / `fromBrepFace`），
 * {@link resolveKind} 用它做第一层解析——两边同一套映射，不会出现两套规则。
 *
 * @param handle - OCCT / brepkit 句柄。
 * @returns 拓扑档位，或无法判定时 undefined。
 */
export function kindOfHandle(handle: unknown): ShapeKind | undefined {
  if (handle === undefined || handle === null) return undefined
  const engine = brepEngine()
  if (!engine) return undefined
  try {
    return toShapeKind(engine.shapeType(handle as BrepHandle))
  } catch {
    return undefined
  }
}

/** 解析结果缓存：形状不可变，命中即可复用（理由同 brepjs `shapeTypeCache`）。 */
const kindCache = new WeakMap<object, ShapeKind>()

/**
 * 解析 Shape 的拓扑档位（三级：句柄 → 槽 → 字段快照）。
 *
 * 只缓存**权威**结论（句柄 / 槽），不缓存字段快照——快照可能在本对象被
 * `attachBrep` / `attachMeshFace` 补上槽之后就过时了。
 *
 * @param shape - 待判定的 Shape（结构判定，不要求 identity 登记）。
 * @returns 拓扑档位（无法判定时为 `'solid'`，保守按体积型）。
 */
export function getShapeKind(shape: object): ShapeKind {
  const hit = kindCache.get(shape)
  if (hit) return hit
  const slot = getRuntimeState().slots.get(shape)
  if (slot?.solid !== undefined) {
    const k = kindOfHandle(slot.solid)
    if (k !== undefined) {
      kindCache.set(shape, k)
      return k
    }
  }
  if (slot?.meshFace !== undefined) {
    kindCache.set(shape, 'face')
    return 'face'
  }
  if (slot?.meshSolid !== undefined) {
    kindCache.set(shape, 'solid')
    return 'solid'
  }
  return resolveSnapshot(shape)
}

/** 第 ③ 层：读字段快照（含旧值兼容映射；未知字符串按体积型）。 */
function resolveSnapshot(shape: object): ShapeKind {
  const raw = (shape as { kind?: unknown }).kind
  if (typeof raw !== 'string') return 'solid'
  const legacy = LEGACY_KIND[raw]
  if (legacy !== undefined) return legacy
  return (SHAPE_KINDS as readonly string[]).includes(raw) ? (raw as ShapeKind) : 'solid'
}

/**
 * 是否承载体积（派生表 1：`shape-kind` 是唯一真源，不新增字段）。
 *
 * - `solid` / `compsolid` = 是；
 * - `face` / `shell` / `wire` / `edge` / `vertex` = 否；
 * - `compound` 由**成员**推导：结构 compound（`children`）全部成员承载体积才算；
 *   内核 compound（无 `children`，例如 `union` 多实体 / 导入装配）问内核子实体，
 *   探针失败按体积型保守处理。空组算否（它不承载体积，也导不出实体）。
 *
 * @param shape - 待判定的 Shape。
 * @returns true 表示该形状承载体积（是"零件"而不是草图/线框）。
 */
export function isVolumetric(shape: unknown): boolean {
  if (shape === null || typeof shape !== 'object') return false
  const k = getShapeKind(shape)
  if (k === 'compound') {
    const kids = (shape as { children?: unknown }).children
    if (Array.isArray(kids)) return kids.length > 0 && kids.every((c) => isVolumetric(c))
    const handle = getRuntimeState().slots.get(shape)?.solid
    if (handle !== undefined) {
      const engine = brepEngine()
      if (!engine) return true
      try {
        return engine.getSubShapes(handle as BrepHandle, 'solid').length > 0
      } catch {
        return true
      }
    }
    return false
  }
  return VOLUMETRIC.has(k)
}

/**
 * 值 → 体积性（消费判定 / 终端推导的共用入口）。
 *
 * 与 {@link isVolumetric} 的差别只有一条：**非几何值返回 undefined**（不可判定），
 * 由调用方按体积型保守处理。`Runtime` / `DirectExecutor` / `ModuleRegistry` 三处
 * 必须用同一个函数，否则"同一份静态信息两个答案"（F3）。
 *
 * @param v - ctx 里的任意值。
 * @returns true / false，非几何或不可判定时 undefined。
 */
export function volumetricOfValue(v: unknown): boolean | undefined {
  if (v === null || typeof v !== 'object') return undefined
  const o = v as Record<string, unknown>
  const geometric =
    ('positions' in o && 'indices' in o) ||
    Array.isArray(o.children) ||
    typeof o.kind === 'string'
  if (!geometric) return undefined
  return isVolumetric(v)
}

/**
 * 渲染通道（派生表 2）：1D 走线框，其余走网格。
 *
 * 等价于旧的 `isCurveShape` 判据，但语义正确：面的三角载荷走网格，不再需要
 * "面伪装成 solid" 的兼容 hack。
 *
 * @param shape - 待判定的 Shape。
 * @returns `'wireframe'`（wire / edge / vertex）或 `'mesh'`。
 */
export function displayChannel(shape: object): 'wireframe' | 'mesh' {
  const k = getShapeKind(shape)
  return k === 'wire' || k === 'edge' || k === 'vertex' ? 'wireframe' : 'mesh'
}

/**
 * 内部：清空某个形状的缓存（仅测试用；形状不可变，生产路径无需调用）。
 *
 * @param shape - 要清掉缓存条目的 Shape（测试用同一对象模拟"跨对象复用"）。
 */
export function clearShapeKindCacheForTest(shape: object): void {
  kindCache.delete(shape)
}

/** 兼容：`Shape` 结构上是 object；本文件不 import shape.ts（避免成环）。 */
export type KindedShape = Shape