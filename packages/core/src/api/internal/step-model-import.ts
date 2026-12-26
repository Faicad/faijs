/**
 * step-model-import — shared STEP assembly model import core.
 *
 * Single implementation behind both:
 * - `cad.import_step({ assembly: true })` (XCAF assembly import), and
 * - `cad.load({ file })` for STEP on non-handle OCCT hosts (forwards here).
 *
 * Output contract (`ModelImportResult`): `{ shape, parts, assembly, unit }`.
 * `parts` is the unified "model import result" structure every transport converges on
 * (XCAF scan here, host-native `kernelHandles.importModel` in `load.ts`), and
 * `finishModelImport` is the single shell builder: single part → `Shape`, multi part →
 * `CompoundShape` with per-member role tables (`imported:<memberIdx>:<i>`), leaf
 * `meta.name` / `appearance.color`, and compound `behavior.memberNames/memberColors`
 * plus XCAF assembly metadata.
 *
 * XCAF parse results are cached per engine id + content SHA-256 (the cache moved here
 * from `load.ts` so both entry points share hits; see the cache note below).
 *
 * @platform occt — consumes the XCAF bridge re-exported by `brep/brep-ops` (same as
 * `api/import-step.ts`).
 */

import type { Shape } from '../../shape/types'
import type { CompoundShape } from '../../shape'
import { compound, ensureSlot, fromBrep } from '../../shape'
import type { ImportAssemblyNode } from '../../shape/import-model'
import type { ShapeMeta } from '../meta'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { BrepHandle } from '../../brep/engine/types'
import {
  collectLeafParts,
  importAssemblyFromStep,
  solidToShape,
} from '../../brep/brep-ops'
import { getActiveBrepEngineId } from '../../brep/engine/registry'
import { detectStepUnit, STEP_UNIT_SCAN_PREFIX } from '../../brep/step/step-unit'
import { HASH_UPPER_BOUND } from '../../brep/face-evolution'
import {
  BrepUnsupportedError,
  getActiveExecutionContext,
  getCurrentStmt,
  withExecutionContext,
} from '../../runtime-state'
import { runtimeLineage } from '../../topology/naming/lineage'
import { asStmtId, type PartName } from '../../identity'
import type { UnitName } from '../../units'
import { FaijsError } from '../faijs-error'

/** Descriptive XCAF member info kept in the assembly metadata JSON (`faijs:assemblyMembers`). */
export interface StepAssemblyMemberInfo {
  name: string
  color: [number, number, number] | null
  location?: number[]
  path: string
  bbox: { xmin: number; ymin: number; zmin: number; xmax: number; ymax: number; zmax: number } | null
  volume: number | null
  centerOfMass: { x: number; y: number; z: number } | null
  faceCount: number | null
}

/** One part of the shared model-import contract (XCAF, native, or host handle transport). */
export interface ModelImportPart {
  index: number
  name: string
  color: [number, number, number] | null
  /** Geometry handle (bound to the BREP chain by `fromBrep`). */
  solid: BrepHandle
  /** Display tessellation (host handle transport passes empty positions/indices). */
  mesh: Shape
  /** XCAF member descriptor (descriptive metadata; absent on handle/native transports). */
  assemblyMember?: StepAssemblyMemberInfo
}

/** Unified model import input shared by every transport. */
export interface ModelImportData {
  parts: ModelImportPart[]
  assembly?: ImportAssemblyNode
  unit: UnitName
  /** XCAF assembly JSON tree (`faijs:assembly`); present only for the XCAF transport. */
  assemblyTree?: unknown[]
  /** XCAF root/product name for compound `meta.name`; absent on other transports. */
  rootName?: string
}

/** Shared result returned to `cad.load` and `cad.import_step({ assembly: true })`. */
export interface ModelImportResult {
  shape: Shape | CompoundShape
  parts: Array<{ index: number; name: string; color: [number, number, number] | null }>
  assembly?: ImportAssemblyNode
  unit: UnitName
}

// ── cache (moved from load.ts so load + import_step share hits) ──

/**
 * 文件级解析缓存（原 load.ts 的 loadCache，2026-10-06 P2）：按文件内容 SHA-256 缓存
 * XCAF 解析产物。
 *
 * 背景：execute 全量重放时同一文件会被反复解析（e2e 重放序列 3 次 execute × 2 条
 * load 语句 = 6 次 XCAF 解析）。occt-wasm 在 Web Worker 环境下每次 XCAF 解析都会
 * 累积 OCCT 资源，约第 6 次解析后 BOP（common/cut）整体挂死（node 环境不复现，
 * 内存充足）。缓存命中后同一文件全量重放只解析一次，既根治 worker BOP 挂死，
 * 也消除重复解析/三角化的成本。
 *
 * 缓存 key = **引擎 id + 内容 SHA-256**（不按文件名——同名文件内容可不同，内容指纹
 * 才可靠）。带上引擎 id 是因为缓存值持有**该内核的** BREP 句柄：换引擎（或换内核
 * 版本）后旧句柄对新内核无效。缓存只是优化：digest 计算失败时跳过缓存（功能等价）。
 */
