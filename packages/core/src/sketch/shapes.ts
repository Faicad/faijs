/**
 * shapes — `cad.createSketch` 的**语义图元面**（脚本面）。
 *
 * 一条规则：**形状语义只在这里实现一次**。
 * - 正向（求解前）：`expandShapes` 语义图元 → canonical 几何 + 形状自带约束；
 * - 反向（交互写回）：`shapeHandles` 给出可拖手柄，`dragShapeHandle` 把"拖到哪"写回形状
 *   参数，`handleForGeomControl` 负责"派生几何上的某个控制点 → 哪个手柄"的翻译。
 *   宿主不认识任何形状数学，只做 tag 查表 + 调这三个函数。
 *
 * 宿主（3d_editor 等）只负责鼠标/吸附/命中这类交互，**禁止再自持一份展开逻辑**：
 * 草稿以 shapes 为真源，派生几何一律由本模块算出来。
 *
 * ── 角度规则的唯一实现：`arcSweep` ────────────────────────────────────────
 * 弧的有符号扫掠跨度这条规则，全仓库只应有一处实现（本模块的 `arcSweep`）：
 * core `geometry2d/adapt.ts#profileSegToCurve` 建弧、宿主采样折线、faijs-cadquery
 * 三点弧取点，三处必须同解——否则"编辑期看到的弧"与"内核建的弧"不是同一条，
 * 仓库里已踩过 `sketch-arc-ccw-gotcha`（CW 短弧被当 CCW 补角长弧，revolve 退化、
 * BRepMesh 挂死）。宿主要算扫角就 import 它，**不要抄**。
 *
 * ── 单位 ──────────────────────────────────────────────────────────────────
 * 长度 mm；**所有角度一律弧度**（与 `canonical.ts` 同一条约定：arc 的 `a0/a1`、
 * `ellipse.angle`、`polygon.angle`、`trapezoid.a1/a2`、约束里的 `angle.value`）。
 * CadQuery 的度制在 `faijs-cadquery` 边界换算，不进入本层。
 *
 * ── tag 规则（唯一一条，两边共用）─────────────────────────────────────────
 * - 画笔图元（line / arc / bspline / point）的 tag **就是它自己那个 geom** 的 tag；
 * - 罐头形状（rect / roundedRect / circle / ellipse / polygon / slot / trapezoid）的
 *   tag 是**形状名**，派生 geom 的 tag 为 `<形状名>.0`、`<形状名>.1`……下标顺序固定
 *   （见各形状的展开注释，UI 与测试都依赖这个顺序）；
 * - 形状没给 tag 时自动分配 `g<N>`（只占一个编号，派生 geom 仍是 `g<N>.k`）。
 *   N 取所有既有 `g<N>`（含 `.k` 形式）的最大值 +1，**不复用已删除的编号**——
 *   复用会让"删了 g2 再画一个"拿到同一个名字，而旧约束可能还引用着它。
 *
 * ── 模式（mode）────────────────────────────────────────────────────────────
 * - `'a'`（缺省）：并入轮廓；
 * - `'s'`：该形状的轮廓**应作为内环（孔）**。孔的身份由轮廓包含关系决定
 *   （core `organiseBlueprints` + `addHolesInFace`），本层只记下"哪些 geom 声明了
 *   内环语义"，供 op 侧校验（`subtractRanges`）；
 * - `'c'`：构造几何（= `construction: true`），参与求解但不进轮廓；
 * - `'i'` / `'r'`：第一版**不支持**，显式报 `E_SKETCHC_UNSUPPORTED_MODE`——
 *   面级布尔/按 tag 替换属第二版，绝不做静默降级。
 */
import type { Ref, SketchConstraint, SketchGeom } from './canonical.js'
import { interpolateBSpline } from './bspline.js'
import { PATTERN_MODE_KEYS, PATTERN_MODES, PATTERN_TAG_KEYS } from './pattern-spec.js'

/** 平面内二维点（草图局部坐标，mm）。 */
export type Pt2 = [number, number]

/** 形状区域语义（CadQuery 的 a/s/i/c/r）。 */
export type SketchMode = 'a' | 's' | 'i' | 'c' | 'r'

/** 形状展开/写回失败。`code` 前缀在 message 里，宿主按既有习惯用正则匹配。 */
export class SketchShapeError extends Error {
  constructor(
    /** `E_SKETCHC_*` 错误码。 */
    readonly code: string,
    detail: string,
  ) {
    super(`${code}: ${detail}`)
    this.name = 'SketchShapeError'
  }
}

/** 所有形状共有字段。 */
export interface ShapeBase {
  /** 形状名；罐头形状的派生 geom tag 为 `<tag>.k`。缺省时自动分配 `g<N>`。 */
  tag?: string
  /** 区域语义；缺省 `'a'`。 */
  mode?: SketchMode
  /** 构造几何（等价 `mode:'c'`）：参与求解、但不进轮廓。 */
  construction?: boolean
  /**
   * 规则阵列（**增量语义**：以本图元自身位置为第 0 个实例）。与 {@link ShapeBase.sites} 互斥。
   * 见 `docs/plans/2026-12-04-sketch-pattern-sites.md`。
   */
  pattern?: SketchPattern
  /**
   * 任意位置表（**绝对语义**：直接写草图坐标）。与 {@link ShapeBase.pattern} 互斥。
   * 只收 `[x, y]` 二元组——带转向的实例用 `overrides[].angle`，不在同一处开第二种写法。
   */
  sites?: Pt2[]
  /** 逐实例例外（本条目内 0 基序号；`pattern` / `sites` 都适用）。 */
  overrides?: SketchSiteOverride[]
}

/** 逐实例例外。`index` 只在本形状条目内有效，出了这条声明就是死数据。 */
export interface SketchSiteOverride {
  /** 本条目内的实例序号（0 基，按生成顺序，`skip` 之前）。 */
  index: number
  /** 跳过该实例（不产出几何）。跳过的实例序号**不回收**，后续实例 tag 不变。 */
  skip?: boolean
  /** 追加旋转（弧度，脚本面写 `45 * DEGREE`）：与 polar 的旋转叠加，不是绝对值。 */
  angle?: number
}

/**
 * 阵列模式的标签槽：`mode` / `kind` / `type` 三个别名同义（G4）。
 *
 * 运行时由 `resolvePatternMode` 归一（大小写不敏感、互相矛盾报 `E_ARGS_CONFLICT`）；
 * 类型层也照做，否则 TS 用户写 `{ kind: 'polar', … }` 会先被类型检查挡住，
 * 而脚本面（`.fai.js`）是能跑的——同一个字段两套规矩没有道理。
 */
type PatternTag<K extends string> =
  | { mode: K; kind?: K; type?: K }
  | { mode?: K; kind: K; type?: K }
  | { mode?: K; kind?: K; type: K }

/** 规则阵列：线性 / 网格 / 环形。 */
export type SketchPattern =
  /** 单向等距：位移 = 归一化后的 `dir` × `spacing` × k。 */
  | (PatternTag<'linear'> & { dir?: Pt2; count: number; spacing: number })
  /** 两向网格：x 为内层（先跑完一行）。实例序 = (0,0),(1,0),…,(0,1),(1,1)… */
  | (PatternTag<'grid'> & { x: { count: number; spacing: number }; y: { count: number; spacing: number } })
  /** 环形：缺省整圈均布（`step = 2π/count`），实例绕自身位置跟着转（`rotate:false` 可关）。 */
  | (PatternTag<'polar'> & { center?: Pt2; count: number; step?: number; rotate?: boolean })


/**
 * 语义图元。罐头形状的 `cx`/`cy` 缺省 0（形状中心），`angle` 是**弧度**。
 *
 * - `rect` / `roundedRect` 刻意**没有 angle**：它们靠 horizontal/vertical 形状约束
 *   保持轴对齐，给个 angle 会让约束与初值互斗（求解器把形状转回去）。
 * - `slot` / `trapezoid` 支持 `angle`（弧度，缺省 0）：带角度时**不再**自动加
 *   horizontal 约束（水平约束会把斜槽转回轴对齐），朝向由几何初值承载 —— 形状
 *   自带约束（首尾重合 / 端弧半径 / 底角）在任意旋转下自洽（2026-10-20）。
 *   要摆角度也可把草图放在带朝向的平面上，两条路正交。
 */
export type SketchShape =
  | (ShapeBase & { kind: 'rect'; w: number; d: number; cx?: number; cy?: number })
  | (ShapeBase & { kind: 'roundedRect'; w: number; d: number; r: number; cx?: number; cy?: number })
  | (ShapeBase & { kind: 'circle'; r: number; cx?: number; cy?: number })
  | (ShapeBase & { kind: 'ellipse'; rx: number; ry: number; cx?: number; cy?: number; angle?: number })
  | (ShapeBase & { kind: 'polygon'; n: number; r: number; cx?: number; cy?: number; angle?: number })
  | (ShapeBase & { kind: 'slot'; w: number; d: number; cx?: number; cy?: number; angle?: number })
  | (ShapeBase & { kind: 'trapezoid'; w: number; h: number; a1: number; a2?: number; cx?: number; cy?: number; angle?: number })
  | (ShapeBase & { kind: 'line'; from: Pt2; to: Pt2 })
  | (ShapeBase & { kind: 'polyline'; pts: Pt2[] })
  | (ShapeBase & { kind: 'arc'; cx: number; cy: number; r: number; a0: number; a1: number; ccw?: boolean })
  | (ShapeBase & { kind: 'hyperbola'; cx: number; cy: number; major: number; minor: number; angle?: number; u0: number; u1: number })
  | (ShapeBase & { kind: 'parabola'; vx: number; vy: number; angle?: number; focal: number; u0: number; u1: number })
  | (ShapeBase & { kind: 'bspline'; pts: Pt2[]; degree?: number; knots?: number[]; weights?: number[]; periodic?: boolean })
  // Phase 7 (G1-6): interpolation B-spline (fit points → control points)
  | (ShapeBase & { kind: 'bsplineInterp'; pts: Pt2[]; degree?: number; periodic?: boolean })
  | (ShapeBase & { kind: 'point'; x: number; y: number })
  // Phase 7 (G1-4): 3-point geometry
  | (ShapeBase & { kind: 'circle3Point'; a: Pt2; b: Pt2; c: Pt2 })
  | (ShapeBase & { kind: 'arc3Point'; a: Pt2; b: Pt2; c: Pt2 })
  | (ShapeBase & { kind: 'ellipse3Point'; a: Pt2; b: Pt2; c: Pt2 })
  | (ShapeBase & { kind: 'arcSlot'; a: Pt2; b: Pt2; r: number })
  | (ShapeBase & { kind: 'oblong'; a: Pt2; b: Pt2; r: number })
  | { kind: 'close'; ref?: string }

/** 画笔图元的 kind（可串成链、可被 `close` 闭合）。 */
const PEN_KINDS = ['line', 'polyline', 'arc', 'bspline', 'bsplineInterp', 'hyperbola', 'parabola'] as const

/**
 * tag 就是形状名本身的 kind（单实例、单 geom）：其余罐头形状按 `下标` 派生 `<tag>.<k>`。
 *
 * 这一条同时决定句柄引用的解析：`start`/`end`/`mid` 在单 tag 形状上直接给 `{tag}`，
 * 在罐头形状上给 `{tag: '<tag>.0'}`。
 */
const SINGLE_TAG_KINDS: ReadonlySet<string> = new Set(['line', 'arc', 'bspline', 'bsplineInterp', 'point', 'hyperbola', 'parabola'])

/**
 * `SketchShape.kind` 的全集（按语义分组，供报错文案列"支持哪些"）。
 *
 * 只用于**诊断文案**：真正的形状定义在 {@link SketchShape} 的联合类型里，
 * 这里漏写只会让报错少列一项，不会让某个 kind 变得可用。
 */
const SKETCH_SHAPE_KINDS = [
  'rect', 'roundedRect', 'circle', 'ellipse', 'polygon', 'slot', 'trapezoid',
  'line', 'polyline', 'arc', 'hyperbola', 'parabola', 'bspline', 'bsplineInterp', 'point', 'close',
'circle3Point', 'arc3Point', 'ellipse3Point', 'arcSlot', 'oblong',
] as const

/** 形状展开后的一份记录（宿主用它把派生 geom 映射回形状）。 */
export interface ShapeSpan {
  /** 输入 `shapes` 里的下标。 */
  index: number
  /** 形状 kind（`close` 也在内）。 */
  kind: SketchShape['kind']
  /** 形状名（自动分配时是本层生成的 `g<N>`）。 */
  tag: string
  /** 该形状产出的第一个 geom 在 `geoms` 里的下标。 */
  start: number
  /** 产出的 geom 条数（`close` 已是闭环时是 0）。 */
  count: number
  /** 实际产出的实例数（`pattern` / `sites` 才有意义；`skip` 之后；单实例 = 1）。 */
  instanceCount?: number
}

/** 展开后的实例表一行：**下游认身份/位置的唯一入口**（只有带 `pattern`/`sites` 的条目进表）。 */
export interface SketchSite {
  /** 实例身份 = 该实例**第一条**派生 geom 的 tag（`m3.3`、`oil.4`…）。 */
  tag: string
  /** 实例在草图坐标系里的位置（mm）。 */
  x: number
  y: number
  /** 该实例相对形状原朝向的追加旋转（弧度；`0` = 原样）。 */
  angle: number
  /** 来自 `shapes[]` 的哪个条目。 */
  shapeIndex: number
  /** 本条目内的实例序号（0 基，按生成顺序，`skip` 之前）。 */
  instance: number
}

/** `expandShapes` 的产物。 */
export interface ExpandedShapes {
  /** 展开后的 canonical 几何。 */
  geoms: SketchGeom[]
  /** **形状自带**的约束（不含调用方自己写的约束）。 */
  constraints: SketchConstraint[]
  /** 每个输入形状一段（与 `shapes` 同序同长）。 */
  spans: ShapeSpan[]
  /** geom 下标 → 产出它的形状下标（与 `spans` 的 `index` 对齐）。 */
  owners: number[]
  /** 声明了内环（`mode:'s'`）语义的形状所产出的 geom 区间，供 op 校验。 */
  subtractRanges: Array<{ index: number; start: number; count: number }>
  /** 展开之后下一个可用的 `g<N>` 编号（供宿主给新形状命名）。 */
  nextTag: number
  /** 实例表（只有 `pattern` / `sites` 的条目有行；单实例坐标可直接从 `cx/cy` 读，不抄第二份）。 */
  sites: SketchSite[]
}

// ────────────────────────────────────────────────────────────────────────────
// tag 分配
// ────────────────────────────────────────────────────────────────────────────

const TAG_RE = /^g(\d+)(?:\.\d+)?$/

/** 从一组 tag 里取出 `g<N>` 的最大编号（不认识的名字返回 0）。 */
function maxTagNumber(tags: Iterable<string | undefined>): number {
  let max = 0
  for (const tag of tags) {
    const m = TAG_RE.exec(tag ?? '')
    if (m) max = Math.max(max, Number(m[1]))
  }
  return max
}

/**
 * 给一个新形状分配名字：`g<N>`，N = 既有最大编号 + 1（不复用已删除的编号）。
 *
 * @param shapes - 当前草稿里的全部形状（含 auto 分配过的名字）。
 * @returns 未被占用的 `g<N>`。
 */
/**
 * 每个 kind 的**canonical 字段**全集（不含别名与公共字段）——只服务 `check` 的
 * 「未知字段 + 修法」诊断（见 `lang/check-sketch.ts`）。
 *
 * 运行时**故意不校验未知字段**：宿主会往形状对象上挂展示用元数据，收紧会误伤。
 * 这张表因此只用于诊断文案；漏写一个字段的后果是「该字段被报成未知」，不会改变几何。
 */
export const SHAPE_FIELDS: Readonly<Partial<Record<SketchShape['kind'], readonly string[]>>> = {
  rect: ['w', 'd', 'cx', 'cy'],
  roundedRect: ['w', 'd', 'r', 'cx', 'cy'],
  circle: ['r', 'cx', 'cy'],
  ellipse: ['rx', 'ry', 'cx', 'cy', 'angle'],
  polygon: ['n', 'r', 'cx', 'cy', 'angle'],
  slot: ['w', 'd', 'cx', 'cy', 'angle'],
  trapezoid: ['w', 'h', 'a1', 'a2', 'cx', 'cy', 'angle'],
  line: ['from', 'to'],
  polyline: ['pts'],
  arc: ['cx', 'cy', 'r', 'a0', 'a1', 'ccw'],
  hyperbola: ['cx', 'cy', 'major', 'minor', 'angle', 'u0', 'u1'],
  parabola: ['vx', 'vy', 'angle', 'focal', 'u0', 'u1'],
  bspline: ['pts', 'degree', 'knots', 'weights', 'periodic'],
  bsplineInterp: ['pts', 'degree', 'periodic'],
  point: ['x', 'y'],
  close: ['ref'],
}

/** 所有 kind 共有的可选字段（`at` / `hole` 是归一前形态，归一后消失）。 */
export const SHAPE_COMMON_FIELDS = [
  'tag', 'mode', 'construction', 'pattern', 'sites', 'overrides', 'at', 'hole',
] as const

/**
 * 某个 kind 能接受的全部字段名（canonical + 别名 + 公共字段），按字母序。
 *
 * @param kind - the semantic shape kind.
 * @returns every accepted field name (for diagnostics only).
 */
