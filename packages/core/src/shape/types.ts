/**
 * Shape 类型定义 — cad（BREP）与 cad_mesh（网格）共享的纯数据几何载荷
 *
 * 分面澄清：`cad` 命名空间只支持 BREP，不支持 mesh；mesh 在独立的 `cad_mesh`
 * 命名空间，且 mesh 完全不支持拓扑（没有 face/edge/vertex 拓扑、没有 EntityRef/拓扑表），
 * 只有 BREP 面支持拓扑。下文提到的“双链路”仅指共享载荷字段的历史叫法，不是 `cad`
 * 内可切换的执行路径。
 *
 * 设计原则（§5.1）：
 * - 全部纯数据：输入输出是 ManifoldMeshData 或 JSON 值，不碰 THREE 场景、不读 store
 * - 不可变：每个 API 返回新几何，不修改输入
 * - 坐标系：右手系 +Z 向上、毫米、角度默认弧度（脚本显式 `DEGREE(...)` 或 `*Deg` 字段表示度）
 * - 坐标空间：所有 API 输入/输出均为**世界空间** ManifoldMeshData
 *   （局部↔世界变换由执行器负责，mesh 不感知 mesh.matrixWorld）
 *
 * P1 阶段 Shape = ManifoldMeshData（无 worker）。
 * P3+ 阶段 Shape 将变为 worker 内 Manifold 对象的句柄。
 */

import type { PbrAppearance } from '../api/appearance'
import type { ShapeMeta } from '../api/meta'
import type { PmiSet } from '../api/pmi/types'
import { resolveAnglePair as resolveAnglePairImpl, type AnglePair } from '../units'

// ── 基础类型 ──

/** 三维坐标 / RGB 颜色元组（分量 sRGB 0–1）。 */
/**
 * 装配节点单轴旋转：`angleDeg`（度）与 `angleRad`（弧度）双输入互斥，旧裸名 `angle` 已删除。
 * 由 `resolveAnglePair(rotate, 'angle')` 统一归一为弧度。
 */
export type RotateTransform = AnglePair<'angle', { axis?: Vec3 }>

/** 装配节点位姿（平移 + 单轴旋转 + 可选 3×4 矩阵）。 */
export interface ShapeTransform {
  translate?: Vec3
  rotate?: RotateTransform
  matrix?: number[]
}

/** MeshShape 的位姿字段形态，与 {@link ShapeTransform} 等价。 */
export type MeshTransform = ShapeTransform

/**
 * 解析旋转字段为弧度；`angleDeg` / `angleRad` 互斥，旧裸名 `angle` 显式失败。
 *
 * @param rotate - 旋转字段对象。
 * @param label - 错误消息中的字段标签。
 * @returns 归一后的旋转角（弧度）。
 */
export function resolveRotateRadians(rotate: RotateTransform, label = 'rotate'): number {
  return resolveAnglePairImpl(rotate, 'angle', { required: true, label })!
}

/** 三维向量 `[x, y, z]`。 */
export type Vec3 = [number, number, number]

/**
 * A JSON-serializable value: scalar, null, array, or plain object.
 */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [k: string]: JsonValue }

// ── Shape ──

/**
 * Shape 上的内部挂载槽键：BREP 三角化原始结果（含 faceGroups）。
 *
 * 用 **Symbol** 作键，因此：
 * - 对象展开 `{...shape}` 随行（own enumerable symbol 被 CopyDataProperties 复制），
 *   所以 `solid(mesh)` 的 `{...mesh, kind}` 天然带上本槽；
 * - `JSON.stringify` 忽略 symbol 键 → 不进 `.faijs`、不进任何 JSON；
 * - `structuredClone` / worker `postMessage` 不传输 symbol 键 → 不跨宿主；
 * - `Object.keys` / `for...in` 看不到它。
 *
 * 用途（规则 1「一份 mesh」）：runtime 用**显示 mesh 的这份三角化结果**构建拓扑，
 * 而不是对同一 solid 再 `meshShape` 一次——二次调用一旦参数（如 `segments`）或
 * 内核版本不同，拓扑面行的三角形区间就会与显示 mesh 错位（历史缺陷 D2/D3）。
 * 宿主不得读取本槽，它只服务于同一个执行内 runtime 的拓扑构建。
 */
