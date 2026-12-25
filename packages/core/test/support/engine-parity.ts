/**
 * engine-parity — OCCT ↔ smlib 双引擎对拍测试辅助（方案 §4.3 / P2-2，纯测试侧）。
 *
 * 每个引擎都在干净的引擎注册表上创建独立 runtime，测量同一组几何/拓扑指标：
 * volume / area / centroid / tight bbox / nSolids / nFaces / nEdges / isValid。
 * 引擎切换是进程级单例（registerOcctBrepEngine / registerSmlibBrepEngine），
 * 因此调用必须串行；调用结束会 dispose runtime 并重置注册表，避免污染后续用例。
 */

import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { registerSmlibBrepEngine } from '../../src/brep/engine/adapters/smlib'
import { __resetEngineRegistriesForTests } from './engine-registry-reset'
import { createApiNamespaceWithEditorOps } from './editor-ops'
import type {} from './modes'
import type { Vec3 } from './geometry-oracle'

export type ParityEngine = 'occt' | 'smlib'

export interface EngineMetrics {
  volume: number
  area: number
  centroid: Vec3
  bboxMin: Vec3
  bboxMax: Vec3
  dims: Vec3
  nSolids: number
  nFaces: number
  nEdges: number
  isValid: boolean
  shapeType: string
}

export type EngineRunResult =
  | { ok: true; metrics: EngineMetrics }
  | { ok: false; callee: string; code?: string; message: string }

function hostPorts(): HostPorts {
  return { events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts
}

/**
 * 在指定引擎上执行脚本并测量 `part` 对应的 BREP 实体。
 *
 * @param engine - 目标 BREP 引擎（occt / smlib）。
 * @param script - faijs 脚本；需调用 `part.keep()` 保留输出。
 * @param part - 输出零件名，默认 `part`。
 * @returns 成功时返回几何/拓扑指标，失败时返回失败语句与稳定错误码。
 */
export async function runScriptOnEngine(
  engine: ParityEngine,
  script: string,
  part = 'part',
): Promise<EngineRunResult> {
  __resetEngineRegistriesForTests()
  if (engine === 'smlib') await registerSmlibBrepEngine()
  else await registerOcctBrepEngine()
  const runtime = new CadRuntime(hostPorts(), { cad: createApiNamespaceWithEditorOps() })
  try {
    const result = await runtime.execute(script)
    if (result.failedAt) {
      const failed = result.failedAt as { callee: string; code?: string; message: string }
      return {
        ok: false,
        callee: failed.callee,
        ...(failed.code !== undefined ? { code: failed.code } : {}),
        message: failed.message,
      }
    }
    const brep = result.brepSolids?.get(asPartName(part))
    if (!brep) {
      return { ok: false, callee: '<result>', message: `no BREP solid produced for part "${part}"` }
    }
    const kernel = brep.kernel
    const shape = brep.solid
    const bbox = kernel.getBoundingBox(shape, false)
    const centroid = kernel.getCenterOfMass(shape)
    const bboxMin = { x: bbox.xmin, y: bbox.ymin, z: bbox.zmin }
    const bboxMax = { x: bbox.xmax, y: bbox.ymax, z: bbox.zmax }
    return {
      ok: true,
      metrics: {
        volume: kernel.getVolume(shape),
        area: kernel.getSurfaceArea(shape),
        centroid: { x: centroid.x, y: centroid.y, z: centroid.z },
        bboxMin,
        bboxMax,
        dims: {
          x: bboxMax.x - bboxMin.x,
          y: bboxMax.y - bboxMin.y,
          z: bboxMax.z - bboxMin.z,
        },
        nSolids: kernel.subShapeCount(shape, 'solid'),
        nFaces: kernel.subShapeCount(shape, 'face'),
        nEdges: kernel.subShapeCount(shape, 'edge'),
        isValid: kernel.isValid(shape),
        shapeType: String(kernel.shapeType(shape)).toLowerCase(),
      },
    }
  } finally {
    runtime.dispose()
    __resetEngineRegistriesForTests()
  }
}

/** 跨引擎数值容差契约（不是放宽到“看起来差不多”，每一项都在用例注释里给出依据）。 */
export interface ParityTolerance {
  volumeRel: number
  areaRel: number
  centroidAbs: number
  bboxAbs: number
}

/**
 * 依据 OCCT 结果推导跨引擎容差：
 * - 体积：2e-4 相对（实测各曲面最大差 ~1.4e-6，留两个量级余量覆盖 smlib 三角化积分误差）
 * - 面积：1e-3 相对（回转/球面参数化积分实测最大差 ~1.1e-4）
 * - 质心：max(5e-3, 2e-4·对角线) 绝对（圆环质心实测偏移 ~2.5e-3）
 * - 包围盒：1e-3 绝对（tight bbox 实测逐位一致，保留内核浮点容差）
 */
export function parityTolerance(occt: EngineMetrics): ParityTolerance {
  const diag = Math.hypot(occt.dims.x, occt.dims.y, occt.dims.z)
  return {
    volumeRel: 2e-4,
    areaRel: 1e-3,
    centroidAbs: Math.max(5e-3, 2e-4 * diag),
    bboxAbs: 1e-3,
  }
}

/** 计算向量 Euclidean 距离。 */
export function vdistance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

export type ParityNumericField = 'volume' | 'area' | 'centroid' | 'bboxMin' | 'bboxMax' | 'dims'
export type ParityCountField = 'nSolids' | 'nFaces' | 'nEdges'

/** 一列语法支持的规范化形态，用于把同一几何 op 的定位/命名差异收进声明。 */
export interface AllowedFieldDifference {
  field: ParityCountField
  occt: number
  smlib: number
  reason: string
}