export function acceptedShapeFields(kind: SketchShape['kind']): readonly string[] {
  const names = new Set<string>([
    ...(SHAPE_FIELDS[kind] ?? []),
    ...Object.keys(SHAPE_ALIASES[kind] ?? {}),
    ...SHAPE_COMMON_FIELDS,
  ])
  return [...names].sort()
}

/**
 * 形状 tag 的派生规则：`<tag>.<k>`。
 *
 * @param tag - the shape tag.
 * @param index - derived geometry index within the shape.
 * @returns the derived geometry tag.
 */
export function derivedTag(tag: string, index: number): string {
  return `${tag}.${index}`
}

/**
 * 给一个新形状分配名字：`g<N>`，N = 既有最大编号 + 1（不复用已删除的编号）。
 *
 * @param shapes - 当前草稿里的全部形状（含 auto 分配过的名字）。
 * @returns 未被占用的 `g<N>`。
 */
export function nextShapeTag(shapes: readonly SketchShape[]): string {
  const used = new Set<string>()
  for (const s of shapes) {
    if ('tag' in s && s.tag !== undefined) used.add(s.tag)
  }
  let next = maxTagNumber(used) + 1
  while (used.has(`g${next}`)) next++
  return `g${next}`
}

// ────────────────────────────────────────────────────────────────────────────
// 形状轮廓数学（罐头形状的唯一实现；faijs-cadquery 也调这里，不许再抄一份）
// ────────────────────────────────────────────────────────────────────────────

/** 把局部坐标点平移到形状中心。 */
function place(p: Pt2, cx: number, cy: number): Pt2 {
  return [p[0] + cx, p[1] + cy]
}

/**
 * 绕任意原点旋转一个点（逆时针，angle 弧度）。
 *
 * 斜置罐头（slot / trapezoid 的 `angle`）共用这一处旋转：几何、手柄、拖拽的
 * 局部↔全局映射都走它，不许再各抄一份三角函数。
 *
 * @param p - 被旋转的点（绝对坐标）。
 * @param origin - 旋转中心（绝对坐标）。
 * @param angle - 旋转角（弧度，逆时针为正）。
 * @returns 旋转后的点（绝对坐标）。
 */
export function rotateAbout(p: Pt2, origin: Pt2, angle: number): Pt2 {
  if (angle === 0) return p
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  const dx = p[0] - origin[0]
  const dy = p[1] - origin[1]
  return [origin[0] + dx * c - dy * s, origin[1] + dx * s + dy * c]
}

/**
 * 矩形的四个角点（局部 + 中心平移后），顺序 `bottom-left → bottom-right →
 * top-right → top-left`（与 3d_editor 既有矩形命令的边顺序一致）。
 *
 * @param w - 宽（沿 +X）。
 * @param d - 高（沿 +Y）。
 * @param cx - 中心 x（缺省 0）。
 * @param cy - 中心 y（缺省 0）。
 * @returns 四个角点。
 */
export function rectCorners(w: number, d: number, cx = 0, cy = 0): [Pt2, Pt2, Pt2, Pt2] {
  return [
    place([-w / 2, -d / 2], cx, cy),
    place([w / 2, -d / 2], cx, cy),
    place([w / 2, d / 2], cx, cy),
    place([-w / 2, d / 2], cx, cy),
  ]
}

/**
 * 正多边形顶点。**第一个顶点在 `angle` 方向**，随后逆时针均匀分布。
 *
 * 宿主约定由调用方给：`expandShapes` 用 (angle, ccw=true)；CadQuery 的
 * `regularPolygon` 是"首顶点在 +Y、顺时针"，它自己传 `(π/2, false)`——
 * 公式只在这里写一次，约定由调用方显式声明。
 *
 * @param r - 外接圆半径。
 * @param n - 边数（≥3）。
 * @param angle - 首顶点极角（弧度）。
 * @param ccw - 是否逆时针排列（缺省 true）。
 * @returns n 个顶点（不重复首点）。
 */
export function regularPolygonVertices(r: number, n: number, angle = 0, ccw = true): Pt2[] {
  const out: Pt2[] = []
  const dir = ccw ? 1 : -1
  for (let i = 0; i < n; i++) {
    const a = angle + (dir * i * 2 * Math.PI) / n
    out.push([r * Math.cos(a), r * Math.sin(a)])
  }
  return out
}

/**
 * 长圆槽（stadium）：两条直边在局部 `y = ±d/2` 上、沿局部 X 跨 `w`，两端各一个
 * 半径 `d/2` 的半圆，圆心在局部 `(±w/2, 0)`。**总长 = w + d，总高 = d**（CadQuery
 * `Sketch.slot(w, h)` 的语义，`d` 即它的 `h`）。
 *
 * `angle` 把整个槽绕中心逆时针旋转（弧度，缺省 0 = 轴对齐沿 +X）。弧的起止角同步
 * 加 `angle`（弧圆心旋转后，朝向角跟着转）。
 *
 * @param w - 直边长度（两圆心距）。
 * @param d - 槽宽（= 端部半圆直径）。
 * @param cx - 中心 x。
 * @param cy - 中心 y。
 * @param angle - 绕中心旋转角（弧度，缺省 0）。
 * @returns 两条直边（左→右 的底边、右→左 的顶边）与两个半圆（圆心、半径、起止角）。
 */
export function slotOutline(
  w: number,
  d: number,
  cx = 0,
  cy = 0,
  angle = 0,
): {
  bottom: [Pt2, Pt2]
  top: [Pt2, Pt2]
  rightArc: { c: Pt2; r: number; a0: number; a1: number }
  leftArc: { c: Pt2; r: number; a0: number; a1: number }
} {
  const r = d / 2
  if (angle === 0) {
    return {
      bottom: [place([-w / 2, -r], cx, cy), place([w / 2, -r], cx, cy)],
      top: [place([w / 2, r], cx, cy), place([-w / 2, r], cx, cy)],
      // 右端：-90° → 90°（逆时针，经过 +X 侧的最远点 (w/2 + r, 0)）
      rightArc: { c: place([w / 2, 0], cx, cy), r, a0: -Math.PI / 2, a1: Math.PI / 2 },
      // 左端：90° → 270°（逆时针，经过 -X 侧）
      leftArc: { c: place([-w / 2, 0], cx, cy), r, a0: Math.PI / 2, a1: (3 * Math.PI) / 2 },
    }
  }
  // 斜置：**局部坐标**（相对中心）绕中心旋转 —— 不能用 rotateAbout（那是绝对坐标旋转）。
  const ca = Math.cos(angle)
  const sa = Math.sin(angle)
  const rot = (p: Pt2): Pt2 => [cx + p[0] * ca - p[1] * sa, cy + p[0] * sa + p[1] * ca]
  return {
    bottom: [rot([-w / 2, -r]), rot([w / 2, -r])],
    top: [rot([w / 2, r]), rot([-w / 2, r])],
    rightArc: { c: rot([w / 2, 0]), r, a0: -Math.PI / 2 + angle, a1: Math.PI / 2 + angle },
    leftArc: { c: rot([-w / 2, 0]), r, a0: Math.PI / 2 + angle, a1: (3 * Math.PI) / 2 + angle },
  }
}

/**
 * 梯形四角（底边在下、居中）：底宽 `w`、高 `h`，左右底角 `a1`/`a2`（**弧度**）。
 *
 * 与 CadQuery `Sketch.trapezoid(w, h, a1, a2)` 同几何（它在边界把度换成弧度）：
 * 顶点按 `bottom-left → bottom-right → top-right → top-left` 排列（逆时针）。
 *
 * `angle` 把整个梯形绕中心逆时针旋转（弧度，缺省 0 = 底边沿 +X 水平）。
 *
 * @param w - 底宽。
 * @param h - 高。
 * @param a1 - 左下底角（弧度）。
 * @param a2 - 右下底角（弧度）。
 * @param cx - 中心 x。
 * @param cy - 中心 y。
 * @param angle - 绕中心旋转角（弧度，缺省 0）。
 * @returns 四个角点。
 */
export function trapezoidCorners(
  w: number,
  h: number,
  a1: number,
  a2: number,
  cx = 0,
  cy = 0,
  angle = 0,
): [Pt2, Pt2, Pt2, Pt2] {
  const t1 = h / Math.tan(a1)
  const t2 = h / Math.tan(a2)
  if (angle === 0) {
    return [
      place([-w / 2, -h / 2], cx, cy),
      place([w / 2, -h / 2], cx, cy),
      place([w / 2 - t2, h / 2], cx, cy),
      place([-w / 2 + t1, h / 2], cx, cy),
    ]
  }
  if (angle === 0) {
    return [
      place([-w / 2, -h / 2], cx, cy),
      place([w / 2, -h / 2], cx, cy),
      place([w / 2 - t2, h / 2], cx, cy),
      place([-w / 2 + t1, h / 2], cx, cy),
    ]
  }
  // 斜置：局部坐标（相对中心）绕中心旋转（同 slot，不能用绝对坐标的 rotateAbout）。
  const ca = Math.cos(angle)
  const sa = Math.sin(angle)
  const rot = (p: Pt2): Pt2 => [cx + p[0] * ca - p[1] * sa, cy + p[0] * sa + p[1] * ca]
  return [
    rot([-w / 2, -h / 2]),
    rot([w / 2, -h / 2]),
    rot([w / 2 - t2, h / 2]),
    rot([-w / 2 + t1, h / 2]),
  ]
}

// ────────────────────────────────────────────────────────────────────────────
// 参数校验
// ────────────────────────────────────────────────────────────────────────────

function badParam(detail: string): never {
  throw new SketchShapeError('E_SKETCHC_SHAPE_BAD_PARAM', detail)
}

function positive(value: number, what: string): number {
  if (!Number.isFinite(value) || value <= 0) badParam(`${what} must be a positive number, got ${value}`)
  return value
}

// ────────────────────────────────────────────────────────────────────────────
// 脚本面语法糖：位置参数与字段别名（AI 写码，2026-12-05）
// ────────────────────────────────────────────────────────────────────────────
//
// 一条规则：**归一一次，之后内部仍严格**。别名与位置参数属于「外部输入宽容」
// 的那一层，落点只在 `expandShapes` 入口（`normalizeShape`）与 builder 的实参
// 装配（`shapeFromArgs`）；`canonical.ts` 的联合类型、求解器、构面都不认识别名。
//
// 为什么值得做：模型的先验是 CadQuery / FreeCAD（`rect(w, h)`、`circle(r)`），
// 写 `rect({ width: 60, height: 40 })` 在今日只会得到「w 不是正数」，一句话都
// 不提示「你写的是 width」。宽容入口 + 名字归一，把这类错挡在语义之外。

/**
 * 位置参数顺序表：`kind` → 主字段的书写顺序。
 *
 * `sk.rect(60, 40)` 的 60 是 `w`、40 是 `d`；`sk.circle(5)` 的 5 是 `r`。
 * 表只写**必填**字段，可选字段（`cx`/`cy`/`angle`/`ccw`/`degree`）一律走对象。
 *
 * @remarks
 * 这张表是**唯一**的位置参数声明：`builder.ts` 从这里读，不另抄一份顺序。
 */
export const SHAPE_POSITIONAL_FIELDS: Readonly<Partial<Record<SketchShape['kind'], readonly string[]>>> = {
  rect: ['w', 'd'],
  roundedRect: ['w', 'd', 'r'],
  circle: ['r'],
  ellipse: ['rx', 'ry'],
  polygon: ['n', 'r'],
  slot: ['w', 'd'],
  trapezoid: ['w', 'h', 'a1'],
  line: ['from', 'to'],
  polyline: ['pts'],
  arc: ['cx', 'cy', 'r', 'a0', 'a1'],
  hyperbola: ['cx', 'cy', 'major', 'minor', 'u0', 'u1'],
  parabola: ['vx', 'vy', 'focal', 'u0', 'u1'],
  bspline: ['pts', 'knots', 'weights', 'periodic'],
  bsplineInterp: ['pts', 'periodic'],
  point: ['x', 'y'],
  close: [],
}

/**
 * 字段别名表：`kind` → 别名 → 主字段。只归一**名字**，不改语义、不改量纲。
 *
 * 别名取的是「同一个东西在别处叫什么」：`cad.box` 用 `width/depth`，
 * CadQuery 用 `width/height`，脚本作者两套都会写。
 */
const SHAPE_ALIASES: Readonly<Partial<Record<SketchShape['kind'], Readonly<Record<string, string>>>>> = {
  rect: { width: 'w', x: 'w', xLen: 'w', depth: 'd', height: 'd', y: 'd', yLen: 'd' },
  roundedRect: { width: 'w', x: 'w', xLen: 'w', depth: 'd', height: 'd', y: 'd', yLen: 'd' },
  slot: { width: 'w', x: 'w', xLen: 'w', depth: 'd', height: 'd', y: 'd', yLen: 'd' },
  circle: { radius: 'r' },
  ellipse: { radiusX: 'rx', a: 'rx', radiusY: 'ry', b: 'ry' },
  polygon: { sides: 'n', radius: 'r' },
  trapezoid: { width: 'w', height: 'h', baseAngle: 'a1' },
  arc: { radius: 'r', startAngle: 'a0', endAngle: 'a1' },
  hyperbola: { majorRadius: 'major', transverse: 'major', conjugate: 'minor' },
  parabola: { focus: 'focal', focalDistance: 'focal' },
}

/** 有中心点的形状：`at: [x, y]` 归一到 `cx` / `cy`（`point` 归一到 `x` / `y`）。 */
const CENTERED_KINDS: ReadonlySet<SketchShape['kind']> = new Set<SketchShape['kind']>([
  'rect', 'roundedRect', 'circle', 'ellipse', 'polygon', 'slot', 'trapezoid',
])

/** 普通记录（不是数组、不是 null）——位置参数的「选项对象」判定。 */
function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** 值相等（数组逐元素；其余用 Object.is）。用于「主名与别名是不是同一个值」。 */
function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => Object.is(v, b[i]))
  }
  return Object.is(a, b)
}

