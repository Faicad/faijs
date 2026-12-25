/**
 * 测量名册（F5）：执行完之后，「这个形状多大、几个面几个顶点、是不是实体」是**程序自己
 * 算得出来的事实**（链上就有内核，mesh 也带着 positions），不该再丢给 AI 去猜或让脚本
 * 作者手写 `cad.volume(...)` 打印。
 *
 * ── 与 weapp 名册（`3d_editor` `member-roster.ts`）的关系 ─────────────────────
 * 同一份口径：**活着且有几何的脚本变量**都进名册，隐藏变量（`keepHidden` 的过程件）
 * 不进，键是**脚本变量名**（变量名，不是 `setName` 的显示名），尺寸四舍五入到
 * 0.01 mm。差别只在数据源：weapp 只有 mesh（顶点数 + positions 现算包围盒）；这里
 * BREP 终端优先问内核（包围盒 / 面边顶点计数 / 是否实体 / 类型），得不到内核才退回 mesh。
 *
 * ── 变量全集不是 terminals（2026-12-14 F6） ──────────────────────────────────
 * 过去只遍历 `ExecutionResult.terminals`（存活终端），于是 `let alias = b` 这种别名
 * **静默消失**（同一 Shape 身份，不产生新终端），可 `cad.volume(alias)` 又是好的——
 * 名册说"没有这个件"、语言层说"有这个变量"，两边打架。现在：
 * - 候选 = `outputs` 的键（几何变量全集），终端的既有顺序优先；
 * - 已消费的中间件（`consumedAt` 里有行号）默认**不进**（否则每个 `cad.cut` 的中间
 *   件都会挤进摘要），`includeConsumed: true` 时进、并打 `/C` 标记；
 * - 隐藏判定优先用调用方给的 `hiddenNames`，缺省从 `terminals[].hidden` 推。
 *
 * ── 为什么格式必须稳定 ───────────────────────────────────────────────────────
 * 摘要会进 AI 上下文。格式稳定是提示词缓存命中的前提（同 weapp `formatRoster` 的注释）；
 * 加字段只能**追加**，不能改已有字段的顺序与分隔符。
 */

import type { TerminalShape } from '../lang/types'
import type { BrepHandle } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'
import { solidVolumeOf } from './solid-volume'
import { occurrenceMetricsOf } from './occurrence-metrics'
import { isWatertightBrep } from './brep-watertight'

/** 名册里的一项（一个可导出/可装配的终端）。 */
export interface PartMeasurement {
  /** 脚本里的变量名（= 终端 id；`import { … }` 用的就是它）。 */
  name: string
  /** 包围盒尺寸（mm，[x, y, z]）。 */
  size: [number, number, number]
  /** 顶点数（BREP 走内核计数，mesh 走 positions/3）。 */
  vertexCount: number
  /** 面数（仅 BREP 终端有）。 */
  faceCount?: number
  /** 边数（仅 BREP 终端有）。 */
  edgeCount?: number
  /** 是否实体（仅 BREP 终端有）。 */
  solid?: boolean
  /**
   * 体积（mm³，两位小数；仅 BREP 终端有）。内核 `getVolume` 对非实体（面/线）可能抛错，
   * 取不到就不填——名册是摘要，缺一项字段远好过整条降级。
   */
  volume?: number
  /** 内核 `isValid`（occt = BRepCheck；smlib = manifold 判定；仅 BREP 终端有）。 */
  valid?: boolean
  /**
   * 是否水密闭合体（闭壳）：每个非退化拓扑边恰好被两个面侧共享（或整条边是接缝/
   * 闭合边），且形状含至少一个 solid 成员。与内核 `isValid`（BRepCheck）解耦——
   * 含 NURBS 叶片/复杂布尔的结果可以 `valid=false` 但拓扑闭合；反之空壳/面类不是闭合体。
   *
   * **口径**：这是**拓扑闭合判定**，不是「可加工」承诺；引擎不提供拓扑闭合查询时
   * 退回 `isSolid && isValid`。
   */
  watertight?: boolean
  /** 内核中立类型名（仅 BREP 终端有，如 `solid` / `face`）。 */
  shapeType?: string
  /** 几何来源：`brep` 问内核，`mesh` 读 positions。 */
  source: 'brep' | 'mesh'
  /**
   * 该变量被消费的行号（2026-12-14 F6，只追加字段）。
   *
   * 只在 `includeConsumed` 打开时出现在册项上：名册默认不列中间件，列出来就要
   * 明说它「已经没了」（`/C` 后缀），否则调用方会拿它当可导出的件。
   */
  consumedAt?: number
}

