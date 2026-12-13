/**
 * 测量名册（F5）：执行完之后，「这个形状多大、几个面几个顶点、是不是实体」是**程序自己
 * 算得出来的事实**（链上就有内核，mesh 也带着 positions），不该再丢给 AI 去猜或让脚本
 * 作者手写 `cad.volume(...)` 打印。
 *
 * ── 与 weapp 名册（`3d_editor` `member-roster.ts`）的关系 ─────────────────────
 * 同一份口径：**存活终端 ∩ 有几何**、隐藏终端（keep 的过程件）不进，键是**脚本变量名**
 * （终端 id，不是 `setName` 的显示名），尺寸四舍五入到 0.01 mm。差别只在数据源：
 * weapp 只有 mesh（顶点数 + positions 现算包围盒）；这里 BREP 终端优先问内核
 * （包围盒 / 面边顶点计数 / 是否实体 / 类型），得不到内核才退回 mesh。
 *
 * ── 为什么格式必须稳定 ───────────────────────────────────────────────────────
 * 摘要会进 AI 上下文。格式稳定是提示词缓存命中的前提（同 weapp `formatRoster` 的注释）；
 * 加字段只能**追加**，不能改已有字段的顺序与分隔符。
 */

import type { TerminalShape } from '../lang/types'
import type { BrepHandle } from '../brep/engine/types'
import type { BrepEngineApi } from '../brep/engine/primitives'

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
   * 是否闭合实体 = `kernel.isSolid(s) && kernel.isValid(s)`。
   *
   * **口径**：这是**内核判定**，不是「可加工」承诺，也不叫 `checkSolid`——
   * occt 侧 `isValid` 走 BRepCheck、smlib 侧 `isValid === isSolid`（manifold），
   * 两边都只是「内核认为这块拓扑自洽」。repair 之后的保证不在此列。
   */
  watertight?: boolean
  /** 内核中立类型名（仅 BREP 终端有，如 `solid` / `face`）。 */
  shapeType?: string
  /** 几何来源：`brep` 问内核，`mesh` 读 positions。 */
  source: 'brep' | 'mesh'
}

/** 计算名册所需的执行结果切片（`ExecutionResult` 的子集，便于宿主与测试注入）。 */
export interface MeasurementSource {
  /** 未被消费的终端（`ExecutionResult.terminals`）。 */
  terminals: readonly TerminalShape[]
  /** 终端 → 几何（`ExecutionResult.outputs`；mesh 形态读 `positions`）。 */
  outputs: ReadonlyMap<string, { positions?: Float32Array } | undefined>
  /** 终端 → BREP 实体（`ExecutionResult.brepSolids`；只有持 solid 的终端在表里）。 */
  brepSolids?: ReadonlyMap<string, { solid: BrepHandle; kernel: BrepEngineApi }>
}

/**
 * 从一次执行结果算出测量名册（顺序 = 终端顺序；隐藏与无几何终端跳过）。
 *
 * 逐项失败（某个内核查询抛错）只让该项降级为 mesh 口径，不让整张名册失败——
 * 名册是**摘要**，缺一项字段远好过一条都不出。
 *
 * @param source - 执行结果的终端 / 几何 / BREP 实体切片。
 * @returns 逐终端测量项（可能为空数组）。
 */
export function measureTerminals(source: MeasurementSource): PartMeasurement[] {
  const roster: PartMeasurement[] = []
  for (const terminal of source.terminals) {
    if (terminal.hidden === true) continue
    const name = String(terminal.id)
    const brep = source.brepSolids?.get(terminal.id)
    if (brep) {
      const fromBrep = measureBrep(name, brep)
      if (fromBrep) {
        roster.push(fromBrep)
        continue
      }
    }
    const mesh = measureMesh(name, source.outputs.get(terminal.id))
    if (mesh) roster.push(mesh)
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
): PartMeasurement | null {
  let box: { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number }
  try {
    box = entry.kernel.getBoundingBox(entry.solid)
  } catch {
    return null
  }
  const solid = probe(() => entry.kernel.isSolid(entry.solid))
  const valid = probe(() => entry.kernel.isValid(entry.solid))
  const volumeRaw = probe(() => entry.kernel.getVolume(entry.solid))
  return {
    name,
    size: [round(box.xmax - box.xmin), round(box.ymax - box.ymin), round(box.zmax - box.zmin)],
    vertexCount: entry.kernel.subShapeCount(entry.solid, 'vertex'),
    faceCount: entry.kernel.subShapeCount(entry.solid, 'face'),
    edgeCount: entry.kernel.subShapeCount(entry.solid, 'edge'),
    solid,
    shapeType: String(entry.kernel.shapeType(entry.solid)).toLowerCase(),
    ...(volumeRaw !== undefined && Number.isFinite(volumeRaw) ? { volume: round(volumeRaw) } : {}),
    ...(valid !== undefined ? { valid } : {}),
    ...(solid !== undefined && valid !== undefined ? { watertight: solid && valid } : {}),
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

/** 单个终端 → 摘要片段（只追加字段，见 {@link formatMeasurementRoster}）。 */
function formatOne(m: PartMeasurement): string {
  let text = `${m.name} ${m.size.join('×')}/${m.vertexCount}v`
  if (m.source !== 'brep') return text
  if (m.faceCount !== undefined) text += `/${m.faceCount}f`
  if (m.edgeCount !== undefined) text += `/${m.edgeCount}e`
  if (m.volume !== undefined) text += `/V=${m.volume.toFixed(2)}`
  if (m.watertight !== undefined) text += `/W=${m.watertight ? 'ok' : 'no'}`
  return text
}
