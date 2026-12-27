/**
 * native-history — 引擎是否原生提供某个 `*WithHistory` 面演化核函数。
 *
 * op 实现体内选实现轨（调 `*WithHistory` 还是裸方法）时读这里：这是一条**引擎事实**，
 * 与 op 无关，因此不挂在 op 声明上，也没有任何"能力表"参与——「引擎能不能做这件事」
 * 由引擎身份静态决定，写代码的时刻就是常量。
 *
 * 两个真实引擎的事实（本模块是唯一归属，别处不再声明）：
 * - `occt`：12 个 `*WithHistory` 全有（`occt-wasm@5.6.0` 原生导出）。
 * - `brepkit`：只有 `fuseWithHistory` / `cutWithHistory` / `filletWithHistory`
 *   （`brepkit-kernel/brepkitKernel.ts` 的面演化三员，其余为 `unsupported(...)` 桩）。
 *
 * 未知 / 未装配引擎（含测试替身 `brep_mock`）→ 一律 `false`：拿不到事实时按"没有"处理，
 * 让 op 走裸方法轨（几何仍正确，只是不产面演化），绝不假设引擎有历史。
 *
 * 零重依赖：只读运行期装配配置（引擎 id），不 import 任何平台内核。
 */

import { getBackends } from '../../runtime-state'
import type { BrepEvolutionKind } from './types'

/**
 * 各引擎**原生提供**的面演化核函数（常量表，非运行时探测）。
 *
 * 为什么是常量而不是"探测实现面"：所有适配器的 `*WithHistory` 成员都在 API 对象里
 * **有函数**——没实现的也放一个 `unsupported(...)` 桩，故
 * `typeof api.xWithHistory === 'function'` 恒为真，探测不出"真有还是桩"。
 */
const NATIVE_HISTORY_BY_ENGINE: Readonly<Record<string, readonly BrepEvolutionKind[]>> = {
  occt: [
    'fuseWithHistory',
    'cutWithHistory',
    'intersectWithHistory',
    'filletWithHistory',
    'chamferWithHistory',
    'translateWithHistory',
    'rotateWithHistory',
    'mirrorWithHistory',
    'scaleWithHistory',
    'shellWithHistory',
    'offsetWithHistory',
    'thickenWithHistory',
    'extrudeWithHistory',
    'revolveWithHistory',
    'loftWithHistory',
    'pipeWithHistory',
    'sweepWithHistory',
    'draftWithHistory',
    'chamferDistAngleWithHistory',
    'unifySameDomainWithHistory',
    'offsetFacesWithHistory',
  ],
  brepkit: ['fuseWithHistory', 'cutWithHistory', 'filletWithHistory'],
  // smlib (2026-11-21)：适配器已实现 fuse/cut/intersect 的 *WithHistory
  // （hash 集合差实现，见 smlibKernel.ts:1568-1582）。只声明布尔三项——这是
  // booleanBrep 定轨读的能力，缺它则 roleTable 全程不传播，后续按 role 解析
  // 边/面的 op（如字符串选择器 fillet）在复合体上必然失败。filletWithHistory
  // 虽也有实现，但 fillet op 直接调 filletWithRoleTable、不读本表，故不列入。
  smlib: ['fuseWithHistory', 'cutWithHistory', 'intersectWithHistory'],
}

/**
 * 当前 BREP 引擎是否原生实现该 `*WithHistory`（静态；读引擎身份，不读任何声明表）。
 *
 * @param kind - the evolution kernel function name to test.
 * @returns true when the current engine natively implements it; false otherwise
 * (including when no engine is assembled / the engine is unknown).
 */
export function hasNativeHistory(kind: BrepEvolutionKind): boolean {
  const engineId = getBackends().config.brepEngineId
  return engineId != null && (NATIVE_HISTORY_BY_ENGINE[engineId]?.includes(kind) ?? false)
}

/**
 * 集合差演化引擎：`*WithHistory` 只返回输入/结果面 hash 的集合差（modified /
 * generated 恒空），且 `subShapeHashes` 是 `ordinalHash(owner, i)`——hash 跨 op
 * 必变。它们的「历史」不是权威映射，登记/刷新不得按 hash 差集或 hash 定向。
 */
const SET_DIFF_HISTORY_ENGINES: ReadonlySet<string> = new Set(['smlib'])

/**
 * 当前 BREP 引擎的 `*WithHistory` 是否是**权威映射演化**（静态；引擎身份决定）。
 *
 * 与 `hasNativeHistory` 的区别：后者回答「引擎有没有这个函数」（smlib 的集合差
 * 实现也算有），前者回答「演化能否当权威映射消费」——只有真 BOP 历史（occt
 * 12 员 / brepkit 3 员）才算。smlib 上按 hash 差集判新面会把**每一个**结果面都
 * 判成新造、按 hash 定向刷新会全部 miss，这条引擎必须走几何对账
 * （`registerCutNewFacesByGeom` / `reconcileRoleTableByGeom`，D4）。
 *
 * 未知 / 未装配引擎（含测试替身）→ 一律 `false`：拿不到事实按「不是权威」处理。
 *
 * @param kind - the evolution kernel function name to test.
 * @returns true when the engine's evolution is an authoritative face mapping.
 */
export function hasAuthoritativeHistory(kind: BrepEvolutionKind): boolean {
  const engineId = getBackends().config.brepEngineId
  if (engineId == null) return false
  if (SET_DIFF_HISTORY_ENGINES.has(engineId)) return false
  return NATIVE_HISTORY_BY_ENGINE[engineId]?.includes(kind) ?? false
}

/**
 * True when the assembled engine's `subShapeHashes` are content hashes that may
 * be used for unchanged-hash matching in journal propagation.
 *
 * Set-diff engines (`smlib`) and unassembled/mock engines return false: their
 * hashes cannot identify surviving sub-shapes across ops, so propagation must
 * take the explicit `noTracking` path instead of guessing by hash equality.
 *
 * @returns true when the assembled engine has authoritative content hashes.
 */
export function isAuthoritativeHashEngine(): boolean {
  const engineId = getBackends().config.brepEngineId
  if (engineId == null || SET_DIFF_HISTORY_ENGINES.has(engineId)) return false
  // Unknown / mock engine ids have no demonstrated content-hash contract:
  // do not use hash equality to propagate durable identities on them.
  return Object.prototype.hasOwnProperty.call(NATIVE_HISTORY_BY_ENGINE, engineId)
}
