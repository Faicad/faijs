/**
 * faijs-extra compound — group/assembly 库函数（compound Shape + AssemblyBehavior）
 *
 *
 * 从 src/ops/assemble.ts 迁出并改写为 op 形态：
 * - `group(params)` → compound Shape（kind='compound'，children 为成员 Shape 引用）
 * - `assembly(params)` → compound Shape + AssemblyBehavior（约束列表 + solve 方法）
 * - 装配求解（P1 起）委派 api/assembly/（chain-solver 内核）：
 *   do_assemble/solve 触发求解 → 引擎应用
 *   （mesh 顶点烘焙 + BREP 刚体变换 + 下游传播）。
 *   P2-f5：旧装配算法与自有四元数实现已删除，求解全链路走 api/assembly。
 *
 * compound 自身无独立 mesh——几何由 children 承载，意义是结构（层级）。
 * do_assemble 编译为 `await ctx.<asm>.do_assemble()`：调用 compound 的求解方法，
 * 对约束定位的成员施加装配变换（mesh 顶点烘焙 + BREP 刚体变换 + 下游传播）。
 */

import type { Shape } from '../../shape/types'
import { compound as makeCompound, ensureSlot, isCompoundLike, isShape, type CompoundShape } from '../../shape'
import { keep, nameOf, setPendingAssemblyTransforms, setPendingAssemblyKinematics, type AssemblyTransform } from '../../runtime-state'
import { solveAssemblyAndKinematics, type AssemblySolveResult } from '../../api/assembly/solve'
import { validateConstraints } from '../../api/assembly/validate'
import { buildKinematicTree, type JointSpec } from '../../api/assembly/joints'
import type { AssemblyConstraint } from '../../api/assembly/types'
import type { SolverStyle } from '../../api/assembly/solvers/types'

// ── 参数类型（keep-syntax 设计 §2.5：成员保留由函数体 keep() 显式声明，不再靠类型标注） ──

/** Parameters for the `group` op function: an optional name and ordered members. */
export interface GroupParams {
  name?: string
  /** Compound members: read-only references, never mutated by group/assembly. */
  members?: Shape[]
  memberNames?: string[]
}

/** Parameters for the `assembly` op function: group params plus assembly constraints. */
export interface AssemblyParams extends GroupParams {
  constraints?: AssemblyConstraint[]
  /** P3：运动副声明（可选；parent/child 必须是 members 里的名字）。 */
  joints?: JointSpec[]
  /** P3：驱动值覆盖（键 = child 成员名；值 = 主 DOF 数值或多 DOF 数组）。 */
  drive?: Record<string, number | number[]>
  /** cq-compat：成员颜色（sRGB 0..1），导出 STEP 时写入 XCAF。 */
  memberColors?: Record<string, [number, number, number]>
  /** P1：求解风格。'chain'（默认，链式拓扑解析）| 'global'（CadQuery 兼容全局最小二乘）。 */
  solver?: SolverStyle
}

// ── 约束类型（P1 起定义收口在 api/assembly/types，此处 re-export 保持既有导出面） ──

export type {
  AssemblyConstraint,
  FaceMateConstraint,
  FaceMateFace,
  EntityRef,
  FaceRef,
  EdgeRef,
  MateConstraint,
  AlignConstraint,
  CoincidentConstraint,
  ConcentricConstraint,
  DistanceConstraint,
  AngleConstraint,
  ParallelConstraint,
  PerpendicularConstraint,
  FixedConstraint,
  FixedPointConstraint,
  FixedAxisConstraint,
  FixedRotationConstraint,
  StructuralConstraint,
  AssemblyVec3,
} from '../../api/assembly/types'
export type { AssemblySolveResult } from '../../api/assembly/solve'

// ── 求解器 ──
// P2-f5：旧装配算法与自有四元数实现已整体删除——旋转计算一律走
// brepjs utils/quaternion.ts，输出经 api/assembly/pose.ts fromBrepjsQuat 重排。
// （utils/quaternion.ts 已内化为第一方代码，函数名保留历史来源标识。）

// 应用变换（mesh 顶点烘焙）下沉到引擎侧 src/mesh/rigid-transform.ts（E-b：
// 引擎不得 import api/compound；公共 API 经本 re-export 保持）。
export { applyTransform } from '../../mesh/rigid-transform'

// ── AssemblyBehavior ──

