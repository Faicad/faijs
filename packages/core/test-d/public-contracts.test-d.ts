/**
 * public-contracts.test-d.ts — 公开 TS 类型契约测试（方案 §4.7.1，独立 tsc 编译不经 vitest 运行时）。
 *
 * 负向断言用 `@ts-expect-error`：一旦目标行不再报错，tsc 会判「Unused '@ts-expect-error' directive」失败，
 * 因此既能锁死「应当报错」的非法调用，也能在类型意外放宽时立刻变红。
 */

import { expectTypeOf } from 'vitest'
import {
  createRuntime,
  type CadRuntime,
  type HostPorts,
  type HostEnv,
  type LibNamespace,
  DEGREE,
  RADIAN,
  SCRIPT_ANGLE_UNITS,
  SCRIPT_LENGTH_UNITS,
  MM,
  toDegrees,
  toRadians,
  FaijsError,
  faijsError,
} from '@faicad/faijs'
import { defineOp } from '@faicad/faijs/sdk'
import { box } from '@faicad/faijs/api'
import { segLine, slotSegments, type ProfileSegData } from '@faicad/faijs/api/profile-segments'
import type { ExtrudeOptions } from '@faicad/faijs/api/extrude'
import type { LoftOptions } from '@faicad/faijs/api/loft'
import type { SweepOptions } from '@faicad/faijs/api/sweep'
import type { ProfileParams } from '@faicad/faijs/api/profile'
import type { AnglePair, AnglePairs } from '@faicad/faijs'
import type { Shape, WedgeParams, RotateTransform, DovetailSplitParams } from '@faicad/faijs/shape/types'
import type { JointSpec, JointDofSpec } from '@faicad/faijs/api/assembly/joints'
import type { AngleConstraint, EntityRef } from '@faicad/faijs/api/assembly/types'
import type { DovetailGrooveParams } from '@faicad/faijs/cad-runtime/csg-port-types'
import type { CadAPI } from '@faicad/faijs/api/api.d'
import type { BrepHandle } from '@faicad/faijs/brep/engine/types'
import { ok, err, isOk, isErr, unwrap, type Result, type Ok, type Err } from '@faicad/faijs/result/result'
import type { BrepError, BrepErrorKind } from '@faicad/faijs/result/errors'
import type { CompoundShape } from '@faicad/faijs/shape'
import type { PbrAppearance } from '@faicad/faijs/api/appearance'
import { stepPlacements, type StepPlacement } from '@faicad/faijs/api/step-placements'
import type { ExportOptions } from '@faicad/faijs/export'
import type { ExportStepOptions } from '@faicad/faijs/api/export-step'
import type { CompareOptions, StepCompareResult, TopologyShapeMatchResult, TopologyStructureFingerprint } from '@faicad/faijs/step'

// ── 1. createRuntime 与 HostPorts 端口契约 ───────────────────────────────────

// CompoundShape exposes the same appearance surface as leaf Shapes (both required, not optional).
const compoundShape = {} as CompoundShape
expectTypeOf(compoundShape.appearance).toEqualTypeOf<PbrAppearance | undefined>()
expectTypeOf(compoundShape.setColor('#ff0000')).toEqualTypeOf<CompoundShape>()
expectTypeOf(compoundShape.setAppearance({ roughness: 0.5 })).toEqualTypeOf<CompoundShape>()
expectTypeOf(compoundShape.getAppearance()).toEqualTypeOf<Readonly<PbrAppearance> | undefined>()
// @ts-expect-error setColor does not accept numbers
compoundShape.setColor(123)

expectTypeOf(createRuntime).toBeFunction()
expectTypeOf<Parameters<typeof createRuntime>[0]>().toEqualTypeOf<HostPorts>()
expectTypeOf<ReturnType<typeof createRuntime>>().toEqualTypeOf<CadRuntime>()
expectTypeOf<HostPorts['meshNamespace']>().toEqualTypeOf<LibNamespace | undefined>()
expectTypeOf<HostPorts['scriptExportPolicy']>().toEqualTypeOf<'deny' | 'noop' | undefined>()
expectTypeOf<HostPorts['hostEnv']>().toEqualTypeOf<HostEnv | undefined>()

const validPorts: HostPorts = { events: { emit: () => undefined } as unknown as HostPorts['events'] }
const validRuntime: CadRuntime = createRuntime(validPorts)
expectTypeOf(validRuntime).toEqualTypeOf<CadRuntime>()