export const BREP_TESS = Symbol('faijs.brepTess')

/**
 * Shape 上的内部挂载槽键：**延迟三角化描述符**（`tessellationTiming:'defer'` 时由
 * BREP op 挂载，方案 2026-10-21-weapp-tessellation-defer-plan §2）。
 *
 * 槽值 = `{ kernel, solid, linearDeflection, angularDeflection }`——待物化的 BREP
 * solid 与**创建时记录的三角化参数**。runtime 在结果收尾（collectDirectResult）或
 * 按需访问（getCachedOutput / mesh 链分派 / topoMode:'brep'）时用**这份参数**调
 * `kernel.meshShape` 物化：写 positions/indices + `BREP_TESS` + `meshShapeCache`，
 * 并删除本槽（幂等）。参数与 eager 路径完全相同 ⇒ 拓扑 mesh 与显示 mesh 同源。
 *
 * 与 {@link BREP_TESS} 同款 Symbol 键特性：随对象展开、不进 JSON/structuredClone。
 * 中间产物（非终端）永不物化，本槽随 shape 一起 GC。
 */
export const BREP_LAZY_TESS = Symbol('faijs.brepLazyTess')

/**
 * Shape 上的内部挂载槽键：**句柄显示模式延迟描述符**（`displayMeshMode:'handle'` 时由
 * BREP op 挂载）。槽值 = `{ solid, linearDeflection, angularDeflection }`，由 runtime 在
 * 收尾/按需物化时经 `KernelMeshHandlePort.meshShapeHandle` 取得 `KernelHandle` 并写入
 * `shape.mesh`，不生成任何 JS 三角化数组。物化后删除本槽（幂等）。
 */
export const BREP_HANDLE_TESS = Symbol('faijs.brepHandleTess')

/**
 * Shape 上的内部挂载槽键：**派生显示 crosswalk**（handle 显示模式下由 runtime
 * `getDisplayCrosswalk(shape)` 首次构建并缓存，绑定 `(mesh.id, mesh.generation)`；
 * 换 mesh 后重建）。仅在内存中存在，不进 JSON/structuredClone。
 */
export const DISPLAY_CROSSWALK = Symbol('faijs.displayCrosswalk')

/**
 * Shape 上的内部挂载槽键：**作者叶子网格标记**（OpenSCAD 布尔操作数闭合性校验用，
 * 方案 2026-10-28-boolean-operand-validation v2 §4.1）。
 *
 * 语义：置位表示该 Shape 的 mesh 是「作者写出来的叶子网格」——即 OpenSCAD 里
 * `polyhedron` / `import` / 挤出产物 / 3D 原语这类 **PolySet**。CGAL 的闭合性校验
 * **只**发生在 PolySet→Nef 这一跳，Nef→Nef 不再校验；因此布尔产物（`cad.union` 等
 * 的输出）一律**不**带本标记，布尔运算也只对带标记的操作数做闭合性判定。
 *
 * 打标记的两个落点：库（ext）产物经 `api/internal/compat-op.ts#adoptOut` 时按 op 名
 * 白名单置位（这是所有库产物的唯一出口）。
 *
 * 与 {@link BREP_TESS} 同款 Symbol 键特性：随对象展开、不进 JSON/structuredClone。
 * **序列化丢失时退化为"未标记" ⇒ 不校验**，方向是 fail-safe（保持现状）。
 */
export const AUTHORED_LEAF = Symbol('faijs.authoredLeaf')

