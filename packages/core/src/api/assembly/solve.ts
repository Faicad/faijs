/**
 * api/assembly/solve — 装配求解入口（P1，方案 §4.2）
 *
 * 流程：规范化（normalize）→ 降级（lower）→ brepjs solveConstraints
 *（拓扑轮次调度 / DOF / converged 全部由 brepjs 提供，零 brepjs 修改）→
 * per-member 终态 AssemblyTransform（修 L6：不再 per-constraint 增量叠加）。
 *
 * 不收敛 → 抛错（D3，错误信息带 unsupported 明细；对齐「绝不静默」约定）。
 * 恒等位姿的成员（锚定/链根）不输出变换——引擎不做无谓的几何重算。
 */

import type { Shape } from '../../shape/types'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { AssemblyTransform } from '../../runtime-state'
import { getBrepApi } from '../../brep/handle-bridge'
import { solveConstraints } from './solvers/chain-solver'
import { normalizeConstraint } from './normalize'
import { lowerStructuralConstraint } from './lower'
import { type EntityResolutionEnv } from './entities'
import { poseToAssemblyTransform, isIdentityPose, type SolverPose } from './pose'
import { solveKinematics, type JointSpec, type KinematicsPose } from './joints'
import type { AssemblyConstraint, AssemblyVec3 } from './types'
import type { SolveOptions } from './solvers/types'
import { solveGlobal } from './solvers/global-solver'
import { FaijsError } from '../faijs-error'

/** 求解完整结果：per-member 终态变换 + 诊断量。 */
export interface AssemblySolveResult {
  /** 每个被定位成员一条终态变换（index = 成员下标；恒等位姿不输出）。 */
  transforms: AssemblyTransform[]
  /** unsupported 约束的自由度合计（诊断量；收敛时为 0）。 */
  dof: number
  /** 是否全部约束可解（不收敛时 solveAssembly 已抛错，此字段恒 true）。 */
  converged: boolean
  /** 无法求解的约束明细（entity 类型不匹配 / 参考不可达）。 */
  unsupported: string[]
  /**
   * P3：运动副解算的全成员位姿表（键 = 成员名；含恒等链根），
   * 只有该装配声明了 joints 时才存在——宿主从 ExecutionResult.kinematics 消费。
   */
  kinematics?: Record<string, KinematicsPose>
  /**
   * P3：合并诊断（joints 覆盖约束解时各记一条；D-P3-1，不参与 converged 统计）。
   */
  warnings?: string[]
  /**
   * P1（global 求解器）：逐约束最终残差（CQ 代价的逐约束平方和）。chain 路径不填。
   */
  residuals?: number[]
  /**
   * P7/D1-3：欠定自由度诊断（仅 global 路径透传）。dof > 0 = 约束集欠定，
   * 终态位姿依赖优化器轨迹、无唯一「正确解」——判等方应走规范判等通道而非逐位比对。
   */
  underdetermined?: { dof: number; freeDirs?: number[][] }
}

/**
 * 求解装配：members + memberNames + constraints → per-member 终态。
 *
 * @param members - member shapes (compound children, aligned with memberNames).
 * @param memberNames - member variable names (R7: empty names throw before solving).
 * @param constraints - raw constraints from `cad.assembly({ constraints })`.
 * @param opts - optional solver options (e.g. `solver: 'global'` selects the global least-squares path).
 * @returns the solve result (transforms + diagnostics).
 * @throws Error on empty member names, unknown constraint parts, or non-convergence.
 */
