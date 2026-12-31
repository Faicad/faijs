/**
 * boolean-guard — 布尔产物的体积/包围盒不变量体检（post-condition，不修几何）
 *
 * ## 为什么需要
 *
 * OCCT BOP 在退化接触（共面、近切触、微重叠）上**不报错、只给坏几何**。真实件
 * （`model3/discs.stl` 逆向的 10 叶盘，夹具
 * `test/boolean/fixtures/discs_union_order_blade.faijs`）实测：
 *
 * | 表达式 | 期望 | 实测 |
 * |---|---|---|
 * | `union(nb, blade6)`（nb 是上一次布尔的 compound） | ≈195.21 | **−208.35**（反转壳，体积为负） |
 * | `union(pr, blade6)`（pr 是两段融合基座） | ≈202.48 | **202.96**（watertight 干净实体，但超上界） |
 * | `union(nb, blade9)` | ≈195.26 | **0**（吞成空） |
 * | `boolean([g2_a],[blade7],'fuse',{glue:2})` | ≈195.80 | **195.2289**（= g2_a，第二叶被吞；体积区间与包围盒**都**放行，见下） |
 *
 * 这些坏结果**全部静默通过**链式布尔与原生 booleanOp 两条路径（同一对输入给出
 * 逐位相同的坏值），所以只能在出口用算术判据拦。
 *
 * ## 判据（fail-open：量不到就跳过，不猜）
 *
 * - fuse：`max(V_i) ≤ V_res ≤ ΣV_i`（容差内），且结果包围盒包住每个输入。
 * - cut：`0 ≤ V_res ≤ V_base`，结果包围盒在基体内。
 * - common：`0 ≤ V_res ≤ min(V_i)`，结果包围盒在输入交集盒内。
 *
 * 任何一条测量失败（引擎无 getVolume/getBoundingBox、空形状抛错）⇒ 该条跳过；
 * 全部跳过得 `ok:true`。宁可少查，不可误判（同 `sweep-guard` 的纪律）。
 *
 * ## 容纳性复核：结果必须包含每个输入（cheap 判据的盲区补丁）
 *
 * 上面四条**看不见**一种吞并：工具整体落在最大输入的包围盒内、且它的丢失不改变
 * 体积区间（实测 `g2_b`：结果 = 基座 + blade6，blade7 消失；体积落在
 * [max, sum] 内、包围盒也包住，全部放行）。更糟的是恢复重算把 compound 拆开后，
 * 最大输入从 g2_a(195.23) 缩成 base(194.71)，同一坏壳反而长出了"增长"，
 * 「零增长」签名都消失了——所以判据不能只盯零增长，必须直接验**包含关系**。
 *
 * 验包含用两级证据（真实件实测，见下）：
 *
 * 1. **疑点**：`cut(输入, 结果)` 残量 ≈ 0 才说明输入被结果包含。但 OCCT 在近切触
 *    薄拱（sliver）接触上会让 cut **静默空转**——返回未修剪的工具整体（实测
 *    `cut(blade6, good)` = 完整体积 0.5192，而 good 明明包含 blade6）。所以残量
 *    变大只是「疑点」，不能单独定罪。
 * 2. **裁决**：顶点见证——取输入的顶点（`getSubShapes(...,'vertex')` +
 *    `vertexPosition`），逐个 `containsPoint(结果, 顶点)`。全部/绝大多数落在结果内
 *    ⇒ 输入确在结果里（cut 残量是内核假象），放行；少数落在内 ⇒ 真缺失，报警。
 *
 * 实测分离度（同一逆向件）：正确融合 `fuse(base, blade6)` 的 blade6 顶点 **98%**
 * 在结果内；被吞的 blade7 只有 **23%**。阈值取 0.5，两侧余量都大。
 * 顶点数多时按等距抽样最多 32 个顶点（逐个 containsPoint 在 300 面 NURBS 上约
 * 秒级一次），分离度不变。
 *
 * 触发条件（性能闸门）：仅当「有质量没交代」且**缺失量级可疑**时才付 cut/顶点分类
 * 的代价——普通部分重叠融合（结果明显大于最大输入、缺失只是真实重叠）直接跳过。
 * 判据：`结果 ≤ 最大输入 + 容差`（零增长/负增长，吞并的典型签名）或
 * `缺失 > 输入总和的 0.1%`（大工具被吞）。两条都不满足 ⇒ 跳过。不相交融合
 * （结果 = 总和）更不可能缺输入。
 *
 * 顶点见证不可用（引擎无此面/取不到顶点）时退回残量单证据（旧行为）——宁可保守，
 * 不可因缺见证而放开吞并。
 *
 * ## 与恢复的关系
 *
 * 本模块只**判定**。命中后的恢复（compound 拆 solid 成员重算）在
 * `boolean-recover.ts`；恢复仍不过体检就抛 `E_BOOLEAN_SUSPECT`——把「静默错」
 * 变成「显式错」，绝不把坏壳交回脚本面。
 */

import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { BrepHandle } from '../../brep/engine/types'
import type { Shape } from '../../shape/types'
import { brepOf } from '../../shape'
import { getBrepApi } from '../../brep/handle-bridge'
import { OpError } from './result-unwrap'
import { reportRuntimeNoticeOnce } from '../../runtime-state'
import { inspectShapeHealth } from './shape-health'
import { faijsError } from '../faijs-error'