/**
 * A Shape — the shared payload for `cad` BREP shapes and `cad_mesh` mesh shapes.
 *
 * Topology exists only on BREP shapes in `cad`; `cad_mesh` shapes carry no
 * topology at all (no faces/edges/vertices, no EntityRef, no topology tables).
 * `faceRanges` on a mesh shape is a display triangle grouping, not topology.
 *
 * Shape is defined directly in mesh/types.ts rather than re-exported from
 * ops/types.ts; ops/types.ts imports it from here, removing the type cycle.
 *
 * 外观（PBR）：`appearance` 为可选数据字段（设计文档 2026-10-05 v2 §4.2），
 * 共享载荷自解释、可序列化；外观设置是 Shape **方法**（非 op，见
 * `api/appearance.ts` 的 `ShapeAppearanceMethods` / `attachAppearanceMethods`），
 * 方法只挂载在产物构造点（solid/curve）返回的实例上，基础 Shape 保持纯数据
 * 契约——因此本接口**不** extends 方法接口，`isMeshShape` 鸭子判定不受影响。
 */
export interface Shape {
  /** Handle-mode terminal shapes carry 0-length positions and bind display mesh via `mesh` instead. */
  positions: Float32Array
  indices: Uint32Array
  /** Per-vertex normals (x, y, z interleaved), length = positions.length. Optional; derived via creased-normals when absent. */
  normals?: Float32Array
  /** Display mesh handle binding for handle-mode terminal parts (no JS mesh arrays). */
  mesh?: import('../cad-runtime/kernel-mesh-handles').KernelHandle
  /** 可选：形状级外观（mesh/brep 双链路产物自解释；worker 序列化保留字段、不保留方法）。 */
  appearance?: PbrAppearance
  /** Phase 2：面级外观分组 [三角形起始, 数量, 外观]；存在时优先于 appearance 作为未分组默认。 */
  materialGroups?: Array<{ start: number; count: number; appearance: PbrAppearance }>
  /** Phase 2：顶点颜色（3MF colorgroup / 面级 mesh 链），sRGB 0–1，长度 = positions 长度。 */
  vertexColors?: Float32Array
  /**
   * 零件级说明性元数据（设计文档 2026-10-05-meta §4.3）：名称/描述/料号/自定义
   * 键值，随 Shape 走 mesh/brep 双链路、JSON 可序列化。设置方法是 Shape 实例
   * 方法（非 op，见 `api/meta.ts` 的 `ShapeMetaMethods` / `attachMetaMethods`），
   * 方法只挂载在产物构造点（solid/curve）返回的实例上，基础 Shape 保持纯数据
   * 契约——因此本接口**不** extends 方法接口，`isMeshShape` 鸭子判定不受影响。
   */
  meta?: ShapeMeta
  /**
   * PMI (Product Manufacturing Information) 标注集合——引擎无关、JSON 可序列化、
   * 随 Shape 走 mesh/brep 双链路。设置方法是 Shape 实例方法（非 op，见
   * `api/pmi/methods.ts` 的 `ShapePmiMethods` / `attachPmiMethods`），方法只挂载
   * 在产物构造点（solid/curve）返回的实例上，基础 Shape 保持纯数据契约——因此本
   * 接口**不** extends 方法接口，`isMeshShape` 鸭子判定不受影响。
   */
  pmi?: PmiSet
  /**
   * 装配节点位姿（方案 2026-10-08 §2.1「装配模型 = 节点属性，单一真源」）：节点
   * **相对其父**的位置/姿态。可选、纯数据、JSON 可序列化——与 `appearance` /
   * `meta` 同为**字段**而非方法，随 Shape 一起过 worker 序列化与 `structuredClone`
   * （`isMeshShape` 鸭子判定不看本字段）。装配层级就是 Shape / CompoundShape
   * 自身的 `children` + 本字段，**没有**平行的装配树。
   *
   * 取值形态（三种等价书写，均为可序列化纯数据）：`translate` 平移；`rotate`
   * 单一轴角（角度双输入 `angleDeg` / `angleRad` 互斥，旧裸名 `angle` 已删除；`axis` 为轴向量）；`matrix` 3×4
   * 行主序 12 元组——即 3MF `<component transform>` 与 XCAF location 的直接形态。
   * 三者的复合顺序与形态间优先级由读侧实现固定（§5 第 4、5 步），本字段只定
   * 义取值形态。
   *
   * 写入方两个、写回同一字段：导入侧（XCAF location / 3MF component transform）
   * 与求解侧（`AssemblyTransform[]`）。导出侧**只读**它：STL 顶点烘焙、3MF
   * `<component transform>`、STEP XCAF location（§2.1 映射表）。分量刻度与
   * `positions` 同（基准单位），换算到声明单位由写出器成对完成（§2.1）。
   *
   * 阶段说明：本字段随 §5 第 3 步引入；写出器在 §5 第 4（3MF components）、第 5
   * （导入归一 / STL 烘焙）步之前不消费它（`export-model.test.ts` 用「带与不带
   * `transform` 的导出字节相等」钉住这一当前事实，届时翻转）。
   */
  transform?: ShapeTransform
  /**
   * 面结构元数据：面序号 → 三角形区间 [start, count)（start/count 为三角形索引，
   * 对应 positions/indices 焊接后的三角形序列）。仅参数化 primitives 构造时记录
   * （面结构构造时已知、三角形顺序固定）；manifold 布尔/组合/导入后无 CAD 面
   * 概念，本字段不存在。`setFaceColor`/`setFaceMaterial` 依赖本字段把面序号映射
   * 到三角形区间并写入 materialGroups。
   */
  faceRanges?: Array<{ start: number; count: number }>
  /**
   * @internal 见 {@link BREP_TESS}：BREP 三角化原始结果（含 faceGroups）的挂载槽。
   * 仅 runtime 在同一个执行内消费（构建拓扑），宿主禁读、禁写、禁持久化。
   */
  [BREP_TESS]?: unknown
  /**
   * @internal 见 {@link BREP_LAZY_TESS}：延迟三角化描述符挂载槽（'defer' 模式下
   * BREP op 产出空 mesh + 本槽；物化后删除）。仅 runtime 消费，宿主禁读。
   */
  [BREP_LAZY_TESS]?: unknown
  /**
   * @internal 见 {@link BREP_HANDLE_TESS}：句柄显示模式延迟描述符挂载槽（物化后删除）。
   */
  [BREP_HANDLE_TESS]?: unknown
  /**
   * @internal 见 {@link DISPLAY_CROSSWALK}：派生显示 crosswalk 挂载槽。
   */
  [DISPLAY_CROSSWALK]?: unknown
  /**
   * @internal 见 {@link AUTHORED_LEAF}：作者叶子网格标记（复刻 CGAL 的
   * PolySet→Nef 校验边界）。仅 `api/boolean` 在 OpenSCAD 语义模式下消费；
   * 宿主禁读禁写；序列化丢失 ⇒ 按未标记处理（不校验）。
   */
  [AUTHORED_LEAF]?: true
}

