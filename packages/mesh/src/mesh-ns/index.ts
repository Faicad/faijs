/**
 * `cad_mesh` 命名空间 — 网格面的脚本面（方案 2026-12-15-api-split-brep-mesh §6.8）。
 *
 * 与 `cad` 的分工（方案 §6.1 不变量 2）：
 * - `cad` 只吃吐 BREP `Shape`（必有句柄）；`cad` 只支持 BREP，不支持 mesh；
 * - `cad_mesh` 只吃吐 `MeshShape`，且 mesh 完全不支持拓扑（没有 face/edge/vertex
 *   拓扑、没有 TopoRef/拓扑表；`faceRanges` 只是显示三角分组，不是拓扑）；
 * - 拓扑只在 BREP 面存在；只有 `cad` 的 BREP 形状参与拓扑身份与解析；
 * - 跨界只有两条边：`cad.fromMesh`（网格 → 实体）与 `cad_mesh.fromBrep`（实体 → 网格）。
 *
 * 本文件是**唯一**装配点：`createRuntime` 内置注册为保留绑定 `cad_mesh`。op 名是
 * 脚本面契约，函数名（`load` / `union` …）只在这里出现，语言层不认识它们。
 */

import type { Shape } from '@faicad/faijs/shape/types'
import { getMeshOpCtx, meshOp } from '@faicad/faijs/cad-runtime/mesh-op-bridge'
import { weldIndexedMesh } from '@faicad/faijs/shape/weld-indexed'
import { assertMeshShape, isMeshShape, toMeshShape, type MeshShape } from '@faicad/faijs/shape/mesh-shape'
import type { BoundingBox } from '@faicad/faijs/shape/types'
import type { UnitName } from '@faicad/faijs/units'
import { OpError } from '@faicad/faijs/api/internal/result-unwrap'
import { CONTRACT_VERSION, getBackends } from '@faicad/faijs/runtime-state'
import { importFile } from '../mesh/io'
import { knurl as knurlMesh } from '../mesh/knurl'
import { intersect as meshIntersect, subtract as meshSubtract, union as meshUnion } from '../mesh/boolean'
import { rotateEulerXyz, scaleVec3, translate as translateMesh } from '../mesh/transform'
import { boundingBox, volume as meshVolume } from '../mesh/query'
import { runSdf } from '../sdf/sdf-runner'
import { exportStl as exportStlBytes } from '@faicad/faijs/api/export-stl'
import { export3mf as export3mfBytes } from '@faicad/faijs/api/export-3mf'
import { alignTo as alignToCore, type AlignPlan } from '@faicad/faijs/api/align'
import { sections } from './sections'


// ── 参数归一 ────────────────────────────────────────────────────────────────

/** 焊接缺省容差（mm）：`cad_mesh.weld` 与 `fromBrep` 的默认焊接共用同一值。 */
const WELD_TOL_DEFAULT = 1e-4

function requireUnit(unit: unknown, opName: string): UnitName {
  if (typeof unit !== 'string' || unit.length === 0) {
    throw new OpError(opName, 'E_MESH_UNIT_REQUIRED', `${opName}: E_MESH_UNIT_REQUIRED — pass { unit: 'mm' } (the file declares no unit)`, { hint: '源文件未声明单位：在参数里显式传 unit，例如 { unit: "mm" }。' })
  }
  return unit as UnitName
}

function optionsOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function meshInputs(value: unknown, opName: string): MeshShape[] {
  if (Array.isArray(value)) return value.map((v) => assertMeshShape(v, opName))
  return [assertMeshShape(value, opName)]
}

function flatten(shape: MeshShape): MeshShape[] {
  return shape.children && shape.children.length > 0 ? shape.children.flatMap(flatten) : [shape]
}

// ── 导入 ───────────────────────────────────────────────────────────────────

/**
 * 加载三角网格文件（STL / 3MF）。多对象 3MF 的子件在 `children`，始终返回单个 `MeshShape`。
 * @param file - 资源键（与 `cad.load` 同一条 assets 通道）。
 * @param options - `unit` 显式声明源单位；文件与入参都没有单位时报 `E_MESH_UNIT_REQUIRED`。
 */