interface StepAssemblyScan {
  parts: ModelImportPart[]
  assembly?: ImportAssemblyNode
  assemblyTree: unknown[]
  rootName: string
  unit: UnitName
}

const stepAssemblyCache = new Map<string, StepAssemblyScan>()

/**
 * SHA-256 hex digest of a buffer; `null` when WebCrypto is unavailable (skip cache).
 *
 * @param buffer - file bytes to hash
 * @returns lowercase hex digest, or `null` when hashing is unavailable
 */
export async function contentHashHex(buffer: ArrayBuffer): Promise<string | null> {
  try {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer)
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
  } catch {
    return null
  }
}

/** Decode a bounded STEP text prefix for unit detection (mirrors detectStepUnit's window). */
function detectUnitFromBuffer(buffer: ArrayBuffer): UnitName {
  try {
    const len = Math.min(buffer.byteLength, STEP_UNIT_SCAN_PREFIX + 4)
    const head = new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(buffer, 0, len))
    return detectStepUnit(head) ?? 'mm'
  } catch {
    return 'mm'
  }
}

// ── XCAF scan ──

/** Structural view of an XCAF assembly node (`AssemblyPartNode` from the bridge). */
interface StepAssemblyNode {
  labelPath: string
  name: string
  isAssembly: boolean
  shapeHandle: number | null
  color: [number, number, number] | null
  location?: number[]
  children: StepAssemblyNode[]
}

/** Brand conversion at the OCCT bridge boundary (ShapeHandle is the same numeric arena id). */
function toBrepHandle(h: unknown): BrepHandle {
  return h as unknown as BrepHandle
}

function nodeHasSolid(kernel: BrepEngineApi, handle: number): boolean {
  const h = handle as BrepHandle
  if (kernel.isSolid(h)) return true
  const solids = kernel.getSubShapes(h, 'solid')
  const n = solids.length
  for (const s of solids) kernel.release(s)
  return n > 0
}

/** XCAF assembly tree → `ImportAssemblyNode` (undefined when a single root leaf). */
function toImportAssemblyNode(
  nodes: ReadonlyArray<StepAssemblyNode>,
  leafIndex: Map<StepAssemblyNode, number>,
): ImportAssemblyNode | undefined {
  if (nodes.length === 0) return undefined
  const convert = (node: StepAssemblyNode): ImportAssemblyNode => {
    if (node.children.length === 0) {
      const idx = leafIndex.get(node)
      return { name: node.name, ...(idx !== undefined ? { partIndex: idx } : {}) }
    }
    return { name: node.name, children: node.children.map(convert) }
  }
  if (nodes.length === 1) {
    const root = convert(nodes[0]!)
    if (root.partIndex !== undefined) return undefined
    return root
  }
  return { name: 'imported', children: nodes.map(convert) }
}

type MemberMeasure = Pick<StepAssemblyMemberInfo, 'bbox' | 'volume' | 'centerOfMass' | 'faceCount'>

function measureMember(kernel: BrepEngineApi, handle: BrepHandle): MemberMeasure {
  const h = handle as never
  let bbox: MemberMeasure['bbox'] = null
  let volume: number | null = null
  let centerOfMass: MemberMeasure['centerOfMass'] = null
  let faceCount: number | null = null
  try { bbox = kernel.getBoundingBox(h) } catch { /* optional */ }
  try { const v = kernel.getVolume(h); if (Number.isFinite(v)) volume = v } catch { /* optional */ }
  try { centerOfMass = kernel.getCenterOfMass(h) } catch { /* optional */ }
  try {
    const faces = kernel.getSubShapes(h, 'face')
    faceCount = faces.length
    for (const f of faces) kernel.release(f)
  } catch { /* optional */ }
  return { bbox, volume, centerOfMass, faceCount }
}