/**
 * Structural guard: returns true when the value looks like a mesh Shape
 * (duck-typed via positions/indices, with no requirements on third-party
 * types).
 *
 * Per the keep-syntax design, hosts use this guard to distinguish mesh Shapes
 * from compounds when consuming ExecutionResult.outputs, in the same style as
 * the runtime-internal isShapeLike.
 * @param v - the value to test.
 * @returns true when the value is a mesh Shape.
 */
export function isMeshShape(v: unknown): v is Shape {
  return !!v && typeof v === 'object' && 'positions' in v && 'indices' in v
}

// ── 创建参数 ──

/** Default radial segment count used for rounded geometry. */
export const NRAD_DEFAULT = 64
/** Minimum allowed radial segment count. */
export const NRAD_MIN = 3
/** Maximum allowed radial segment count. */
export const NRAD_MAX = 128

/**
 * Clamp an nRad value into the legal range [NRAD_MIN, NRAD_MAX], rounding to
 * the nearest integer; undefined falls back to NRAD_DEFAULT.
 * @param n - the requested radial segment count, or undefined.
 * @returns the clamped radial segment count.
 */
export function clampNRad(n: number | undefined): number {
  if (n === undefined) return NRAD_DEFAULT
  return Math.max(NRAD_MIN, Math.min(NRAD_MAX, Math.round(n)))
}