const load = meshOp('load', async (
  fileOrOptions: string | { file: string; unit?: UnitName },
  maybeOptions?: { unit?: UnitName },
): Promise<MeshShape> => {
  // 两种写法都收（faijs 宗旨：同一意图允许多种写法）：`load('a.stl', { unit })`
  // 与 `load({ file: 'a.stl', unit })`。
  const file = typeof fileOrOptions === 'string' ? fileOrOptions : fileOrOptions?.file
  const options = typeof fileOrOptions === 'string' ? maybeOptions : fileOrOptions
  if (typeof file !== 'string' || file.length === 0) {
    throw new OpError('load', 'E_ARGS_FORM', 'cad_mesh.load: pass a file name — load("a.stl") or load({ file: "a.stl" })', { hint: 'cad_mesh.load 要传文件名：cad_mesh.load("a.stl") 或 cad_mesh.load({ file: "a.stl" })。' })
  }
  const assets = getBackends().assets as { resolveByKey?: (key: string) => Promise<{ bytes: ArrayBuffer }> } | undefined
  if (!assets?.resolveByKey) {
    throw new OpError('load', 'E_OP_FAILED', 'cad_mesh.load: assets backend is required — the host must provide ports.assets', { hint: '宿主未提供资产后端：配置 ports.assets.resolveByKey 后再调用 cad_mesh.load。' })
  }
  const ext = String(file).toLowerCase().split('.').pop() ?? ''
  if (ext !== 'stl' && ext !== '3mf') {
    throw new OpError('load', 'E_ARGS_FORM', `cad_mesh.load: "${file}" —— cad_mesh 只读 STL/3MF：改成 cad_mesh.load('scan.stl', { unit: 'mm' })；STEP/BREP 走 cad.load('part.step')`, { hint: 'cad_mesh 只支持 STL/3MF：STEP/BREP 文件请改用 cad.load(...) 导入。' })
  }
  const bytes = (await assets.resolveByKey(file)).bytes
  const unitOpt = optionsOf(options).unit
  const imported = await importFile(bytes, ext === '3mf' ? '3mf' : 'stl', unitOpt ? { unit: requireUnit(unitOpt, 'load') } : undefined)
  const unit = imported.unit ?? requireUnit(unitOpt, 'load')
  const children = imported.parts.length > 1 ? imported.parts.map((p) => toMeshShape(p, unit)) : undefined
  return toMeshShape(imported.shape, unit, { children })
})

// ── 生成 ───────────────────────────────────────────────────────────────────

/**
 * 距离场采样成网格。
 * @param options - `code`（SDF 模板源码）、`unit`（必填）、`box`/`resolution`/`params`。
 */
const sdf = meshOp('sdf', async (options: {
  code: string
  unit: UnitName
  box?: [number, number, number, number, number, number] | { min: [number, number, number]; max: [number, number, number] }
  resolution?: number
  params?: Record<string, number>
}): Promise<MeshShape> => {
  const opts = optionsOf(options)
  const code = typeof opts.code === 'string' ? opts.code : undefined
  if (!code) throw new OpError('sdf', 'E_ARGS_FORM', 'cad_mesh.sdf: pass { code } (SDF template source)', { hint: 'cad_mesh.sdf 需要 SDF 模板源码：在参数里传 { code: "..." }。' })
  const unit = requireUnit(opts.unit, 'sdf')
  const resolution = typeof opts.resolution === 'number' && opts.resolution > 0 ? opts.resolution : 1
  const bounds = normalizeBounds(opts.box)
  const params = (opts.params && typeof opts.params === 'object' ? opts.params : {}) as Record<string, number>
  const sampled = await runSdf(code, params, bounds, resolution)
  return toMeshShape({ positions: sampled.positions, indices: sampled.indices }, unit)
})

function normalizeBounds(box: unknown): [number, number, number, number, number, number] {
  if (Array.isArray(box) && box.length === 6) return box as [number, number, number, number, number, number]
  if (box && typeof box === 'object') {
    const b = box as { min?: [number, number, number]; max?: [number, number, number] }
    if (b.min && b.max) return [b.min[0], b.min[1], b.min[2], b.max[0], b.max[1], b.max[2]]
  }
  throw new OpError('sdf', 'E_ARGS_FORM', 'cad_mesh.sdf: pass box as [x0,y0,z0,x1,y1,z1] or { min, max }', { hint: 'box 边界格式不对：传 [x0,y0,z0,x1,y1,z1] 或 { min: [x,y,z], max: [x,y,z] }。' })
}

/**
 * 滚花：在网格上加纹理。入参必须是 `MeshShape`（BREP 输入不可能到达这里）。
 * @param mesh - 输入网格。
 * @param params - 滚花参数（沿用 `cad.knurl` 的参数面）。
 */