/** 计算名册所需的执行结果切片（`ExecutionResult` 的子集，便于宿主与测试注入）。 */
export interface MeasurementSource {
  /** 终端（`ExecutionResult.terminals`；顺序优先，hidden 缺省从这里的标记推）。 */
  terminals: readonly TerminalShape[]
  /** 几何变量全集（`ExecutionResult.outputs`；mesh 形态读 `positions`）。 */
  outputs: ReadonlyMap<string, { positions?: Float32Array } | undefined>
  /** 终端 → BREP 实体（`ExecutionResult.brepSolids`；只有持 solid 的终端在表里）。 */
  brepSolids?: ReadonlyMap<string, { solid: BrepHandle; kernel: BrepEngineApi }>
  /** 变量 → 隐藏（`keepHidden` 声明）；缺省由 `terminals[].hidden` 推。 */
  hiddenNames?: ReadonlySet<string>
  /** 变量 → 消费行号（`ExecutionResult.consumedAt`）。 */
  consumedAt?: ReadonlyMap<string, number>
  /**
   * 是否把「已消费的中间件」也列进名册（缺省 false）。
   *
   * 默认关闭是刻意的：一份真实零件脚本里每个 `cad.cut` / `cad.fuse` 都留一个中间
   * 变量，全列出来摘要会淹没真正的产物。别名（`let alias = b`）不受此开关影响——
   * 它从未被消费，任何时候都在册。
   */
  includeConsumed?: boolean
}

/**
 * 从一次执行结果算出测量名册（顺序 = 终端顺序，其后是 outputs 里多出来的变量；
 * 隐藏与无几何变量跳过）。
 *
 * 逐项失败（某个内核查询抛错）只让该项降级为 mesh 口径，不让整张名册失败——
 * 名册是**摘要**，缺一项字段远好过一条都不出。
 *
 * @param source - 执行结果的变量全集 / 几何 / BREP 实体切片。
 * @returns 逐变量测量项（可能为空数组）。
 */
export function measureTerminals(source: MeasurementSource): PartMeasurement[] {
  const roster: PartMeasurement[] = []
  const hidden = source.hiddenNames ?? new Set(
    source.terminals.filter((t) => t.hidden === true).map((t) => String(t.id)),
  )
  const names: string[] = []
  const seen = new Set<string>()
  for (const terminal of source.terminals) {
    const name = String(terminal.id)
    if (seen.has(name)) continue
    seen.add(name)
    names.push(name)
  }
  for (const key of source.outputs.keys()) {
    const name = String(key)
    if (seen.has(name)) continue
    seen.add(name)
    names.push(name)
  }

  for (const name of names) {
    if (hidden.has(name)) continue
    const consumedAt = source.consumedAt?.get(name)
    if (consumedAt !== undefined && source.includeConsumed !== true) continue
    const brep = source.brepSolids?.get(name)
    const shape = source.outputs.get(name) as object | undefined
    const entry = (brep ? measureBrep(name, brep, shape) : null) ?? measureMesh(name, source.outputs.get(name))
    if (!entry) continue
    roster.push(consumedAt === undefined ? entry : { ...entry, consumedAt })
  }
  return roster
}

/** 逐项取内核判定的可选字段（单项抛错只丢该项，不让整条降级）。 */
function probe<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch {
    return undefined
  }
}

/** BREP 终端的测量（内核直读；包围盒取不到即返回 null 交给 mesh 兜底）。 */
function measureBrep(
  name: string,
  entry: { solid: BrepHandle; kernel: BrepEngineApi },
  shape?: object,
): PartMeasurement | null {
  let box: { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number }
  try {
    box = entry.kernel.getBoundingBox(entry.solid)
  } catch {
    return null
  }
  const occ = occurrenceMetricsOf(shape, entry.kernel, entry.solid)
  const solid = probe(() => entry.kernel.isSolid(entry.solid))
  const valid = probe(() => entry.kernel.isValid(entry.solid))
  const volumeRaw = occ ? occ.volume : probe(() => solidVolumeOf(entry.kernel, entry.solid))
  const watertight = isWatertightBrep(entry.kernel, entry.solid, { solid, valid })
  return {
    name,
    size: [round(box.xmax - box.xmin), round(box.ymax - box.ymin), round(box.zmax - box.zmin)],
    vertexCount: occ ? occ.vertexCount : entry.kernel.subShapeCount(entry.solid, 'vertex'),
    faceCount: occ ? occ.faceCount : entry.kernel.subShapeCount(entry.solid, 'face'),
    edgeCount: occ ? occ.edgeCount : entry.kernel.subShapeCount(entry.solid, 'edge'),
    solid,
    shapeType: String(entry.kernel.shapeType(entry.solid)).toLowerCase(),
    ...(volumeRaw !== undefined && Number.isFinite(volumeRaw) ? { volume: round(volumeRaw) } : {}),
    ...(valid !== undefined ? { valid } : {}),
    ...(watertight !== undefined ? { watertight } : {}),
    source: 'brep',
  }
}