/**
 * Parameters for creating a box (`box(width, depth, height, { pnt?, segments? })`).
 *
 * Placement follows FreeCAD `Part.makeBox(length, width, height, pnt)`: `pnt` is the
 * **min corner**. Bare call spans `0..width / 0..depth / 0..height`; both geometry
 * chains (brep and mesh) produce the same vertex coordinates.
 *
 * To center a part or put it on a face, build it here and move it with `cad.alignTo`.
 */
export interface BoxParams {
  /** Side length along X (mm). */
  width: number
  /** Side length along Y (mm). */
  depth: number
  /** Side length along Z (mm). */
  height: number
  /** Origin of the box: the min corner (mm). Default `[0,0,0]`. */
  pnt?: Vec3
  /** @deprecated Use `pnt` — same value, same meaning. */
  at?: Vec3
  /** Tessellation segment count (box: affects only brep/mesh tessellation, not topology). */
  segments?: number
  /** Internal historical alias for `segments` (accepted by clampNRad, §5.1). */
  nRad?: number
}

/** Parameters for creating a sphere (`sphere(radius, { pnt?, segments? })`). */
export interface SphereParams {
  radius: number
  /** Origin of the sphere: its center (mm). Default `[0,0,0]`. */
  pnt?: Vec3
  /** @deprecated Use `pnt` — same value, same meaning. */
  center?: Vec3
  segments?: number
  nRad?: number
}

/** Parameters for creating a cylinder (`cylinder(radius, height, { pnt?, segments? })`). */
export interface CylinderParams {
  /** Radius (mm). */
  radius: number
  /** Height along +Z (mm). */
  height: number
  /** Origin of the cylinder: the **base circle center** (mm). Default `[0,0,0]`, so a bare cylinder spans `±r, ±r, 0..h`. */
  pnt?: Vec3
  /** Extrusion axis direction from the base circle (default `[0,0,1]`). */
  dir?: Vec3
  /** @deprecated Use `pnt` — same value, same meaning. */
  at?: Vec3
  /** Tessellation segment count (cylinder: affects only tessellation, not topology). */
  segments?: number
  /** Internal historical alias for `segments` (accepted by clampNRad, §5.1). */
  nRad?: number
}

/** Parameters for creating a cone (or a truncated cone). */
export interface ConeParams {
  /** Radius at the base (mm). */
  radiusBottom: number
  /** Radius at the top (mm); 0 for a pointed cone, === radiusBottom for a cylinder. */
  radiusTop: number
  /** Height along +Z (mm). */
  height: number
  /** Origin of the cone: the **base circle center** (mm). Default `[0,0,0]`. */
  pnt?: Vec3
  /** Extrusion axis direction from the base circle (default `[0,0,1]`). */
  dir?: Vec3
  /** @deprecated Use `pnt` — same value, same meaning. */
  at?: Vec3
  /** Tessellation segment count (cone: affects only tessellation, not topology). */
  segments?: number
  /** Internal historical alias for `segments` (accepted by clampNRad, §5.1). */
  nRad?: number
}

/**
 * Parameters for creating a wedge (trapezoidal prism).
 */
export type WedgeParams = AnglePair<'angle', {
  /** Width of the base edge (mm), along the Y axis. */
  width: number
  /** Height of the trapezoid (mm), along the Z axis. */
  height: number
  /** Total extrusion length (mm), along the X axis. */
  length: number
  center?: Vec3
  /** Radial resolution (does not conflict with `angleRad` — different base). */
  nRad?: number
}>