/** 布尔结果中单个 solid 的摘要（供报告 / 诊断 / 错误 details 使用）。 */
export interface BooleanSolidInfo {
  /** 体积（mm³）；量不到为 null。 */
  volume: number | null
  /** 包围盒；量不到为 null。 */
  bbox: { min: [number, number, number]; max: [number, number, number] } | null
  /** 内核有效性；无法查询为 null。 */
  valid: boolean | null
}

/** 布尔结果健康检查选项。 */
export interface BooleanHealthOptions {
  /** 期望 solid 数：N 不符抛 E_BOOLEAN_SOLID_COUNT_MISMATCH；'any' 关闭多 solid 警告。 */
  expectSolids?: number | 'any'
  /** 触发诊断的 op 名（默认 boolean）。 */
  op?: string
}

/** 内核算子口径（与 `api/boolean-op` 的 BooleanKind 一致）。 */
export type BooleanGuardKind = 'fuse' | 'cut' | 'common'

/**
 * 纳入体检的操作数句柄：只量实体类（solid/compsolid/compound）。
 *
 * union 会跳过 wire/face/shell 输入（见 `api/boolean` 的 NON_SOLID），把它们
 * 排除后，体检才和真正参与运算的集合一致；引擎无类型查询时保守纳入。
 * @param shapes - 布尔的输入 Shape 列表。
 * @returns 可测量的实体类句柄（顺序与输入一致，缺句柄/非实体被剔除）。
 */
export function measurableSolidHandles(shapes: Shape[]): BrepHandle[] {
  const kernel = getBrepApi()
  const out: BrepHandle[] = []
  for (const s of shapes) {
    const h = brepOf(s) as BrepHandle | undefined
    if (h === undefined) continue
    try {
      const t = String(kernel.shapeType(h)).toLowerCase()
      if (t !== 'solid' && t !== 'compsolid' && t !== 'compound') continue
    } catch {
      // 无类型查询：保守纳入。
    }
    out.push(h)
  }
  return out
}

/** 布尔体检报告：`ok=false` 时 `reasons` 列出全部命中判据，供错误消息与 notice 使用。 */
export interface BooleanGuardReport {
  /** true = 全部可判判据通过（或全部跳过）。 */
  ok: boolean
  /** 命中原因（空 = 通过）。进错误消息与 notice。 */
  reasons: string[]
  resultVolume: number | undefined
  inputVolumes: Array<number | undefined>
  /** 内核 isValid；无法查询为 null。 */
  valid: boolean | null
  /** 结果 solid 成员数。 */
  solidCount: number
  /** 逐 solid 体积/包围盒/有效性。 */
  solids: BooleanSolidInfo[]
}

/**
 * 结果健康摘要（不判体积，只收集 solid/valid）。
 * @param api - BREP engine API.
 * @param result - boolean result handle.
 * @returns valid flag, solid count and per-solid summaries.
 */
export function inspectBooleanResult(
  api: BrepEngineApi,
  result: BrepHandle,
): { valid: boolean | null; solidCount: number; solids: BooleanSolidInfo[] } {
  const h = inspectShapeHealth(api, result)
  return {
    valid: h.is_valid,
    solidCount: h.solid_count,
    solids: h.solids.map((s) => ({
      volume: s.volume_mm3,
      bbox: s.box === null ? null : { min: s.box.min, max: s.box.max },
      valid: s.is_valid,
    })),
  }
}


/** 相对容差：1e-6。比 OCCT 默认形状容差小三个量级，又远大于双精度噪声。 */
const REL_TOL = 1e-6
/** 绝对兜底：尺度极小（μm 级零件）时不至于容差归零。 */
const ABS_TOL = 1e-9

/**
 * cut 包围盒越界的**数值噪声**容差（相对基体对角线）：1e-4。
 *
 * BOP 在斜切/贯穿刀上会把结果的一个顶点放到基体面外几十微米（真实件 033：
 * 基体盒对角线 1.24，结果 zmin 比基体低 7.83e-5，体积却正确减少了 0.0057）。
 * 旧口径 REL_TOL=1e-6 把这类**几何合法**的结果当坏壳抛 E_BOOLEAN_SUSPECT；
 * 取 1e-4 留足余量（033 余量 1.6×），又远小于「吞料/反转壳」的越界量级
 * （那些另有体积判据兜底）。命中噪声带时发一次 W_BOOLEAN_BBOX_OVERSHOOT，
 * 不改几何、不静默——只是不再把 OCCT 的容差噪声当事故。
 */
const CUT_BBOX_OVERSHOOT_REL = 1e-4
/**
 * 「零增长融合」包含性复核的残量阈值（相对输入体积）：0.1%。
 *
 * 真被吞时残量 ≈ 输入完整体积（实测 blade7：0.575 对阈值 5.8e-4）；合法包含时
 * 残量 ≈ 0（数值碎渣远小于此）。取 0.1% 留足余量，又不至于把「吞掉大半」漏掉。
 */
const SWALLOW_RESIDUAL_REL = 1e-3

/**
 * 顶点见证的「算包含」阈值：输入顶点落在结果内的比例 ≥ 0.5 即认为被结果包含。
 *
 * 真实件实测：正确融合 98%（300 顶点里 6 个在边界上被分类器判外），被吞的相邻叶
 * 23%。0.5 距两侧都远；取更严会误伤边界噪声，取更松会漏掉浅吞。
 */