/** 报错文案里的值：字符串原样、对象 JSON、其余 String。 */
function fmtValue(v: unknown): string {
  if (typeof v === 'string') return `"${v}"`
  if (v === undefined) return 'undefined'
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

/**
 * 同一个字段被两个名字（或同名两次）赋了不同的值 → 显式报错，不猜哪个对。
 *
 * @param kind - 形状 kind（文案用）。
 * @param canonical - 主字段名。
 * @param alias - 另一个名字（与 canonical 相同表示同名重复给出）。
 * @param a - 先给出的值。
 * @param b - 后给出的值。
 */
function aliasConflict(
  kind: string,
  canonical: string,
  alias: string,
  a: unknown,
  b: unknown,
): never {
  const names = canonical === alias
    ? `"${canonical}" given twice`
    : `"${canonical}" and "${alias}" name the same field`
  throw new SketchShapeError(
    'E_SKETCHC_ALIAS_CONFLICT',
    `${kind}: ${names} but hold different values (${fmtValue(a)} vs ${fmtValue(b)}) — keep one name`,
  )
}

/** 把 `key` 写进形状对象；同名重复且值不同即报 `E_SKETCHC_ALIAS_CONFLICT`。 */
function setShapeField(
  out: Record<string, unknown>,
  key: string,
  value: unknown,
  kind: string,
): void {
  if (out[key] !== undefined && !sameValue(out[key], value)) {
    aliasConflict(kind, key, key, out[key], value)
  }
  out[key] = value
}

/**
 * 归一一条语义图元：别名 → 主字段，`at: [x, y]` → `cx`/`cy`。
 *
 * 只对**已知 kind** 生效；未知 kind 原样返回，由 `expandOne` 报
 * `E_SKETCH_SHAPE_UNKNOWN`（错误归属不变）。
 *
 * @param input - 脚本面给的一条形状（`cad.createSketch.shapes[]` 或 builder 攒下的条目）。
 * @returns 只含主字段的新对象（不修改入参）。
 * @throws SketchShapeError `E_SKETCHC_ALIAS_CONFLICT` / `E_SKETCHC_SHAPE_BAD_PARAM`。
 */
export function normalizeShape(input: unknown): SketchShape {
  if (!isPlainRecord(input)) {
    badParam(`sketch shape must be an object like { kind: "rect", w: 60, d: 40 } (got ${fmtValue(input)})`)
  }
  const kindRaw = input.kind
  if (typeof kindRaw !== 'string' || !(SKETCH_SHAPE_KINDS as readonly string[]).includes(kindRaw)) {
    return input as unknown as SketchShape
  }
  const kind = kindRaw as SketchShape['kind']
  const out: Record<string, unknown> = { ...input }

  const aliases = SHAPE_ALIASES[kind]
  if (aliases) {
    for (const [alias, canonical] of Object.entries(aliases)) {
      if (out[alias] === undefined) continue
      const value = out[alias]
      if (out[canonical] !== undefined && !sameValue(out[canonical], value)) {
        aliasConflict(kind, canonical, alias, out[canonical], value)
      }
      out[canonical] = value
      delete out[alias]
    }
  }

  // `hole: true` ≡ `mode: 's'`（可读写法；孔仍由轮廓包含关系判定，语义不变）。
  // `hole: false` 只是「不是孔」，归一到无声明；与显式 `mode` 不同时才报冲突。
  if (out.hole !== undefined) {
    if (typeof out.hole !== 'boolean') {
      badParam(`${kind}.hole must be a boolean (hole: true ≡ mode: "s"), got ${fmtValue(out.hole)}`)
    }
    if (out.hole === true) {
      if (out.mode !== undefined && out.mode !== 's') {
        aliasConflict(kind, 'mode', 'hole', out.mode, 's')
      }
      out.mode = 's'
    }
    delete out.hole
  }

  if (out.at !== undefined) {
    const at = out.at
    // 句柄引用（A4）：`at: rect.corner(0)`。坐标要到 `expandShapes` 才解析（那里才
    // 看得到被引用的图元），因此这里只校验「这个 kind 收不收 at」就放行。
    if (isShapeHandleRef(at)) {
      if (kind !== 'point' && !CENTERED_KINDS.has(kind)) {
        badParam(`${kind} has no centre — "at" applies to centred shapes only (rect/roundedRect/circle/ellipse/polygon/slot/trapezoid/point)`)
      }
      return out as unknown as SketchShape
    }
    if (kind === 'point') {
      if (!Array.isArray(at) || at.length !== 2 || !Number.isFinite(at[0]) || !Number.isFinite(at[1])) {
        badParam(`point.at must be [x, y] in sketch coordinates (got ${fmtValue(at)})`)
      }
      if (out.x !== undefined && !sameValue(out.x, at[0])) aliasConflict(kind, 'x', 'at', out.x, at[0])
      if (out.y !== undefined && !sameValue(out.y, at[1])) aliasConflict(kind, 'y', 'at', out.y, at[1])
      out.x = at[0]
      out.y = at[1]
      delete out.at
      return out as unknown as SketchShape
    }
    if (!CENTERED_KINDS.has(kind)) {
      badParam(`${kind} has no centre — "at" applies to centred shapes only (rect/roundedRect/circle/ellipse/polygon/slot/trapezoid/point)`)
    }
    if (!Array.isArray(at) || at.length !== 2 || !Number.isFinite(at[0]) || !Number.isFinite(at[1])) {
      badParam(`${kind}.at must be [x, y] in sketch coordinates (got ${fmtValue(at)})`)
    }
    if (out.cx !== undefined && !sameValue(out.cx, at[0])) aliasConflict(kind, 'cx', 'at', out.cx, at[0])
    if (out.cy !== undefined && !sameValue(out.cy, at[1])) aliasConflict(kind, 'cy', 'at', out.cy, at[1])
    out.cx = at[0]
    out.cy = at[1]
    delete out.at
  }
  return out as unknown as SketchShape
}

/**
 * 把 builder 的实参序列装成一条形状对象（位置参数 + 尾随选项对象）。
 *
 * 形态：`rect(60, 40)`、`circle(5, { at: [10, 10] })`、`rect({ width: 60, height: 40 })`。
 * 首参是普通对象即按对象读；其余按 {@link SHAPE_POSITIONAL_FIELDS} 的顺序填；末尾的
 * 普通对象并进选项（可写 `mode` / `construction` / `pattern` / `sites` / `tag`）。
 *
 * @param kind - 图元种类（builder 的方法名）。
 * @param args - 脚本面传进来的实参（原样，未解释）。
 * @returns 待交给 {@link normalizeShape} 的形状对象（已带 `kind`）。
 * @throws SketchShapeError 位置参数超额 / 缺位 / 同名重复。
 */
export function shapeFromArgs(kind: SketchShape['kind'], args: readonly unknown[]): Record<string, unknown> {
  const out: Record<string, unknown> = { kind }
  const rest = [...args]

  // 尾随的普通对象是选项（可多个，逐个并入）；`circle(5, { at })` 就是这条。
  while (rest.length > 0 && isPlainRecord(rest[rest.length - 1])) {
    const opts = rest.pop() as Record<string, unknown>
    for (const [key, value] of Object.entries(opts)) {
      if (key === 'kind') {
        if (value !== kind) {
          badParam(`${kind}() got kind ${fmtValue(value)} — a builder method only makes its own kind`)
        }
        continue
      }
      setShapeField(out, key, value, kind)
    }
  }

  const order = SHAPE_POSITIONAL_FIELDS[kind] ?? []
  if (rest.length > order.length) {
    badParam(
      `${kind} takes at most ${order.length} positional argument(s)` +
        `${order.length > 0 ? ` (${order.join(', ')})` : ''}, got ${rest.length} — ` +
        'pass the rest as a trailing object',
    )
  }
  rest.forEach((value, i) => setShapeField(out, order[i]!, value, kind))

  // 位置参数缺位：只在该写法确实用了位置参数（或干脆没给任何实参）时报，
  // 对象写法缺字段仍由 `expandOne` 的 positive() 报「不是正数」。
  const usedPositional = args.length === 0 || rest.length > 0
  if (usedPositional) {
    for (let i = 0; i < order.length; i++) {
      const field = order[i]!
      if (out[field] !== undefined) continue
      const given = rest.length
      badParam(
        `${kind}.${field} is required (got ${given} positional argument${given === 1 ? '' : 's'}) — ` +
          `write ${kind}(${order.join(', ')}) or ${kind}({ ${order.map((f) => `${f}: …`).join(', ')} })`,
      )
    }
  }
  return out
}

/**
 * 形状是否声明了"区域语义"（能当孔）。单条 line/arc/bspline/point 不构成区域：
 * 它们的孔身份（如果有）由闭合链的轮廓包含关系决定，不由形状本身声明。
 */
function regionSemantics(shape: SketchShape): boolean {
  return shape.kind !== 'line' && shape.kind !== 'polyline' && shape.kind !== 'arc'
    && shape.kind !== 'bspline' && shape.kind !== 'bsplineInterp' && shape.kind !== 'point' && shape.kind !== 'close'
}

/** 校验 mode/construction 组合，返回该形状是否为构造几何。 */
function resolveFlags(shape: SketchShape): { construction: boolean; mode: SketchMode } {
  const mode = ('mode' in shape ? shape.mode : undefined) ?? 'a'
  if (mode === 'i' || mode === 'r') {
    throw new SketchShapeError(
      'E_SKETCHC_UNSUPPORTED_MODE',
      `mode "${mode}" on ${shape.kind} is not supported in this version (add/subtract/construction only)`,
    )
  }
  if (mode === 's' && !regionSemantics(shape)) {
    throw new SketchShapeError(
      'E_SKETCHC_SHAPE_MODE_NOT_APPLICABLE',
      `${shape.kind} is a single edge, not a region — "subtract" cannot apply ` +
        '(a closed pen chain becomes a hole by contour containment instead)',
    )
  }
  const construction = ('construction' in shape && shape.construction === true) || mode === 'c'
  return { construction, mode }
}

// ────────────────────────────────────────────────────────────────────────────
// 展开：语义图元 → canonical 几何 + 形状自带约束
// ────────────────────────────────────────────────────────────────────────────

/** 展开一个罐头形状的几何与约束（tag 已分配；`construction` 已打上）。 */
interface ShapeExpansion {
  geoms: SketchGeom[]
  constraints: SketchConstraint[]
}

function line(a: Pt2, b: Pt2, tag: string, construction: boolean | undefined): SketchGeom {
  return {
    tag, kind: 'line', x1: a[0], y1: a[1], x2: b[0], y2: b[1],
    ...(construction ? { construction: true } : {}),
  }
}

/** 闭合多边形（若干 line 首尾相接）→ n 条线 + n 个角重合 + (n-1) 条等长。 */
function closedPolylineGeoms(
  corners: Pt2[],
  tags: string[],
  construction: boolean | undefined,
): ShapeExpansion {
  const geoms = corners.map((p, i) => line(p, corners[(i + 1) % corners.length]!, tags[i]!, construction))
  const constraints: SketchConstraint[] = corners.map((_, i) => ({
    kind: 'coincident',
    a: { tag: tags[i]!, at: 'end' },
    b: { tag: tags[(i + 1) % corners.length]!, at: 'start' },
  }))
  for (let i = 1; i < corners.length; i++) {
    constraints.push({ kind: 'equal', a: { tag: tags[0]! }, b: { tag: tags[i]! } })
  }
  return { geoms, constraints }
}

/**
 * 展开一个形状。
 *
 * @param shape - 语义图元。
 * @param tags - 该形状可用的 tag（罐头形状多个、画笔图元一个）。
 * @param construction - 是否打构造标记（由 `resolveFlags` 统一裁定）。
 * @returns 几何与形状自带约束。
 */
function expandOne(shape: SketchShape, tags: string[], construction: boolean | undefined): ShapeExpansion {
  const cxOf = (s: { cx?: number }): number => s.cx ?? 0
  const cyOf = (s: { cy?: number }): number => s.cy ?? 0

  switch (shape.kind) {
    case 'rect': {
      positive(shape.w, 'rect.w')
      positive(shape.d, 'rect.d')
      const c = rectCorners(shape.w, shape.d, cxOf(shape), cyOf(shape))
      const { geoms, constraints } = closedPolylineGeoms(c, tags, construction)
      // 形状约束按 3d_editor 既有矩形命令的**同一顺序**：底/顶水平、右/左垂直。
      constraints.splice(4, 4,
        { kind: 'horizontal', of: { tag: tags[0]! } }, // 底
        { kind: 'horizontal', of: { tag: tags[2]! } }, // 顶
        { kind: 'vertical', of: { tag: tags[1]! } },   // 右
        { kind: 'vertical', of: { tag: tags[3]! } },   // 左
      )
      return { geoms, constraints }
    }
    case 'roundedRect': {
      positive(shape.w, 'roundedRect.w')
      positive(shape.d, 'roundedRect.d')
      positive(shape.r, 'roundedRect.r')
      if (shape.r * 2 > Math.min(shape.w, shape.d)) {
        badParam(`roundedRect.r=${shape.r} does not fit in ${shape.w}x${shape.d}`)
      }
      const cx = cxOf(shape)
      const cy = cyOf(shape)
      const { w, d, r } = shape
      const hw = w / 2
      const hd = d / 2
      // 顺序：底边、右下弧、右边、右上弧、顶边、左上弧、左边、左下弧。
      const geoms: SketchGeom[] = [
        line(place([-hw + r, -hd], cx, cy), place([hw - r, -hd], cx, cy), tags[0]!, construction),
        {
          tag: tags[1]!, kind: 'arc', cx: cx + hw - r, cy: cy - hd + r, r,
          a0: -Math.PI / 2, a1: 0, ccw: true, ...(construction ? { construction: true } : {}),
        },
        line(place([hw, -hd + r], cx, cy), place([hw, hd - r], cx, cy), tags[2]!, construction),
        {
          tag: tags[3]!, kind: 'arc', cx: cx + hw - r, cy: cy + hd - r, r,
          a0: 0, a1: Math.PI / 2, ccw: true, ...(construction ? { construction: true } : {}),
        },
        line(place([hw - r, hd], cx, cy), place([-hw + r, hd], cx, cy), tags[4]!, construction),
        {
          tag: tags[5]!, kind: 'arc', cx: cx - hw + r, cy: cy + hd - r, r,
          a0: Math.PI / 2, a1: Math.PI, ccw: true, ...(construction ? { construction: true } : {}),
        },
        line(place([-hw, hd - r], cx, cy), place([-hw, -hd + r], cx, cy), tags[6]!, construction),
        {
          tag: tags[7]!, kind: 'arc', cx: cx - hw + r, cy: cy - hd + r, r,
          a0: Math.PI, a1: (3 * Math.PI) / 2, ccw: true, ...(construction ? { construction: true } : {}),
        },
      ]
      const constraints: SketchConstraint[] = []
      for (let i = 0; i < geoms.length; i++) {
        constraints.push({
          kind: 'coincident',
          a: { tag: tags[i]!, at: 'end' },
          b: { tag: tags[(i + 1) % geoms.length]!, at: 'start' },
        })
      }
      constraints.push({ kind: 'horizontal', of: { tag: tags[0]! } })
      constraints.push({ kind: 'horizontal', of: { tag: tags[4]! } })
      constraints.push({ kind: 'vertical', of: { tag: tags[2]! } })
      constraints.push({ kind: 'vertical', of: { tag: tags[6]! } })
      // 圆角半径：同 slot 的缺口说明——弧上的 radius 约束当前不生效（后端无 arc_rules），
      // 圆角半径靠形状参数（初值）+ UI 写回把守。
      for (const t of [tags[1]!, tags[3]!, tags[5]!, tags[7]!]) {
        constraints.push({ kind: 'radius', of: { tag: t }, value: r })
      }
      return { geoms, constraints }
    }
    case 'circle': {
      positive(shape.r, 'circle.r')
      return {
        geoms: [{
          tag: tags[0]!, kind: 'circle', cx: cxOf(shape), cy: cyOf(shape), r: shape.r,
          ...(construction ? { construction: true } : {}),
        }],
        constraints: [],
      }
    }
    case 'ellipse': {
      positive(shape.rx, 'ellipse.rx')
      positive(shape.ry, 'ellipse.ry')
      const angle = shape.angle ?? 0
      return {
        geoms: [{
          tag: tags[0]!, kind: 'ellipse', cx: cxOf(shape), cy: cyOf(shape),
          rx: shape.rx, ry: shape.ry, ...(angle !== 0 ? { angle } : {}),
          ...(construction ? { construction: true } : {}),
        }],
        constraints: [],
      }
    }
    case 'polygon': {
      if (!Number.isInteger(shape.n) || shape.n < 3) badParam(`polygon.n must be an integer ≥ 3, got ${shape.n}`)
      positive(shape.r, 'polygon.r')
      const cx = cxOf(shape)
      const cy = cyOf(shape)
      const verts = regularPolygonVertices(shape.r, shape.n, shape.angle ?? 0)
        .map((p) => place(p, cx, cy))
      return closedPolylineGeoms(verts, tags, construction)
    }
    case 'slot': {
      positive(shape.w, 'slot.w')
      positive(shape.d, 'slot.d')
      const angle = shape.angle ?? 0
      const o = slotOutline(shape.w, shape.d, cxOf(shape), cyOf(shape), angle)
      const geoms: SketchGeom[] = [
        line(o.bottom[0], o.bottom[1], tags[0]!, construction),
        {
          tag: tags[1]!, kind: 'arc', cx: o.rightArc.c[0], cy: o.rightArc.c[1], r: o.rightArc.r,
          a0: o.rightArc.a0, a1: o.rightArc.a1, ccw: true, ...(construction ? { construction: true } : {}),
        },
        line(o.top[0], o.top[1], tags[2]!, construction),
        {
          tag: tags[3]!, kind: 'arc', cx: o.leftArc.c[0], cy: o.leftArc.c[1], r: o.leftArc.r,
          a0: o.leftArc.a0, a1: o.leftArc.a1, ccw: true, ...(construction ? { construction: true } : {}),
        },
      ]
      const constraints: SketchConstraint[] = []
      for (let i = 0; i < 4; i++) {
        constraints.push({
          kind: 'coincident',
          a: { tag: tags[i]!, at: 'end' },
          b: { tag: tags[(i + 1) % 4]!, at: 'start' },
        })
      }
      // 轴对齐槽靠两条 horizontal 约束保持水平；**带角度槽不加 horizontal** ——
      // 一旦加上，求解器就会把斜槽转回水平（2026-10-20 实测），朝向只由几何初值
      // 承载，形状自带约束（闭合 + 端弧半径）在任意旋转下自洽。
      if (angle === 0) {
        constraints.push({ kind: 'horizontal', of: { tag: tags[0]! } })
        constraints.push({ kind: 'horizontal', of: { tag: tags[2]! } })
      }
      // ⚠️ 缺口（2026-10-03 实测）：**圆弧上的 `radius` 约束在 faijs 的 planegcs 后端
      // 里当前无效**——后端没 push `arc_rules`，弧的 radius/角度是只写参数，而回读
      // 半径是按 |start − centre| 算的（见 planegcs-backend.ts 的 GOTCHA、
      // shapes-solve.test.ts 的"缺口登记"）。这两条照样发出：后端一补 arc_rules 就
      // 立刻生效；在此之前 slot 的端半径由**形状参数（初值）+ UI 写回**把守——求解
      // 不会主动破坏它，但别的约束把它推歪时也拉不回来（唯一实测过的修法会让
      // slot + 调用方约束被 GCS 误判成 conflicting，所以先不修）。
      constraints.push({ kind: 'radius', of: { tag: tags[1]! }, value: shape.d / 2 })
      constraints.push({ kind: 'radius', of: { tag: tags[3]! }, value: shape.d / 2 })
      return { geoms, constraints }
    }
    case 'trapezoid': {
      positive(shape.w, 'trapezoid.w')
      positive(shape.h, 'trapezoid.h')
      const a2 = shape.a2 ?? shape.a1
      for (const [name, a] of [['a1', shape.a1], ['a2', a2]] as const) {
        if (!Number.isFinite(a) || a <= 0 || a >= Math.PI) {
          badParam(`trapezoid.${name} must be in (0, π) radians, got ${a}`)
        }
      }
      const angle = shape.angle ?? 0
      const c = trapezoidCorners(shape.w, shape.h, shape.a1, a2, cxOf(shape), cyOf(shape), angle)
      const geoms = c.map((p, i) => line(p, c[(i + 1) % 4]!, tags[i]!, construction))
      const constraints: SketchConstraint[] = []
      for (let i = 0; i < 4; i++) {
        constraints.push({
          kind: 'coincident',
          a: { tag: tags[i]!, at: 'end' },
          b: { tag: tags[(i + 1) % 4]!, at: 'start' },
        })
      }
      // 轴对齐梯形靠 horizontal 约束保持底边水平；带角度梯形不加（同上 slot）——
      // 底角 angle 约束在旋转下不变（有向差），朝向由几何初值承载。
      if (angle === 0) {
        constraints.push({ kind: 'horizontal', of: { tag: tags[0]! } })
      }
      // 两个底角：planegcs 的 l2l_angle_pppp 值是 **dir(b) − dir(a) 的有向差**
      // （实测，见 shapes-solve.test.ts 的探针；不是"两线夹角取锐角"），所以每个角
      // 都要用 `at` 把两条线的方向挑出来，值正好等于内角：
      //   左下角 a1：底边正向(+X) → 左腰向上（几何按 tl→bl 存，取 at:'end' 反向）
      //   右下角 a2：右腰向上（几何按 br→tr 存，正向即是向上）→ 底边反向(−X)
      constraints.push({ kind: 'angle', a: { tag: tags[0]!, at: 'start' }, b: { tag: tags[3]!, at: 'end' }, value: shape.a1 })
      constraints.push({ kind: 'angle', a: { tag: tags[1]!, at: 'start' }, b: { tag: tags[0]!, at: 'end' }, value: a2 })
      return { geoms, constraints }
    }
    case 'line':
      return {
        geoms: [line(shape.from, shape.to, tags[0]!, construction)],
        constraints: [],
      }
    case 'polyline': {
      // 折线 = 相邻点之间的直线段序列（画笔图元：可串进链、可被 close 收口）。
      // 每段一个派生 tag（`<形状名>.k`），由 expandShapes 按 geomCountOfShape 预先分配。
      if (shape.pts.length < 2) badParam(`polyline needs at least 2 points, got ${shape.pts.length}`)
      const geoms: SketchGeom[] = []
      for (let i = 0; i + 1 < shape.pts.length; i++) {
        const a = shape.pts[i]!
        const b = shape.pts[i + 1]!
        geoms.push(line(a, b, tags[i]!, construction))
      }
      return { geoms, constraints: [] }
    }
    case 'arc': {
      positive(shape.r, 'arc.r')
      return {
        geoms: [{
          tag: tags[0]!, kind: 'arc', cx: shape.cx, cy: shape.cy, r: shape.r,
          a0: shape.a0, a1: shape.a1, ...(shape.ccw !== undefined ? { ccw: shape.ccw } : {}),
          ...(construction ? { construction: true } : {}),
        }],
        constraints: [],
      }
    }
    case 'hyperbola': {
      // Phase 5 (G1-1): hyperbola arc as a single canonical geom.
      positive(shape.major, 'hyperbola.major')
      positive(shape.minor, 'hyperbola.minor')
      return {
        geoms: [{
          tag: tags[0]!, kind: 'hyperbola', cx: shape.cx, cy: shape.cy,
          major: shape.major, minor: shape.minor,
          ...(shape.angle !== undefined ? { angle: shape.angle } : {}),
          u0: shape.u0, u1: shape.u1,
          ...(construction ? { construction: true } : {}),
        }],
        constraints: [],
      }
    }
    case 'parabola': {
      // Phase 5 (G1-1): parabola arc as a single canonical geom.
      positive(shape.focal, 'parabola.focal')
      return {
        geoms: [{
          tag: tags[0]!, kind: 'parabola', vx: shape.vx, vy: shape.vy,
          ...(shape.angle !== undefined ? { angle: shape.angle } : {}),
          focal: shape.focal, u0: shape.u0, u1: shape.u1,
          ...(construction ? { construction: true } : {}),
        }],
        constraints: [],
      }
    }
    case 'bspline': {
      if (shape.pts.length < 2) badParam(`bspline needs at least 2 poles, got ${shape.pts.length}`)
      const degree = shape.degree ?? Math.min(3, shape.pts.length - 1)
      if (!Number.isInteger(degree) || degree < 1 || degree >= shape.pts.length) {
        badParam(`bspline.degree must be an integer in 1..${shape.pts.length - 1}, got ${shape.degree}`)
      }
      // Phase 3 (G1-3/D1): when knots/weights/periodic are provided, use them
      // directly; otherwise auto-generate clamped uniform knots (legacy path).
      const hasCustomKnots = shape.knots !== undefined
      const knots = hasCustomKnots
        ? shape.knots!
        : clampedUniformKnots(shape.pts.length, degree)
      // Validate weights length if provided
      if (shape.weights !== undefined && shape.weights.length !== shape.pts.length) {
        badParam(`bspline.weights length (${shape.weights.length}) must equal poles count (${shape.pts.length})`)
      }
      return {
        geoms: [{
          tag: tags[0]!, kind: 'bspline',
          poles: shape.pts.map(([x, y]) => ({ x, y })),
          knots,
          degree,
          ...(shape.periodic ? { periodic: true } : {}),
          ...(shape.weights !== undefined ? { weights: shape.weights } : {}),
          ...(construction ? { construction: true } : {}),
        }],
        constraints: [],
      }
    }
    case 'bsplineInterp': {
      // Phase 7 (G1-6): interpolation B-spline — fit points → control points.
      // The interpolation algorithm is in bspline.ts (interpolateBSpline),
      // a pure synchronous function with no kernel dependency.
      if (shape.pts.length < 2) badParam(`bsplineInterp needs at least 2 fit points, got ${shape.pts.length}`)
      const degree = shape.degree ?? Math.min(3, shape.pts.length - 1)
      if (!Number.isInteger(degree) || degree < 1) {
        badParam(`bsplineInterp.degree must be a positive integer, got ${shape.degree}`)
      }
      const fitPoles = shape.pts.map(([x, y]) => ({ x, y }))
      const interp = interpolateBSpline(fitPoles, degree, shape.periodic ?? false)
      return {
        geoms: [{
          tag: tags[0]!, kind: 'bspline',
          poles: interp.poles,
          knots: interp.knots,
          degree: interp.degree,
          ...(interp.periodic ? { periodic: true } : {}),
          ...(construction ? { construction: true } : {}),
        }],
        constraints: [],
      }
    }
    case 'point':
      return {
        geoms: [{
          tag: tags[0]!, kind: 'point', x: shape.x, y: shape.y,
          ...(construction ? { construction: true } : {}),
        }],
        constraints: [],
      }
    case 'close':
      // close 由 expandShapes 单独处理（它需要链上其它形状的几何）。
      throw new SketchShapeError('E_SKETCHC_CLOSE_NO_CHAIN', 'close is handled by expandShapes, not expandOne')
    // Phase 7 (G1-4): 3-point geometry
    case 'circle3Point': {
      const { a, b, c } = shape
      const center = circumscribedCircleCenter(a, b, c)
      if (!center) badParam('circle3Point: the three points are collinear (no circumscribed circle)')
      const r = Math.hypot(a[0] - center[0], a[1] - center[1])
      return {
        geoms: [{
          tag: tags[0]!, kind: 'circle', cx: center[0], cy: center[1], r,
          ...(construction ? { construction: true } : {}),
        }],
        constraints: [],
      }
    }
    case 'arc3Point': {
      const { a, b, c } = shape
      const center = circumscribedCircleCenter(a, b, c)
      if (!center) badParam('arc3Point: the three points are collinear (no circumscribed arc)')
      const r = Math.hypot(a[0] - center[0], a[1] - center[1])
      const a0 = Math.atan2(a[1] - center[1], a[0] - center[0])
      const aMid = Math.atan2(b[1] - center[1], b[0] - center[0])
      const a1 = Math.atan2(c[1] - center[1], c[0] - center[0])
      const ccw = arcSweepDirection(a0, aMid, a1)
      return {
        geoms: [{
          tag: tags[0]!, kind: 'arc', cx: center[0], cy: center[1], r,
          a0, a1, ccw,
          ...(construction ? { construction: true } : {}),
        }],
        constraints: [],
      }
    }
    case 'ellipse3Point': {
      const { a, b, c } = shape
      const cx = (a[0] + b[0]) / 2
      const cy = (a[1] + b[1]) / 2
      const dx = (b[0] - a[0]) / 2
      const dy = (b[1] - a[1]) / 2
      const rx = Math.hypot(dx, dy)
      const angle = Math.atan2(dy, dx)
      const lx = (c[0] - cx) * Math.cos(-angle) - (c[1] - cy) * Math.sin(-angle)
      const ly = (c[0] - cx) * Math.sin(-angle) + (c[1] - cy) * Math.cos(-angle)
      const ratio = lx / rx
      if (Math.abs(ratio) >= 1) badParam('ellipse3Point: point c is inside the major axis (no valid ellipse)')
      const ry = Math.abs(ly) / Math.sqrt(1 - ratio * ratio)
      if (ry < 1e-9) badParam('ellipse3Point: computed ry is near zero')
      return {
        geoms: [{
          tag: tags[0]!, kind: 'ellipse', cx, cy, rx, ry, ...(angle !== 0 ? { angle } : {}),
          ...(construction ? { construction: true } : {}),
        }],
        constraints: [],
      }
    }
    case 'arcSlot': {
      // FreeCAD CreateArcSlot: two concentric arcs + two radial lines.
      // a = arc center, b = arc start point (defines radius & startAngle),
      // r = slot width (radial gap between outer and inner arc).
      // Outer arc radius = |b - a|; inner arc radius = |b - a| - r.
      // When r >= outer radius, the inner arc degenerates to the center point
      // and only lines are produced (matching FreeCAD's behavior).
      const { a, b, r } = shape
      positive(r, 'arcSlot.r')
      const dx = b[0] - a[0]
      const dy = b[1] - a[1]
      const outerR = Math.hypot(dx, dy)
      if (outerR < 1e-9) badParam('arcSlot: points a and b are identical')
      const startAngle = Math.atan2(dy, dx)
      // Sweep angle: full circle (2π) — the slot goes all the way around.
      // In FreeCAD, the user draws start → end interactively; here we
      // default to a full-circle slot (the most common case).
      const endAngle = startAngle + 2 * Math.PI
      const innerR = outerR - r

      const geoms: SketchGeom[] = []
      const constraints: SketchConstraint[] = []

      if (innerR > 1e-9) {
        // Outer arc.
        geoms.push({
          tag: tags[0]!, kind: 'arc', cx: a[0], cy: a[1], r: outerR,
          a0: startAngle, a1: endAngle, ccw: true,
          ...(construction ? { construction: true } : {}),
        })
        // Inner arc.
        geoms.push({
          tag: tags[1]!, kind: 'arc', cx: a[0], cy: a[1], r: innerR,
          a0: startAngle, a1: endAngle, ccw: true,
          ...(construction ? { construction: true } : {}),
        })
        // Radial line at start angle (connects outer arc start to inner arc start).
        geoms.push(line(
          [a[0] + Math.cos(startAngle) * outerR, a[1] + Math.sin(startAngle) * outerR],
          [a[0] + Math.cos(startAngle) * innerR, a[1] + Math.sin(startAngle) * innerR],
          tags[2]!, construction))
        // Radial line at end angle (connects outer arc end to inner arc end).
        geoms.push(line(
          [a[0] + Math.cos(endAngle) * outerR, a[1] + Math.sin(endAngle) * outerR],
          [a[0] + Math.cos(endAngle) * innerR, a[1] + Math.sin(endAngle) * innerR],
          tags[3]!, construction))
        constraints.push(
          { kind: 'coincident', a: { tag: tags[0]!, at: 'start' }, b: { tag: tags[2]!, at: 'end' } },
          { kind: 'coincident', a: { tag: tags[1]!, at: 'start' }, b: { tag: tags[2]!, at: 'start' } },
          { kind: 'coincident', a: { tag: tags[0]!, at: 'end' }, b: { tag: tags[3]!, at: 'end' } },
          { kind: 'coincident', a: { tag: tags[1]!, at: 'end' }, b: { tag: tags[3]!, at: 'start' } },
        )
      } else {
        // Inner radius degenerate: just a line from center to outer arc start.
        geoms.push(line(
          [a[0], a[1]],
          [a[0] + Math.cos(startAngle) * outerR, a[1] + Math.sin(startAngle) * outerR],
          tags[0]!, construction))
      }
      return { geoms, constraints }
    }
    case 'oblong': {
      const { a, b, r } = shape
      positive(r, 'oblong.r')
      const dx = b[0] - a[0]
      const dy = b[1] - a[1]
      const len = Math.hypot(dx, dy)
      if (len < 1e-9) badParam('oblong: points a and b are identical')
      const ux = dx / len
      const uy = dy / len
      const nx = -uy
      const ny = ux
      const geoms: SketchGeom[] = [
        line([a[0] + nx * r, a[1] + ny * r], [b[0] + nx * r, b[1] + ny * r], tags[0]!, construction),
        {
          tag: tags[1]!, kind: 'arc', cx: b[0], cy: b[1], r,
          a0: Math.atan2(ny, nx), a1: Math.atan2(-ny, -nx), ccw: true,
          ...(construction ? { construction: true } : {}),
        },
        line([b[0] - nx * r, b[1] - ny * r], [a[0] - nx * r, a[1] - ny * r], tags[2]!, construction),
        {
          tag: tags[3]!, kind: 'arc', cx: a[0], cy: a[1], r,
          a0: Math.atan2(ny, -nx), a1: Math.atan2(-ny, nx), ccw: true,
          ...(construction ? { construction: true } : {}),
        },
      ]
      const constraints: SketchConstraint[] = [
        { kind: 'coincident', a: { tag: tags[0]! }, b: { tag: tags[1]!, at: 'start' } },
        { kind: 'coincident', a: { tag: tags[1]!, at: 'end' }, b: { tag: tags[2]! } },
        { kind: 'coincident', a: { tag: tags[2]! }, b: { tag: tags[3]!, at: 'start' } },
        { kind: 'coincident', a: { tag: tags[3]!, at: 'end' }, b: { tag: tags[0]! } },
      ]
      return { geoms, constraints }
    }
    default: {
      // 未声明的 kind（脚本面可传任意字符串）：必须在这里拦成可读错误，
      // 否则调用方会在 `expanded.geoms` 上收到 `Cannot read properties of undefined`。
      const kind = (shape as { kind?: unknown }).kind
      throw new SketchShapeError(
        'E_SKETCH_SHAPE_UNKNOWN',
        `unknown sketch shape kind "${String(kind)}" — supported: ${SKETCH_SHAPE_KINDS.join(' | ')}`,
      )
    }
  }
}

/**
 * 钳位均匀节点向量：两端各重复 `degree+1` 次（clamped），内部节点均匀。
 *
 * `pts` 是**控制点**（不是插值点）——canonical 的 bspline 存的就是 poles/knots/degree，
 * 本层负责把一个"可手写的点列"变成合法的样条载荷。
 *
 * @param poleCount - 控制点个数。
 * @param degree - 次数。
 * @returns 长度 `poleCount + degree + 1` 的节点向量。
 */
export function clampedUniformKnots(poleCount: number, degree: number): number[] {
  const inner = poleCount - degree - 1
  const knots: number[] = []
  for (let i = 0; i <= degree; i++) knots.push(0)
  for (let i = 1; i <= inner; i++) knots.push(i / (inner + 1))
  for (let i = 0; i <= degree; i++) knots.push(1)
  return knots
}

/** 某形状会产出多少条 geom（罐头形状固定、画笔图元 1）。 */
function geomCountOfShape(shape: SketchShape): number {
  switch (shape.kind) {
    case 'rect': return 4
    case 'roundedRect': return 8
    case 'polygon': return shape.n
    case 'slot': return 4
    case 'trapezoid': return 4
    case 'arcSlot': return 4
    case 'polyline': return Math.max(0, shape.pts.length - 1)
    case 'close': return 0
    default: return 1
  }
}

/** 链上的起点（画笔形状的“入口”点）。 */
function penStart(geom: SketchGeom): Pt2 | undefined {
  switch (geom.kind) {
    case 'line': return [geom.x1, geom.y1]
    case 'arc': return [geom.cx + geom.r * Math.cos(geom.a0), geom.cy + geom.r * Math.sin(geom.a0)]
    case 'hyperbola': {
      // Phase 5 (G1-1): point on hyperbola at u0
      const a = geom.angle ?? 0
      const ca = Math.cos(a), sa = Math.sin(a)
      const px = geom.major * Math.cosh(geom.u0)
      const py = geom.minor * Math.sinh(geom.u0)
      return [geom.cx + px * ca - py * sa, geom.cy + px * sa + py * ca]
    }
    case 'parabola': {
      // Phase 5 (G1-1): point on parabola at u0
      const a = geom.angle ?? 0
      const ca = Math.cos(a), sa = Math.sin(a)
      const along = (geom.u0 * geom.u0) / (4 * geom.focal)
      const perp = geom.u0
      return [geom.vx + along * ca - perp * sa, geom.vy + along * sa + perp * ca]
    }
    case 'bspline': {
      const p = geom.poles[0]
      return p ? [p.x, p.y] : undefined
    }
    default: return undefined
  }
}

/** 链上的终点（画笔形状的“出口”点）。 */
function penEnd(geom: SketchGeom): Pt2 | undefined {
  switch (geom.kind) {
    case 'line': return [geom.x2, geom.y2]
    case 'arc': return [geom.cx + geom.r * Math.cos(geom.a1), geom.cy + geom.r * Math.sin(geom.a1)]
    case 'hyperbola': {
      const a = geom.angle ?? 0
      const ca = Math.cos(a), sa = Math.sin(a)
      const px = geom.major * Math.cosh(geom.u1)
      const py = geom.minor * Math.sinh(geom.u1)
      return [geom.cx + px * ca - py * sa, geom.cy + px * sa + py * ca]
    }
    case 'parabola': {
      const a = geom.angle ?? 0
      const ca = Math.cos(a), sa = Math.sin(a)
      const along = (geom.u1 * geom.u1) / (4 * geom.focal)
      const perp = geom.u1
      return [geom.vx + along * ca - perp * sa, geom.vy + along * sa + perp * ca]
    }
    case 'bspline': {
      const p = geom.poles[geom.poles.length - 1]
      return p ? [p.x, p.y] : undefined
    }
    default: return undefined
  }
}

/** `close` 判定"已经闭合"的容差（mm，与 contour.ts 的 JOIN_TOL 同量级）。 */
const CLOSE_TOL = 1e-7

/**
 * 画笔链隐式重合的判定容差（mm）。
 *
 * 比 `CLOSE_TOL` 严两个量级：`close` 是「首尾算不算同一个点」的**几何**判断，
 * 而这里是「作者是不是把同一个点写了两遍」的**文本**判断——只收本来就相等的坐标，
 * 差一点点就说明是两条独立的段，不该被钉在一起。
 */
const PEN_JOIN_TOL = 1e-9

// ────────────────────────────────────────────────────────────────────────────
// 阵列 / 位置表：形状条目 → 实例清单（展开前的唯一场所）
// ────────────────────────────────────────────────────────────────────────────

/** 一条形状条目的实例：位置 + 追加旋转（tag 在展开时按 `<形状名>.<序号>` 派生）。 */
interface InstancePlan {
  /** 本条目内的实例序号（0 基，按生成顺序；`skip` 之前的编号）。 */
  instance: number
  x: number
  y: number
  /** 追加旋转（弧度）。 */
  angle: number
}

/**
 * 能阵列的图元：**自成区域且有中心**的那 8 个。
 *
 * 画笔图元（line / polyline / arc / bspline）不在内：N 个实例的链"谁接谁、`close` 收哪一条"
 * 没有唯一解，硬接就是猜；`close` 本身也不是图元。
 */
const PATTERNABLE_KINDS: ReadonlySet<SketchShape['kind']> = new Set<SketchShape['kind']>([
  'rect', 'roundedRect', 'circle', 'ellipse', 'polygon', 'slot', 'trapezoid', 'point',
])

/** 支持朝向 `angle` 的图元（polar 缺省让实例跟着转；rect / roundedRect 刻意没有 angle）。 */
const ROTATABLE_KINDS: ReadonlySet<SketchShape['kind']> = new Set<SketchShape['kind']>([
  'circle', 'ellipse', 'polygon', 'slot', 'trapezoid',
])

/** 形状自身的基准位置（阵列第 0 个实例 / 位置表的参照点）；画笔图元与 close 没有。 */
function basePositionOf(shape: SketchShape): Pt2 | undefined {
  if (shape.kind === 'point') return [shape.x, shape.y]
  if ('cx' in shape) return [shape.cx ?? 0, shape.cy ?? 0]
  return undefined
}

function integerAtLeastOne(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    badParam(`${what} must be an integer >= 1, got ${String(value)}`)
  }
  return value
}