const knurl = meshOp('knurl', async (mesh: MeshShape, params?: Record<string, unknown>): Promise<MeshShape> => {
  const input = assertMeshShape(mesh, 'knurl')
  const out = await knurlMesh(input as unknown as Shape, (params ?? {}) as never)
  return toMeshShape(out, input.unit, { name: input.name })
})

// ── 布尔 ───────────────────────────────────────────────────────────────────

/**
 * 网格并集（manifold 内核）。
 * @param shapes - 两个及以上网格。
 */
const union = meshOp('union', async (...shapes: MeshShape[]): Promise<MeshShape> => {
  const inputs = meshInputs(shapes, 'union')
  if (inputs.length < 2) throw new OpError('union', 'E_ARGS', 'cad_mesh.union: need at least two meshes', { hint: 'cad_mesh.union 至少需要两个网格：把要合并的网格都传进来。' })
  const [first, ...rest] = inputs as unknown as Shape[]
  const out = await meshUnion(first, rest[0], ...rest.slice(1))
  return toMeshShape(out, inputs[0].unit)
})

/**
 * 网格差集（A − B）。
 * @param a - 被减网格。
 * @param b - 减去的网格。
 */
const subtract = meshOp('subtract', async (a: MeshShape, b: MeshShape): Promise<MeshShape> => {
  const [left, right] = meshInputs([a, b], 'subtract')
  const out = await meshSubtract(left as unknown as Shape, right as unknown as Shape)
  return toMeshShape(out, left.unit)
})

/**
 * 网格交集。
 * @param a - 网格 A。
 * @param b - 网格 B。
 */
const intersect = meshOp('intersect', async (a: MeshShape, b: MeshShape): Promise<MeshShape> => {
  const [left, right] = meshInputs([a, b], 'intersect')
  const out = await meshIntersect(left as unknown as Shape, right as unknown as Shape)
  return toMeshShape(out, left.unit)
})

// ── 变换（改写顶点，不写 transform，方案 D16） ──────────────────────────────

/**
 * 平移：直接改写顶点。
 * @param mesh - 输入网格。
 * @param offset - 位移向量（mm）。
 */
const translate = meshOp('translate', (mesh: MeshShape, offset: [number, number, number]): MeshShape => {
  const input = assertMeshShape(mesh, 'translate')
  const out = translateMesh(input as unknown as Shape, offset)
  return toMeshShape(out, input.unit, { name: input.name })
})

/**
 * 包围盒对齐：沿轴平移，使包围盒的指定锚点落到目标坐标。
 * 与 `cad.alignTo` 同一份实现（`@faicad/faijs/api/align`），网格侧只差重新贴回
 * `unit` / `name`。
 * @param mesh - 输入网格。
 * @param plan - `{ x?: [anchor, target], y?: ..., z?: ... }`，锚点 `min|center|max`。
 */
const alignTo = meshOp('alignTo', async (mesh: MeshShape, plan: AlignPlan): Promise<MeshShape> => {
  const input = assertMeshShape(mesh, 'alignTo')
  const out = await alignToCore(input as unknown as Shape, plan)
  return toMeshShape(out, input.unit, { name: input.name })
})

/**
 * 旋转（欧拉角，度）：直接改写顶点。
 * @param mesh - 输入网格。
 * @param angles - `[rx, ry, rz]`，单位度。
 */
const rotate = meshOp('rotate', (mesh: MeshShape, angles: [number, number, number]): MeshShape => {
  const input = assertMeshShape(mesh, 'rotate')
  const out = rotateEulerXyz(input as unknown as Shape, angles)
  return toMeshShape(out, input.unit, { name: input.name })
})

/**
 * 缩放：直接改写顶点。
 * @param mesh - 输入网格。
 * @param factor - 均匀系数或 `[sx, sy, sz]`。
 */
const scale = meshOp('scale', (mesh: MeshShape, factor: number | [number, number, number]): MeshShape => {
  const input = assertMeshShape(mesh, 'scale')
  const out = scaleVec3(input as unknown as Shape, factor)
  return toMeshShape(out, input.unit, { name: input.name })
})

// ── 组合 ───────────────────────────────────────────────────────────────────

/**
 * 结构组合（不合并几何）。多零件装配用。
 * @param meshes - 成员网格（数组或 `MeshShape.children`）。
 */