const CONTAINED_VERTEX_FRAC_MIN = 0.5

/**
 * 「缺失质量占比」触发阈值：结果比输入总和少超过 0.1% 就值得查包含性。
 *
 * 真实件：案例 C 缺失 0.575 / 195.8 = 0.29%（触发）；正确融合缺失 0.053 /
 * 195.2 = 0.027%（跳过，避免给每次普通重叠融合都付 cut + 顶点分类的代价）。
 */
const MISSING_REL_TRIGGER = 1e-3

/**
 * 面数预算：超过后跳过 cut 残量前置检查、直接走顶点见证。
 *
 * 实测 296 面 blade6 对包含它的融合体做 `cut(输入, 结果)` 可卡 >4min（近切触
 * OCCT 退化），而 32 个顶点的 containsPoint 见证只需秒级且本身就是独立裁决路径。
 */
const RESIDUAL_CUT_FACE_BUDGET = 64

function tolOf(scale: number): number {
  return Math.max(ABS_TOL, Math.abs(scale) * REL_TOL)
}

function fmt(v: number | undefined): string {
  return v === undefined ? 'n/a' : v.toFixed(4)
}

/** 体积（量不到 ⇒ undefined，判据跳过该条）。 */
function volumeOf(api: BrepEngineApi, h: BrepHandle): number | undefined {
  try {
    const v = api.getVolume(h)
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v
    // OCCT's VolumeProperties on a TopoDS_Compound can report 0 for a compound
    // made only of solids (e.g. the result of fusing disjoint bodies). Sum the
    // child solids before concluding the result is a hollow shell.
    try {
      const solids = api.getSubShapes(h, 'solid')
      if (solids.length > 0) {
        let sum = 0
        let any = false
        for (const s of solids) {
          const sv = api.getVolume(s)
          if (typeof sv === 'number' && Number.isFinite(sv)) { sum += sv; any = true }
        }
        if (any) return sum
      }
    } catch { /* fall through to original value */ }
    return typeof v === 'number' && Number.isFinite(v) ? v : undefined
  } catch {
    return undefined
  }
}

interface BoxLike {
  xmin: number
  xmax: number
  ymin: number
  ymax: number
  zmin: number
  zmax: number
}

function bboxOf(api: BrepEngineApi, h: BrepHandle): BoxLike | undefined {
  try {
    return api.getBoundingBox(h, false) as unknown as BoxLike
  } catch {
    return undefined
  }
}

function boxDiag(b: BoxLike): number {
  return Math.hypot(b.xmax - b.xmin, b.ymax - b.ymin, b.zmax - b.zmin)
}

/** outer 是否包住 inner（每向留 t 余量）。 */
function boxContains(outer: BoxLike, inner: BoxLike, t: number): boolean {
  return (
    outer.xmin <= inner.xmin + t && outer.xmax >= inner.xmax - t &&
    outer.ymin <= inner.ymin + t && outer.ymax >= inner.ymax - t &&
    outer.zmin <= inner.zmin + t && outer.zmax >= inner.zmax - t
  )
}

/** 体积集合的max/和（undefined 视为缺测，不计入）。 */
function maxVolume(vols: Array<number | undefined>): number {
  let m = 0
  for (const v of vols) if (v !== undefined && v > m) m = v
  return m
}

function sumVolume(vols: Array<number | undefined>): number {
  let s = 0
  for (const v of vols) if (v !== undefined) s += v
  return s
}

/**
 * 容器的 solid 成员句柄。非容器 ⇒ `[自身]`；引擎无类型查询/拆不动 ⇒ `[自身]`。
 *
 * @returns 成员句柄与「需要调用方释放」的所有权标记（`[自身]` 不属于调用方）。
 */
function solidMembers(api: BrepEngineApi, h: BrepHandle): { hs: BrepHandle[]; owned: BrepHandle[] } {
  let type = ''
  try {
    type = String(api.shapeType(h)).toLowerCase()
  } catch {
    // 无类型查询：当整体处理。
  }
  if (type !== 'compound' && type !== 'compsolid') return { hs: [h], owned: [] }
  try {
    const subs = api.getSubShapes(h, 'solid')
    return subs.length > 0 ? { hs: subs, owned: subs } : { hs: [h], owned: [] }
  } catch {
    return { hs: [h], owned: [] }
  }
}

/**
 * 输入有多少体积落在结果之外（容纳性残量，≈ 0 表示被结果包含）。
 *
 * 快路径：整体 `cut(输入, 结果)`。实测 OCCT 面对 compound 结果会抛
 * `Invalid shape ID: 0`，此时退到 **solid 成员两两 cut 后求和**——compound 的
 * solid 成员互不相交，逐对残量之和恰等于「输入体积 − 输入与结果的交」。
 *
 * @returns 残量；两条路径都量不到 ⇒ undefined（判据跳过该输入）。
 */