/** Behavior attached to an assembly compound: its members, constraints, and solver. */
export interface AssemblyBehavior {
  /**
   * F3：声明来源判别符（`group` → 'group'，`assembly` → 'assembly'）。
   * `ExecutionResult.assemblies` 只收 'assembly'——group 无约束/关节，进装配声明面
   * 会让消费方（animation 宿主）对空约束集求解并撞欠定诊断。历史 behavior 无此字段
   * （旧持久化 compound）→ 视为非 assembly 声明。
   */
  kind?: 'group' | 'assembly'
  name?: string
  memberNames: string[]
  constraints: AssemblyConstraint[]
  /** P3：运动副声明（无 joints 时为空数组）。 */
  joints?: JointSpec[]
  /** P3：驱动值覆盖（键 = child 成员名；缺省 undefined = 用 joint 存储值）。 */
  drive?: Record<string, number | number[]>
  /** cq-compat：成员颜色（sRGB 0..1）。 */
  memberColors?: Record<string, [number, number, number]>
  /** P1：求解风格。 */
  solver?: SolverStyle
  /** 只求解（P6）：返回"成员下标 → 变换"列表。不改写入参、不传播；可重复调用（幂等）。 */
  solve(): AssemblyTransform[]
  /** 只求解并带诊断量（P1）：transforms + dof/converged/unsupported（方案 P1⑤）；P3 增 kinematics/warnings。 */
  solveDetailed(): AssemblySolveResult
}

/**
 * F3：装配声明的**宿主消费形态**（`ExecutionResult.assemblies` 的元素，2026-10-15）。
 *
 * = AssemblyBehavior 的声明字段（去掉 solve/solveDetailed 方法）+ CompoundShape 引用。
 * 存在的理由：约束/关节声明此前只活在 compound 的 behavior 槽里，而 `getSlot` 未公开
 * 导出——宿主持不到声明，只能在 outputs 里逆结构。本类型把声明面提到 ExecutionResult
 * 一级字段，宿主据此在**自己的侧**做纯求解（禁烘焙：不调 asm.solve()/do_assemble()，
 * 不触发 applyPendingAssemblyTransforms），位姿只以 transform 数据在宿主侧流动。
 */
export interface AssemblyDecl {
  /** 装配名（cad.assembly 的 name 参数；未给则 undefined）。 */
  name?: string
  /** 成员变量名（声明序，与 compound children 同序）。 */
  memberNames: string[]
  /** 约束声明（原样携带，未经求解）。 */
  constraints: AssemblyConstraint[]
  /** 运动副声明（无 joints 时为空数组）。 */
  joints: JointSpec[]
  /** 求解风格（'chain' 缺省 | 'global'）。 */
  solver?: SolverStyle
  /** 装配 compound 本体（成员 Shape 经其 children 取用；也出现在 outputs 里）。 */
  compound: CompoundShape
}

/**
 * 纯求解（P6：求解 ≠ 传播）：委派 api/assembly/solveAssembly（P1 起）。
 * 不修改任何输入、不触碰引擎状态——引擎负责应用变换并让下游失效重算（F2）。
 *
 * 约束形态（方案 §5）：
 * - 遗留 face_mate：规范化为 mate 后降级为 chain-solver concentric + 轴编码求解（§3.7.2）；
 * - 新形态 mate/align/coincident/concentric/distance/angle/parallel/perpendicular/fixed；
 * - 面参数 `{ topoRef }` 执行期解析（BREP 现场/mesh 行快照），旧 `{ center, normal }`
 *   快照直接使用（兼容已持久化的历史脚本）；
 * - 输出为 per-member 终态（L6 修复），锚定成员不输出变换。
 */
function solveTransforms(members: Shape[], behavior: AssemblyBehavior): AssemblyTransform[] {
  return solveAssemblyAndKinematics(
    members,
    behavior.memberNames,
    behavior.constraints,
    behavior.joints ?? [],
    behavior.drive,
    { solver: behavior.solver, name: behavior.name },
  ).transforms
}

// ── group / assembly 库函数 ──