/** 间距/步距：必须有限；`count > 1` 时不许为 0（零间距 = 想写 1 个实例，不是阵列）。 */
function spacingValue(value: unknown, what: string, count: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    badParam(`${what} must be a finite number, got ${String(value)}`)
  }
  if (count > 1 && value === 0) {
    badParam(`${what} must be non-zero when count > 1 (write count:1 if you meant a single instance)`)
  }
  return value
}

/** 方向向量归一化（`dir` 的长度不参与间距计算，写 [1,0] 与 [3,0] 等价）。 */
function unitDirection(dir: Pt2): Pt2 {
  const length = Math.hypot(dir[0], dir[1])
  if (!(length > 0)) badParam(`pattern.dir must be a non-zero vector, got ${JSON.stringify(dir)}`)
  return [dir[0] / length, dir[1] / length]
}

/** 应用 `overrides`：`skip` 删行（序号不回收）、`angle` 叠加。越界即报错，不静默忽略。 */
function applyOverrides(
  shape: SketchShape,
  list: InstancePlan[],
  overrides: readonly SketchSiteOverride[],
): InstancePlan[] {
  if (overrides.length === 0) return list
  const live = new Map<number, InstancePlan>()
  for (const inst of list) live.set(inst.instance, inst)
  for (const o of overrides) {
    if (!Number.isInteger(o.index) || o.index < 0 || o.index >= list.length) {
      badParam(`overrides index ${String(o.index)} out of range for ${shape.kind} (${list.length} instance(s))`)
    }
    const inst = live.get(o.index)
    if (!inst) continue // 已被前一条 override 跳过
    if (o.skip === true) {
      live.delete(o.index)
      continue
    }
    if (o.angle !== undefined) {
      if (!ROTATABLE_KINDS.has(shape.kind)) {
        throw new SketchShapeError(
          'E_SKETCH_PATTERN_ROTATE',
          `${shape.kind} has no angle parameter — overrides[].angle is not supported on it`,
        )
      }
      inst.angle += o.angle
    }
  }
  return list.filter((inst) => live.has(inst.instance))
}