/** Mesh 终端的测量（positions 现算；空几何 → 尺寸全 0、顶点 0，不是错误）。 */
function measureMesh(
  name: string,
  geometry: { positions?: Float32Array } | undefined,
): PartMeasurement | null {
  const positions = geometry?.positions
  if (!positions || positions.length === 0) return null
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i + 2 < positions.length; i += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = positions[i + axis] ?? 0
      if (value < min[axis]!) min[axis] = value
      if (value > max[axis]!) max[axis] = value
    }
  }
  return {
    name,
    size: [round(max[0]! - min[0]!), round(max[1]! - min[1]!), round(max[2]! - min[2]!)],
    vertexCount: Math.floor(positions.length / 3),
    source: 'mesh',
  }
}

/** 毫米/计数保留到 0.01（名册是给人和模型看的摘要，不是几何真值）。 */
function round(value: number): number {
  return Number(value.toFixed(2))
}

/**
 * 名册 → 一行人类/模型可读的摘要（`base 60×40×10/8v/6f/12e/V=24000.00/W=ok, arm …`）。
 *
 * 格式稳定是刻意的：它会进 AI 上下文，而上下文格式稳定是提示词缓存命中的前提。
 * 因此**只追加**：前缀 `name W×D×H/Nv` 不变，BREP 终端在尾部续 `/F f/E e/V=<mm³>/W=<ok|no>`
 * （宿主与日志已有按前缀的解析，改顺序等于把它们全打断）。
 * 空名册给 `(none)`（与 weapp 的「（无）」同义，这里用 ASCII 以免控制台编码问题）。
 *
 * @param roster - 逐终端测量项。
 * @returns 单行摘要。
 */
export function formatMeasurementRoster(roster: readonly PartMeasurement[]): string {
  if (roster.length === 0) return '(none)'
  return roster.map(formatOne).join(', ')
}

/**
 * 名册中需要提醒用户的事实（`BV=no` 且 `W=ok` 时给出可读说明）。
 *
 * @param roster - 逐终端测量项。
 * @returns 一行一条的说明文字；没有需要提醒的项时返回空数组。
 */
export function measurementRosterNotes(roster: readonly PartMeasurement[]): string[] {
  const notes: string[] = []
  for (const m of roster) {
    if (m.source === 'brep' && m.watertight === true && m.valid === false) {
      notes.push(
        `note: ${m.name}: BREP kernel isValid=false (BV=no) but topology is closed watertight (W=ok) — ` +
          `BRepCheck tolerance flags, not an open shell.`,
      )
    }
  }
  return notes
}

/** 单个终端 → 摘要片段（只追加字段，见 {@link formatMeasurementRoster}）。 */
function formatOne(m: PartMeasurement): string {
  let text = `${m.name} ${m.size.join('×')}/${m.vertexCount}v`
  if (m.source === 'brep') {
    if (m.faceCount !== undefined) text += `/${m.faceCount}f`
    if (m.edgeCount !== undefined) text += `/${m.edgeCount}e`
    if (m.volume !== undefined) text += `/V=${m.volume.toFixed(2)}`
    if (m.watertight !== undefined) text += `/W=${m.watertight ? 'ok' : 'no'}`
    if (m.valid !== undefined) text += `/BV=${m.valid ? 'ok' : 'no'}`
  }
  // `/C<行号>`：该项已被消费（只在 includeConsumed 时出现）。追加在末尾，前缀解析不受影响。
  // 已消费的件 BREP 句柄已释放 → 只剩 mesh 口径（无 f/e/V/W），所以 /C 对两种 source 都追加。
  if (m.consumedAt !== undefined) text += `/C${m.consumedAt}`
  return text
}