/**
 * 参数形态归一化（2026-10-23）：兼容两种调用写法——
 *   · 对象形态（既有契约）：`cad.group({ name?, members? })`、`cad.group({})`、`cad.group()`
 *   · 位置参数形态（脚本手写直觉）：`cad.group(a, b, c, ...)` → members = 全部实参
 * 单个 Shape 位置参数 `cad.group(a)` 归一化为单成员组（此前产出空组，无存量依赖）。
 *
 * 判定规则：实参 0 或 1 个时，若该实参是非 shape/compound 的普通对象 → 视为 options
 * 对象原样使用（保持 name/memberNames 语义）；否则视为成员。实参 ≥2 个时全部视为成员。
 * 成员类型不做额外校验——与 `{ members: [...] }` 形态完全等价，后续 keep /
 * memberNamesOf / makeCompound 的既有容错与报错行为原样生效。
 *
 * 形参签名扩展为「首参 GroupParams | Shape + 其余成员」rest 形态（TS 调用方两种写法
 * 都通过类型检查），运行时归一化收敛在单一真源——direct / vm / interp 任何执行后端
 * 最终都调本 op 函数。
 */
export type GroupCallArgs = GroupParams | Shape | CompoundShape | readonly (Shape | CompoundShape)[]

function normalizeGroupCall(
  first: GroupCallArgs | undefined,
  more: Shape[],
): { params: GroupParams; members: Shape[] } {
  if (more.length === 0 && first === undefined) return { params: {}, members: [] }
  // 数组形态：`cad.group([a, b])` —— 手写 .fai.js 的直觉写法（与 `{ members }`
  // 形态同义）。没有这条，数组会被当成 options 对象，members 取成 undefined →
  // 产出空组（组节点无成员名，宿主按"真组"判据会把它滤掉，场景树里直接消失）。
  if (more.length === 0 && Array.isArray(first)) {
    return { params: {}, members: first as Shape[] }
  }
  if (
    more.length === 0 &&
    typeof first === 'object' &&
    first !== null &&
    !isShape(first) &&
    !isCompoundLike(first)
  ) {
    // 对象形态：cad.group({ name?, members? }) / cad.group({})
    const params = first as GroupParams
    return { params, members: (params.members ?? []) as Shape[] }
  }
  // 位置参数形态：cad.group(a) / cad.group(a, b, ...)
  const members = first === undefined ? more : [first as Shape, ...more]
  return { params: {}, members }
}

/**
 * 成员名推导：显式 memberNames 兼容旧手工构造 IR；否则经 keep() 反查
 * （P3 起经 keep()/nameOfShapes 反查成员名——库不再访问执行上下文，F1）。
 */
function memberNamesOf(params: { memberNames?: unknown }, members: Shape[]): string[] {
  if (Array.isArray(params.memberNames) && params.memberNames.length > 0) {
    return params.memberNames as string[]
  }
  return members.map((m) => {
    // 兼容字符串形态的 members（历史 IR 直传 partName）：字符串本身就是名字
    if (typeof m === 'string') return m
    return String(nameOf(m) ?? '')
  })
}

/**
 * `cad.group({ name, members })` → compound Shape。
 * members 是成员 Shape（编译产物 ctx.<var> 引用），成员名经 keep() 反查。
 *
 * 函数体 keep 声明（keep-syntax 设计 §2.5）：group 保留其成员且可见（R6）。
 */
/**
 * 分组：零约束，保持当前布局。结构语句，无几何输出，成员用变量名引用。
 * @group 结构
 * @inputs 1
 * @async false
 * @qual ok
 * @name group
 * @deprecated **`../3d_editor` 消费面**（原 `@deprecated` 措辞已于 2026-09-22 校正）：该 op 为编辑器应用提供（无几何输出，服务于编辑器画布与时间线），不属 faijs 平台面，但**不是废弃项**——它服务真实负载。**变更其 API 形态必须同步更新 `../3d_editor`**。**平台侧需要几何复合体请用 `cad.compound`**（内核 `makeCompound`，持 OCCT 句柄，可变换/可导出）。
 * @returns CompoundShape 复合几何（kind='compound'，children 为成员 Shape 引用）。
 * @param params.name - 组名。type:string
 * @param params.members - 成员（编译产物 ctx.<var> 引用；结构语句里是裸变量引用，非字符串数组）。type:Shape[]
 * @param more - 位置参数形态的成员（cad.group(a, b, ...)），经 normalizeGroupCall 归入 members。type:Shape[]
 * @note members 在 .fai.js 里是裸变量引用（编译为 ctx.<var>），字符串数组形态的成员名经 keep() 反查兼容历史 IR。
 * @example
 * const part0 = cad.box(30, 20, 10, { centered: true })
 * cad.group({ name: '底板组', members: [part0] })
  */
