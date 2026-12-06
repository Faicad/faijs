/**
 * api/modeling-methods — Shape 几何方法面（链式建模默认化方案 §4，2026-12-06）。
 *
 * 定位：
 * - 链式建模的**实体 API 前提**：`cad.box(...).fillet({...})` 可写的前提是
 *   Shape 实例上有 `fillet` 方法。本文件把首批 8 个高频建模 verb 挂到 Shape
 *   实例上（`attachModelingMethods`，solid() 统一调用）。
 * - 与外观方法（attachAppearanceMethods）同款先例：挂实例、不序列化（JSON
 *   丢弃函数）、产物构造点统一调用；两点差别：
 *   1. 几何方法是 **async op 调用**（defineOp 双路径分派、引擎执行），非同步
 *      本地写——执行器对成员调用结果统一 await（vm `emitCall` / interp
 *      `evalCall`），链式语句里返回 Promise 不泄漏；
 *   2. 返回**新 Shape**（几何 op 产新物），非 `this`——外观链返回 this 的
 *      语义不适用于几何。
 * - **委托单一实现**：方法体内调用 `cad.<op>` 的同一 defineOp 函数对象
 *   （禁双实现）；方法签名 = 函数式签名去首参（`s.fillet(opts)` ≡
 *   `cad.fillet(s, opts)`）。血缘/PartRecord/roleTable 随委托自然继承：同一条
 *   语句、同一求值序（receiver 先求值），与手写嵌套 `cad.fillet(cad.box(...),
 *   opts)` 完全同构。
 */

import type { Shape } from '../mesh/types'
import type { SolidShape } from '../shape'
import { setModelingAttacher } from './modeling-attach'
import { fillet } from './fillet'
import { chamfer } from './chamfer'
import { union, subtract, intersect } from './boolean'
import { shell, type ShellParams } from './shell'
import { drill, pocket } from './generated/operations'

/**
 * Shape 几何方法签名（运行时由 attachModelingMethods 挂载；方法不序列化）。
 *
 * 全部方法为 **async**（返回 Promise——几何 op 经引擎执行）；全部方法返回
 * **新 Shape**（不修改 receiver）。签名 = 对应 `cad.<op>` 函数式签名去首参。
 */
export interface ShapeModelingMethods {
  /**
   * 圆角（等半径）——委托 `cad.fillet` 的同一实现。
   * @param params - `{ edges, radius }`：`edges` 为 CadQuery 边选择器字符串（如
   *   `"|Z"`，AI 生成）、EdgeTopoRef[]（UI 拾取产物）或 1 起序号（网格链）；
   *   `radius` 为圆角半径（mm，>0）。
   * @returns 圆角后的新 Shape。
   * @example
   * let f = cad.box(20, 20, 20).fillet({ edges: '|Z', radius: 2 })
   */
  fillet(params: Record<string, unknown>): Promise<SolidShape>
  /**
   * 倒角——委托 `cad.chamfer` 的同一实现。
   * @param params - `{ edges, type, ... }`：`type` 为 `'equal'` |
   *   `'twoDistances'` | `'distanceAngle'`；`equal` 用 `width`，
   *   `twoDistances` 用 `width1`/`width2`，`distanceAngle` 用 `width1`/`angle`。
   * @returns 倒角后的新 Shape。
   * @example
   * let f = cad.box(20, 20, 20).chamfer({ edges: '|Z', type: 'equal', width: 1 })
   */
  chamfer(params: Record<string, unknown>): Promise<SolidShape>
  /**
   * 布尔差集：从本几何中减去其余输入——委托 `cad.subtract` 的同一实现。
   * @param tools - 被减去的几何（依次减去）。
   * @returns 差集后的新 Shape。
   * @example
   * let f = cad.box(20, 20, 20).cut(cad.box(4, 4, 40))
   */
  cut(...tools: Shape[]): Promise<SolidShape>
  /**
   * 布尔并集：合并本几何与其余输入——委托 `cad.union` 的同一实现。
   * @param others - 参与合并的几何。
   * @returns 并集后的新 Shape。
   * @example
   * let f = cad.box(20, 20, 10).join(cad.box(10, 10, 20))
   */
  join(...others: Shape[]): Promise<SolidShape>
  /**
   * 布尔交集：本几何与其余输入的重叠部分——委托 `cad.intersect` 的同一实现。
   * @param others - 参与交集的几何。
   * @returns 交集后的新 Shape。
   * @example
   * let f = cad.box(20, 20, 20).intersect(cad.box(10, 10, 40))
   */
  intersect(...others: Shape[]): Promise<SolidShape>
  /**
   * 钻孔：在指定位置沿轴向钻圆柱孔——委托 `cad.drill` 的同一实现。
   * @param options - `{ at, radius, axis?, depth?/upTo?, offset? }`：`at` 为孔
   *   心（`[x, y]` 投影到 z=0 平面或 `[x, y, z]`）；`radius` > 0；`axis` 默认
   *   `[0, 0, 1]`；`depth` 与 `upTo` 互斥，缺省为通孔。
   * @returns 钻孔后的新 Shape。
   * @example
   * let f = cad.box(30, 30, 30, { centered: true }).hole({ at: [0, 0], radius: 3 })
   */
  hole(options: Record<string, unknown>): Promise<SolidShape>
  /**
   * 挖口袋：把 2D 轮廓沿面内法向拉伸后从实体切去——委托 `cad.pocket` 的同一实现。
   * @param options - `{ profile, depth?/upTo?, offset? }`：`profile` 为 2D 轮廓
   *   （`cad.wire(...)` 产物）；`depth` 与 `upTo` 互斥。
   * @returns 挖空后的新 Shape。
   * @example
   * let f = cad.box(20, 20, 10, { centered: true })
   *   .pocket({ profile: cad.wire([[-2,-2,0],[2,-2,0],[2,2,0],[-2,2,0]], { closed: true }), depth: 3 })
   */
  pocket(options: Record<string, unknown>): Promise<SolidShape>
  /**
   * 抽壳/薄壁：移除指定面并把余下面偏置成等厚薄壁（产物仍是实体）——委托
   * `cad.shell` 的同一实现。
   * @param params - `{ openFaces, thickness }`：`openFaces` 为要移除的面（CadQuery
   *   面选择器字符串如 `">Z"`、FaceTopoRef[] 或 1 起序号）；`thickness` 壁厚
   *   （mm，>0）。
   * @returns 抽壳后的薄壁体（实体，新 Shape）。
   * @example
   * let f = cad.box(20, 20, 20).shell({ openFaces: '>Z', thickness: 2 })
   */
  shell(params: ShellParams): Promise<SolidShape>
}

