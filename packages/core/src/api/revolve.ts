/**
 * revolve — 手写平台 op（E3 / Q13 路线①的 revolve 实例）
 *
 * 生成投影（`api/generated/operations.ts` 的 revolve）是 compat op：几何由
 * 早期 brepjs 承载，但**没有可挂面命名的代码位置**，产物不带 roleTable，
 * 下游 `cad.edgeRef` 抛 "nameless shape"（ModelFromV021 缺陷）。
 *
 * 本文件按 `cut` 覆盖生成投影的同一先例（`api-namespace.ts`），用 defineOp 包住
 * 投影调用，并在产物登记处建链根 roleTable（origin = 语句 StmtId，与
 * `extrude.ts` / `import-brep.ts` 同源机制）。
 *
 * 词汇表沿用生成 spec 的 construct 声明：`bottom` / `top`（旋转轴两端的平面
 * 端面）+ `wall:<i>`（其余侧面，按枚举序）。判定口径与 extrude 相同——现场
 * 几何是唯一真值：平面法向与轴 |cos| ≈ 1 → 端面，按中心沿轴坐标分 bottom/top；
 * 其余（含圆柱等曲面侧面）→ wall:i。无法分类的面不进表（缺身份是显式状态）。
 */

import type { Shape } from '../shape/types'
import { defineOp } from '../sdk'
import { getCurrentStmt } from '../runtime-state'
import { getBrepApi } from '../brep/handle-bridge'
import { brepOf, fromBrep } from '../shape'
import { solidToShape } from '../brep/brep-ops'
import { runtimeLineage } from '../topology/naming/lineage'
import { formatRoleName, semantic, wall } from '../topology/naming/role-name'
import type { BrepEngineApi } from '../brep/engine/primitives'
import type { BrepHandle } from '../brep/engine/types'
import { assertNotZeroThickness } from './internal/sweep-guard'
import { angleSlotToDegrees } from '../units'
import { faijsError } from './faijs-error'
import { reportRuntimeNotice } from '../runtime-state'

/**
 * revolve 的 construct 词汇表：`bottom` / `top`（旋转轴两端的平面端面）+ `wall:<i>`。
 * 判定口径见 {@link revolveConstructRoles}。
 */

/** options.axis 的宽松形态（数组或 {x,y,z}）。 */
function axisVec(v: unknown): readonly [number, number, number] {
  if (Array.isArray(v) && v.length >= 3 && v.every((n) => typeof n === 'number')) {
    return [v[0]!, v[1]!, v[2]!]
  }
  if (typeof v === 'object' && v !== null && 'x' in (v as object)) {
    const o = v as { x: number; y: number; z: number }
    return [o.x, o.y, o.z]
  }
  return [0, 0, 1]
}

/**
 * revolve 的 construct 词汇枚举器（与 `extrudeConstructRoles` 同口径，轴来源不同：
 * extrude 从端面法向对差反推，revolve 直接用调用点声明的旋转轴）。
 *
 * @param kernel - the OCCT kernel.
 * @param solid - the revolved solid.
 * @param axis - the revolution axis (call-site declared; default [0,0,1]).
 * @returns role（线格式串）→ hash 子表。
 */
function revolveConstructRoles(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  axisOpt: unknown,
): Map<string, number[]> {
  const roles = new Map<string, number[]>()
  const faceHandles = kernel.getSubShapes(solid, 'face')
  try {
    const hashes = kernel.subShapeHashes(solid, 'face', 2147483647)
    const [ax0, ax1, ax2] = axisVec(axisOpt)
    const axLen = Math.hypot(ax0, ax1, ax2)
    if (axLen < 1e-9) return roles
    const ax: readonly [number, number, number] = [ax0 / axLen, ax1 / axLen, ax2 / axLen]

    const caps: { idx: number; t: number }[] = []
    const isPlaneCap: boolean[] = faceHandles.map((f) => {
      if (kernel.surfaceType(f) !== 'plane') return false
      const uv = kernel.uvBounds(f)
      const n = kernel.surfaceNormal(f, (uv.uMin + uv.uMax) / 2, (uv.vMin + uv.vMax) / 2)
      const len = Math.hypot(n.x, n.y, n.z) || 1
      const cos = Math.abs(n.x * ax[0]! + n.y * ax[1]! + n.z * ax[2]!) / len
      return cos > 0.999
    })
    for (let i = 0; i < faceHandles.length; i++) {
      if (hashes[i] === undefined) continue
      if (isPlaneCap[i]) {
        const c = kernel.surfaceCenterOfMass(faceHandles[i]!)
        caps.push({ idx: i, t: c.x * ax[0]! + c.y * ax[1]! + c.z * ax[2]! })
      }
    }
    if (caps.length >= 2) {
      // 常规旋转体：轴两端平面端面 = bottom/top，其余面（含曲面侧面）wall:<i>
      let wallIdx = 0
      for (let i = 0; i < faceHandles.length; i++) {
        const hash = hashes[i]
        if (hash === undefined || isPlaneCap[i]) continue
        roles.set(formatRoleName(wall(wallIdx)), [hash])
        wallIdx++
      }
      caps.sort((p, q) => p.t - q.t)
      roles.set(formatRoleName(semantic('bottom')), [hashes[caps[0]!.idx]!])
      roles.set(formatRoleName(semantic('top')), [hashes[caps[caps.length - 1]!.idx]!])
    } else {
      // GOTCHA（退化形态，2026-09-23）：轮廓面在轴平面内（如 XY 草图绕 Z 转）
      // 时产物的面法向全部 ∥ 轴 → caps 判不出两端。此时退化为按枚举序
      // wall:<i> 命名全部面——身份是能力，退化形态不给名字就会重演 nameless
      // shape 缺陷；枚举序稳定（同 extrude 的 wall 序依据）。
      for (let i = 0; i < faceHandles.length; i++) {
        const hash = hashes[i]
        if (hash === undefined) continue
        roles.set(formatRoleName(wall(i)), [hash])
      }
    }
    return roles
  } finally {
    for (const h of faceHandles) {
      try { kernel.release(h) } catch { /* 已释放 */ }
    }
  }
}

