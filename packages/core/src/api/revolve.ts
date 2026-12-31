/**
 * revolve — 手写平台 op（E3 / Q13 路线①的 revolve 实例）
 *
 * 生成投影（`api/generated/operations.ts` 的 revolve）是 compat op：几何由
 * 早期 brepjs 承载，但**没有可挂面命名的代码位置**，产物不带 roleTable，
 * 下游拓扑解析读到残缺表（历史 nameless-shape 问题）。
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
import { getBrepApi } from '../brep/handle-bridge'
import { brepOf, fromBrep } from '../shape'
import { solidToShape } from '../brep/brep-ops'
import type { BrepHandle } from '../brep/engine/types'
import { assertNotZeroThickness } from './internal/sweep-guard'
import { assertNonZeroSolidCount } from './internal/contour-closure'
import { FaijsError, faijsError } from './faijs-error'

/** `cad.revolve` 选项。角度单位是**弧度**（2026-12-18 起与 JS Math / 内核统一）。 */
export interface RevolveOptions {
  /** 旋转轴方向（缺省 `[0, 0, 1]`）。 */
  axis?: [number, number, number] | { x: number; y: number; z: number }
  /** 旋转轴上的一点（缺省原点 `[0, 0, 0]`）。与 `Part::Revolution` 的 `axisPoint` 同名同义。 */
  axisPoint?: [number, number, number] | { x: number; y: number; z: number }
  /** @deprecated Use `axisPoint`. */
  at?: [number, number, number] | { x: number; y: number; z: number }
  /** 旋转角，**弧度（radians），不是度**（缺省 `2π` = 整周；90° 写 `Math.PI / 2` 或 `DEGREE(90)`）。 */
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
 * `cad.rotate(profile, DEGREE(90), { axis: [1, 0, 0] })` 把 XY 轮廓绕 X 轴转 90° 落到 XZ。
 * 起始相位：θ 自 +Y 轴向 +Z 量（与 STEP `AXIS2_PLACEMENT_3D` 的 `atan2(z,y)` 同口径），
 * 起始母线位于 θ=90°。
 *
 * **角度单位（2026-12-18 裁定）**：`angle` 是**弧度**，缺省 `2π`。
 * `|angle| > 2π` 抛 `E_ANGLE_OUT_OF_RANGE`（多整周对 OCCT 无意义）。
 *
 * @group 特征
 * @inputs 1
 * @async true
 * @qual ok
 * @name revolve
 * @param face - 平面轮廓（**所在平面必须含旋转轴**）。type:Shape required:true
 * @param options - 旋转轴/点/角度。**angle 是弧度（radians），不是度**（缺省 `2π`；90° 写 `Math.PI / 2` 或 `DEGREE(90)`）。type:RevolveOptions
 * @returns Shape 旋转体（带链根 roleTable：bottom/top/wall:i）。
 * @throws E_REVOLVE_ZERO_THICKNESS 截面平面不含轴（旋转退化、无体积）。
 * @throws E_ANGLE_OUT_OF_RANGE 角度绝对值超过一整周（2π）。
 * @example
 * // 同一 90° 的两种写法（angle 默认单位是弧度，不是度）：
 * const p1 = cad.revolve(part0, { axis: [0, 0, 1], axisPoint: [0, 0, 0], angle: Math.PI / 2 })
 * const p2 = cad.revolve(part0, { axis: [0, 0, 1], axisPoint: [0, 0, 0], angle: DEGREE(90) })
 */
export const revolve = defineOp({
  brep: async (face: Shape, options?: RevolveOptions) => {
    // compat 语义经 l3-bridge 三步桥接（与 compatOp 的 adapter 相同步骤，
    // 但在这里执行以便在**同一处**收编产物并建链根 roleTable——compatOp 的
    // 自动 adoptOut 会先登记一次，二次 fromBrep 会让下游拓扑解析读到残缺表）。
    const kernel = getBrepApi()
    const handle = brepOf(face) as BrepHandle | undefined
    if (handle === undefined) throw new FaijsError("E_REVOLVE_NO_BREP", '[revolve] input is not BREP', { hint: 'revolve 输入必须是 BREP 形状（cad 建模产物）。' })
    const {
      axisPoint,
      at: legacyAxisPoint,
      axis = [0, 0, 1],
      angle = 2 * Math.PI,
    } = (options ?? {}) as {
      axisPoint?: [number, number, number]
      at?: [number, number, number]
      axis?: [number, number, number]
      angle?: number
    }
    // `at` 是同一个点的历史名，静默兼容（不进文档面）。
    const at = axisPoint ?? legacyAxisPoint ?? [0, 0, 0]
    // 2026-12-18: angle 已是弧度，直接传内核。
    const angleRad = angle
    const FULL_TURN = 2 * Math.PI
    if (!Number.isFinite(angleRad) || Math.abs(angleRad) > FULL_TURN + 1e-12) {
      throw faijsError(
        'E_ANGLE_OUT_OF_RANGE',
        `[revolve] angle must resolve to |rad| <= 2π (one full turn), got ${String(angleRad)} rad ` +
        `(raw ${String(angle)})`,
        {
          hint: 'One revolution is the maximum for a single revolve call. ' +
            'Angles are radians by default; use `angle: DEGREE(90)` ' +
            'for degrees, or `angle: Math.PI / 2`.',
          docsRef: '#revolve',
        },
      )
    }
    const revolved = kernel.revolveVec(handle, { x: at[0], y: at[1], z: at[2] }, { x: axis[0], y: axis[1], z: axis[2] }, angleRad)
    assertNonZeroSolidCount(kernel, 'revolve', revolved, { stage: 'revolve-result' })
    // 零厚度守卫：截面平面**不含**旋转轴时扫出的是二维区域（volume=0），而
    // shapeType 仍报 'solid'（实测见 test/probe-case8-pipe-gap.ts §P3），
    // 所以只能按体积/厚度判。实测哪条对：截面在 XZ、绕 Z 转 182° → 7466.74。
    assertNotZeroThickness(kernel, 'revolve', revolved)
    return fromBrep(solidToShape(kernel, revolved), { solid: revolved }) as Shape
  },

  // angle 槽位要进量纲系统（否则裸数字与写错单位都溜过去——2026-12-14 实测：
  // `angle: 90 * DEGREE` 曾按弧度被转成 5156°，静默产出 3.0531 而真值 2.3562）。
  paramDims: { face: 'plain', angle: 'angle' },
})