/** Parse an XCAF STEP assembly into the shared model-import part list (no cache). */
async function scanStepAssembly(kernel: BrepEngineApi, buffer: ArrayBuffer): Promise<StepAssemblyScan> {
  const nodes = await importAssemblyFromStep(buffer)
  const leaves = collectLeafParts(nodes)
  const leafIndex = new Map<StepAssemblyNode, number>()
  const parts: ModelImportPart[] = []
  for (const leaf of leaves) {
    if (!leaf.shapeHandle) continue
    if (!nodeHasSolid(kernel, leaf.shapeHandle)) {
      // Keep the legacy cleanup for empty/wireframe leaves (the bridge does not own them).
      try { kernel.release(toBrepHandle(leaf.shapeHandle)) } catch { /* ignore */ }
      continue
    }
    const idx = parts.length
    leafIndex.set(leaf, idx)
    const handle = toBrepHandle(leaf.shapeHandle)
    const name = leaf.name || `imported:${idx}`
    const color = leaf.color ?? null
    parts.push({
      index: idx,
      name,
      color,
      solid: handle,
      mesh: solidToShape(kernel, handle),
      assemblyMember: {
        name,
        color,
        ...(leaf.location ? { location: leaf.location } : {}),
        path: leaf.labelPath,
        ...measureMember(kernel, handle),
      },
    })
  }
  if (parts.length === 0) {
    throw new FaijsError('E_LOAD_BREP_ASSEMBLY_NO_SOLID', '[step-model-import] imported STEP contains no solid leaf parts', { hint: '导入的装配文件不含实体零件：确认 STEP 中包含可用 solid。' })
  }
  const assembly = toImportAssemblyNode(nodes, leafIndex)
  // Rebuild the JSON member tree with corrected member indices (same shape as the old
  // importStepAssembly metadata contract).
  const rebuild = (node: StepAssemblyNode): Record<string, unknown> => {
    const idx = parts.findIndex((p) => p.assemblyMember?.path === node.labelPath)
    return {
      name: node.name,
      path: node.labelPath,
      ...(idx >= 0 ? { member: idx } : {}),
      ...(node.color ? { color: node.color } : {}),
      ...(node.location ? { location: node.location } : {}),
      ...(node.children.length > 0 ? { children: node.children.map(rebuild) } : {}),
    }
  }
  const assemblyTree = nodes.map(rebuild)
  const rootName = nodes.length === 1 && !nodes[0]!.isAssembly ? nodes[0]!.name : 'imported'
  return {
    parts,
    ...(assembly ? { assembly } : {}),
    assemblyTree,
    rootName,
    unit: detectUnitFromBuffer(buffer),
  }
}

/** Cached XCAF scan: key = engine id + content SHA-256. */
async function scanStepAssemblyCached(kernel: BrepEngineApi, buffer: ArrayBuffer): Promise<StepAssemblyScan> {
  const hash = await contentHashHex(buffer)
  const cacheKey = hash ? `${getActiveBrepEngineId() ?? '<none>'}:${hash}` : null
  if (cacheKey) {
    const hit = stepAssemblyCache.get(cacheKey)
    if (hit) return hit
  }
  const scanned = await scanStepAssembly(kernel, buffer)
  if (cacheKey) stepAssemblyCache.set(cacheKey, scanned)
  return scanned
}

// ── shared shell builder ──

/** 导入面按枚举序命名（与旧 load/import_step 口径一致）。 */
function buildMemberRoles(
  kernel: BrepEngineApi,
  solid: BrepHandle,
  memberIdx?: number,
): Map<string, number[]> {
  const hashes = kernel.subShapeHashes(solid, 'face', HASH_UPPER_BOUND)
  const prefix = memberIdx === undefined ? '' : `${memberIdx}:`
  const roles = new Map<string, number[]>()
  for (let i = 0; i < hashes.length; i++) {
    roles.set(`imported:${prefix}${i}`, [hashes[i]!])
  }
  return roles
}

function summarizeParts(parts: ModelImportPart[]): ModelImportResult['parts'] {
  return parts.map((p) => ({ index: p.index, name: p.name, color: p.color }))
}

function xcafMetadata(data: ModelImportData): Record<string, string> | undefined {
  if (!data.assemblyTree) return undefined
  const members = data.parts.map((p) => p.assemblyMember).filter((m): m is StepAssemblyMemberInfo => m !== undefined)
  return {
    'faijs:assembly': JSON.stringify(data.assemblyTree),
    'faijs:assemblyMembers': JSON.stringify(members),
  }
}

/** Attach leaf display identity (meta + appearance color) — single builder for all transports. */
function attachLeafIdentity(
  shape: Shape,
  part: ModelImportPart,
  data: ModelImportData,
): void {
  const meta: ShapeMeta = { name: part.name }
  const metadata: Record<string, string> = {}
  if (part.assemblyMember) {
    metadata['faijs:assemblyMember'] = JSON.stringify({
      index: part.index,
      path: part.assemblyMember.path,
      ...(part.color ? { color: part.color } : {}),
      ...(part.assemblyMember.location ? { location: part.assemblyMember.location } : {}),
    })
  }
  const xcaf = xcafMetadata(data)
  if (data.parts.length === 1 && xcaf) Object.assign(metadata, xcaf)
  if (Object.keys(metadata).length > 0) meta.metadata = metadata
  shape.meta = { ...(shape.meta ?? {}), ...meta }
  if (part.color) {
    shape.appearance = { ...(shape.appearance ?? {}), color: [part.color[0], part.color[1], part.color[2]] }
  }
}