function residualOutside(api: BrepEngineApi, inputH: BrepHandle, resultH: BrepHandle): number | undefined {
  try {
    const rem = api.cut(inputH, resultH)
    try {
      const v = volumeOf(api, rem)
      if (v !== undefined) return v
    } finally {
      try { api.release(rem) } catch { /* 已释放 */ }
    }
  } catch {
    // 落到成员路径。
  }

  const ins = solidMembers(api, inputH)
  const outs = solidMembers(api, resultH)
  let sum = 0
  let measured = 0
  try {
    for (const a of ins.hs) {
      for (const b of outs.hs) {
        try {
          const rem = api.cut(a, b)
          try {
            const v = volumeOf(api, rem)
            if (v !== undefined) {
              sum += v
              measured++
            }
          } finally {
            try { api.release(rem) } catch { /* 已释放 */ }
          }
        } catch {
          // 该对量不到：不猜。
        }
      }
    }
  } finally {
    for (const h of ins.owned) {
      try { api.release(h) } catch { /* 已释放 */ }
    }
    for (const h of outs.owned) {
      try { api.release(h) } catch { /* 已释放 */ }
    }
  }
  return measured > 0 ? sum : undefined
}

/**
 * 顶点见证：输入的顶点有多少比例落在结果内（1 = 全含）。
 *
 * 近切触/薄拱接触上 OCCT 的 cut 会静默空转（返回未修剪的工具），残量判据因此在
 * **正确**融合上误报；`common`/`intersect` 同样不可靠（实测对真包含的 blade6 返回
 * 0）。顶点分类（`containsPoint`）是内核里另一条独立路径，实测分离度良好。
 *
 * @returns 比例 [0,1]；取不到顶点 / 引擎无此面 ⇒ `undefined`（调用方退回残量单证据）。
 */
function vertexContainmentFrac(api: BrepEngineApi, inputH: BrepHandle, resultH: BrepHandle): number | undefined {
  let verts: BrepHandle[]
  try {
    verts = api.getSubShapes(inputH, 'vertex')
  } catch {
    return undefined
  }
  if (!Array.isArray(verts) || verts.length === 0) return undefined

  const rb = bboxOf(api, resultH)
  const tol = rb === undefined ? ABS_TOL : Math.max(ABS_TOL, boxDiag(rb) * 1e-7)

  // 高面数 NURBS 上单个 containsPoint 可到百毫秒级，逐顶点分类数百点会把一次体检
  // 拖到数分钟。98% / 23% 的分离度下阈值 0.5 只需等距抽样即可稳定裁决；≤32 个
  // 顶点时仍是全量。
  const cap = 32
  const stride = verts.length > cap ? verts.length / cap : 1
  const take = Math.min(verts.length, cap)

  let inside = 0
  let seen = 0
  try {
    for (let k = 0; k < take; k++) {
      const v = verts[Math.floor(k * stride)]!
      let p: { x: number; y: number; z: number }
      try {
        p = api.vertexPosition(v) as unknown as { x: number; y: number; z: number }
      } catch {
        continue // 该顶点读不出：不计入分母，不猜。
      }
      seen++
      try {
        if (api.containsPoint(resultH, p, tol)) inside++
      } catch {
        // 分类失败按「在外」计：宁可报警，不可放行坏壳。
      }
    }
  } finally {
    for (const v of verts) {
      try { api.release(v) } catch { /* 已释放 */ }
    }
  }
  return seen > 0 ? inside / seen : undefined
}

/**
 * fuse 体检：结果必须包含每个输入（体积下界 + 包围盒），且不超过输入之和（容差内）。
 *
 * @param api - 引擎面。
 * @param inputs - 全部参与运算的操作数句柄。
 * @param result - 布尔产物句柄。
 * @returns 体检报告（`ok=false` 时 `reasons` 为全部命中原因）。
 */