/**
 * `cad.revolve` 选项。角度单位是**度**（= 语言基单位，与 `circularPattern.angleStep`、
 * `rotate_euler.angles` 同口径）。
 *
 * 历史：2026-12-14 之前这里收**弧度**（兼容 brepjs 的 `angle` 语义），于是
 * `angle: 90 * DEGREE` 会被当成 90 rad（≈5156°）旋转——静默产出错几何。现在字面值
 * 就是度；遗留的弧度写法（`2 * Math.PI`、`Math.PI / 2`、手打 `1.5708`）由
 * `angleSlotToDegrees` 的启发式识别并**上报 notice**，行为不突变。
 */
export interface RevolveOptions {
  /** 旋转轴方向（缺省 `[0, 0, 1]`）。 */
  axis?: [number, number, number] | { x: number; y: number; z: number }
  /** 旋转轴上的一点（缺省原点 `[0, 0, 0]`）。与 `Part::Revolution` 的 `axisPoint` 同名同义。 */
  axisPoint?: [number, number, number] | { x: number; y: number; z: number }
  /** @deprecated Use `axisPoint`. */
  at?: [number, number, number] | { x: number; y: number; z: number }
  /** 旋转角，**度**（缺省 `360` = 整周）。 */
  angle?: number
}

/**
 * 旋转成形：把平面轮廓绕轴旋转（兼容生成投影签名）。
 *
 * **硬约束（实测，2026-11-14）**：截面平面必须**包含**旋转轴。轴垂直于截面平面时
 * 轮廓只是在自身平面里打转，永远扫不出体积——产物 volume=0、包围盒某向厚度=0，
 * 而 `shapeType` 仍报 `'solid'`（所以类型判断抓不住）。此时抛
 * `E_REVOLVE_ZERO_THICKNESS`。
 *
 * 对照（同一台机器、同一内核）：
 * - 截面在 **XZ**、绕 **Z** 转 182° → volume 7466.74（Pappus 精确值）；
 * - 截面在 **XZ**、绕 **Z** 转 2π → volume 14769.37；
 * - 截面在 **XY**、绕 **Z** 转任何角度 → volume 0（退化）。
 *
 * `cad.profile({ contours, plane: 'XZ' })` 可在含轴平面构面（法向 -Y），也可用
 * `cad.rotate_euler(profile, { angles: [90 * DEGREE, 0, 0] })` 把 XY 轮廓绕 X 轴转 90° 落到 XZ。
 * 起始相位：θ 自 +Y 轴向 +Z 量（与 STEP `AXIS2_PLACEMENT_3D` 的 `atan2(z,y)` 同口径），
 * 起始母线位于 θ=90°。
 *
 * **角度单位（2026-12-14 裁定）**：`angle` 是**度**，与语言基单位一致；缺省 360。
 * 遗留弧度写法（`2 * Math.PI` / `Math.PI / 2` / 手打 `1.5708`）被启发式识别并上报
 * notice（`W_ANGLE_GUESS`）；`|angle| > 360` 抛 `E_ANGLE_OUT_OF_RANGE`（多整周对
 * OCCT 无意义，且此前 14 圈会静默出怪体）。
 *
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name revolve
 * @param face - 平面轮廓（**所在平面必须含旋转轴**）。type:Shape required:true
 * @param options - 旋转轴/点/角度（度）。type:RevolveOptions
 * @returns Shape 旋转体（带链根 roleTable：bottom/top/wall:i）。
 * @throws E_REVOLVE_ZERO_THICKNESS 截面平面不含轴（旋转退化、无体积）。
 * @throws E_ANGLE_OUT_OF_RANGE 角度换算后超过一整周（360°）。
 * @example
 * const p1 = cad.revolve(part0, { axis: [0, 0, 1], axisPoint: [0, 0, 0], angle: 90 * DEGREE })
 */