const compound = meshOp('compound', (meshes: MeshShape[] | MeshShape): MeshShape => {
  const members = meshInputs(meshes, 'compound').flatMap(flatten)
  if (members.length === 0) {
    return { kind: 'mesh', positions: new Float32Array(0), indices: new Uint32Array(0), unit: 'mm', children: [] }
  }
  let vCount = 0
  let iCount = 0
  for (const m of members) {
    vCount += m.positions.length / 3
    iCount += m.indices.length
  }
  const positions = new Float32Array(vCount * 3)
  const indices = new Uint32Array(iCount)
  let vo = 0
  let io = 0
  let base = 0
  for (const m of members) {
    positions.set(m.positions, vo)
    for (let i = 0; i < m.indices.length; i++) indices[io + i] = m.indices[i] + base
    vo += m.positions.length
    io += m.indices.length
    base += m.positions.length / 3
  }
  return { kind: 'mesh', positions, indices, unit: members[0].unit, children: members }
})

// ── 修复 ───────────────────────────────────────────────────────────────────

/**
 * 焊接重复顶点（与 `cad.fromMesh` 入口是同一个算法，方案 D14）。
 * @param mesh - 输入网格。
 * @param options - `tol` 焊接容差（mm，缺省 1e-4）。
 */
const weld = meshOp('weld', (mesh: MeshShape, options?: { tol?: number }): MeshShape => {
  const input = assertMeshShape(mesh, 'weld')
  const merged = weldIndexedMesh(input.positions, input.indices, typeof optionsOf(options).tol === 'number' ? (optionsOf(options).tol as number) : WELD_TOL_DEFAULT)
  return toMeshShape({ positions: merged.positions, indices: merged.indices }, input.unit, { name: input.name })
})


// ── 查询（纯三角计算，不应用 transform，方案 D16） ──────────────────────────

/**
 * 体积（mm³）：带符号四面体体积求和。
 * @param mesh - 输入网格。
 */
const volume = meshOp('volume', (mesh: MeshShape): number => meshVolume(assertMeshShape(mesh, 'volume') as unknown as Shape))

/**
 * 表面积（mm²）。
 * @param mesh - 输入网格。
 */
const area = meshOp('area', (mesh: MeshShape): number => triangleArea(assertMeshShape(mesh, 'area')))

function triangleArea(mesh: MeshShape): number {
  const { positions: p, indices: idx } = mesh
  let total = 0
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3
    const b = idx[i + 1] * 3
    const c = idx[i + 2] * 3
    const ux = p[b] - p[a]
    const uy = p[b + 1] - p[a + 1]
    const uz = p[b + 2] - p[a + 2]
    const vx = p[c] - p[a]
    const vy = p[c + 1] - p[a + 1]
    const vz = p[c + 2] - p[a + 2]
    const cx = uy * vz - uz * vy
    const cy = uz * vx - ux * vz
    const cz = ux * vy - uy * vx
    total += Math.hypot(cx, cy, cz) / 2
  }
  return total
}

/**
 * 包围盒（mm）。
 * @param mesh - 输入网格。
 */
const bbox = meshOp('bbox', (mesh: MeshShape): BoundingBox => boundingBox(assertMeshShape(mesh, 'bbox') as unknown as Shape))

/**
 * 是否水密：每条无向边恰好被两个三角共用，且两条半边的走向相反。
 * @param mesh - 输入网格。
 */
const isWatertight = meshOp('isWatertight', (mesh: MeshShape): boolean => {
  const { indices: idx } = assertMeshShape(mesh, 'isWatertight')
  const edges = new Map<string, number>()
  for (let i = 0; i < idx.length; i += 3) {
    for (let e = 0; e < 3; e++) {
      const a = idx[i + e]
      const b = idx[i + ((e + 1) % 3)]
      const key = a < b ? `${a}:${b}` : `${b}:${a}`
      const signed = a < b ? 1 : -1
      edges.set(key, (edges.get(key) ?? 0) + signed)
    }
  }
  for (const count of edges.values()) if (count !== 0) return false
  return true
})

// ── 导出 ───────────────────────────────────────────────────────────────────

/**
 * 导出 STL 字节（与 `cad.exportStl` 共用底层写出器）。
 *
 * 宿主门禁与 cad 侧同源：`scriptExportPolicy: 'noop'` 的纯渲染宿主上直接 no-op，
 * 返回 `undefined`（不读载荷、不序列化、不产字节）；否则非 node 宿主抛
 * `E_HOST_UNSUPPORTED`。
 * @param mesh - 输入网格。
 * @param options - 沿用 `cad.exportStl` 的选项（`binary` / `ascii` 等）。
 */
const exportStl = meshOp(
  'exportStl',
  (mesh: MeshShape, options?: Record<string, unknown>): Uint8Array | string | undefined =>
    exportStlBytes(assertMeshShape(mesh, 'exportStl') as unknown as Shape, options as never),
)