// @ts-expect-error HostPorts.events is required — 宿主必须提供 EventSink 事件端口
const missingEventsPorts: HostPorts = {}
// @ts-expect-error hostEnv 只允许 'node' | 'browser' | 'weapp'，禁止未知宿主标签
const badHostEnv: HostEnv = 'cloud-worker'
// @ts-expect-error createRuntime 首参必须是 HostPorts，不能省略
createRuntime()
void [missingEventsPorts, badHostEnv]

// ── 2. DEGREE / RADIAN 与角度换算类型契约 ────────────────────────────────────

// GOTCHA: 模块命名导出 `DEGREE`/`RADIAN` 是纯数值常量（π/180 与 1）；
// 脚本运行时全局 `DEGREE`/`RADIAN` 是 `SCRIPT_ANGLE_UNITS` 中的可调用函数对象（ScriptAngleUnit）。
expectTypeOf(DEGREE).toBeNumber()
expectTypeOf(RADIAN).toBeNumber()
expectTypeOf(SCRIPT_ANGLE_UNITS.DEGREE).toBeFunction()
expectTypeOf(SCRIPT_ANGLE_UNITS.DEGREE(90)).toBeNumber()
expectTypeOf(SCRIPT_ANGLE_UNITS.RADIAN(1)).toBeNumber()
// 长度单位：模块命名导出 MM 仍是数值常量；脚本运行时全局 MM 是可调用构造器。
expectTypeOf(MM).toBeNumber()
expectTypeOf(SCRIPT_LENGTH_UNITS.MM).toBeFunction()
expectTypeOf(SCRIPT_LENGTH_UNITS.MM(10)).toBeNumber()
expectTypeOf(SCRIPT_LENGTH_UNITS.INCH(2)).toBeNumber()
expectTypeOf(toRadians(90)).toBeNumber()
expectTypeOf(toDegrees(Math.PI)).toBeNumber()

// @ts-expect-error DEGREE(x) 入参必须是 number，不接受字符串
SCRIPT_ANGLE_UNITS.DEGREE('90')
// @ts-expect-error MM(x) 入参必须是 number，不接受字符串
SCRIPT_LENGTH_UNITS.MM('10')
// @ts-expect-error toRadians 入参必须是 number，不接受字符串
toRadians('90deg')

// ── 3. Result<T, E> 判别联合与 BrepError 类型契约 ─────────────────────────────

// 注意：不写 `const rNum: Result<number> = ok(42)` —— TS 对 const 变量会按初始化式做窄化（永远只剩 Ok 分支），
// 掩盖联合判别字段收窄的验证意义；从返回 Result 联合类型的函数取值才保持完整判别联合。
function makeNumResult(): Result<number> {
  return ok(42)
}
function makeStrResult(): Result<number, string> {
  return err('boom')
}
const rNum = makeNumResult()
const rStr = makeStrResult()
expectTypeOf(ok(1)).toEqualTypeOf<Ok<number>>()
expectTypeOf(err('e')).toEqualTypeOf<Err<string>>()

expectTypeOf(isOk(rNum)).toBeBoolean()
expectTypeOf(isErr(rStr)).toBeBoolean()

if (rNum.ok) {
  expectTypeOf(rNum.value).toBeNumber()
} else {
  expectTypeOf(rNum.error.kind).toEqualTypeOf<BrepError['kind']>()
}

if (rStr.ok) {
  expectTypeOf(rStr.value).toBeNumber()
} else {
  expectTypeOf(rStr.error).toBeString()
}

expectTypeOf(unwrap(rNum)).toBeNumber()
expectTypeOf<Result<number>['ok']>().toEqualTypeOf<boolean>()

const brepErr: BrepError = { kind: 'IO', code: 'E_IO', message: 'read failed' }
expectTypeOf(brepErr.code).toBeString()
expectTypeOf<BrepErrorKind>().not.toBeNever()
const okKind: BrepErrorKind = 'KERNEL_OPERATION'
expectTypeOf(okKind).toExtend<BrepErrorKind>()

// @ts-expect-error 未收窄的 Result 联合不能直接取 .value（Err 分支没有 value）
const badAccess: number = rNum.value
// @ts-expect-error BrepError.kind 必须是 9 种合法 kind 之一
const badKind: BrepErrorKind = 'BOGUS_KIND'
// @ts-expect-error BrepError.kind 必填，不能省略
const missingKindErr: BrepError = { code: 'E_X', message: 'x' }
void [badAccess, badKind, missingKindErr, brepErr]