export function solveAssembly(
  members: Shape[],
  memberNames: string[],
  constraints: AssemblyConstraint[],
  opts?: SolveOptions,
): AssemblySolveResult {
  // P1：global 求解器分派（CadQuery 兼容全局最小二乘；零额外依赖）
  if (opts?.solver === 'global') {
    return solveGlobal(members, memberNames, constraints, opts)
  }

  // R7：成员名是 solver 的节点键，空串会让多成员互相覆盖——求解前断言
  memberNames.forEach((name, i) => {
    if (!name) {
      throw new FaijsError('E_ASSEMBLY_MEMBER_EMPTY_NAME',
        `[assembly] member at index ${i} has an empty name — members are referenced by variable name in constraints`,
      { hint: '装配成员必须有非空变量名：先 let part = ... 命名再放入 assembly，关节/约束按成员名引用。' })
    }
  })

  const memberMap = new Map<string, Shape>()
  members.forEach((m, i) => {
    const name = memberNames[i]
    if (name && !memberMap.has(name)) memberMap.set(name, m)
  })
  // kernel 仅 EntityRef/边引用解析需要；backends 未配置（纯位姿场景/单测）→ null，
  // 此时快照引用仍可解，EntityRef 引用按 E_TOPO_NOT_FOUND 显式报错
  let kernel: BrepEngineApi | null = null
  try {
    kernel = getBrepApi()
  } catch {
    // backends not configured — snapshot-form constraints still solvable
  }
  const env: EntityResolutionEnv = { kernel, memberOf: (p: string) => memberMap.get(p) }

  const lowered: ReturnType<typeof lowerStructuralConstraint>['constraint'][] = []
  const depOrigins = new Map<string, AssemblyVec3>()
  for (const raw of constraints) {
    const c = normalizeConstraint(raw)
    const { constraint, depOrigin } = lowerStructuralConstraint(c, env)
    lowered.push(constraint)
    if (depOrigin && constraint.entityB) depOrigins.set(constraint.entityB.node, depOrigin)
  }

  const result = solveConstraints([...memberNames], lowered)
  if (!result.converged) {
    throw new FaijsError('E_ASSEMBLY_SOLVE_NOT_CONVERGED',
      `[assembly] constraint solve did not converge (dof=${result.dof}); unsupported: ` +
        (result.unsupported.length > 0 ? result.unsupported.join(', ') : '(no detail)'),
    { hint: '装配约束未能求解收敛：检查约束是否过约束或矛盾，或补充/调整关节与 mate 关系。' })
  }

  // per-member 终态（L6 修复）：恒等位姿（锚定/链根）不输出，引擎不重算
  const transforms: AssemblyTransform[] = []
  for (const [node, rawPose] of result.transforms) {
    const pose: SolverPose = rawPose
    if (isIdentityPose(pose)) continue
    const index = memberNames.indexOf(node)
    if (index < 0) continue
    const pivot = depOrigins.get(node) ?? ([0, 0, 0] as AssemblyVec3)
    transforms.push(poseToAssemblyTransform(pose, pivot, index))
  }
  return { transforms, dof: result.dof, converged: result.converged, unsupported: result.unsupported }
}

/**
 * 求解装配（约束 + 运动副，P3）：先跑约束求解得到 per-member 终态，再跑
 * solveKinematics 得到 joints 的 per-member 位姿，以**成员名**为键用 joints 结果
 * 覆盖同名成员的约束解，得到唯一一张表——**在库侧一次合并**，调用方一次性
 * setPendingAssemblyTransforms（禁止引擎侧两次登记）。
 *
 * 诊断不混用：joints 不参与 solveConstraints 的 converged/dof/unsupported 统计；
 * 覆盖发生时在 warnings 里各记一条（D-P3-1）。kinematics 为全成员位姿表（含
 * 恒等链根），供宿主从 ExecutionResult.kinematics 消费。
 *
 * joints 为空 → 退化为基础 solveAssembly 行为（无 kinematics/warnings 字段）。
 *
 * @param members - member shapes (aligned with memberNames).
 * @param memberNames - member variable names (R7: empty names throw).
 * @param constraints - raw constraints (may be empty).
 * @param joints - raw joint declarations (may be empty).
 * @param drive - per-child DOF value overrides (may be undefined).
 * @param opts - optional solver options (forwarded to the base constraint solve).
 * @returns the merged solve result (transforms + diagnostics + kinematics/warnings).
 */
export function solveAssemblyAndKinematics(
  members: Shape[],
  memberNames: string[],
  constraints: AssemblyConstraint[],
  joints: JointSpec[] = [],
  drive?: Record<string, number | number[]>,
  opts?: SolveOptions,
): AssemblySolveResult {
  const base = solveAssembly(members, memberNames, constraints, opts)
  if (joints.length === 0) return base

  const kin = solveKinematics(memberNames, joints, drive)
  // 合并：以成员名为键，joints 结果覆盖同名成员的约束解（唯一一张表）
  const merged = new Map<string, AssemblyTransform>()
  for (const t of base.transforms) {
    const name = memberNames[t.index]
    if (name) merged.set(name, t)
  }
  const warnings: string[] = []
  for (const t of kin.transforms) {
    const name = memberNames[t.index]
    if (!name) continue
    if (merged.has(name)) {
      warnings.push(`[assembly] joint '${name}' overrides the constraint solution for member '${name}'`)
    }
    merged.set(name, t)
  }
  // 按成员下标升序输出（与约束解的 Map 遍历序解耦，输出顺序确定）
  const transforms = [...merged.entries()]
    .map(([name, t]) => ({ name, t }))
    .sort((a, b) => memberNames.indexOf(a.name) - memberNames.indexOf(b.name))
    .map(({ t }) => t)

  return {
    transforms,
    dof: base.dof,
    converged: base.converged,
    unsupported: base.unsupported,
    kinematics: kin.kinematics,
    warnings: warnings.length > 0 ? warnings : undefined,
  }
}