export function group(params?: GroupCallArgs, ...more: Shape[]): CompoundShape {
  // 2026-10-23：位置参数形态（cad.group(a, b, ...)）经 normalizeGroupCall 归入
  // members；对象形态（既有契约 cad.group({ name?, members? })）原样使用。
  const call = normalizeGroupCall(params, more)
  const members = call.members
  if (members.length > 0) keep(...members)
  const memberNames = memberNamesOf(call.params, members)
  const c = makeCompound(members)
  // 挂最小 behavior（memberNames 供 ExecutionResult.compounds 结构输出；group 无约束）
  ensureSlot(c).behavior = {
    kind: 'group',
    memberNames,
    constraints: [],
    joints: [],
    solve: () => [],
    solveDetailed: () => ({ transforms: [], dof: 0, converged: true, unsupported: [] }),
  }
  return c
}

/**
 * 装配：成员 + 约束。结构语句，无几何输出，成员用变量名引用、实体用 EntityRef / 拓扑引用。
 * 求解内核复用 chain-solver solveConstraints（链式拓扑调度 / DOF / converged /
 * unsupported 诊断）；输出为 per-member 终态变换（每成员一条，恒等位姿不输出）。
 * @group 结构
 * @inputs 1
 * @async false
 * @qual warn
 * @name assembly
 * @deprecated **`../3d_editor` 消费面**（原 `@deprecated` 措辞已于 2026-09-22 校正）：该 op 为编辑器应用提供（成员以编辑器结构语句形态声明，服务于画布与时间线），不属 faijs 平台面，但**不是废弃项**——它服务真实负载。**变更其 API 形态必须同步更新 `../3d_editor`**。faijs 平台面不提供等价 op（需要时须按平台需求另行设计，不得直接搬用本 op）。
 * @returns CompoundShape + AssemblyBehavior（含 do_assemble / solve 方法）。
 * @note 约束类型（a=参考、b=从动，移动 b 去贴合 a）：`mate` 面对面贴合（法向反向+面中心重合，遗留 face_mate 的新名，求解降级为 concentric + 轴编码）；`align` 同向对齐（法向同向+面中心重合）；`coincident` 共面/共点/共线（保留面内 2 个平移 DOF）；`concentric` 轴重合（孔轴配合，圆柱/圆锥面需 hint.axis，直边/圆边需 EdgeHint.axis）；`distance` 定距（mm，带 value）；`angle` 夹角（deg，带 value）；`parallel`/`perpendicular` 平行/垂直（angle 0°/90° 语法糖）；`fixed` 锚定部件（地基）；`fixedPoint`/`fixedAxis`/`fixedRotation` 世界锚定 unary（把成员子实体钉到世界字面点/方向、锁朝向，平移其余 DOF 仍自由，仅 `solver:'global'` 支持）；`face_mate` 为遗留别名（规范化为 mate，新代码不再使用）。
 * @note EntityRef 四种形态：`{ part, face: { topoRef } | { surfaceType?, center, normal } }`、`{ part, edge: { topoRef } | { axis: { origin, direction } } }`、`{ part, point: [x,y,z] }`、`{ part, faceIndex }`（1 起，仅调试简写）。
 * @note 不收敛（实体类型不匹配/环/参考不可达）→ 抛错并带 unsupported 明细；成员名为空串 → 求解前抛错；mesh 快照缺 axis 的圆柱/圆锥面作轴实体 → E_TOPO_NOT_FOUND（绝不静默降级）。`mate`（中心重合）与 `coincident`（只共面）是两种不同语义，不互相映射。
 * @note 早期文档/示例曾用 `fixedPartId`/`movingPartId`/`faceRowIndex`/`faceId`/`invalid`——这些键在代码中不存在。真实契约是 `fixedPartName`/`movingPartName` + `fixedFace`/`movingFace`（遗留 face_mate）。`faceId` 字段随 §6.2 移除，不再写入。
 * @param params.name - 装配名。type:string
 * @param params.members - 成员（裸变量引用）。type:Shape[]
 * @param params.constraints - 约束数组（遗留 face_mate 形态或上述新形态 { type, a, b }）。type:AssemblyConstraint[]
 * @param more - 位置参数形态的成员（cad.assembly(a, b, ...)），经 normalizeGroupCall 归入 members。type:Shape[]
 * @example
 * let asm1 = cad.assembly({ name: '主轴组件', members: [part0, part1, part2], constraints: [ { type: 'fixed', part: 'part0' }, { type: 'mate', a: { part: 'part0', face: { topoRef: { kind: 'face', origin: 'part0', role: 'box:top', hint: { kind: 'face', surfaceType: 'plane' } } } }, b: { part: 'part1', face: { topoRef: { kind: 'face', origin: 'part1', role: 'box:bottom', hint: { kind: 'face', surfaceType: 'plane' } } } } }, { type: 'concentric', a: { part: 'part1', face: { topoRef: { kind: 'face', origin: 'part1', role: '', hint: { kind: 'face', surfaceType: 'cylinder' } } } }, b: { part: 'part2', face: { topoRef: { kind: 'face', origin: 'part2', role: 'cylinder:lateral', hint: { kind: 'face', surfaceType: 'cylinder' } } } } } ] })
 * asm1.solve()
  */