/**
 * 给 Shape 实例挂载几何方法（幂等：已有 fillet 则跳过）。
 *
 * 所有 solid 产物构造点（solid()）统一调用本函数，链式建模
 * （`cad.box(...).fillet({...})`）由此可用。方法**不序列化**（JSON 丢弃函数）；
 * 方法体内委托 `cad.<op>` 的同一 defineOp 实现（禁双实现）。
 * @param shape 产物 Shape 实例（solid 产物）
 * @returns 挂载后的 shape（类型提升为 `Shape & ShapeModelingMethods`；同一实例原地挂载）
 */
export function attachModelingMethods(shape: Shape): Shape & ShapeModelingMethods {
  const s = shape as Shape & ShapeModelingMethods
  if (typeof s.fillet === 'function') return s
  // 几何方法：async op 委托，返回新 Shape（非 this）。方法体内的 fillet/
  // chamfer/... 引用模块级导入的同一 defineOp 函数对象——与 `cad.<op>` 是
  // 同一实现，链式与函数式执行等价。
  s.fillet = function filletMethod(this: SolidShape, params: Record<string, unknown>) {
    return fillet(this, params) as Promise<SolidShape>
  }
  s.chamfer = function chamferMethod(this: SolidShape, params: Record<string, unknown>) {
    return chamfer(this, params) as Promise<SolidShape>
  }
  s.cut = function cutMethod(this: SolidShape, ...tools: Shape[]) {
    return subtract(this, ...tools) as Promise<SolidShape>
  }
  s.join = function joinMethod(this: SolidShape, ...others: Shape[]) {
    return union(this, ...others) as Promise<SolidShape>
  }
  s.intersect = function intersectMethod(this: SolidShape, ...others: Shape[]) {
    return intersect(this, ...others) as Promise<SolidShape>
  }
  s.hole = function holeMethod(this: SolidShape, options: Record<string, unknown>) {
    return drill(this, options) as Promise<SolidShape>
  }
  s.pocket = function pocketMethod(this: SolidShape, options: Record<string, unknown>) {
    return pocket(this, options) as Promise<SolidShape>
  }
  s.shell = function shellMethod(this: SolidShape, params: ShellParams) {
    return shell(this, params) as Promise<SolidShape>
  }
  return s
}

// 自注册进 shape 侧的注册槽（modeling-attach）：shape.ts 不能静态 import 本
// 模块（shape → ops → define-op → shape 初始化环，见 modeling-attach.ts 文件
// 头）。本模块由 api-namespace 求值（cad 命名空间构建先于任何 op 执行），
// 求值时把 attachModelingMethods 注入槽，solid() 经槽挂载。
setModelingAttacher(attachModelingMethods)

/**
 * 消耗型实例方法名集合——语言层消费判定（live-shapes.lineConsumes）的单一事实源。
 *
 * 建模方法面的契约：每个方法都是**消耗 receiver 的几何 op**——receiver 就是
 * 函数式首参（`part0.hole({...})` 的 `part0` 与 `cad.drill(part0, {...})` 的
 * 首参同位，语义是消费）。消费判定据此把这类成员调用的 receiver 计为被消费
 * 输入；非消耗的实例面（外观/meta/PMI、草图 builder、assembly 成员调用）
 * 不在此列——它们的 receiver 保持豁免（builder/assembly 豁免正是
 * "成员调用不消费 receiver"规则的原始适用域）。
 *
 * **不变量**：本集合 == attachModelingMethods 挂载的方法名集合（钉测试锁定）。
 * 若未来加入不消耗 receiver 的建模方法，必须先改消费判定结构，不许静默漏配。
 */
export const CONSUMING_MODELING_METHODS: ReadonlySet<string> = new Set([
  'fillet',
  'chamfer',
  'cut',
  'join',
  'intersect',
  'hole',
  'pocket',
  'shell',
])
