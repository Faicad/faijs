/**
 * api/modeling-attach — Shape 几何方法的注册槽（模块初始化环切断点，
 * 链式建模默认化方案 §4，2026-12-06）。
 *
 * 为什么需要槽：solid() 要给产物挂几何方法（`attachModelingMethods`），但
 * 方法实现委托 op 模块（fillet/boolean/…），而 op 模块在**模块顶层**就调用
 * `defineOp`；define-op 又运行时依赖 shape（isShape/solid/fromBrep/getSlot，
 * define-op.ts:39）。若 shape 静态 import modeling-methods，则
 * shape → modeling-methods → op → define-op → shape 构成初始化环：op 模块
 * 在 define-op 求值中途被求值，`DUAL_OP_META` 尚在 TDZ → ReferenceError
 * （实测 4 个套件加载失败）。
 *
 * 形状侧（shape.ts）只依赖本槽——零运行时依赖、不成环。attacher 由
 * modeling-methods 模块求值时自注册（`setModelingAttacher`），求值边挂在
 * api-namespace（cad 命名空间构建先于任何 op 执行，注册时序有保证）。
 * 槽未注册时 `applyModelingAttach` 原样放行（直接 import op 模块调用、
 * 未经命名空间的路径——此时产物不带几何方法，与外观方法先例一致）。
 */

import type { Shape } from '../shape/types'
import type { ShapeModelingMethods } from './modeling-methods'

/** 几何方法挂载器（= attachModelingMethods）。 */
export type ModelingAttacher = (shape: Shape) => Shape & ShapeModelingMethods

let attacher: ModelingAttacher | undefined

/**
 * 注册几何方法挂载器（modeling-methods 模块求值时调用一次）。
 * @param fn - 挂载器（attachModelingMethods）。
 */
export function setModelingAttacher(fn: ModelingAttacher): void {
  attacher = fn
}

/**
 * 给 solid 产物挂几何方法（solid() 构造点调用）。
 * 槽未注册时原样放行（见文件头：不经命名空间的直接 op 调用路径）。
 * @param shape - solid 产物。
 * @returns 挂载后的 shape（同一实例原地挂载；未注册时原样返回）。
 */
export function applyModelingAttach(shape: Shape): Shape {
  return attacher === undefined ? shape : attacher(shape)
}
