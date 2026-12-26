/**
 * deferred-tess — 延迟三角化描述符与物化（'defer' 模式，方案 2026-10-21）
 *
 * 见 docs/plans/2026-10-21-weapp-tessellation-defer-plan.md §2。
 *
 * 背景：小程序端运行 faijs 的首要性能开销是 BREP 显示三角化（face.faijs 全量
 * 执行约 30 次 `meshShape`，只有 13 次对应最终终端）。'defer' 模式让每个 BREP op
 * 产出时**不**三角化，挂一个待物化描述符（solid + 创建时记录的参数），由 runtime
 * 在结果收尾时只对**终端**物化——中间产物永不物化。
 *
 * 架构红线（AGENTS.md）：拓扑数据的 mesh 必须与显示 mesh 一致，禁止"同参数再算
 * 一次"的等价性论证。本模块的物化用**创建时记录的参数**调 `kernel.meshShape`，
 * 物化结果写入 shape 的 positions/indices 与 `BREP_TESS` 槽；runtime 把这份结果
 * 同步进 `meshShapeCache`，`buildBrepTopology` 命中**同一份 mesh**——拓扑与显示
 * 完全同源。
 *
 * 零重依赖（sdk.js 静态导入守卫）：运行时只 import `mesh/types`（零依赖模块，
 * 持有 BREP_TESS / BREP_LAZY_TESS / Shape）；`BrepEngineApi` / `BrepHandle` /
 * `BrepMeshResult` 均为类型级 import（构建时擦除，不产生运行时边）。
 */
import { BREP_HANDLE_TESS, BREP_LAZY_TESS, BREP_TESS, type Shape } from '../shape/types'
import { getRuntimeState } from '../runtime-state'
import type { BrepEngineApi } from './engine/primitives'
import type { BrepHandle, BrepMeshResult } from './engine/types'
import { HANDLE_EMPTY_INDICES, HANDLE_EMPTY_POSITIONS } from '../cad-runtime/kernel-mesh-handles'
import type { KernelHandle, KernelMeshHandlePort } from '../cad-runtime/kernel-mesh-handles'
import { FaijsError } from '../api/faijs-error'

/**
 * 延迟三角化描述符（`BREP_LAZY_TESS` 槽值）：待物化的 BREP solid + **创建时记录的
 * 三角化参数**。物化必须用这份参数（与 eager 路径一致），否则拓扑 mesh 与显示 mesh
 * 不同源（架构红线）。
 */
export interface BrepLazyTessDescriptor {
  kernel: BrepEngineApi
  solid: BrepHandle
  linearDeflection: number
  angularDeflection: number
  /**
   * 基本体 op 名（box/cylinder/cone）——物化时补挂 shape.faceRanges（与 eager 路径
   * primitives.ts 的面结构白名单一致；sphere/wedge 面结构未建模，不挂）。
   */
  primitiveOp?: 'box' | 'cylinder' | 'cone'
}

/**
 * 句柄显示模式延迟描述符（`BREP_HANDLE_TESS` 槽值）：只记录待物化的 BREP solid 与
 * 创建时解析好的三角化参数。物化经宿主端口 `meshShapeHandle` 产出 `Shape.mesh`
 * （KernelHandle），JS 不生成任何三角化数组。
 */
export interface BrepHandleTessDescriptor {
  solid: BrepHandle
  linearDeflection: number
  angularDeflection: number
  /** 基本体 op 名（handle 模式物化后按此白名单挂 faceRanges）。 */
  primitiveOp?: 'box' | 'cylinder' | 'cone'
}

/**
 * 构造 handle 模式的 Shape 壳：零长度占位 positions/indices + `BREP_HANDLE_TESS` 描述符。
 * 不调用任何三角化接口。
 * @param desc - 延迟描述符（solid + 已解析精度）。
 * @returns 尚未物化的 Shape 壳。
 */
export function createHandleShapeShell(desc: BrepHandleTessDescriptor): Shape {
  const shape: Shape = { positions: HANDLE_EMPTY_POSITIONS, indices: HANDLE_EMPTY_INDICES }
  shape[BREP_HANDLE_TESS] = desc
  return shape
}

/**
 * 该 shape 是否携带未物化的句柄显示描述符（handle 模式产物）。
 * @param shape - 候选 shape。
 * @returns 携带 `BREP_HANDLE_TESS` 描述符时为 true。
 */
export function isHandleTessShape(shape: Shape): boolean {
  return shape[BREP_HANDLE_TESS] !== undefined
}

/**
 * 读取 handle 模式延迟描述符（无则 undefined）。
 * @param shape - 候选 shape。
 * @returns 描述符或 undefined。
 */
export function getHandleTessDescriptor(shape: Shape): BrepHandleTessDescriptor | undefined {
  return shape[BREP_HANDLE_TESS] as BrepHandleTessDescriptor | undefined
}

/**
 * 物化 handle 模式延迟三角化：校验 BREP 槽句柄与描述符一致后，经端口
 * `shapeHandleOf` + `meshShapeHandle` 取得内核 mesh 句柄写入 `shape.mesh`，并删除描述符。
 * 不写 positions/indices/normals/faceGroups/BREP_TESS；失败时不留下半成品 `shape.mesh`。
 *
 * @param shape - 待物化的 shape（原地写回 `mesh`）。
 * @param port - 宿主注入的 kernel mesh handle port。
 * @param overrides - 可选覆盖（重三角化时传入新的 solid / 精度）。
 * @returns 物化得到的 mesh 句柄；无描述符且未指定 override 时为 undefined。
 */