/**
 * 阵列模式的**三个别名**（G4，方案 2026-12-14-common-sense-gaps §5.4）。
 *
 * 键名契约在 `pattern-spec.ts`（静态面引同一张表，避免两处漂移）：
 * `mode` / `kind` / `type` 指同一个槽，人的脑子里这三个词是同一个意思。
 * 既然无歧义，就全部接受——只认 `mode` 会让 `pattern: { kind: 'polar', count: 6 }`
 * 报 "unknown pattern mode "undefined""，属于把自己的字段名当成用户义务。
 */

/**
 * 从 `pattern` 对象里解出模式名：接受 `mode` / `kind` / `type` 三个别名。
 *
 * 三条判据，都是"在无歧义处宽容，在有歧义处报错"：
 * - 只给一个别名 → 用之（大小写不敏感：`'Polar'` = `'polar'`，两个模式名不会靠大小写区分）；
 * - 给多个且**值相同** → 视为重复声明，放行；
 * - 给多个且**值不同** → `E_ARGS_CONFLICT`（不猜哪个优先）。
 *
 * @param pattern - 图元上的 `pattern` 对象
 * @returns 归一化后的模式名（小写）
 * @throws {SketchShapeError} `E_ARGS_CONFLICT`（别名互相矛盾）/ `E_SKETCH_PATTERN_MODE`（值不认识）
 */
function resolvePatternMode(pattern: Record<string, unknown>): string {
  const given = PATTERN_TAG_KEYS.filter((k) => pattern[k] !== undefined)
  const values = given.map((k) => String(pattern[k]).toLowerCase())
  if (new Set(values).size > 1) {
    throw new SketchShapeError(
      'E_ARGS_CONFLICT',
      `pattern: ${given.map((k) => `${k}=${JSON.stringify(pattern[k])}`).join(' / ')} disagree — ` +
        'mode / kind / type are the same slot; give one of them (or the same value twice)',
    )
  }
  if (given.length === 0) {
    throw new SketchShapeError(
      'E_SKETCH_PATTERN_MODE',
      'pattern has no mode — write pattern: { mode: "polar", count: 6 } ' +
        `(mode / kind / type are aliases; supported: ${PATTERN_MODES.join(' | ')})`,
    )
  }
  const value = values[0] as string
  if (!(value in PATTERN_MODE_KEYS)) {
    throw new SketchShapeError(
      'E_SKETCH_PATTERN_MODE',
      `unknown pattern mode ${JSON.stringify(value)} — use one of: ${PATTERN_MODES.join(' | ')} ` +
        '(e.g. pattern: { mode: "polar", count: 6 }); mode / kind / type are the same slot',
    )
  }
  return value
}

/**
 * 拒绝 `pattern` 里的未知键（G4 的一半）。
 *
 * 为什么必须报：`{ mode: 'polar', cnt: 6 }` 现在会被静默忽略，阵列退回默认
 * 1 个实例——用户拿到"只有一个圆"的模型，且没有任何提示。键名打错必须响亮。
 *
 * @param pattern - 图元上的 `pattern` 对象
 * @param mode - 已归一化的模式名
 * @throws {SketchShapeError} `E_ARGS_UNKNOWN_KEY`（文案列出该模式的合法键）
 */
function assertPatternKeys(pattern: Record<string, unknown>, mode: string): void {
  const allowed = new Set<string>([...PATTERN_TAG_KEYS, ...(PATTERN_MODE_KEYS[mode] ?? [])])
  const unknown = Object.keys(pattern).filter((k) => !allowed.has(k))
  if (unknown.length === 0) return
  throw new SketchShapeError(
    'E_ARGS_UNKNOWN_KEY',
    `pattern.${unknown.join(', pattern.')} is not a key of a ${mode} pattern — ` +
      `allowed keys: ${[...allowed].join(', ')}. Fix the spelling, or drop the key.`,
  )
}

/**
 * 把一个形状条目算成实例清单（`pattern` 规则 / `sites` 位置表 / 单实例）。
 *
 * 规则与表互斥；`skip` 后的序号不回收（跳过一个实例不许让后面的实例改名）；
 * 任何越界、非整数、零间距、在不支持朝向的图元上转实例，都在这里显式报错。
 */
function planInstances(shape: SketchShape): { instanced: boolean; list: InstancePlan[] } {
  const pattern = 'pattern' in shape ? shape.pattern : undefined
  const sites = 'sites' in shape ? shape.sites : undefined
  const overrides = ('overrides' in shape ? shape.overrides : undefined) ?? []

  if (pattern !== undefined && sites !== undefined) {
    throw new SketchShapeError(
      'E_SKETCH_PATTERN_CONFLICT',
      `${shape.kind}: pattern and sites are mutually exclusive — give the rule or the table, not both`,
    )
  }
  if (pattern === undefined && sites === undefined) {
    if (overrides.length > 0) {
      badParam(`overrides on ${shape.kind} needs pattern or sites: a lone shape has no instance index to address`)
    }
    return { instanced: false, list: [{ instance: 0, x: 0, y: 0, angle: 0 }] }
  }
  if (!PATTERNABLE_KINDS.has(shape.kind)) {
    throw new SketchShapeError(
      'E_SKETCH_PATTERN_KIND',
      `${shape.kind} cannot carry pattern/sites — only region shapes ` +
        `(${[...PATTERNABLE_KINDS].join(' | ')}); a pen chain has no unique instance order. ` +
        'Use a region shape (circle/rect/polygon) as the pattern source, and let the pen chain stay a single line.',
    )
  }
  const base = basePositionOf(shape)!
  const list: InstancePlan[] = []

  if (sites !== undefined) {
    if (sites.length === 0) badParam(`sites on ${shape.kind} is empty — remove the key if you meant one instance`)
    sites.forEach((point, i) => {
      if (!Array.isArray(point) || point.length !== 2 || !Number.isFinite(point[0]) || !Number.isFinite(point[1])) {
        badParam(`sites[${i}] on ${shape.kind} must be [x, y], got ${JSON.stringify(point)}`)
      }
      list.push({ instance: i, x: point[0], y: point[1], angle: 0 })
    })
  } else {
    const patternObj = pattern as unknown as Record<string, unknown>
    const mode = resolvePatternMode(patternObj)
    assertPatternKeys(patternObj, mode)
    // 别名归一后交给判别联合：`mode` 一定存在且已是规范值，下面的 case 才能按
    // `SketchPattern` 收窄（`kind`/`type` 写法的对象在这里补齐成 `mode`）。
    const plan = { ...patternObj, mode } as unknown as SketchPattern
    switch (plan.mode) {
      case 'linear': {
        const count = integerAtLeastOne(plan.count, 'pattern.count')
        const spacing = spacingValue(plan.spacing, 'pattern.spacing', count)
        const [dx, dy] = unitDirection(plan.dir ?? [1, 0])
        for (let k = 0; k < count; k++) {
          list.push({ instance: k, x: base[0] + dx * spacing * k, y: base[1] + dy * spacing * k, angle: 0 })
        }
        break
      }
      case 'grid': {
        const xCount = integerAtLeastOne(plan.x.count, 'pattern.x.count')
        const yCount = integerAtLeastOne(plan.y.count, 'pattern.y.count')
        const xSpacing = spacingValue(plan.x.spacing, 'pattern.x.spacing', xCount)
        const ySpacing = spacingValue(plan.y.spacing, 'pattern.y.spacing', yCount)
        // x 为内层：实例序 = (0,0),(1,0),…,(0,1),(1,1)…（UI 的实例行依赖这个顺序）
        let k = 0
        for (let j = 0; j < yCount; j++) {
          for (let i = 0; i < xCount; i++) {
            list.push({ instance: k++, x: base[0] + i * xSpacing, y: base[1] + j * ySpacing, angle: 0 })
          }
        }
        break
      }
      case 'polar': {
        const count = integerAtLeastOne(plan.count, 'pattern.count')
        const center = plan.center ?? [0, 0]
        const step = spacingValue(plan.step ?? (Math.PI * 2) / count, 'pattern.step', count)
        const rotate = plan.rotate !== false
        const ox = base[0] - center[0]
        const oy = base[1] - center[1]
        for (let k = 0; k < count; k++) {
          const angle = step * k
          const cos = Math.cos(angle)
          const sin = Math.sin(angle)
          list.push({
            instance: k,
            x: center[0] + ox * cos - oy * sin,
            y: center[1] + ox * sin + oy * cos,
            angle: rotate ? angle : 0,
          })
        }
        break
      }
      default: {
        // `resolvePatternMode` 已把未知模式拦在外面；留一条兜底是为了"以后新增模式
        // 却忘了加 case"时仍然响亮，而不是静默产出一个实例。
        throw new SketchShapeError(
          'E_SKETCH_PATTERN_MODE',
          `pattern mode ${JSON.stringify(String((plan as { mode?: unknown }).mode))} has no planning ` +
            'case — add the case in shapes.ts, or use one of: linear | grid | polar',
        )
      }
    }
  }

  const survivors = applyOverrides(shape, list, overrides)
  for (const inst of survivors) {
    if (inst.angle !== 0 && !ROTATABLE_KINDS.has(shape.kind)) {
      throw new SketchShapeError(
        'E_SKETCH_PATTERN_ROTATE',
        `${shape.kind} has no angle parameter — pass rotate:false (or pattern a shape that can turn)`,
      )
    }
  }
  return { instanced: true, list: survivors }
}

/** 把实例的位置/追加朝向写进形状（单实例不动原对象，保持既有行为逐字不变）。 */
function placeInstance(shape: SketchShape, inst: InstancePlan): SketchShape {
  if (shape.kind === 'point') return { ...shape, x: inst.x, y: inst.y }
  const placed = { ...(shape as object), cx: inst.x, cy: inst.y } as unknown as SketchShape
  if ('angle' in placed && inst.angle !== 0) {
    const turned = { ...(placed as object), angle: (placed.angle ?? 0) + inst.angle } as unknown as SketchShape
    return turned
  }
  return placed
}

/**
 * 展开语义图元清单。
 *
 * 正向规则见文件头。`close` 会把它前面那一段**连续的画笔形状**（line/arc/bspline）
 * 收口：链尾到链首补一条直线；链首尾本来就重合（≤1e-7）时不补。链不存在、
 * 或 `ref` 指向的不是链上的画笔形状，都显式报错。
 *
 * @param shapes - 语义图元清单（顺序即链序）。
 * @returns 展开结果（几何、形状自带约束、tag 映射、内环区间、下一个可用编号）。
 * @throws SketchShapeError 参数非法 / 模式不支持 / close 无链。
 */