/** Parameters for creating 3D text. */
export interface TextParams {
  text: string
  size: number
  depth: number
}

/** Parameters for extruding an SVG into a solid. */
export interface SvgExtrudeParams {
  svg: string
  depth: number
  targetLongSide: number
  naturalWidth?: number
  naturalHeight?: number
}

/** Parameters for building a solid from an SDF (signed distance function). */
export interface SdfParams {
  code: string
  box?: [Vec3, Vec3]
  resolution?: number
  params?: Record<string, number>
}

// ── 变换参数 ──

/** Parameters for translating a shape. */
export interface TranslateParams {
  offset: Vec3
}

/** Parameters for rotating a shape. */
export interface RotateParams {
  angles: Vec3
  pivot?: Vec3
}

/** Parameters for scaling a shape. */
export interface ScaleParams {
  factor: number | Vec3
}

// ── 布尔参数 ──

/** Kinds of binary boolean operations. */
export type BooleanOperation = 'union' | 'subtract' | 'intersect'

// ── 分割参数 ──

/** A cutting plane defined by a unit normal and a signed offset. */
export interface SplitPlane {
  normal: Vec3
  offset: number
}

/** Parameters for a dovetail split, including the cutting plane setup. */
export interface DovetailSplitParams {
  plane: SplitPlane
  planeCenter: Vec3
  widthDir: Vec3
  bboxWidthOnWidthDir: number
  groove: AnglePair<'flapsAngle', {
    depth: number
    depthTolerance: number
    width: number
    widthTolerance: number
  }>
}

/** Parameters for a dowel-pin split, including the cutting plane setup. */
export interface DowelSplitParams {
  plane: SplitPlane
  planeCenter: Vec3
  widthDir: Vec3
  dowel: {
    diameter: number
    diameterTolerance: number
    height: number
    heightTolerance: number
  }
  selectedSections?: number[] | null
}

/** Parameters for a straight-tenon split, including the cutting plane setup. */
export interface TenonSplitParams {
  plane: SplitPlane
  planeCenter: Vec3
  widthDir: Vec3
  tenon: {
    sideLength: number
    sideLengthTolerance: number
    height: number
    heightTolerance: number
  }
  selectedSections?: number[] | null
}

/** Result of a joinery split: the two halves plus the cut-out wedge. */
export interface SplitResult {
  front: Shape
  back: Shape
  wedge: Shape | null
}

// ── 钻孔参数 ──

/** Parameters for drilling a hole. */
export interface DrillParams {
  diameter: number
  depth?: number
  type: 'through' | 'blind'
  position: Vec3
  direction: Vec3
  faceNormal: Vec3
  tolerance?: number
  holeType?: 'simple' | 'screw' | 'tapped'
  screwSystem?: string
  screwSpecIdx?: number
  screwThread?: string
  screwHead?: string
  /** 有效螺纹深度（mm）。仅 `tapped` / `screw` 使用；0 或缺省 = 与孔深相同。 */
  threadDepth?: number
  /** 螺纹公差等级（如 '6H'）。仅标注用。 */
  threadClass?: string
}

// ── 拉伸参数 ──

/** Parameters for extruding a face bounded by a plane. */
export interface ExtrudeParams {
  normal: Vec3
  planeDistance: number
  length: number
  mode?: 'centered' | 'forward' | 'backward'
}

// ── 滚花参数 ──

/** Parameters for applying a knurl texture to a face. */
export interface KnurlParams {
  face: {
    center: Vec3
    normal: Vec3
  }
  knurlTextureHeight: number
  knurlInvertDisplacement: boolean
  knurlRefineLength: number
  knurlScaleU: number
  knurlScaleV: number
  knurlMappingMode: number
}

// ── 查询结果 ──

/** Axis-aligned bounding box in world space. */
export interface BoundingBox {
  min: Vec3
  max: Vec3
}

/** Description of a face on a shape: center, normal and area. */
export interface FaceDescriptor {
  center: Vec3
  normal: Vec3
  area: number
}