export async function materializeHandleTessellation(
  shape: Shape,
  port: KernelMeshHandlePort,
  overrides?: { solid?: BrepHandle; linearDeflection?: number; angularDeflection?: number },
): Promise<KernelHandle | undefined> {
  const desc = getHandleTessDescriptor(shape)
  if (!desc && !overrides) return undefined
  const solid = overrides?.solid ?? desc!.solid
  const linearDeflection = overrides?.linearDeflection ?? desc!.linearDeflection
  const angularDeflection = overrides?.angularDeflection ?? desc!.angularDeflection
  const slotSolid = getRuntimeState().slots.get(shape)?.solid as BrepHandle | undefined
  if (slotSolid === undefined || slotSolid !== solid) {
    throw new FaijsError('E_HANDLE_SHAPE_MISMATCH',
      '[faijs] materializeHandleTessellation: BREP slot handle does not match the tessellation descriptor solid',
      { hint: '物化前必须保证 shape 的 BREP 槽句柄与描述符 solid 一致（经 fromBrep 写入）。' })
  }
  const shapeHandle = port.shapeHandleOf(solid)
  if (shapeHandle.kind !== 'shape' || shapeHandle.backend !== port.backend) {
    throw new FaijsError('E_HANDLE_SHAPE_MISMATCH',
      `[faijs] materializeHandleTessellation: port.shapeHandleOf returned ${shapeHandle.backend}/${shapeHandle.kind} (expected ${port.backend}/shape)`,
      { hint: 'shape 句柄必须来自端口包装的同一内核域。' })
  }
  const mesh = await port.meshShapeHandle(shapeHandle, { linearDeflection, angularDeflection })
  shape.mesh = mesh
  if (shape[BREP_HANDLE_TESS] !== undefined) delete shape[BREP_HANDLE_TESS]
  return mesh
}

/**
 * 该 shape 是否携带未物化的延迟三角化（'defer' 模式产物）。
 * @param shape - 候选 shape。
 * @returns 携带 `BREP_LAZY_TESS` 描述符时为 true。
 */
export function isDeferredTessShape(shape: Shape): boolean {
  return (shape as unknown as Record<symbol, unknown>)[BREP_LAZY_TESS] !== undefined
}

/**
 * 物化延迟三角化：用**创建时记录的参数**调 `kernel.meshShape`，写回 shape 的
 * positions/indices + `BREP_TESS` 槽，并删除 `BREP_LAZY_TESS`（幂等——已物化/无
 * 描述符时 no-op，返回 undefined）。
 *
 * 物化结果与 eager 路径**逐字节一致**（同参数、同内核）。调用方（runtime 收尾 /
 * getCachedOutput / mesh 链分派）负责把返回的 brepTess 写进 `meshShapeCache`
 * （PartName 键），使 `buildBrepTopology` 命中同一份 mesh。
 *
 * @param shape - 待物化的 shape（原地写回）。
 * @returns 物化出的三角化结果（含 faceGroups），无描述符时 undefined。
 */
export function materializeTessellation(shape: Shape): BrepMeshResult | undefined {
  const desc = (shape as unknown as Record<symbol, unknown>)[BREP_LAZY_TESS] as
    | BrepLazyTessDescriptor
    | undefined
  if (!desc) return undefined
  const mesh: BrepMeshResult = desc.kernel.meshShape(desc.solid, {
    linearDeflection: desc.linearDeflection,
    angularDeflection: desc.angularDeflection,
  })
  const positions = new Float32Array(mesh.positions)
  const indices = new Uint32Array(mesh.indices)
  shape.positions = positions
  shape.indices = indices
  const brepTess: BrepMeshResult = {
    positions,
    indices,
    normals: new Float32Array(mesh.normals),
    vertexCount: mesh.vertexCount,
    triangleCount: mesh.triangleCount,
    ...(mesh.faceGroups ? { faceGroups: new Int32Array(mesh.faceGroups) } : {}),
    ...(mesh.faceCount !== undefined ? { faceCount: mesh.faceCount } : {}),
  }
  const shapeRec = shape as unknown as Record<symbol, unknown>
  shape.normals = brepTess.normals
  shapeRec[BREP_TESS] = brepTess
  delete shapeRec[BREP_LAZY_TESS]
  // 基本体 defer 物化后补挂 faceRanges（eager 路径 primitives.ts 同款结构、同款
  // 面白名单；面序号契约见 Shape.faceRanges——setFaceColor 必须可用）。
  if (
    desc.primitiveOp !== undefined &&
    mesh.faceGroups !== undefined &&
    shape.faceRanges === undefined
  ) {
    const fg = mesh.faceGroups
    const faceRanges: NonNullable<Shape['faceRanges']> = []
    for (let f = 0; f * 3 + 2 < fg.length; f++) {
      faceRanges.push({ start: fg[f * 3] / 3, count: fg[f * 3 + 1] / 3 })
    }
    shape.faceRanges = faceRanges
  }
  return brepTess
}