export function guardFuseReport(
  api: BrepEngineApi,
  inputs: BrepHandle[],
  result: BrepHandle,
): BooleanGuardReport {
  const reasons: string[] = []
  const vols = inputs.map((h) => volumeOf(api, h))
  const resV = volumeOf(api, result)
  const maxIn = maxVolume(vols)
  const sumIn = sumVolume(vols)

  if (resV !== undefined) {
    const t = tolOf(Math.max(maxIn, Math.abs(resV), 1))
    if (!(resV > 0)) {
      // 全零体积输入（退化料）不判正性；其余非正 = 空壳/反转壳。
      if (maxIn > t) {
        reasons.push(`结果体积 ${fmt(resV)} 非正（最大输入 ${fmt(maxIn)}）—— 内核返回了空壳/反转壳`)
      }
    } else {
      if (resV < maxIn - t) {
        reasons.push(`结果体积 ${fmt(resV)} < 最大输入体积 ${fmt(maxIn)} —— 有输入被吞`)
      }
      if (resV > sumIn + t) {
        reasons.push(`结果体积 ${fmt(resV)} > 输入体积之和 ${fmt(sumIn)} —— 重叠被重复计或容差膨胀`)
      }
    }
  }

  const rb = bboxOf(api, result)
  if (rb !== undefined) {
    const t = tolOf(boxDiag(rb))
    inputs.forEach((h, i) => {
      const ib = bboxOf(api, h)
      if (ib !== undefined && !boxContains(rb, ib, t)) {
        reasons.push(`结果包围盒未包住输入[${i}] —— 该输入可能整体丢失`)
      }
    })
  }

  // 容纳性复核：融合结果必须包含每个输入。cheap 判据（体积区间/包围盒）看不见
  // 「丢失的输入不大于最大输入」——实测 g2_b：结果 = 基座 + blade6，blade7 被吞，
  // 体积落在 [max, sum] 内、包围盒也包住，全部放行。这里先量 cut(输入, 结果)
  // 残量找疑点，再用顶点见证裁决（近切触上 cut 会静默空转，残量会误报）。
  // 仅在「有质量没交代」（结果 < 总和 - 容差）时触发；不相交融合
  // 结果 = 总和，不可能缺输入，跳过。
  // 已有廉价判据命中时不再付容纳性复核代价（cut + 顶点分类在高面数 NURBS 上很贵，
  // 且不会改变 ok=false 的结论）。
  if (reasons.length === 0 && resV !== undefined && Number.isFinite(sumIn)) {
    const tSum = tolOf(Math.max(sumIn, Math.abs(resV), 1))
    const missing = sumIn - resV
    const suspect = resV <= maxIn + tSum || missing > sumIn * MISSING_REL_TRIGGER
    if (missing > tSum && suspect) {
      for (let i = 0; i < inputs.length; i++) {
        const vi = vols[i]
        if (vi === undefined || vi <= tolOf(vi)) continue
        // 结果体积本身已与某输入等量（该输入单独解释全部结果质量）时，不必再为它做昂贵的
        // 容纳性复核；吞并诊断由其它更小输入承担（g2_b 中 g2_a 即属此类）。
        if (Math.abs((resV ?? 0) - vi) <= tolOf(Math.max(vi, Math.abs(resV ?? 0), 1))) continue
        const residualTol = Math.max(ABS_TOL, Math.abs(vi) * SWALLOW_RESIDUAL_REL)
        let faceCount: number
        try { faceCount = api.subShapeCount(inputs[i]!, 'face') } catch { faceCount = 0 }
        const heavy = faceCount > RESIDUAL_CUT_FACE_BUDGET
        let residual: number | undefined
        let frac: number | undefined
        if (heavy) {
          // 高面数输入上 cut(输入, 结果) 在近切触/包含关系下可卡数分钟（实测 296 面
          // blade6 cut 已包含它的融合体 >4min）。顶点见证本身就是独立裁决路径，直接
          // 先跑；只有见证取不到时才退回残量。
          frac = vertexContainmentFrac(api, inputs[i]!, result)
          if (frac !== undefined) {
            if (frac >= CONTAINED_VERTEX_FRAC_MIN) continue
          } else {
            residual = residualOutside(api, inputs[i]!, result)
            if (residual === undefined || residual <= residualTol) continue
          }
        } else {
          residual = residualOutside(api, inputs[i]!, result)
          if (residual === undefined || residual <= residualTol) continue
          frac = vertexContainmentFrac(api, inputs[i]!, result)
          if (frac !== undefined && frac >= CONTAINED_VERTEX_FRAC_MIN) {
            // 顶点几乎全在结果内 ⇒ 输入确被包含，cut 残量是内核假象，不判。
            continue
          }
        }
        reasons.push(
          `输入[${i}]未被结果包含：` +
          (residual === undefined
            ? `高面数输入（${faceCount} 面）跳过 cut 残量复核`
            : `cut(输入, 结果) 残量 ${fmt(residual)}`) +
          `（输入体积 ${fmt(vi)}，阈值 ${residualTol.toExponential(1)}` +
          `${frac === undefined ? '' : `；顶点见证 ${(frac * 100).toFixed(1)}% 在结果内`}）`,
        )
      }
    }
  }

  return { ok: reasons.length === 0, reasons, resultVolume: resV, inputVolumes: vols, ...inspectBooleanResult(api, result) }
}

/**
 * cut 体检：减法不可能增料、不可能越出基体。
 *
 * @param api - 引擎面。
 * @param base - 基体句柄（inputs[0]）。
 * @param tools - 刀具体句柄（inputs[1..]）。
 * @param result - 布尔产物句柄。
 * @returns 体检报告（`ok=false` 时 `reasons` 为全部命中原因）。
 */