export function expandShapes(shapes: readonly SketchShape[]): ExpandedShapes {
  // 归一入口（唯一一处）：别名 → 主字段、`at` → `cx/cy`。之后本函数只认主字段，
  // 下游（canonical / 求解 / 构面）永远见不到别名。
  const list: SketchShape[] = shapes.map((s) => normalizeShape(s))

  // ── 句柄引用（A4，2026-12-05）：展开之前把 `at` / `sites` 的引用换成坐标 ──────
  // 引用只由 builder 产生（它给每条图元显式分配 `g<N>`）；手写字面量要用引用，同样
  // 得显式写 `tag`。解析用**声明值**（求解前初值），并限定「被引用的形状必须已经
  // 落位」——否则引用会读到一个还没算出来的位置，那正是最该报错而不是猜的时刻。
  const byTag = shapeIndexByTag(list)
  const settled = new Set<string>()
  const resolveRefPoint = (ref: ShapeHandleRef, where: string): Pt2 => {
    const shape = byTag.get(ref.of.shape)
    if (shape === undefined) {
      throw new SketchShapeError(
        'E_SKETCHC_REF_UNKNOWN_SHAPE',
        `${where}: no shape named "${ref.of.shape}" in this sketch — declare it (with that tag) before the reference`,
      )
    }
    if (!settled.has(ref.of.shape)) {
      throw new SketchShapeError(
        'E_SKETCHC_REF_NOT_SETTLED',
        `${where}: "${ref.of.shape}" is positioned by a handle reference itself — declare the ` +
          'anchor shape first so the chain of references has a fixed start',
      )
    }
    return handlePointOf(shape, ref.of, where)
  }
  for (const s of list) {
    const tag = 'tag' in s ? s.tag : undefined
    const raw = s as { kind: string; at?: unknown; sites?: unknown; cx?: number; cy?: number; x?: number; y?: number }
    if (isShapeHandleRef(raw.at)) {
      const p = resolveRefPoint(raw.at, `${s.kind}.at`)
      if (s.kind === 'point') {
        if (raw.x !== undefined && !sameValue(raw.x, p[0])) aliasConflict('point', 'x', 'at', raw.x, p[0])
        if (raw.y !== undefined && !sameValue(raw.y, p[1])) aliasConflict('point', 'y', 'at', raw.y, p[1])
        raw.x = p[0]
        raw.y = p[1]
      } else {
        if (raw.cx !== undefined && !sameValue(raw.cx, p[0])) aliasConflict(s.kind, 'cx', 'at', raw.cx, p[0])
        if (raw.cy !== undefined && !sameValue(raw.cy, p[1])) aliasConflict(s.kind, 'cy', 'at', raw.cy, p[1])
        raw.cx = p[0]
        raw.cy = p[1]
      }
      delete raw.at
    }
    if (Array.isArray(raw.sites)) {
      ;(s as { sites?: Pt2[] }).sites = raw.sites.map((pt, i) =>
        isShapeHandleRef(pt) ? resolveRefPoint(pt, `${s.kind}.sites[${i}]`) : (pt as Pt2),
      )
    }
    if (tag !== undefined) settled.add(tag)
  }
  // Pass A：把显式命名的 tag 全部登记，并算出自动编号的起点（与形状顺序无关，
  // 否则「后面的 g100」会让前面的自动编号撞车）。
  const usedTags = new Set<string>()
  // 实例清单先算一遍（Pass A 要知道每个条目会产出几个实例；主循环复用同一份）。
  const plans = list.map((s) => (s.kind === 'close' ? undefined : planInstances(s)))
  for (let index = 0; index < list.length; index++) {
    const s = list[index]!
    const tag = 'tag' in s ? s.tag : undefined
    if (tag === undefined) continue
    usedTags.add(tag)
    if (s.kind === 'close') continue
    // 阵列条目要按**实例数**登记派生 tag（跳过的实例序号也不许被后面复用）。
    for (let i = 0; i < geomCountOfShape(s) * plans[index]!.list.length; i++) usedTags.add(derivedTag(tag, i))
  }
  let nextNumber = maxTagNumber(usedTags) + 1
  const allocNumber = (): string => {
    while (usedTags.has(`g${nextNumber}`)) nextNumber++
    const tag = `g${nextNumber}`
    usedTags.add(tag)
    return tag
  }

  const geoms: SketchGeom[] = []
  const constraints: SketchConstraint[] = []
  const spans: ShapeSpan[] = []
  const owners: number[] = []
  const subtractRanges: ExpandedShapes['subtractRanges'] = []
  /** 实例表（只有带 `pattern`/`sites` 的条目进表）。 */
  const siteRows: SketchSite[] = []
  /** 画笔形状在 `spans` 里的下标（链式 close 用）。 */
  const penSpans: number[] = []
  /** 每个 span 产出的几何（close 复核链首尾用）。 */
  const spanGeoms: SketchGeom[][] = []

  for (let index = 0; index < list.length; index++) {
    const shape = list[index]!
    const start = geoms.length

    if (shape.kind !== 'close') {
      const { mode, construction } = resolveFlags(shape)
      const explicitTag = 'tag' in shape ? shape.tag : undefined
      const shapeTag = explicitTag ?? allocNumber()
      const per = geomCountOfShape(shape)
      const { instanced, list } = plans[index]!
      // 画笔图元与 point 的 tag 就是形状名本身（单实例）；罐头形状按实例×geom 下标派生。
      const singleTagKind = SINGLE_TAG_KINDS.has(shape.kind)
      const sites: SketchSite[] = []
      let produced = 0
      for (const inst of list) {
        const tags: string[] = singleTagKind
          ? [shapeTag]
          : Array.from({ length: per }, (_, k) => derivedTag(shapeTag, inst.instance * per + k))
        const placed = instanced ? placeInstance(shape, inst) : shape
        const expanded = expandOne(placed, tags, construction ? true : undefined)
        for (const g of expanded.geoms) {
          geoms.push(g)
          owners.push(index)
        }
        constraints.push(...expanded.constraints)
        produced += expanded.geoms.length
        if (instanced) {
          sites.push({ tag: tags[0]!, x: inst.x, y: inst.y, angle: inst.angle, shapeIndex: index, instance: inst.instance })
        }
      }
      spans.push({
        index,
        kind: shape.kind,
        tag: shapeTag,
        start,
        count: produced,
        ...(instanced ? { instanceCount: list.length } : {}),
      })
      spanGeoms.push(geoms.slice(start))
      siteRows.push(...sites)
      if ((PEN_KINDS as readonly string[]).includes(shape.kind)) penSpans.push(index)
      if (mode === 's') {
        subtractRanges.push({ index, start, count: produced })
      }
      continue
    }

    // ── close：把链收口 ──
    // 链 = **紧邻 close 之前**的一段连续画笔形状（line/arc/bspline）；`ref` 只决定
    // **收口目标点**（缺省 = 链首起点），不改变链本身——与"闭合到该 tag 起点"一致。
    // 链与 close 之间隔着非画笔形状（罐头形状/点）即视为无链：让"哪条链被闭合"
    // 由语句顺序唯一决定，而不是靠猜。
    let targetSpan = -1
    if (shape.ref !== undefined) {
      const at = spans.findIndex((s) => s.tag === shape.ref)
      const refKind = at >= 0 ? spans[at]!.kind : undefined
      if (refKind === undefined || !(PEN_KINDS as readonly string[]).includes(refKind)) {
        throw new SketchShapeError(
          'E_SKETCHC_CLOSE_BAD_REF',
          `close.ref "${shape.ref}" does not name a pen shape (line/arc/bspline) in this sketch`,
        )
      }
      targetSpan = at
    }
    const lastPenSpan = penSpans[penSpans.length - 1]
    if (lastPenSpan === undefined || lastPenSpan !== index - 1) {
      throw new SketchShapeError(
        'E_SKETCHC_CLOSE_NO_CHAIN',
        'close must directly follow the pen chain it closes (line/arc/bspline)，' +
          '或先用 ref 指明要闭合到哪个形状',
      )
    }
    const chainMemberSpans: number[] = []
    for (let i = penSpans.length - 1; i >= 0; i--) {
      const spanIndex = penSpans[i]!
      const prev = chainMemberSpans[0]
      if (prev === undefined || spanIndex === prev - 1) chainMemberSpans.unshift(spanIndex)
      else break
    }
    if (chainMemberSpans.length === 0) {
      throw new SketchShapeError(
        'E_SKETCHC_CLOSE_NO_CHAIN',
        'close found no pen chain to close (画一条线/弧之后再闭合，或去掉这条 close)',
      )
    }
    if (targetSpan < 0) {
      targetSpan = chainMemberSpans[0]!
    } else if (!chainMemberSpans.includes(targetSpan)) {
      throw new SketchShapeError(
        'E_SKETCHC_CLOSE_BAD_REF',
        `close.ref "${shape.ref}" is not part of the pen chain immediately before this close`,
      )
    }

    const lastGeooms = spanGeoms[chainMemberSpans[chainMemberSpans.length - 1]!]!
    const lastGeom = lastGeooms[lastGeooms.length - 1]!
    const targetGeoms = spanGeoms[targetSpan]!
    const from = penEnd(lastGeom)
    const to = penStart(targetGeoms[0]!)
    if (from === undefined || to === undefined) {
      throw new SketchShapeError(
        'E_SKETCHC_CLOSE_NO_CHAIN',
        `close cannot read the chain ends (${lastGeom.kind} → ${targetGeoms[0]!.kind})`,
      )
    }
    let emitted = 0
    let emittedTag = ''
    if (Math.hypot(from[0] - to[0], from[1] - to[1]) > CLOSE_TOL) {
      emittedTag = allocNumber()
      geoms.push(line(from, to, emittedTag, undefined))
      owners.push(index)
      emitted = 1
    }
    spans.push({ index, kind: 'close', tag: emittedTag, start, count: emitted })
    // `close` 补出来的缺口线也是画笔段：记进 spanGeoms，隐式重合才能把它两端的关节
    // 一起钉住（否则「三条线 + close」这种写法少一条约束，求解后照样漏一角）。
    spanGeoms.push(emitted === 1 ? [geoms[geoms.length - 1]!] : [])
  }

  // 画笔链的隐式重合（A3，2026-12-05）：相邻两段画笔几何的**端点坐标已经重合**
  // （≤ PEN_JOIN_TOL）时补一条 `coincident`。
  //
  // 为什么需要：`line` / `polyline` / `arc` / `bspline` 展开时 `constraints: []`，
  // 手写轮廓只靠作者自己写的 `horizontal` / `length` 时求解器会让四角各自漂移
  // （实测四条线 → `dof=14` → `E_SKETCHC_NO_CONTOUR`）。补一条「这两点本来是同一个
  // 点」的约束不改变任何几何，也不改变作者意图。
  //
  // 只补坐标已经相等的对：故意留缺口的两段不会被合上。作者自己已经写了同一对时，
  // 求解器判 `redundant`（几何照出、诊断照发），不是冲突。
  const penSegments: Array<{ tag: string; geom: SketchGeom }> = []
  for (let i = 0; i < spans.length; i++) {
    const kind = spans[i]!.kind
    if (kind !== 'close' && !(PEN_KINDS as readonly string[]).includes(kind)) continue
    for (const g of spanGeoms[i] ?? []) penSegments.push({ tag: g.tag!, geom: g })
  }
  for (let i = 1; i < penSegments.length; i++) {
    const prev = penSegments[i - 1]!
    const next = penSegments[i]!
    const a = penEnd(prev.geom)
    const b = penStart(next.geom)
    if (a === undefined || b === undefined) continue
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) > PEN_JOIN_TOL) continue
    constraints.push({
      kind: 'coincident',
      a: { tag: prev.tag, at: 'end' },
      b: { tag: next.tag, at: 'start' },
    })
  }
  // 闭合环的收口那一对（最后一段的终点 = 第一段的起点）不在「相邻」里，但它是同一个
  // 几何关节：四条线围成的矩形有 4 个角，只钉 3 个照样会漏一角。判定同一条规则——
  // 端点本来就重合才补，开放链（首尾不重合）不受影响。
  if (penSegments.length >= 2) {
    const first = penSegments[0]!
    const last = penSegments[penSegments.length - 1]!
    const a = penEnd(last.geom)
    const b = penStart(first.geom)
    if (a !== undefined && b !== undefined && Math.hypot(a[0] - b[0], a[1] - b[1]) <= PEN_JOIN_TOL) {
      constraints.push({
        kind: 'coincident',
        a: { tag: last.tag, at: 'end' },
        b: { tag: first.tag, at: 'start' },
      })
    }
  }

  // nextTag = 第一个仍然空闲的编号（自动分配可能已经吃掉若干编号）。
  let freeNumber = nextNumber
  while (usedTags.has(`g${freeNumber}`)) freeNumber++
  return { geoms, constraints, spans, owners, subtractRanges, nextTag: freeNumber, sites: siteRows }
}

// ────────────────────────────────────────────────────────────────────────────
// 反向：拖拽手柄 → 形状参数（交互写回）
// ────────────────────────────────────────────────────────────────────────────

/** 手柄语义（渲染与拖拽共用同一份定义，宿主不许再算一套）。 */
export type ShapeHandleKind = 'corner' | 'edge' | 'center' | 'radius' | 'start' | 'end' | 'mid' | 'vertex'

/**
 * 形状句柄引用（A4，2026-12-05）：**可序列化的普通对象**，因此 `check` 与语句
 * 元数据都能看见它（`at: { of: { shape: 'g0', handle: 'corner', index: 0 } }`）。
 *
 * `shape` 是形状 tag（builder 给每条图元显式分配 `g<N>`）；`index` 是**同种手柄内**的
 * 序号（与 `shapeHandles` 的扁平下标不同义）；缺省 0。
 */
export interface ShapeHandleRef {
  of: { shape: string; handle: ShapeHandleKind; index?: number }
}

/**
 * 是否为 {@link ShapeHandleRef}（结构判定：`{ of: { shape: string, handle: string } }`）。
 *
 * @param v - the candidate value.
 * @returns true when `v` is a serializable handle reference.
 */
export function isShapeHandleRef(v: unknown): v is ShapeHandleRef {
  if (typeof v !== 'object' || v === null) return false
  const of = (v as { of?: unknown }).of
  if (typeof of !== 'object' || of === null) return false
  const o = of as { shape?: unknown; handle?: unknown }
  return typeof o.shape === 'string' && typeof o.handle === 'string'
}

/** 一个可拖拽手柄：位置 + 语义（拖它意味着改什么）。 */
export interface ShapeHandle {
  point: Pt2
  kind: ShapeHandleKind
}

/** 这个形状/手柄在本版本拖不动 → 显式报错（宁可拖不动，也不静默变形）。 */
function editUnsupported(shape: SketchShape, what: string): never {
  throw new SketchShapeError(
    'E_SKETCHC_SHAPE_EDIT_UNSUPPORTED',
    `${shape.kind}: ${what} is not editable in this version`,
  )
}

/** 形状中心（无中心的形状取原点）。 */
function shapeCenter(shape: SketchShape): Pt2 {
  const cx = 'cx' in shape ? (shape.cx ?? 0) : 0
  const cy = 'cy' in shape ? (shape.cy ?? 0) : 0
  return [cx, cy]
}

/** 两点中点。 */
function midpoint(a: Pt2, b: Pt2): Pt2 {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
}

/** 把点按中心平移。 */
function translatePoint(p: Pt2, from: Pt2, to: Pt2): Pt2 {
  return [p[0] + (to[0] - from[0]), p[1] + (to[1] - from[1])]
}

/**
 * 圆弧的有符号扫掠跨度（弧度）。**这条规则的全仓库唯一实现。**
 *
 * 规则**必须与 core 的 `geometry2d/adapt.ts#profileSegToCurve` 完全一致**，否则
 * 编辑期预览画的弧与执行后内核建的弧不是同一条——那正是仓库里踩过的
 * `sketch-arc-ccw-gotcha`（CW 短弧被当成 CCW 补角长弧，revolve 退化、BRepMesh 挂死）：
 *
 * - **方向由 `ccw` 决定，不由 `a1 - a0` 的符号决定**；`ccw` 缺省时按 `a1 > a0` 推断
 *   （canonical 的既有约定：`cq-compat` 产 `ccw: da > 0`）。
 * - 扫角用 `while` 平移到 (0, 2π]，**不能用 `%`**——整圆恰为 2π 时 `x % x === 0`
 *   会把它消成退化线段。
 * - `a0 === a1` 视为整圆（扫角 2π）。
 *
 * 消费方：本模块的 `arcMidAngle` / `arcPoints`；宿主（3d_editor）的弧采样与吸附
 * （原先自己抄了一份 `arcSpan`，2026-10-03 收归到这里）；faijs-cadquery 的三点弧。
 *
 * @param a0 - 起始角（弧度）。
 * @param a1 - 终止角（弧度）。
 * @param ccw - 逆时针为正；缺省按 `a1 > a0` 推断。
 * @returns 有符号扫角：`ccw` 为正、顺为负，绝对值落在 (0, 2π]。
 */
export function arcSweep(a0: number, a1: number, ccw: boolean | undefined): number {
  const dir = ccw ?? a1 - a0 > 0
  let sweep = dir ? a1 - a0 : a0 - a1
  while (sweep <= 0) sweep += Math.PI * 2
  while (sweep > Math.PI * 2) sweep -= Math.PI * 2
  return dir ? sweep : -sweep
}

/** 圆弧中点手柄的角度。 */
function arcMidAngle(a0: number, a1: number, ccw: boolean | undefined): number {
  return a0 + arcSweep(a0, a1, ccw) / 2
}

/**
 * Compute the circumscribed circle center of three points.
 *
 * Returns `undefined` when the three points are collinear (no circumscribed
 * circle exists).
 *
 * @param a - first point.
 * @param b - second point.
 * @param c - third point.
 * @returns the center `{ x, y }` or `undefined` if collinear.
 */
function circumscribedCircleCenter(a: Pt2, b: Pt2, c: Pt2): Pt2 | undefined {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]))
  if (Math.abs(d) < 1e-12) return undefined // collinear
  const ux = ((a[0] * a[0] + a[1] * a[1]) * (b[1] - c[1]) + (b[0] * b[0] + b[1] * b[1]) * (c[1] - a[1]) + (c[0] * c[0] + c[1] * c[1]) * (a[1] - b[1])) / d
  const uy = ((a[0] * a[0] + a[1] * a[1]) * (c[0] - b[0]) + (b[0] * b[0] + b[1] * b[1]) * (a[0] - c[0]) + (c[0] * c[0] + c[1] * c[1]) * (b[0] - a[0])) / d
  return [ux, uy]
}

/**
 * Determine if an arc from `a0` to `a1` passing through `aMid` is CCW.
 *
 * @param a0 - start angle.
 * @param aMid - midpoint angle (on the arc).
 * @param a1 - end angle.
 * @returns `true` if the arc goes counter-clockwise.
 */