export function assembly(params?: GroupCallArgs, ...more: Shape[]): CompoundShape {
  // 2026-10-23：位置参数形态（cad.assembly(a, b, ...)）经 normalizeGroupCall 归入
  // members（无约束/关节/驱动，与 group 等价的结构语义）；对象形态原样使用。
  const call = normalizeGroupCall(params, more)
  const params2 = call.params as AssemblyParams
  const members = call.members
  const constraints = (params2.constraints as AssemblyConstraint[] | undefined) ?? []
  const joints = (params2.joints as JointSpec[] | undefined) ?? []
  const drive = params2.drive as Record<string, number | number[]> | undefined

  // P2-f1：约束参数运行期校验（keep() 之前，fail-fast；规则见 api/assembly/validate.ts V1–V6）
  const memberNames = memberNamesOf(params2, members)
  validateConstraints(constraints, memberNames)
  // P3：运动副构造期 fail-fast——parent/child ∈ members、child 唯一驱动、多 DOF 类型
  // 在 assembly() 构造时暴露（buildJoint/buildKinematicTree 复用同一份校验实现）
  if (joints.length > 0) buildKinematicTree(memberNames, joints)

  if (members.length > 0) keep(...members)
  const c = makeCompound(members)
  const behavior: AssemblyBehavior = {
    kind: 'assembly',
    name: params2.name as string | undefined,
    memberNames,
    constraints,
    joints,
    drive,
    memberColors: params2.memberColors,
    solver: params2.solver,
    solve: () => solveTransforms(members, behavior),
    solveDetailed: () =>
      solveAssemblyAndKinematics(
        members,
        behavior.memberNames,
        behavior.constraints,
        behavior.joints ?? [],
        behavior.drive,
        { solver: behavior.solver, name: behavior.name },
      ),
  }
  ensureSlot(c).behavior = behavior
  // solve / do_assemble 完全同义（方案 §5.5 D2：solve 为新名，do_assemble 保留为别名）
  const solveAndRegister = (): void => {
    // P6：只求解并登记待应用变换；应用与下游失效由引擎做（F2：库不查询/修改 DAG）
    // P3：约束 + 运动副在库侧一次合并（solveAssemblyAndKinematics），transforms 与
    // kinematics 一起登记（禁止引擎侧两次求解/两次登记）
    const result = behavior.solveDetailed()
    if (result.transforms.length > 0) setPendingAssemblyTransforms(c, result.transforms)
    if (result.kinematics) setPendingAssemblyKinematics(c, result.kinematics)
  }
  ;(c as CompoundShape & { do_assemble?: () => void }).do_assemble = solveAndRegister
  ;(c as CompoundShape & { solve?: () => void }).solve = solveAndRegister
  // 统一成员调用 ABI：add_constraint 是 no-op（现状语义：约束由 assembly 语句 args.constraints 读取，
  // 编译产物机械发射 `ctx.<asm>.add_constraint({...})`，调用此方法不崩）
  ;(c as CompoundShape & { add_constraint?: () => void }).add_constraint = () => {
    // Phase 1 semantics: constraints are read from the assembly statement's args.constraints;
    // add_constraint is intentionally a no-op (kept for ABI uniformity).
  }
  return c
}