// ── 4. FaijsError 结构化错误契约 ─────────────────────────────────────────────

const fe = faijsError('E_SECTION_TEST', 'no intersection', { hint: 'translate solid', docsRef: '#section' })
expectTypeOf(fe).toEqualTypeOf<FaijsError>()
expectTypeOf(fe).toMatchTypeOf<Error>()
expectTypeOf(fe.code).toBeString()
expectTypeOf(fe.hint).toEqualTypeOf<string | undefined>()
expectTypeOf(fe.toJSON().code).toBeString()

// @ts-expect-error FaijsError 构造器必须同时给 code 和 message
new FaijsError('E_ONLY_CODE')
// @ts-expect-error code 为 readonly，运行期不可改写错误码
fe.code = 'E_REWRITE'

// ── 5. 公开 op 函数签名与 defineOp 声明类型契约 ───────────────────────────────

expectTypeOf(box({ width: 10, depth: 20, height: 30 })).toEqualTypeOf<Promise<Shape>>()
expectTypeOf(box({ from: [0, 0, 0], to: [10, 20, 30] })).toEqualTypeOf<Promise<Shape>>()
// @ts-expect-error box 首参必须是 params 对象，不能传裸字符串
box('10')

expectTypeOf(segLine(0, 0, 10, 0)).toEqualTypeOf<ProfileSegData>()
expectTypeOf(slotSegments(0, 0, 20, 0, 5)).toEqualTypeOf<ProfileSegData[]>()
// @ts-expect-error slotSegments 的半径必须是 number
slotSegments(0, 0, 20, 0, '5')

const extrudeOpts: ExtrudeOptions = { length: 5, upToOffset: 2, both: true }
// @ts-expect-error 未知的 extrude 选项键 amount 不属于 ExtrudeOptions
const badExtrudeOpts: ExtrudeOptions = { amount: 5 }
const profileOpts: ProfileParams = { contours: [], close: true, closeMaxGap: 1 }
// @ts-expect-error closeMaxGap 必须是 number
const badProfileOpts: ProfileParams = { contours: [], closeMaxGap: '1' }
void [extrudeOpts, badExtrudeOpts, profileOpts, badProfileOpts]

// 显式 originKey 已从运行时契约移除：extrude / loft / sweep 选项均不接受该键。
// @ts-expect-error originKey 不属于 ExtrudeOptions（origin 只能来自脚本 Shape 变量）
const extrudeOriginOpts: ExtrudeOptions = { length: 5, originKey: 'ext:part' }
// @ts-expect-error originKey 不属于 LoftOptions
const loftOriginOpts: LoftOptions = { ruled: false, originKey: 'loft:part' }
// @ts-expect-error originKey 不属于 SweepOptions
const sweepOriginOpts: SweepOptions = { originKey: 'sweep:part' }
void [extrudeOriginOpts, loftOriginOpts, sweepOriginOpts]

// defineOp 只收 brep 实现槽：内联字面量声明 mesh 槽在类型层即被拒绝（2026-12-15 分面契约）。
// GOTCHA: TS 超额属性检查只对直接传入的「新鲜对象字面量」生效，先把带 mesh 的对象存成变量再传参会被结构类型放过（运行期 defineOp 仍会拒绝非 brep 槽）。
defineOp({
  name: 'testMeshSlotForbidden',
  // @ts-expect-error defineOp 只接受 brep 实现槽，mesh 字段不合法
  mesh: () => ({ ok: true }),
  brep: () => ({ solid: 1 as unknown as BrepHandle }),
})
// @ts-expect-error defineOp 缺少必填的 brep 实现槽
defineOp({ name: 'missingBrepSlot' })
defineOp({
  name: 'testCollectInputsAllowed',
  collectInputs: () => [],
  brep: () => ({ solid: 1 as unknown as BrepHandle }),
})

// ── 6. *Deg / *Rad XOR 联合类型契约（对齐 resolveAnglePair 的 E_ANGLE_UNIT_CONFLICT）──

type AngleOption = AnglePair<'angle', { width: number }>
const angleDegOnly: AngleOption = { width: 10, angleDeg: 45 }
const angleRadOnly: AngleOption = { width: 10, angleRad: Math.PI / 4 }
const angleWithExplicitUndefined: AngleOption = { width: 10, angleDeg: 45, angleRad: undefined }
// @ts-expect-error *Deg 与 *Rad 互斥，同时填写在 TS 层即被拒绝
const angleBoth: AngleOption = { width: 10, angleDeg: 45, angleRad: Math.PI / 4 }
// @ts-expect-error 角度字段必须是 number
const angleString: AngleOption = { width: 10, angleDeg: '45' }
void [angleDegOnly, angleRadOnly, angleWithExplicitUndefined, angleBoth, angleString]