/**
 * Build the script-visible shape from a unified model-import part list.
 *
 * - single part → `Shape` (role table `imported:<i>`; part key recorded for edgeRef);
 * - multi part → `CompoundShape` with per-member role tables `imported:<memberIdx>:<i>`,
 *   leaf `meta.name` / `appearance.color`, compound `behavior.memberNames/memberColors`
 *   and XCAF assembly metadata on `comp.meta`.
 *
 * Statement-key / part-key lineage registration mirrors the historical `cad.load`
 * finishLoad contract so both entry points share one shell builder.
 *
 * @param kernel - active BREP kernel used to rebuild role tables
 * @param data - imported parts plus optional assembly metadata
 * @returns the script-visible shape, part summaries and optional assembly tree
 */
export function finishModelImport(kernel: BrepEngineApi, data: ModelImportData): ModelImportResult {
  const stmt = getCurrentStmt()
  const stmtId = String(stmt?.id ?? '')
  const partName = stmt?.outputs[0] as PartName | undefined
  const parts = data.parts
  if (parts.length === 1) {
    const p = parts[0]!
    const roles = buildMemberRoles(kernel, p.solid)
    const table = new Map<string, Map<string, number[]>>([[stmtId, roles]])
    const shape = fromBrep(p.mesh, { solid: p.solid, roleTable: table })
    attachLeafIdentity(shape, p, data)
    if (stmtId) runtimeLineage.recordOutput(asStmtId(stmtId), table, p.solid, partName)
    return {
      shape,
      parts: summarizeParts(parts),
      ...(data.assembly ? { assembly: data.assembly } : {}),
      unit: data.unit,
    }
  }
  const mergedRoles = new Map<string, number[]>()
  const children: Shape[] = parts.map((p, idx) => {
    const memberRoles = buildMemberRoles(kernel, p.solid, idx)
    for (const [role, hashes] of memberRoles) mergedRoles.set(role, hashes)
    const child = fromBrep(p.mesh, { solid: p.solid, roleTable: new Map([[stmtId, memberRoles]]) })
    attachLeafIdentity(child, p, data)
    return child
  })
  const out = compound(children)
  const memberNames = parts.map((p) => p.name)
  const memberColors: Record<string, [number, number, number]> = {}
  for (const p of parts) {
    if (p.color) memberColors[p.name] = [p.color[0], p.color[1], p.color[2]]
  }
  ensureSlot(out).behavior = {
    memberNames,
    ...(Object.keys(memberColors).length > 0 ? { memberColors } : {}),
  }
  const xcaf = xcafMetadata(data)
  if (xcaf) {
    out.meta = { name: data.rootName ?? 'imported', metadata: xcaf }
  }
  if (stmtId) {
    runtimeLineage.recordOutput(asStmtId(stmtId), new Map([[stmtId, mergedRoles]]), undefined, partName)
  }
  return {
    shape: out,
    parts: summarizeParts(parts),
    ...(data.assembly ? { assembly: data.assembly } : {}),
    unit: data.unit,
  }
}

/**
 * Import a STEP assembly file through the XCAF reader (the shared core behind
 * `cad.import_step({ assembly: true })` and non-handle `cad.load` for STEP).
 *
 * @param kernel - OCCT kernel with XCAF support
 * @param buffer - STEP file content
 * @returns the assembled model result (single shape or compound)
 */
export async function importStepAssemblyModel(
  kernel: BrepEngineApi,
  buffer: ArrayBuffer,
): Promise<ModelImportResult> {
  if (typeof kernel.makeCompound !== 'function') {
    throw new BrepUnsupportedError(
      'E_BREP_UNSUPPORTED: import_step assembly requires an OCCT kernel with XCAF',
      undefined,
      'import_step 的装配（XCAF）需要带 XCAF 的 OCCT 内核：切换 OCCT 引擎，或关闭 assembly 选项按普通实体导入。',
    )
  }
  const entryCtx = getActiveExecutionContext()
  const scanned = await scanStepAssemblyCached(kernel, buffer)
  const build = (): ModelImportResult => finishModelImport(kernel, {
    parts: scanned.parts,
    ...(scanned.assembly ? { assembly: scanned.assembly } : {}),
    unit: scanned.unit,
    assemblyTree: scanned.assemblyTree,
    rootName: scanned.rootName,
  })
  return entryCtx ? withExecutionContext(entryCtx, build) : build()
}