function arcSweepDirection(a0: number, aMid: number, a1: number): boolean {
  // Normalize all angles to [0, 2π).
  const norm = (a: number): number => { let r = a % (Math.PI * 2); if (r < 0) r += Math.PI * 2; return r }
  const n0 = norm(a0), nMid = norm(aMid), n1 = norm(a1)
  // Check if going CCW from n0 to n1, nMid is encountered.
  const ccwDist = (from: number, to: number): number => { let d = to - from; if (d < 0) d += Math.PI * 2; return d }
  // CCW: distance from n0 to nMid < distance from n0 to n1.
  return ccwDist(n0, nMid) < ccwDist(n0, n1)
}

/**
 * 圆弧的三个关键点（三点弧构造的唯一实现：`start → mid → end`，`mid` 一定在弧上）。
 *
 * 消费方：`shapeHandles` 的弧手柄；faijs-cadquery 的 `slot()` 与 `arc(c,r,a,da)`
 * 重载（OCCT `makeArcEdge` / CadQuery 都是三点弧签名）。反向遍历同一条弧只需交换
 * `start` / `end`（`mid` 不变——同一段弧反向走，半程点是同一个点）。
 *
 * @param c - 圆心。
 * @param r - 半径。
 * @param a0 - 起始角（弧度）。
 * @param a1 - 终止角（弧度）。
 * @param ccw - 方向（缺省按 `a1 > a0` 推）。
 * @returns 三点（草图局部坐标）。
 */
export function arcPoints(
  c: Pt2,
  r: number,
  a0: number,
  a1: number,
  ccw?: boolean,
): { start: Pt2; mid: Pt2; end: Pt2 } {
  const at = (a: number): Pt2 => [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]
  return { start: at(a0), mid: at(arcMidAngle(a0, a1, ccw)), end: at(a1) }
}

/**
 * 形状的可拖拽手柄清单（下标即 `dragShapeHandle` / `handleForGeomControl` 的 handle 参数）。
 *
 * 布局（顺序固定，测试与宿主都依赖）：
 * - `rect`：`[角0, 角1, 角2, 角3, 边0中, 边1中, 边2中, 边3中, 中心]`（角顺序同展开：左下起逆时针）
 * - `circle`：`[中心, 半径]`；`ellipse`：`[中心, rx, ry]`；`polygon`：`[中心, 顶点0..n-1]`
 * - `line`：`[起点, 终点, 中点]`；`arc`：`[圆心, 起点, 终点, 中点]`；`point`：`[点]`
 * - `bspline`：`[控制点0..n-1]`
 * - `slot`：`[中心, 右端最远点, 上边中点]`；`trapezoid`：`[中心, 4 顶点]`（底角/顶角拖改高与底角）；
 *   `roundedRect`：**只有中心** + 外框角 ×4 + 圆角手柄 ×1（v1 支持整体平移与尺寸）
 *
 * @param shape - 语义图元。
 * @returns 手柄清单（可能为空，如 `close`）。
 */
export function shapeHandles(shape: SketchShape): ShapeHandle[] {
  const [c, y] = shapeCenter(shape)
  switch (shape.kind) {
    case 'rect': {
      const corners = rectCorners(shape.w, shape.d, c, y)
      return [
        ...corners.map((point): ShapeHandle => ({ point, kind: 'corner' })),
        ...corners.map((p, i): ShapeHandle => ({ point: midpoint(p, corners[(i + 1) % 4]!), kind: 'edge' })),
        { point: [c, y], kind: 'center' },
      ]
    }
    case 'circle':
      return [
        { point: [c, y], kind: 'center' },
        { point: [c + shape.r, y], kind: 'radius' },
      ]
    case 'ellipse':
      return [
        { point: [c, y], kind: 'center' },
        { point: [c + shape.rx, y], kind: 'radius' },
        { point: [c, y + shape.ry], kind: 'radius' },
      ]
    case 'polygon': {
      const verts = regularPolygonVertices(shape.r, shape.n, shape.angle ?? 0).map((p) => place(p, c, y))
      return [
        { point: [c, y], kind: 'center' },
        ...verts.map((point): ShapeHandle => ({ point, kind: 'vertex' })),
      ]
    }
    case 'slot': {
      // 中心（平移）+ 右端最远点（改直边 w，左端固定）+ 上边中点（改槽宽 d，下边固定）。
      const r = shape.d / 2
      const angle = shape.angle ?? 0
      const tips: Pt2[] = angle === 0
        ? [[c + shape.w / 2 + r, y], [c, y + r]]
        : ([[c + shape.w / 2 + r, y], [c, y + r]] as Pt2[]).map((p) => rotateAbout(p, [c, y], angle))
      return [
        { point: [c, y], kind: 'center' },
        { point: tips[0]!, kind: 'vertex' },
        { point: tips[1]!, kind: 'vertex' },
      ]
    }
    case 'roundedRect': {
      // 中心（平移）+ 4 个外框角（对角不动改 w/d，同 rect 语义）+ 右上圆角手柄（改 r）。
      const corners = rectCorners(shape.w, shape.d, c, y)
      const hw = shape.w / 2
      const hd = shape.d / 2
      return [
        { point: [c, y], kind: 'center' },
        ...corners.map((point): ShapeHandle => ({ point, kind: 'corner' })),
        // 圆角手柄落在右上圆角弧的 135° 处（r=0 时即外角）；拖它改圆角半径。
        {
          point: [c + hw - shape.r + (shape.r * Math.SQRT1_2) * -1, y + hd - shape.r + shape.r * Math.SQRT1_2],
          kind: 'radius',
        },
      ]
    }
    case 'trapezoid': {
      // 中心（平移）+ 4 个顶点（bottom-left → bottom-right → top-right → top-left）：
      // 拖顶角改高 + 对应底角（另一底角保持）；拖底角改高 + 对应底角（宽保持）。
      const a2 = shape.a2 ?? shape.a1
      const corners = trapezoidCorners(shape.w, shape.h, shape.a1, a2, c, y, shape.angle ?? 0)
      return [
        { point: [c, y], kind: 'center' },
        ...corners.map((point): ShapeHandle => ({ point, kind: 'vertex' })),
      ]
    }
    case 'line':
      return [
        { point: shape.from, kind: 'start' },
        { point: shape.to, kind: 'end' },
        { point: midpoint(shape.from, shape.to), kind: 'mid' },
      ]
    case 'arc': {
      const { mid, start, end } = arcPoints([shape.cx, shape.cy], shape.r, shape.a0, shape.a1, shape.ccw)
      return [
        { point: [shape.cx, shape.cy], kind: 'center' },
        { point: start, kind: 'start' },
        { point: end, kind: 'end' },
        { point: mid, kind: 'mid' },
      ]
    }
case 'bspline':
case 'bsplineInterp':
return shape.pts.map((pt): ShapeHandle => ({ point: [pt[0], pt[1]], kind: 'vertex' }))
    case 'polyline':
      // 逐顶点（拖第 k 个点 = 改折线第 k 个顶点，相邻两段跟着变）。
      return shape.pts.map((pt): ShapeHandle => ({ point: [pt[0], pt[1]], kind: 'vertex' }))
    case 'point':
      return [{ point: [shape.x, shape.y], kind: 'start' }]
    case 'circle3Point':
      return [
        { point: shape.a, kind: 'start' },
        { point: shape.b, kind: 'mid' },
        { point: shape.c, kind: 'end' },
      ]
    case 'arc3Point':
      return [
        { point: shape.a, kind: 'start' },
        { point: shape.b, kind: 'mid' },
        { point: shape.c, kind: 'end' },
      ]
    case 'ellipse3Point':
      return [
        { point: shape.a, kind: 'start' },
        { point: shape.b, kind: 'end' },
        { point: shape.c, kind: 'mid' },
      ]
    case 'arcSlot':
      return [
        { point: shape.a, kind: 'start' },
        { point: shape.b, kind: 'end' },
      ]
    case 'oblong':
      return [
        { point: shape.a, kind: 'start' },
        { point: shape.b, kind: 'end' },
      ]
    case 'hyperbola': {
      const a = shape.angle ?? 0
      const ca = Math.cos(a), sa = Math.sin(a)
      const s0x = shape.major * Math.cosh(shape.u0)
      const s0y = shape.minor * Math.sinh(shape.u0)
      const s1x = shape.major * Math.cosh(shape.u1)
      const s1y = shape.minor * Math.sinh(shape.u1)
      return [
        { point: [shape.cx, shape.cy], kind: 'center' },
        { point: [shape.cx + s0x * ca - s0y * sa, shape.cy + s0x * sa + s0y * ca], kind: 'start' },
        { point: [shape.cx + s1x * ca - s1y * sa, shape.cy + s1x * sa + s1y * ca], kind: 'end' },
      ]
    }
    case 'parabola': {
      const a = shape.angle ?? 0
      const ca = Math.cos(a), sa = Math.sin(a)
      const s0Along = (shape.u0 * shape.u0) / (4 * shape.focal)
      const s0Perp = shape.u0
      const s1Along = (shape.u1 * shape.u1) / (4 * shape.focal)
      const s1Perp = shape.u1
      return [
        { point: [shape.vx, shape.vy], kind: 'start' },
        { point: [shape.vx + s0Along * ca - s0Perp * sa, shape.vy + s0Along * sa + s0Perp * ca], kind: 'mid' },
        { point: [shape.vx + s1Along * ca - s1Perp * sa, shape.vy + s1Along * sa + s1Perp * ca], kind: 'end' },
      ]
    }
    case 'close':
      return []
  }
}

// ── 句柄引用解析（A4，2026-12-05）────────────────────────────────────────────
// 引用 = 可序列化的 `{ of: { shape, handle, index? } }`；解析点只有两处：
// `expandShapes`（`at` / `sites` → 坐标）与 `op.brep`（约束 `of`/`a`/`b` → tag 引用）。
// 两者都用**声明值**（求解前的初值坐标）——引用是"画到哪里"，不是"算出来在哪"。

/**
 * 按 tag 建形状索引（只认**显式** `tag`：引用由 builder 产生，builder 给每条图元
 * 显式分配 `g<N>`；手写字面量要引用别人，也请给它一个 `tag`）。
 */
function shapeIndexByTag(shapes: readonly SketchShape[]): Map<string, SketchShape> {
  const byTag = new Map<string, SketchShape>()
  for (const s of shapes) {
    const tag = 'tag' in s ? s.tag : undefined
    if (tag === undefined) continue
    const prev = byTag.get(tag)
    if (prev !== undefined && prev !== s) {
      throw new SketchShapeError(
        'E_SKETCHC_DUPLICATE_TAG',
        `two shapes share the tag "${tag}" — a handle reference ("${tag}.corner(0)") would be ambiguous`,
      )
    }
    byTag.set(tag, s)
  }
  return byTag
}

/**
 * 手柄引用的**坐标**（`at` / `sites` 用）：按 `shapeHandles` 过滤出同种手柄后取序号。
 *
 * 角序沿用 {@link rectCorners}：`rect` 的 `corner(0..3)` = 左下 → 右下 → 右上 → 左上
 * （数学坐标，y 向上；**不是**屏幕顺序）。
 *
 * @param shape - 被引用的形状（声明值）。
 * @param of - 引用本体。
 * @param where - 报错前缀（`circle.at`、`circle.sites[1]`）。
 * @returns 草图局部坐标。
 */
function handlePointOf(shape: SketchShape, of: ShapeHandleRef['of'], where: string): Pt2 {
  const handles = shapeHandles(shape).filter((h) => h.kind === of.handle)
  const index = of.index ?? 0
  if (!Number.isInteger(index) || index < 0 || index >= handles.length) {
    throw new SketchShapeError(
      'E_SKETCHC_HANDLE_BAD_INDEX',
      `${where}: ${shape.kind} has ${handles.length} "${of.handle}" handle(s) — index ${String(of.index ?? 0)} is out of range`,
    )
  }
  return handles[index]!.point
}

/**
 * 手柄引用的**元素引用**（约束 `of`/`a`/`b` 用）：点手柄（corner/vertex/radius）不是
 * 元素，不能当约束对象——显式拒绝，而不是拿它的坐标编一个点约束出来。
 *
 * `edge(k)` → 该形状第 k 条边的 geom tag（`rect`：左下→右下→右上→左上，与
 * `shapeHandles` 的 edge 序号同源）；`start`/`end`/`mid`/`center` → `{tag, at}`。
 *
 * @param shape - 被引用的形状。
 * @param shapeTag - 该形状的 tag。
 * @param of - 引用本体。
 * @param where - 报错前缀（`length.of`）。
 * @returns canonical {@link Ref}。
 */
function handleElementOf(shape: SketchShape, shapeTag: string, of: ShapeHandleRef['of'], where: string): Ref {
  const single = SINGLE_TAG_KINDS.has(shape.kind)
  const geomTag = (i: number): string => (single ? shapeTag : derivedTag(shapeTag, i))
  switch (of.handle) {
    case 'edge': {
      const index = of.index ?? 0
      if (!single && (!Number.isInteger(index) || index < 0 || index >= geomCountOfShape(shape))) {
        throw new SketchShapeError(
          'E_SKETCHC_HANDLE_BAD_INDEX',
          `${where}: ${shape.kind} has ${geomCountOfShape(shape)} edge(s) — index ${String(of.index ?? 0)} is out of range`,
        )
      }
      return single ? { tag: shapeTag } : { tag: geomTag(index) }
    }
    case 'start':
    case 'end':
    case 'mid':
    case 'center':
      return { tag: geomTag(0), at: of.handle }
    default:
      throw new SketchShapeError(
        'E_SKETCHC_HANDLE_NOT_AN_ELEMENT',
        `${where}: "${of.handle}" is a point handle, not an element — a constraint needs an element; ` +
          `use ${of.shape}.${of.handle}(${of.index ?? 0}) in at:/sites: instead`,
      )
  }
}

/**
 * 把一批约束里的句柄引用解析成 canonical {@link Ref}（字符串 tag 原样通过）。
 *
 * @param constraints - 调用方给的约束（`cad.createSketch({ constraints })`）。
 * @param shapes - 同一批归一后的语义图元（只按显式 `tag` 建索引）。
 * @returns 新数组：含引用的条目换成解析结果，其余条目原样。
 * @throws SketchShapeError 引用指向不存在的形状 / 越界手柄 / 点手柄当元素用。
 */
export function resolveConstraintRefs(
  constraints: readonly SketchConstraint[],
  shapes: readonly SketchShape[],
): SketchConstraint[] {
  const byTag = shapeIndexByTag(shapes)
  const one = (ref: Ref | ShapeHandleRef, where: string): Ref => {
    if (!isShapeHandleRef(ref)) return ref as Ref
    const shape = byTag.get(ref.of.shape)
    if (shape === undefined) {
      throw new SketchShapeError(
        'E_SKETCHC_REF_UNKNOWN_SHAPE',
        `${where}: no shape named "${ref.of.shape}" in this sketch — declare it (with that tag) before the constraint`,
      )
    }
    return handleElementOf(shape, ref.of.shape, ref.of, where)
  }
  return constraints.map((c) => {
    const raw = c as unknown as Record<string, unknown>
    if (!('of' in raw) && !('a' in raw) && !('b' in raw)) return c
    const next = { ...raw } as Record<string, unknown>
    if ('of' in raw) next.of = one(raw.of as Ref | ShapeHandleRef, `${String(raw.kind)}.of`)
    if ('a' in raw) next.a = one(raw.a as Ref | ShapeHandleRef, `${String(raw.kind)}.a`)
    if ('b' in raw) next.b = one(raw.b as Ref | ShapeHandleRef, `${String(raw.kind)}.b`)
    return next as unknown as SketchConstraint
  })
}

/** 拖动矩形的角：对角不动、这一角跟手（轴对齐，靠 H/V 形状约束维持）。 */
function dragRectCorner(shape: Extract<SketchShape, { kind: 'rect' }>, handle: number, to: Pt2): Extract<SketchShape, { kind: 'rect' }> {
  const [c, y] = shapeCenter(shape)
  const opposite = rectCorners(shape.w, shape.d, c, y)[(handle + 2) % 4]!
  const w = Math.abs(to[0] - opposite[0])
  const d = Math.abs(to[1] - opposite[1])
  if (w <= 0 || d <= 0) badParam(`rect drag collapsed the rectangle (w=${w}, d=${d})`)
  return { ...shape, w, d, cx: (to[0] + opposite[0]) / 2, cy: (to[1] + opposite[1]) / 2 }
}

/** 拖动矩形的边：那条边跟手、对边不动。 */
function dragRectEdge(shape: Extract<SketchShape, { kind: 'rect' }>, edge: number, to: Pt2): Extract<SketchShape, { kind: 'rect' }> {
  const [c, y] = shapeCenter(shape)
  switch (edge) {
    case 0: { // 底边（y = cy - d/2）
      const top = y + shape.d / 2
      const d = top - to[1]
      if (d <= 0) badParam(`rect bottom edge drag collapsed the height (d=${d})`)
      return { ...shape, d, cx: c, cy: (top + to[1]) / 2 }
    }
    case 2: { // 顶边
      const bottom = y - shape.d / 2
      const d = to[1] - bottom
      if (d <= 0) badParam(`rect top edge drag collapsed the height (d=${d})`)
      return { ...shape, d, cx: c, cy: (bottom + to[1]) / 2 }
    }
    case 1: { // 右边（x = cx + w/2）
      const left = c - shape.w / 2
      const w = to[0] - left
      if (w <= 0) badParam(`rect right edge drag collapsed the width (w=${w})`)
      return { ...shape, w, cx: (left + to[0]) / 2, cy: y }
    }
    default: { // 左边
      const right = c + shape.w / 2
      const w = right - to[0]
      if (w <= 0) badParam(`rect left edge drag collapsed the width (w=${w})`)
      return { ...shape, w, cx: (right + to[0]) / 2, cy: y }
    }
  }
}