export function guardCutReport(
  api: BrepEngineApi,
  base: BrepHandle,
  tools: BrepHandle[],
  result: BrepHandle,
): BooleanGuardReport {
  const reasons: string[] = []
  const baseV = volumeOf(api, base)
  const toolVols = tools.map((h) => volumeOf(api, h))
  const resV = volumeOf(api, result)

  if (baseV !== undefined && resV !== undefined) {
    const t = tolOf(Math.max(baseV, Math.abs(resV), 1))
    if (resV < -t) {
      reasons.push(`结果体积 ${fmt(resV)} 为负 —— 反转壳`)
    } else if (resV > baseV + t) {
      reasons.push(`结果体积 ${fmt(resV)} > 基体体积 ${fmt(baseV)} —— 减法不可能增料`)
    }
  }

  const bb = bboxOf(api, base)
  const rb = bboxOf(api, result)
  if (bb !== undefined && rb !== undefined) {
    const diag = boxDiag(bb)
    if (!boxContains(bb, rb, tolOf(diag))) {
      // OCCT 容差噪声带（相对对角线 1e-4）：真实件 033 的斜切贯穿刀把结果
      // 顶点放到基体面外 7.8e-5（体积正确），旧口径误杀。超过噪声带仍判坏壳。
      const soft = Math.max(tolOf(diag), diag * CUT_BBOX_OVERSHOOT_REL)
      const overshoots = {
        xmin: Math.max(0, bb.xmin - rb.xmin),
        xmax: Math.max(0, rb.xmax - bb.xmax),
        ymin: Math.max(0, bb.ymin - rb.ymin),
        ymax: Math.max(0, rb.ymax - bb.ymax),
        zmin: Math.max(0, bb.zmin - rb.zmin),
        zmax: Math.max(0, rb.zmax - bb.zmax),
      }
      const overshoot = Math.max(
        0,
        overshoots.xmin, overshoots.xmax,
        overshoots.ymin, overshoots.ymax,
        overshoots.zmin, overshoots.zmax,
      )
      const fmtOvershoots = () =>
        `x:-${overshoots.xmin.toExponential(2)}/+${overshoots.xmax.toExponential(2)} ` +
        `y:-${overshoots.ymin.toExponential(2)}/+${overshoots.ymax.toExponential(2)} ` +
        `z:-${overshoots.zmin.toExponential(2)}/+${overshoots.zmax.toExponential(2)}`
      if (!boxContains(bb, rb, soft)) {
        // FAI-8：剪裁后的回转面/非解析曲面在刚体旋转后，内核紧包围盒仍可能外扩
        // （实测 ~0.14 mm），但 isValid=true 且体积守恒（切除量 ≤ 刀具体积之和、
        // 结果不超基体体积）——几何正确，仅 bbox 口径偏松。此时降级为 warning 诊断，
        // 不再用 bbox 单独否决一个有效实体。
        const inspection = inspectBooleanResult(api, result)
        const t = baseV !== undefined && resV !== undefined
          ? tolOf(Math.max(baseV, Math.abs(resV), 1))
          : 0
        const volumeConserved = baseV !== undefined && resV !== undefined && resV >= -t && resV <= baseV + t
        const toolVolSum = toolVols.every((v) => v !== undefined)
          ? (toolVols as number[]).reduce((a, b) => a + b, 0)
          : undefined
        const removalPlausible = volumeConserved && (
          toolVolSum === undefined ||
          (baseV! - resV!) <= toolVolSum + Math.max(t, toolVolSum * 1e-3)
        )
        if (inspection.valid === true && inspection.solidCount >= 1 && removalPlausible) {
          reportRuntimeNoticeOnce(
            'boolean:cut-bbox-nonoptimal',
            `[faijs] boolean cut: 结果包围盒越出基体 ${overshoot.toExponential(2)}（逐轴 ${fmtOvershoots()}，对角线 ` +
              `${diag.toFixed(4)}）—— isValid=true 且体积守恒（切除量 ${fmt(baseV! - resV!)}、刀具体积和 ${fmt(toolVolSum)}），` +
              `判为曲面控件/非最优包围盒外扩放行（W_BOOLEAN_BBOX_NONOPTIMAL）。`,
            {
              code: 'W_BOOLEAN_BBOX_NONOPTIMAL',
              severity: 'warn',
              details: {
                boolean: {
                  overshoot,
                  overshoots,
                  diagonal: diag,
                  isValid: inspection.valid,
                  solidCount: inspection.solidCount,
                  resultVolume: resV,
                  inputVolumes: [baseV, ...toolVols],
                },
              },
            },
          )
        } else {
          reasons.push(
            `结果包围盒超出基体包围盒 —— 减法不可能越出基体（外扩 ${overshoot.toExponential(3)}，逐轴 ${fmtOvershoots()}，` +
              `isValid=${String(inspection.valid)}，solidCount=${inspection.solidCount}）`,
          )
        }
      } else {
        reportRuntimeNoticeOnce(
          'boolean:cut-bbox-overshoot',
          `[faijs] boolean cut: 结果包围盒越出基体 ${overshoot.toExponential(2)}（对角线 ` +
            `${diag.toFixed(4)}，噪声带上界 ${(diag * CUT_BBOX_OVERSHOOT_REL).toExponential(1)}）—— ` +
            `判为 OCCT 容差噪声放行；若伴随体积异常请检查刀具是否近切触/共面退化。`,
          {
            code: 'W_BOOLEAN_BBOX_OVERSHOOT',
            details: { boolean: { overshoot, overshoots, diagonal: diag } },
          },
        )
      }
    }
  }

  return { ok: reasons.length === 0, reasons, resultVolume: resV, inputVolumes: [baseV, ...toolVols], ...inspectBooleanResult(api, result) }
}

/**
 * common 体检：交集必为空或正体积，且不超过最小输入。
 *
 * @param api - 引擎面。
 * @param inputs - 全部参与运算的操作数句柄。
 * @param result - 布尔产物句柄。
 * @returns 体检报告（`ok=false` 时 `reasons` 为全部命中原因）。
 */