/**
 * 导出 3MF 字节（与 `cad.export3mf` 共用底层写出器）。
 *
 * no-op 策略同 `exportStl`：纯渲染宿主返回 `undefined`。
 * @param mesh - 输入网格。
 * @param options - 沿用 `cad.export3mf` 的选项。
 */
const export3mf = meshOp(
  'export3mf',
  (mesh: MeshShape, options?: Record<string, unknown>): Uint8Array | undefined =>
    export3mfBytes(assertMeshShape(mesh, 'export3mf') as unknown as Shape, options as never),
)

// ── 跨界（唯一 brep → mesh 入口） ───────────────────────────────────────────

/**
 * 精确实体 → 网格（离散化派生）。不因几何原因失败。
 * @param shape - `cad` 侧产物（必有 BREP 句柄）。
 * @param options - `tol` 弦高 / `angular` 角度：给出则重新三角化（不改写原 `Shape`）；结果默认焊接重复顶点（容差 1e-4 mm），传 `weld: false` 保留原始三角序列。
 */
const fromBrep = meshOp('fromBrep', (shape: Shape, options?: { tol?: number; angular?: number; weld?: boolean }): MeshShape => {
  const opts = optionsOf(options)
  const density = { tol: typeof opts.tol === 'number' ? opts.tol : undefined, angular: typeof opts.angular === 'number' ? opts.angular : undefined }
  const unit: UnitName = 'mm'
  let source: Shape
  if (density.tol === undefined && density.angular === undefined) {
    if (!shape.positions || !shape.indices || shape.indices.length === 0) {
      throw new OpError('fromBrep', 'E_NO_DISPLAY_MESH', 'cad_mesh.fromBrep: shape has no display triangles — pass { tol } to retessellate', { hint: '该形状还没有三角化显示网格：传 { tol } 触发重新三角化，或先对形状调用 tessellate。' })
    }
    source = shape
  } else {
    source = getMeshOpCtx().tessellate(shape, density)
  }
  // GOTCHA：显示三角 / 重三角化在拼接处留下重复顶点——网格水密但非流形，直接喂给
  // manifold 布尔会报 Not manifold。默认焊接（与 `cad_mesh.weld` 同一算法、同一缺省
  // 容差）；`weld: false` 用于确实需要原始三角序列的场合。焊接重映射顶点后原
  // 逐顶点 normals 失效，故焊接产物不带 normals（需要就 `weld: false`）。
  if (opts.weld === false) return toMeshShape(source, unit, {})
  const merged = weldIndexedMesh(source.positions, source.indices, WELD_TOL_DEFAULT)
  return toMeshShape({ positions: merged.positions, indices: merged.indices }, unit, {})
})

/** `cad_mesh` 命名空间对象（`createRuntime` 内置注册为保留绑定）。 */
export interface MeshNamespace {
  contractVersion: number
  load: typeof load
  sdf: typeof sdf
  knurl: typeof knurl
  union: typeof union
  subtract: typeof subtract
  intersect: typeof intersect
  translate: typeof translate
  alignTo: typeof alignTo
  rotate: typeof rotate
  scale: typeof scale
  compound: typeof compound
  weld: typeof weld
  volume: typeof volume
  area: typeof area
  bbox: typeof bbox
  isWatertight: typeof isWatertight
  sections: typeof sections
  exportStl: typeof exportStl
  export3mf: typeof export3mf
  fromBrep: typeof fromBrep
}

/**
 * 构造 `cad_mesh` 命名空间（20 个 op：方案 §6.8 的完整面 + `alignTo` + `sections`）。
 * @returns 可直接 `registerLib('cad_mesh', ns)` 的命名空间对象。
 */
export function createMeshNamespace(): MeshNamespace {
  return {
    contractVersion: CONTRACT_VERSION,
    load,
    sdf,
    knurl,
    union,
    subtract,
    intersect,
    translate,
    alignTo,
    rotate,
    scale,
    compound,
    weld,
    volume,
    area,
    bbox,
    isWatertight,
    sections,
    exportStl,
    export3mf,
    fromBrep,
  }
}

/** 网格 op 的脚本面名字清单（符号表 / 文档校验用）。 */
export const MESH_OP_NAMES: readonly string[] = Object.freeze([
'load', 'sdf', 'knurl', 'union', 'subtract', 'intersect', 'translate', 'alignTo', 'rotate', 'scale',
  'compound', 'weld', 'volume', 'area', 'bbox', 'isWatertight', 'sections', 'exportStl', 'export3mf', 'fromBrep',
])

export { isMeshShape }