/**
 * 拖动形状的某个手柄，返回**新的形状参数**（拖拽写回的唯一入口）。
 *
 * 语义：形状保持自己的形状语义——拖矩形的角，得到"对角不动、这一角跟手"的矩形；
 * 拖矩形某条边，得到"那条边移动"的矩形；拖中心，整体平移。宿主不需要任何形状数学。
 *
 * @param shape - 原形状。
 * @param handle - `shapeHandles(shape)` 的下标。
 * @param to - 目标点（草图局部坐标，已含吸附结果）。
 * @returns 写回后的形状。
 * @throws SketchShapeError 手柄越界 / 该形状不支持这种拖拽 / 拖成退化几何。
 */
export function dragShapeHandle(shape: SketchShape, handle: number, to: Pt2): SketchShape {
  const handles = shapeHandles(shape)
  const h = handles[handle]
  if (!h) {
    throw new SketchShapeError(
      'E_SKETCHC_SHAPE_EDIT_MISMATCH',
      `handle ${handle} out of range for ${shape.kind} (${handles.length} handles)`,
    )
  }
  const center = shapeCenter(shape)
  const [c, y] = center
  switch (shape.kind) {
    case 'rect': {
      if (h.kind === 'center') {
        return { ...shape, cx: to[0], cy: to[1] }
      }
      if (h.kind === 'corner') return dragRectCorner(shape, handle, to)
      return dragRectEdge(shape, handle - 4, to)
    }
    case 'circle': {
      if (h.kind === 'center') return { ...shape, cx: to[0], cy: to[1] }
      const r = Math.hypot(to[0] - center[0], to[1] - center[1])
      if (!(r > 0)) badParam('circle drag collapsed the radius to 0')
      return { ...shape, r }
    }
    case 'ellipse': {
      if (h.kind === 'center') return { ...shape, cx: to[0], cy: to[1] }
      if (handle === 1) {
        const rx = Math.abs(to[0] - center[0])
        if (!(rx > 0)) badParam('ellipse drag collapsed rx to 0')
        return { ...shape, rx }
      }
      const ry = Math.abs(to[1] - center[1])
      if (!(ry > 0)) badParam('ellipse drag collapsed ry to 0')
      return { ...shape, ry }
    }
    case 'polygon': {
      if (h.kind === 'center') return { ...shape, cx: to[0], cy: to[1] }
      const r = Math.hypot(to[0] - center[0], to[1] - center[1])
      if (!(r > 0)) badParam('polygon drag collapsed the circumradius to 0')
      const k = handle - 1
      let angle = Math.atan2(to[1] - center[1], to[0] - center[0]) - (k * 2 * Math.PI) / shape.n
      while (angle <= -Math.PI) angle += Math.PI * 2
      while (angle > Math.PI) angle -= Math.PI * 2
      return { ...shape, r, angle }
    }
    case 'slot': {
      // 0=center：平移；1=右端最远点：左端固定、改直边 w；2=上边中点：下边固定、改槽宽 d。
      if (h.kind === 'center') return { ...shape, cx: to[0], cy: to[1] }
      const rr = shape.d / 2
      const angle = shape.angle ?? 0
      if (angle !== 0) {
        // 斜槽：在**局部坐标系**（原点 = 当前中心、x 轴沿槽方向）里执行轴对齐语义，
        // 再把新中心转回全局 —— 拖拽行为与轴对齐槽一致（左端/下边固定）。
        const [lx, ly] = rotateAbout(to, [c, y], -angle)
        const l: Pt2 = [lx - c, ly - y] // 相对中心的局部坐标
        if (handle === 1) {
          const leftTip = -(shape.w / 2 + rr)
          const w = l[0] - leftTip - shape.d
          if (!(w > 0)) badParam('slot right tip drag collapsed the width to 0')
          const [gx, gy] = rotateAbout([(leftTip + l[0]) / 2, 0], [0, 0], angle)
          return { ...shape, w, cx: c + gx, cy: y + gy }
        }
        const bottom = -shape.d / 2
        const d = l[1] - bottom
        if (!(d > 0)) badParam('slot top tip drag collapsed the height to 0')
        const [gx, gy] = rotateAbout([0, (bottom + l[1]) / 2], [0, 0], angle)
        return { ...shape, d, cx: c + gx, cy: y + gy }
      }
      if (handle === 1) {
        const leftTip = c - shape.w / 2 - rr
        const w = to[0] - leftTip - shape.d
        if (!(w > 0)) badParam('slot right tip drag collapsed the width to 0')
        return { ...shape, w, cx: (leftTip + to[0]) / 2 }
      }
      const bottom = y - shape.d / 2
      const d = to[1] - bottom
      if (!(d > 0)) badParam('slot top tip drag collapsed the height to 0')
      return { ...shape, d, cy: (bottom + to[1]) / 2 }
    }
    case 'roundedRect': {
      // 0=center：平移；1-4=外框角：对角不动改 w/d（圆角半径保持，必要时钳进新框）；
      // 5=圆角手柄：半径 = 手柄到右上外角的距离，钳到 [0, min(w,d)/2]（拖出外角 = 贴外角 = 0）。
      if (h.kind === 'center') return { ...shape, cx: to[0], cy: to[1] }
      if (h.kind === 'corner') {
        // 圆角矩形拖外框角 = 矩形拖角同款语义（对角不动改 w/d），r 保持并钳进新框。
        const base = dragRectCorner({ kind: 'rect', w: shape.w, d: shape.d, cx: c, cy: y }, handle - 1, to)
        const r = Math.min(shape.r, base.w / 2, base.d / 2)
        return { ...shape, w: base.w, d: base.d, cx: base.cx, cy: base.cy, r }
      }
      const hw = shape.w / 2
      const hd = shape.d / 2
      const want = Math.min(c + hw - to[0], y + hd - to[1])
      // 下限 1e-3（expand 契约要求 r 为正；拖回/拖出外角 = 贴外角 ≈ 0）
      const r = Math.max(1e-3, Math.min(want, shape.w / 2, shape.d / 2))
      return { ...shape, r }
    }
    case 'trapezoid': {
      // 0=center：平移；1-4=顶点（bottom-left → bottom-right → top-right → top-left）：
      // 「对边不动、该角跟手」——拖顶角改高 + 对应底角（另一底角保持）；拖底角改高 +
      // 对应底角（宽保持）。退化（高或底角切距 ≤ 0）显式报错。
      if (h.kind === 'center') return { ...shape, cx: to[0], cy: to[1] }
      const a2 = shape.a2 ?? shape.a1
      const angle = shape.angle ?? 0
      if (angle !== 0) {
        // 斜梯形：在**局部坐标系**（原点 = 当前中心、底边沿局部 X）里执行「水平切距」
        // 语义（x 差只在局部 x 方向成立），再把新中心转回全局。
        const [lx, ly] = rotateAbout(to, [c, y], -angle)
        const l: Pt2 = [lx - c, ly - y] // 相对中心的局部坐标
        const cornersL = trapezoidCorners(shape.w, shape.h, shape.a1, a2)
        const bottomY = cornersL[0]![1]
        const topY = cornersL[3]![1]
        let hb: number
        let t: number
        let cxLocal: number
        let cyLocal: number
        if (handle === 1 || handle === 2) {
          hb = topY - l[1]
          t = handle === 1 ? cornersL[3]![0] - l[0] : l[0] - cornersL[2]![0]
          if (!(hb > 0)) badParam(`trapezoid bottom corner drag collapsed the height to ${hb}`)
          if (!(t > 0)) badParam(`trapezoid bottom corner drag collapsed the base angle to ${t}`)
          cxLocal = handle === 1 ? l[0] + shape.w / 2 : l[0] - shape.w / 2
          cyLocal = (topY + l[1]) / 2
        } else {
          hb = l[1] - bottomY
          t = handle === 3 ? shape.w / 2 - l[0] : l[0] + shape.w / 2
          if (!(hb > 0)) badParam(`trapezoid top corner drag collapsed the height to ${hb}`)
          if (!(t > 0)) badParam(`trapezoid top corner drag collapsed the base angle to ${t}`)
          cxLocal = 0
          cyLocal = (bottomY + l[1]) / 2
        }
        const a = Math.atan2(hb, t)
        const [gx, gy] = rotateAbout([cxLocal, cyLocal], [0, 0], angle)
        return {
          ...shape,
          h: hb,
          // 与轴对齐版同一语义：handle 1/4 改 a1（左底角/左上顶角），handle 2/3 改 a2。
          a1: handle === 2 || handle === 3 ? shape.a1 : a,
          a2: handle === 1 || handle === 4 ? a2 : a,
          cx: c + gx,
          cy: y + gy,
        }
      }
      const corners = trapezoidCorners(shape.w, shape.h, shape.a1, a2, c, y)
      const bottomY = corners[0]![1]
      const topY = corners[3]![1]
      if (handle === 1 || handle === 2) {
        const hb = topY - to[1]
        const t = handle === 1 ? corners[3]![0] - to[0] : to[0] - corners[2]![0]
        if (!(hb > 0)) badParam(`trapezoid bottom corner drag collapsed the height to ${hb}`)
        if (!(t > 0)) badParam(`trapezoid bottom corner drag collapsed the base angle to ${t}`)
        const a = Math.atan2(hb, t)
        const cx = handle === 1 ? to[0] + shape.w / 2 : to[0] - shape.w / 2
        return {
          ...shape,
          h: hb,
          a1: handle === 1 ? a : shape.a1,
          a2: handle === 1 ? shape.a2 ?? shape.a1 : a,
          cx,
          cy: (topY + to[1]) / 2,
        }
      }
      const hb = to[1] - bottomY
      const t = handle === 3 ? c + shape.w / 2 - to[0] : to[0] - (c - shape.w / 2)
      if (!(hb > 0)) badParam(`trapezoid top corner drag collapsed the height to ${hb}`)
      if (!(t > 0)) badParam(`trapezoid top corner drag collapsed the base angle to ${t}`)
      const a = Math.atan2(hb, t)
      return {
        ...shape,
        h: hb,
        a1: handle === 4 ? a : shape.a1,
        a2: handle === 3 ? a : shape.a2 ?? shape.a1,
        cx: c,
        cy: (bottomY + to[1]) / 2,
      }
    }
    case 'line': {
      if (h.kind === 'start') return { ...shape, from: [to[0], to[1]] }
      if (h.kind === 'end') return { ...shape, to: [to[0], to[1]] }
      // 中点 = 整体平移（保持长度与方向）。
      return { ...shape, from: translatePoint(shape.from, h.point, to), to: translatePoint(shape.to, h.point, to) }
    }
    case 'arc': {
      if (h.kind === 'center') return { ...shape, cx: to[0], cy: to[1] }
      const r = Math.hypot(to[0] - shape.cx, to[1] - shape.cy)
      if (!(r > 0)) badParam('arc drag collapsed the radius to 0')
      if (h.kind === 'mid') return { ...shape, r }
      const angle = Math.atan2(to[1] - shape.cy, to[0] - shape.cx)
      return h.kind === 'start' ? { ...shape, r, a0: angle } : { ...shape, r, a1: angle }
    }
case 'bspline': {
const pts = shape.pts.map((p, i) => (i === handle ? ([to[0], to[1]] as Pt2) : p))
return { ...shape, pts }
}
case 'bsplineInterp': {
const pts = shape.pts.map((p, i) => (i === handle ? ([to[0], to[1]] as Pt2) : p))
return { ...shape, pts }
}
    case 'polyline': {
      const pts = shape.pts.map((p, i) => (i === handle ? ([to[0], to[1]] as Pt2) : p))
      return { ...shape, pts }
    }
    case 'point':
      return { ...shape, x: to[0], y: to[1] }
    case 'circle3Point': {
      if (h.kind === 'start') return { ...shape, a: [to[0], to[1]] }
      if (h.kind === 'mid') return { ...shape, b: [to[0], to[1]] }
      if (h.kind === 'end') return { ...shape, c: [to[0], to[1]] }
      return editUnsupported(shape, 'handle')
    }
    case 'arc3Point': {
      if (h.kind === 'start') return { ...shape, a: [to[0], to[1]] }
      if (h.kind === 'mid') return { ...shape, b: [to[0], to[1]] }
      if (h.kind === 'end') return { ...shape, c: [to[0], to[1]] }
      return editUnsupported(shape, 'handle')
    }
    case 'ellipse3Point': {
      if (h.kind === 'start') return { ...shape, a: [to[0], to[1]] }
      if (h.kind === 'end') return { ...shape, b: [to[0], to[1]] }
      if (h.kind === 'mid') return { ...shape, c: [to[0], to[1]] }
      return editUnsupported(shape, 'handle')
    }
    case 'arcSlot': {
      if (h.kind === 'start') return { ...shape, a: [to[0], to[1]] }
      if (h.kind === 'end') return { ...shape, b: [to[0], to[1]] }
      return editUnsupported(shape, 'handle')
    }
    case 'oblong': {
      if (h.kind === 'start') return { ...shape, a: [to[0], to[1]] }
      if (h.kind === 'end') return { ...shape, b: [to[0], to[1]] }
      return editUnsupported(shape, 'handle')
    }
    case 'hyperbola': {
      if (h.kind === 'center') return { ...shape, cx: to[0], cy: to[1] }
      return editUnsupported(shape, 'handle')
    }
    case 'parabola': {
      if (h.kind === 'start') return { ...shape, vx: to[0], vy: to[1] }
      return editUnsupported(shape, 'handle')
    }
    case 'close':
      return editUnsupported(shape, 'handle')
  }
}

/** 宿主 UI 的「派生几何控制点」语义（与 3d_editor `sketch-draft.ts#ControlPointKind` 对齐）。 */
export type GeomControl = 'start' | 'end' | 'mid' | 'center' | 'radius'

/**
 * 把「派生几何上的某个控制点」翻译成形状手柄下标——宿主不知道任何形状数学，
 * 只做 `tag → 形状 + 形状内几何下标` 的查表。
 *
 * 罐头形状的派生几何顺序与展开一致（见 `expandShapes` 注释）：
 * - `rect` / `roundedRect` 的线：第 k 条线 = 角 k → 角 k+1（`start`/`end`/`mid` 一一对应）；
 * - 其余罐头形状的切线点/圆心等控制点与形状定义参数不是一一对应（拖它意味着改哪个
 *   参数并不唯一），本版本显式报不支持——宁可拖不动，也不静默变形。
 *
 * @param shape - 该几何所属的形状。
 * @param geomIndexInShape - 该几何在形状展开结果里的下标。
 * @param control - 控制点语义。
 * @returns `shapeHandles(shape)` 的下标。
 * @throws SketchShapeError 该组合不支持拖拽。
 */
export function handleForGeomControl(
  shape: SketchShape,
  geomIndexInShape: number,
  control: GeomControl,
): number {
  const corners = (): number => {
    if (control === 'mid') return 4 + geomIndexInShape
    return control === 'start' ? geomIndexInShape : (geomIndexInShape + 1) % 4
  }
  switch (shape.kind) {
    case 'rect':
      return corners()
    case 'roundedRect':
      // 弧的切点/圆心与形状定义参数不是一一对应（拖它意味着改 w/d/r 并不唯一）；
      // 直边虽然有序，但拖动会牵动圆角——v1 只给中心手柄（`shapeHandles`）。
      return editUnsupported(shape, `${control} handle`)
    case 'polygon':
      if (control === 'mid') return editUnsupported(shape, 'mid on an edge')
      return control === 'start' ? 1 + geomIndexInShape : 1 + ((geomIndexInShape + 1) % shape.n)
    case 'line':
      return control === 'start' ? 0 : control === 'end' ? 1 : 2
    case 'polyline':
      // 第 k 段 = 顶点 k → 顶点 k+1；段中点的「拖动」语义不唯一（改哪段没说），不支持。
      if (control === 'mid') return editUnsupported(shape, 'mid on a polyline segment')
      return control === 'start' ? geomIndexInShape : geomIndexInShape + 1
    case 'arc':
      switch (control) {
        case 'center': return 0
        case 'start': return 1
        case 'end': return 2
        case 'mid': return 3
        default: return editUnsupported(shape, `${control} on an arc`)
      }
    case 'circle':
      return control === 'center' ? 0 : 1
    case 'point':
      return 0
case 'bspline':
case 'bsplineInterp':
return editUnsupported(shape, `${control} (bspline 用 shapeHandles 直接取控制点)`)
    case 'ellipse':
    case 'slot':
    case 'trapezoid':
    case 'circle3Point':
    case 'arc3Point':
    case 'ellipse3Point':
    case 'arcSlot':
    case 'oblong':
    case 'hyperbola':
    case 'parabola':
    case 'close':
      return editUnsupported(shape, `${control} handle`)
  }
}

/**
 * 形状的自带约束里引用了哪些 tag（宿主删形状时用来级联清理自己的约束）。
 * @param constraint - 待提取引用的约束。type:SketchConstraint required:true
 * @returns string[] 约束值里出现的全部 tag（可能为空数组）。
 */
export function refsOfConstraint(constraint: SketchConstraint): string[] {
  const out: string[] = []
  for (const value of Object.values(constraint)) {
    const ref = value as Ref | undefined
    if (ref && typeof ref === 'object' && 'tag' in ref && typeof ref.tag === 'string') out.push(ref.tag)
  }
  return out
}