export function guardCommonReport(
  api: BrepEngineApi,
  inputs: BrepHandle[],
  result: BrepHandle,
): BooleanGuardReport {
  const reasons: string[] = []
  const vols = inputs.map((h) => volumeOf(api, h))
  const resV = volumeOf(api, result)
  let minIn = Infinity
  for (const v of vols) if (v !== undefined && v < minIn) minIn = v

  if (resV !== undefined && Number.isFinite(minIn)) {
    const t = tolOf(Math.max(minIn, Math.abs(resV), 1))
    if (resV < -t) {
      reasons.push(`结果体积 ${fmt(resV)} 为负 —— 反转壳`)
    } else if (resV > minIn + t) {
      reasons.push(`结果体积 ${fmt(resV)} > 最小输入体积 ${fmt(minIn)} —— 交集不可能比输入还大`)
    }
  }

  // 交集盒 = 各输入盒的交；盒无效（输入互不相交）时跳过。
  let inter: BoxLike | undefined
  for (const h of inputs) {
    const ib = bboxOf(api, h)
    if (ib === undefined) continue
    if (inter === undefined) {
      inter = { ...ib }
    } else {
      inter = {
        xmin: Math.max(inter.xmin, ib.xmin),
        ymin: Math.max(inter.ymin, ib.ymin),
        zmin: Math.max(inter.zmin, ib.zmin),
        xmax: Math.min(inter.xmax, ib.xmax),
        ymax: Math.min(inter.ymax, ib.ymax),
        zmax: Math.min(inter.zmax, ib.zmax),
      }
    }
  }
  const rb = bboxOf(api, result)
  if (inter !== undefined && rb !== undefined &&
      inter.xmin <= inter.xmax && inter.ymin <= inter.ymax && inter.zmin <= inter.zmax &&
      !boxContains(inter, rb, tolOf(boxDiag(inter)))) {
    reasons.push(`结果包围盒超出输入交集盒 —— 交集不可能越出任何输入`)
  }

  return { ok: reasons.length === 0, reasons, resultVolume: resV, inputVolumes: vols, ...inspectBooleanResult(api, result) }
}

/**
 * 按内核算子口径选体检。cut 的 inputs[0] 是基体，其余是刀。
 *
 * @param api - 引擎面。
 * @param kind - 内核算子口径（fuse/cut/common）。
 * @param inputs - 全部参与运算的操作数句柄。
 * @param result - 布尔产物句柄。
 * @returns 体检报告（`ok=false` 时 `reasons` 为全部命中原因）。
 */
export function guardBooleanReport(
  api: BrepEngineApi,
  kind: BooleanGuardKind,
  inputs: BrepHandle[],
  result: BrepHandle,
): BooleanGuardReport {
  if (kind === 'cut') {
    return guardCutReport(api, inputs[0]!, inputs.slice(1), result)
  }
  if (kind === 'common') {
    return guardCommonReport(api, inputs, result)
  }
  return guardFuseReport(api, inputs, result)
}

/**
 * 体检未过 ⇒ 抛 `E_BOOLEAN_SUSPECT`（带全部判据原因与读数）。
 *
 * 这是**显式失败**而非静默交付：调用方（`api/boolean` / `api/boolean-op`）已先
 * 尝试过确定性恢复（compound 拆 solid 成员）；走到这里说明恢复也无效，几何对
 * 而言确实是退化接触，交给脚本面一个坏壳只会把错误埋到下游。
 *
 * @param op - 触发断言的布尔 op 名（进错误消息）。
 * @param report - 未通过的体检报告（`ok=false`）。
 * @returns 永不返回（始终抛 `E_BOOLEAN_SUSPECT` 或内部误用错）。
 */
function fmtSolids(solids: BooleanSolidInfo[]): string {
  return solids
    .map((s, i) => {
      const bb = s.bbox === null ? 'n/a' : `[${s.bbox.min.map(fmt).join(',')}]..[${s.bbox.max.map(fmt).join(',')}]`
      return `solid[${i}] volume=${fmt(s.volume ?? undefined)} bbox=${bb}`
    })
    .join('; ')
}

/**
 * 布尔出口统一后置检查（两入口共用）：
 * - `requireValid=true` 且结果 isValid=false ⇒ 抛 E_BOOLEAN_INVALID_SHAPE（恢复重算后的出口）；
 * - expectSolids=N 且实际不符 ⇒ 抛 E_BOOLEAN_SOLID_COUNT_MISMATCH；
 * - 未给 expectSolids 且 solidCount>1 ⇒ 发一次 W_BOOLEAN_MULTI_SOLID；
 * - expectSolids='any' ⇒ 关闭多 solid 警告且不报错。
 *
 * 注意：正常主路径（体积/包围盒体检已通过）不因内核 isValid=false 拒收——OCCT 对含
 * NURBS 叶片的复杂布尔会给出 isValid=false 但体积/包围盒合法的结果（旧脚本依赖此行为）；
 * 只有 recovery 重算后的结果才按 `requireValid` 走 E_BOOLEAN_INVALID_SHAPE 拒绝。
 *
 * @param result - boolean result shape.
 * @param options - optional expectSolids option.
 * @param op - op name for errors/diagnostics.
 * @param requireValid - true 时对 isValid=false 抛 E_BOOLEAN_INVALID_SHAPE。
 * @param precomputed - 可选的预计算结果报告，复用以避免重复检查。
 */
