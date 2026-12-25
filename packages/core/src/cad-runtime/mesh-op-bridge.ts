/**
 * cad-runtime/mesh-op-bridge — cad 侧与 `cad_mesh` 面之间的**唯一协议**。
 *
 * 网格 op 由 `@faicad/faijs-mesh` 实现，core 不能反向依赖它；两包之间只共享这一份
 * 约定，靠 `Symbol.for` 取得同一符号（跨包、跨 bundle 都成立）：
 *
 * 1. **op 标记**：网格命名空间里的每个 op 函数挂 `MESH_OP_META`；`registerLib` 用它
 *    推断 `autoLift: false`（网格 op 不能被 `compatOp` 当 brep 函数包装）。
 * 2. **ctx 注入**：`createRuntime` 通过 `setMeshOpCtxProvider` 写入运行时 ctx；
 *    `cad_mesh.fromBrep` 用 `getMeshOpCtx().tessellate` 按密度重三角化。
 *
 * 本文件不得 import 任何网格实现（`mesh/**`、`sdf/**`、`manifold`）。
 */

import type { Shape } from '../shape/types'
import { brepOf } from '../shape'
import { getBackends, getTessellation } from '../runtime-state'
import { OpError } from '../api/internal/result-unwrap'

/** op 元数据键。`registerLib` 的 autoLift 推断与符号表扫描都读它。 */
export const MESH_OP_META: unique symbol = Symbol.for('faijs.meshOpMeta')

/** `cad_mesh` op 元数据。 */
export interface MeshOpMeta {
  /** 脚本面 op 名（与命名空间键一致）。 */
  name: string
}

/**
 * 给实现函数挂网格 op 元数据。
 * @param name - 脚本面 op 名。
 * @param fn - 实现函数。
 * @returns 原函数（已挂元数据）。
 */
export function meshOp<T extends (...args: never[]) => unknown>(name: string, fn: T): T {
  Object.defineProperty(fn, MESH_OP_META, {
    value: { name } satisfies MeshOpMeta,
    enumerable: false,
    configurable: false,
  })
  return fn
}

/**
 * 一个命名空间里是否至少有一个 `cad_mesh` op（`registerLib` 的 autoLift 推断用）。
 * @param ns - 候选命名空间对象。
 * @returns 至少命中一个网格 op 时为 true。
 */
export function hasMeshOp(ns: Record<string, unknown>): boolean {
  for (const value of Object.values(ns)) {
    if (typeof value === 'function' && (value as unknown as Record<symbol, unknown>)[MESH_OP_META]) return true
  }
  return false
}

/** `defineMeshOp` 的 `ctx`：只有 `fromBrep` 用得到（方案 D13）。 */
export interface MeshOpCtx {
  /**
   * 按显示密度重新三角化 `Shape`，**不改写** `Shape` 自身的显示三角。
   * @param shape - 待三角化的实体。
   * @param density - 目标密度（`tol` 弦高 / `angular` 角度）。
   */
  tessellate(shape: Shape, density: { tol?: number; angular?: number }): Shape
}

/** 运行时装配的 ctx provider（`createRuntime` 唯一写入点）。 */
let meshCtxProvider: (() => MeshOpCtx) | undefined

/**
 * 注册 `MeshOpCtx` 提供者（宿主/运行时装配期调用，方案 §6.5 第 6 条）。
 * @param provider - 返回当前运行时 ctx 的工厂；`undefined` 表示卸载。
 */
export function setMeshOpCtxProvider(provider: (() => MeshOpCtx) | undefined): void {
  meshCtxProvider = provider
}

/**
 * 取当前运行时的网格 ctx；未注入时退化为缺省 `tessellate`。
 * @returns 网格 op ctx。
 */
export function getMeshOpCtx(): MeshOpCtx {
  return meshCtxProvider ? meshCtxProvider() : { tessellate: defaultTessellate }
}

/**
 * 缺省 `tessellate`：按给定密度调当前 BREP 内核重新三角化**副本**（原 `Shape` 不变）。
 *
 * 导出是给宿主与测试用的：网格包在 `MeshOpCtx` 缺省装配里引用它，core 的协议
 * 契约测试也直接钉它（`packages/core/test/api/mesh-bridge-contract.test.ts`）。
 * @param shape - 待三角化的实体。
 * @param density - `tol` 弦高 / `angular` 角度；缺省项沿用当前显示密度。
 * @returns 带新三角的 `Shape` 副本（句柄与拓扑不变，原 `Shape` 不被改写）。
 */
export function defaultTessellate(shape: Shape, density: { tol?: number; angular?: number }): Shape {
  const kernel = (getBackends().kernel as {
    brep?: {
      meshShape?: (
        solid: unknown,
        opts: { linearDeflection: number; angularDeflection: number },
      ) => { positions: ArrayLike<number>; indices: ArrayLike<number>; normals?: ArrayLike<number> }
    }
  } | undefined)?.brep
  const solid = brepOf(shape)
  if (!kernel?.meshShape || !solid) {
    throw new OpError(
      'fromBrep',
      'E_BREP_UNSUPPORTED',
      'cad_mesh.fromBrep: no BREP kernel — pass a shape produced by this runtime, or omit { tol } to reuse its display triangles',
    { hint: '当前 BREP 引擎不支持该 op 或当前引擎未初始化：按错误信息切换/注册引擎，或改用引擎支持的等价 op。' })
  }
  const current = getTessellation()
  const mesh = kernel.meshShape(solid, {
    linearDeflection: density.tol ?? current.linearDeflection,
    angularDeflection: density.angular ?? current.angularDeflection,
  })
  return {
    ...shape,
    positions: new Float32Array(mesh.positions),
    indices: new Uint32Array(mesh.indices),
    ...(mesh.normals ? { normals: new Float32Array(mesh.normals) } : {}),
  } as Shape
}