const wedgeDeg: WedgeParams = { width: 30, height: 20, length: 10, angleDeg: 45 }
const wedgeRad: WedgeParams = { width: 30, height: 20, length: 10, angleRad: Math.PI / 4 }
// @ts-expect-error WedgeParams 的 angleDeg / angleRad 互斥
const wedgeBoth: WedgeParams = { width: 30, height: 20, length: 10, angleDeg: 45, angleRad: Math.PI / 4 }
void [wedgeDeg, wedgeRad, wedgeBoth]

const rotateDeg: RotateTransform = { angleDeg: 90, axis: [0, 0, 1] }
const rotateRad: RotateTransform = { angleRad: Math.PI / 2, axis: [0, 0, 1] }
// @ts-expect-error RotateTransform 的 angleDeg / angleRad 互斥
const rotateBoth: RotateTransform = { angleDeg: 90, angleRad: Math.PI / 2 }
void [rotateDeg, rotateRad, rotateBoth]

declare const cadApi: CadAPI
expectTypeOf(cadApi.box({ from: [0, 0, 0], to: [10, 20, 30] })).toEqualTypeOf<Shape>()
expectTypeOf(cadApi.cylinder(2, { from: [0, 0, 0], to: [0, 0, 5] })).toEqualTypeOf<Shape>()
// @ts-expect-error box 的 from/to 必须是三元坐标
cadApi.box({ from: [0, 0], to: [10, 20, 30] })
expectTypeOf(cadApi.extrude(box({ width: 1, depth: 1, height: 1 }) as never, { length: 5, upToOffset: 2 })).toEqualTypeOf<Promise<Shape>>()
cadApi.wedge({ width: 30, height: 20, length: 10, angleDeg: 45 })
cadApi.wedge({ width: 30, height: 20, length: 10, angleRad: Math.PI / 4 })
// @ts-expect-error CadAPI.wedge 的 angleDeg / angleRad 互斥
cadApi.wedge({ width: 30, height: 20, length: 10, angleDeg: 45, angleRad: Math.PI / 4 })

// ── 7. 多组 AnglePairs 与其余双后缀接口 XOR 契约 ──────────────────────────────

type MultiAngle = AnglePairs<['min', 'max'], { type: 'revolute' }>
const mixedUnits: MultiAngle = { type: 'revolute', minDeg: -90, maxRad: Math.PI / 2 }
// @ts-expect-error 同一 <Base> 的 Deg/Rad 仍互斥（minDeg + minRad）
const sameBaseConflict: MultiAngle = { type: 'revolute', minDeg: -90, minRad: -1 }
void [mixedUnits, sameBaseConflict]

const axis = { origin: [0, 0, 0] as [number, number, number], direction: [0, 0, 1] as [number, number, number] }
const jointDeg: JointSpec = { type: 'revolute', parent: 'a', child: 'b', axis, minDeg: -90, maxDeg: 90, valueDeg: 0 }
const jointMixed: JointSpec = { type: 'revolute', parent: 'a', child: 'b', axis, minDeg: -90, maxRad: Math.PI / 2 }
// @ts-expect-error JointSpec 的 minDeg / minRad 互斥
const jointMinBoth: JointSpec = { type: 'revolute', parent: 'a', child: 'b', axis, minDeg: -90, minRad: -1 }
// @ts-expect-error JointSpec 的 valueDeg / valueRad 互斥
const jointValueBoth: JointSpec = { type: 'revolute', parent: 'a', child: 'b', axis, valueDeg: 10, valueRad: 0.1 }
const dofRad: JointDofSpec = { maxRad: Math.PI, valueRad: 0.5 }
// @ts-expect-error JointDofSpec 的 maxDeg / maxRad 互斥
const dofBoth: JointDofSpec = { maxDeg: 90, maxRad: Math.PI / 2 }
void [jointDeg, jointMixed, jointMinBoth, jointValueBoth, dofRad, dofBoth]