export function finalizeBooleanHealth(
  result: Shape,
  options?: { expectSolids?: number | 'any' },
  op = 'boolean',
  requireValid = false,
  precomputed?: BooleanGuardReport,
): void {
  const handle = brepOf(result) as BrepHandle | undefined
  if (handle === undefined) return
  const kernel = getBrepApi()
  const info = precomputed !== undefined
    ? { valid: precomputed.valid, solidCount: precomputed.solidCount, solids: precomputed.solids }
    : inspectBooleanResult(kernel, handle)

  if (requireValid && info.valid === false) {
    throw new OpError(
      op,
      'E_BOOLEAN_INVALID_SHAPE',
      `E_BOOLEAN_INVALID_SHAPE: [api/${op}] boolean result failed kernel validation (isValid=false): ` +
        `solidCount=${info.solidCount}; ${fmtSolids(info.solids)}. ` +
        `恢复重算后结果仍不合法，拒绝把坏形状交给后续步骤。`,
      {
        hint: '布尔结果仍不合法：检查输入是否有退化/自交几何，或尝试 { glue: 2 } / { fuzzyValue: 1e-4 }；' +
          '仍失败需重建退化输入几何而不是放大容差。',
        details: { boolean: { isValid: info.valid, solidCount: info.solidCount, solids: info.solids } },
      },
    )
  }

  const expect = options?.expectSolids
  if (expect === 'any') return
  if (typeof expect === 'number') {
    if (info.solidCount !== expect) {
      throw new OpError(
        op,
        'E_BOOLEAN_SOLID_COUNT_MISMATCH',
        `E_BOOLEAN_SOLID_COUNT_MISMATCH: [api/${op}] boolean result has ${info.solidCount} solid(s), expected ${expect}; ${fmtSolids(info.solids)}`,
        {
          hint: '结果分裂或合并成了不符数量的 solid：检查布尔输入是否真正相交，或显式传 expectSolids: \'any\' 允许任意数量。',
          details: {
            boolean: {
              expected: expect,
              actual: info.solidCount,
              solidCount: info.solidCount,
              solids: info.solids,
            },
            expected: expect,
            actual: info.solidCount,
            solids: info.solids,
          },
        },
      )
    }
    return
  }
  if (info.solidCount > 1) {
    reportRuntimeNoticeOnce(
      'boolean:multi-solid',
      `[faijs] ${op}: result contains ${info.solidCount} solids - ${fmtSolids(info.solids)}. ` +
        `A single part splitting into multiple solids can break export/comparison matching; ` +
        `pass { expectSolids: 'any' } to disable this warning, or { expectSolids: N } to assert a count.`,
      {
        code: 'W_BOOLEAN_MULTI_SOLID',
        op,
        details: { boolean: { solidCount: info.solidCount, solids: info.solids } },
      },
    )
  }
}

/**
 * Fail with a structured error when a boolean guard report did not pass.
 * @param op - op name for errors/diagnostics.
 * @param report - failed guard report.
 * @returns never (always throws).
 */
export function assertBooleanGuard(op: string, report: BooleanGuardReport): never {
  if (report.valid === false) {
    throw new OpError(
      op,
      'E_BOOLEAN_INVALID_SHAPE',
      `E_BOOLEAN_INVALID_SHAPE: [api/${op}] boolean result failed kernel validation (isValid=false): ` +
        `solidCount=${report.solidCount}; ${fmtSolids(report.solids)}. ` +
        `恢复重算后结果仍不合法，拒绝把坏形状交给后续步骤。`,
      {
        hint: '布尔结果仍不合法：检查输入是否有退化/自交几何，或尝试 { glue: 2 } / { fuzzyValue: 1e-4 }；' +
          '仍失败需重建退化输入几何而不是放大容差。',
        details: { boolean: { isValid: report.valid, solidCount: report.solidCount, solids: report.solids } },
      },
    )
  }
  if (report.ok) {
    throw faijsError('E_BOOLEAN_GUARD_INTERNAL', `assertBooleanGuard called on a passing report (${op})`, { hint: '内部布尔守卫调用错误：assertBooleanGuard 只应对未通过检查的报告调用；请报告此问题而不是绕过。' })
  }
  throw new OpError(
    op,
    'E_BOOLEAN_SUSPECT',
    `[api/${op}] boolean result failed post-condition invariants: ${report.reasons.join('; ')}. ` +
      `result volume=${fmt(report.resultVolume)}, input volumes=[${report.inputVolumes.map(fmt).join(', ')}]. ` +
      `OCCT BOP silently returned a corrupt solid (inverted shell / swallowed input) — ` +
      `commonly caused by near-tangent or coplanar-degenerate contact. ` +
      `Workarounds: ① cad.union(a, b, { glue: 2 }) glues coplanar faces without trimming; ` +
      `② cad.union(a, b, { fuzzyValue: 1e-4 }) merges near-coincident geometry; ` +
      `③ the runtime already retried once with compound inputs exploded into their solid ` +
      `members — seeing this error means that retry also failed: the pair is genuinely ` +
      `degenerate, regenerate the tool geometry (extend the root deeper instead of a ` +
      `micro-sliver contact) instead of widening tolerances.`,
    {
      hint: '布尔结果未过体积/包围盒体检（恢复重算仍败）。常见于近切触/共面退化接触。' +
        '先试 glue:2 或 fuzzyValue；仍败说明该对几何确实退化，应改几何而不是放大容差。',
      details: {
        boolean: {
          reasons: report.reasons,
          isValid: report.valid,
          solidCount: report.solidCount,
          solids: report.solids,
          resultVolume: report.resultVolume,
          inputVolumes: report.inputVolumes,
        },
      },
      docsRef: 'docs/ops-api-inventory.md#boolean',
    },
  )
}