export const revolve = defineOp({
  brep: async (face: Shape, options?: RevolveOptions) => {
    // compat 语义经 l3-bridge 三步桥接（与 compatOp 的 adapter 相同步骤，
    // 但在这里执行以便在**同一处**收编产物并建链根 roleTable——compatOp 的
    // 自动 adoptOut 会先登记一次，二次 fromBrep 会让 edgeRef 读到残缺表）。
    const kernel = getBrepApi()
    const handle = brepOf(face) as BrepHandle | undefined
    if (handle === undefined) throw new Error('[revolve] input is not BREP')
    const {
      axisPoint,
      at: legacyAxisPoint,
      axis = [0, 0, 1],
      angle = 360,
    } = (options ?? {}) as {
      axisPoint?: [number, number, number]
      at?: [number, number, number]
      axis?: [number, number, number]
      angle?: number
    }
    // `at` 是同一个点的历史名，静默兼容（不进文档面）。
    const at = axisPoint ?? legacyAxisPoint ?? [0, 0, 0]
    // 角度槽位：基单位是度（2026-12-14 裁定）。脚本面已在 `paramDims.angle` 声明下由
    // 量纲层把 π 表达式折成度（`Math.PI/2` → 90），所以这里通常拿到的是度；
    // 宿主直调 / 参数变量路径仍可能传遗留弧度值，用同一启发式兜住并上报。
    const angleDeg = angleSlotToDegrees(angle, (raw, why) => {
      const how = why === 'pi-multiple' ? 'looks like a π multiple' : 'looks like RADIANS by numeric heuristic'
      reportRuntimeNotice(
        `[faijs] revolve: bare number ${raw} in "angle" ${how}; read as ${(raw * 180) / Math.PI} deg. ` +
        `Write \`${raw} * RADIAN\` to keep it explicit, or \`${raw} * DEGREE\` if you meant degrees`,
        { code: 'W_ANGLE_GUESS', op: 'revolve' },
      )
    })
    if (!Number.isFinite(angleDeg) || Math.abs(angleDeg) > 360) {
      throw faijsError(
        'E_ANGLE_OUT_OF_RANGE',
        `[revolve] angle must resolve to |deg| <= 360 (one full turn), got ${String(angleDeg)} deg ` +
        `(raw ${String(angle)})`,
        {
          hint: 'One revolution is the maximum for a single revolve call. ' +
            'A value > 360 deg usually means a RADIAN value was passed where DEGREE is expected: ' +
            'write `angle: 90 * DEGREE` (or `angle: Math.PI / 2`).',
          docsRef: '#revolve',
        },
      )
    }
    const revolved = kernel.revolveVec(handle, { x: at[0], y: at[1], z: at[2] }, { x: axis[0], y: axis[1], z: axis[2] }, angleDeg)
    // 零厚度守卫：截面平面**不含**旋转轴时扫出的是二维区域（volume=0），而
    // shapeType 仍报 'solid'（实测见 test/probe-case8-pipe-gap.ts §P3），
    // 所以只能按体积/厚度判。实测哪条对：截面在 XZ、绕 Z 转 182° → 7466.74。
    assertNotZeroThickness(kernel, 'revolve', revolved)
    const s = fromBrep(solidToShape(kernel, revolved), { solid: revolved }) as Shape
    if (!getBrepApi()) return s
    // E3（Q13 路线①）：链根建 roleTable，origin = 语句 StmtId（Phase 1.6 口径）。
    // GOTCHA（2026-09-23）：不能对 adoptEntity 的产物再走一次 fromBrep——同语句的
    // registeredStmtId 去重会让第二次登记被吞（探针实测：outputTables 里没有本
    // 语句键）。直接经 runtimeLineage.recordOutput 落语句键表；define-op 包装层
    // 会在 impl 返回后把它传播到 part 键权威位（edgeRef 的读口）。
    const origin = String(getCurrentStmt()?.id ?? '')
    const table = new Map([[origin, revolveConstructRoles(kernel, revolved, options?.axis)]])
    // GOTCHA：recordOutput 必须带第 4 参 part——part 键表（outputTablesByPart）
    // 是 op 实现与 edgeRef 解析的权威读口，只落语句键表时 part 键会保持
    // adoptEntity 时登记的空表（探针实测），下游仍报 no role lineage。
    const part = getCurrentStmt()?.outputs?.[0]
    runtimeLineage.recordOutput(origin as never, table, revolved, part as never)
    return s
  },
  naming: {
    kind: 'construct',
    newFaces: {
      via: 'explicit',
      vocab: [
        { kind: 'semantic', name: 'top' },
        { kind: 'semantic', name: 'bottom' },
        { kind: 'wall', index: 0 },
      ],
    },
  } as never,

  // angle 槽位要进量纲系统（否则裸数字与写错单位都溜过去——2026-12-14 实测：
  // `angle: 90 * DEGREE` 曾按弧度被转成 5156°，静默产出 3.0531 而真值 2.3562）。
  paramDims: { face: 'plain', angle: 'angle' },
})