declare const refA: EntityRef
declare const refB: EntityRef
const angleCstrDeg: AngleConstraint = { type: 'angle', valueDeg: 45, a: refA, b: refB }
// @ts-expect-error AngleConstraint 的 valueDeg / valueRad 互斥
const angleCstrBoth: AngleConstraint = { type: 'angle', valueDeg: 45, valueRad: 0.5, a: refA, b: refB }
void [angleCstrDeg, angleCstrBoth]

const grooveRad: DovetailGrooveParams = { depth: 1, depthTolerance: 0, width: 1, widthTolerance: 0, flapsAngleRad: 0.2 }
// @ts-expect-error DovetailGrooveParams 的 flapsAngleDeg / flapsAngleRad 互斥
const grooveBoth: DovetailGrooveParams = { depth: 1, depthTolerance: 0, width: 1, widthTolerance: 0, flapsAngleDeg: 10, flapsAngleRad: 0.2 }
void [grooveRad, grooveBoth]

declare const dovetail: DovetailSplitParams
const _flapsDeg: number | undefined = dovetail.groove.flapsAngleDeg
const _flapsRad: number | undefined = dovetail.groove.flapsAngleRad
void [_flapsDeg, _flapsRad]

// ── 8. stepPlacements 只暴露放置元数据（显示必需契约） ────────────────────────

expectTypeOf(stepPlacements).toBeFunction()
expectTypeOf<StepPlacement['name']>().toEqualTypeOf<string>()
expectTypeOf<StepPlacement['path']>().toEqualTypeOf<string | undefined>()
expectTypeOf<StepPlacement['location']>().toEqualTypeOf<number[] | null>()
declare const placement: StepPlacement
// @ts-expect-error stepPlacements no longer exposes member measurement summaries
void placement.volume

// ── export fast-path option contract ────────────────────────────────────────
expectTypeOf<ExportOptions['stepFastPath']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf<ExportStepOptions['stepFastPath']>().toEqualTypeOf<boolean | undefined>()
const validExportFastPath: ExportOptions = { stepFastPath: true }
const validScriptExportFastPath: ExportStepOptions = { stepFastPath: false }
// @ts-expect-error stepFastPath must be a boolean
const badExportFastPath: ExportOptions = { stepFastPath: 'yes' }
// @ts-expect-error stepFastPath must be a boolean
const badScriptExportFastPath: ExportStepOptions = { stepFastPath: 1 }
void validExportFastPath
void validScriptExportFastPath
void badExportFastPath
void badScriptExportFastPath

// ── export non-solid option contract ────────────────────────────────────────
expectTypeOf<ExportStepOptions['allowNonSolid']>().toEqualTypeOf<boolean | undefined>()
expectTypeOf<ExportOptions['allowNonSolid']>().toEqualTypeOf<boolean | undefined>()
const validScriptExportNonSolid: ExportStepOptions = { allowNonSolid: true }
const validExportNonSolid: ExportOptions = { allowNonSolid: true }
// @ts-expect-error allowNonSolid must be a boolean
const badScriptExportNonSolid: ExportStepOptions = { allowNonSolid: 'yes' }
// @ts-expect-error allowNonSolid must be a boolean
const badExportNonSolid: ExportOptions = { allowNonSolid: 'yes' }
void validScriptExportNonSolid
void validExportNonSolid
void badScriptExportNonSolid
void badExportNonSolid

// ── step compare P2 options contract ────────────────────────────────────────
expectTypeOf<CompareOptions['bboxPrecision']>().toEqualTypeOf<'precise' | 'loose' | undefined>()
expectTypeOf<CompareOptions['topologyShapeMatch']>().toEqualTypeOf<'off' | 'report' | 'gate' | undefined>()
expectTypeOf<StepCompareResult['topologyShape']>().toEqualTypeOf<TopologyShapeMatchResult | undefined>()
expectTypeOf<TopologyShapeMatchResult['fingerprintA']>().toEqualTypeOf<TopologyStructureFingerprint>()
const validCompareP2: CompareOptions = { bboxPrecision: 'loose', topologyShapeMatch: 'gate' }
// @ts-expect-error bboxPrecision only accepts 'precise' | 'loose'
const badCompareBboxPrecision: CompareOptions = { bboxPrecision: 'fast' }
// @ts-expect-error topologyShapeMatch only accepts 'off' | 'report' | 'gate'
const badCompareTopologyShapeMatch: CompareOptions = { topologyShapeMatch: 'strict' }
void validCompareP2
void badCompareBboxPrecision
void badCompareTopologyShapeMatch
// @ts-expect-error stepPlacements no longer exposes member measurement summaries
void placement.bbox
