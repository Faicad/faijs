/**
 * step-model-import — shared STEP assembly model import core.
 *
 * Single implementation behind both:
 * - `cad.import_step({ assembly: true })` (XCAF assembly import), and
 * - `cad.load({ file })` for STEP on OCCT hosts (shared XCAF path).
 *
 * Output contract (`ModelImportResult`): `{ shape, parts, assembly, unit }`.
 * `parts` is the unified "model import result" structure every transport converges on
 * (XCAF scan here, host-native `kernelHandles.importModel` in `load.ts`), and
 * `finishModelImport` is the single shell builder: single part → `Shape`, multi part →
 * `CompoundShape` with per-member role tables (`imported:<memberIdx>:<i>`), leaf
 * `meta.name` / `appearance.color`, and compound `behavior.memberNames/memberColors`
 * plus XCAF assembly metadata.
 *
 * XCAF parse results are cached per raw OCCT kernel instance + content SHA-256. The cache
 * only owns **master** solids (never shapes returned to the runtime): every import hands
 * out fresh `kernel.copy(master)` handles, so runtime disposal can never invalidate a
 * cache hit. The cache is isolated per raw kernel instance and bounded by an LRU of 4.
 *
 * @platform occt — consumes the XCAF bridge re-exported by `brep/brep-ops` (same as
 * `api/import-step.ts`).
 */

import type { Shape } from '../../shape/types'
import type { CompoundShape } from '../../shape'
import type { DisplayMeshMode } from '../../cad-runtime/kernel-mesh-handles'
import { compound, ensureSlot, fromBrep } from '../../shape'
import { setUntrackedJournal } from '../../topology/journal/shape-journal'
import type { ImportAssemblyNode } from '../../shape/import-model'
import type { ShapeMeta } from '../meta'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import type { BrepHandle } from '../../brep/engine/types'
import {
  importAssemblyFromStepWithKernel,
  solidToShapeWithMode,
} from '../../brep/brep-ops'
import { getOcctKernelForEngine, type OcctKernel } from '../../occt-kernel/occtKernel'
import { detectStepUnit, STEP_UNIT_SCAN_PREFIX } from '../../brep/step/step-unit'
import { HASH_UPPER_BOUND } from '../../brep/face-evolution'
import {
  BrepUnsupportedError,
  getActiveExecutionContext,
  getCurrentStmt,
  getDisplayMeshMode,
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
  /** Display tessellation (handle transport passes handle shells). */
  mesh: Shape
  /** XCAF member descriptor (descriptive metadata; absent on non-XCAF transports). */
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

// ── cache (master solids per raw OCCT kernel instance, bounded LRU) ──

interface CachedPart {
  index: number
  name: string
  color: [number, number, number] | null
  /** Master solid owned by the cache; callers always receive a fresh `kernel.copy()`. */
  masterSolid: BrepHandle
  assemblyMember: StepAssemblyMemberInfo
}

interface StepAssemblyScan {
  parts: CachedPart[]
  assembly?: ImportAssemblyNode
  assemblyTree: unknown[]
  rootName: string
  unit: UnitName
}

/** Max cached files per raw OCCT kernel instance. */
const STEP_ASSEMBLY_CACHE_LIMIT = 4
const stepAssemblyCache = new WeakMap<object, Map<string, StepAssemblyScan>>()

function cacheFor(rawKernel: object): Map<string, StepAssemblyScan> {
  let m = stepAssemblyCache.get(rawKernel)
  if (!m) {
    m = new Map<string, StepAssemblyScan>()
    stepAssemblyCache.set(rawKernel, m)
  }
  return m
}

function releaseScan(kernel: BrepEngineApi, scan: StepAssemblyScan): void {
  for (const p of scan.parts) {
    try { kernel.release(p.masterSolid) } catch { /* ignore */ }
  }
}

function cacheGet(rawKernel: object, key: string): StepAssemblyScan | undefined {
  const m = cacheFor(rawKernel)
  const hit = m.get(key)
  if (hit) {
    // Refresh LRU position.
    m.delete(key)
    m.set(key, hit)
  }
  return hit
}

function cacheSet(kernel: BrepEngineApi, rawKernel: object, key: string, scan: StepAssemblyScan): void {
  const m = cacheFor(rawKernel)
  if (m.has(key)) {
    const prev = m.get(key)!
    m.delete(key)
    releaseScan(kernel, prev)
  }
  m.set(key, scan)
  while (m.size > STEP_ASSEMBLY_CACHE_LIMIT) {
    const oldestKey = m.keys().next().value as string | undefined
    if (oldestKey === undefined) break
    const oldest = m.get(oldestKey)!
    m.delete(oldestKey)
    releaseScan(kernel, oldest)
  }
}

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

type MemberMeasure = Pick<StepAssemblyMemberInfo, 'bbox' | 'volume' | 'centerOfMass' | 'faceCount'>

/**
 * Measure one XCAF assembly member (bbox, volume, center of mass, face count).
 * Any missing measurement capability yields null fields; temporary face handles are released.
 *
 * @param kernel - Active BREP engine whose arena owns the handle.
 * @param handle - Solid shape handle to measure.
 * @returns Measured member geometry metadata.
 */
export function measureMember(kernel: BrepEngineApi, handle: BrepHandle): MemberMeasure {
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
async function scanStepAssembly(
  kernel: BrepEngineApi,
  rawKernel: OcctKernel,
  buffer: ArrayBuffer,
): Promise<StepAssemblyScan> {
  const nodes = await importAssemblyFromStepWithKernel(rawKernel, buffer)
  // Flatten DFS leaves; walker returns non-solid leaves too — prune them here
  // (wire/edge/face/shell labels must not enter parts/assemblyTree or consume colors).
  const flatLeaves: StepAssemblyNode[] = []
  const collect = (n: StepAssemblyNode): void => {
    if (n.children.length === 0) flatLeaves.push(n)
    else for (const c of n.children) collect(c)
  }
  for (const n of nodes) collect(n)

  // Assign part indices to every surviving leaf, then create master solids in the same order.
  const leafToPart = new Map<StepAssemblyNode, number>()
  const parts: CachedPart[] = []
  try {
    for (const leaf of flatLeaves) {
      if (!leaf.shapeHandle) continue
      const rawHandle = leaf.shapeHandle as never
      let solidCount = 0
      try {
        const solids = rawKernel.getSubShapes(rawHandle, 'solid')
        solidCount = solids.length
        for (const s of solids) rawKernel.release(s)
      } catch {
        solidCount = 0
      }
      if (solidCount === 0) {
        rawKernel.release(rawHandle)
        leaf.shapeHandle = null
        continue
      }
      const idx = parts.length
      leafToPart.set(leaf, idx)
      const handle = toBrepHandle(leaf.shapeHandle)
      leaf.shapeHandle = null // ownership transferred to the cached master solid
      const name = leaf.name || `imported:${idx}`
      const color = leaf.color ?? null
      parts.push({
        index: idx,
        name,
        color,
        masterSolid: handle,
        assemblyMember: {
          name,
          color,
          ...(leaf.location ? { location: leaf.location } : {}),
          path: leaf.labelPath,
          ...measureMember(kernel, handle),
        },
      })
    }
  } catch (err) {
    for (const p of parts) {
      try { kernel.release(p.masterSolid) } catch { /* ignore */ }
    }
    for (const leaf of flatLeaves) {
      if (!leaf.shapeHandle) continue
      try { rawKernel.release(leaf.shapeHandle as never) } catch { /* ignore */ }
      leaf.shapeHandle = null
    }
    throw err
  }

  if (parts.length === 0) {
    throw new FaijsError('E_LOAD_BREP_ASSEMBLY_NO_SOLID', '[step-model-import] imported STEP contains no solid leaf parts', { hint: '导入的装配文件不含实体零件：确认 STEP 中包含可用 solid。' })
  }

  // Build assembly metadata from the pruned tree with O(1) leaf→part mapping.
  const { assembly, assemblyTree } = buildFromPrunedNodes(nodes, leafToPart)
  const rootName = nodes.length === 1 ? nodes[0]!.name : 'imported'
  return {
    parts,
    ...(assembly ? { assembly } : {}),
    assemblyTree,
    rootName,
    unit: detectUnitFromBuffer(buffer),
  }
}

/** Build the `ImportAssemblyNode` + JSON tree from the pruned bridge tree. */
function buildFromPrunedNodes(
  nodes: ReadonlyArray<StepAssemblyNode>,
  leafToPart: Map<StepAssemblyNode, number>,
): { assembly?: ImportAssemblyNode; assemblyTree: unknown[] } {
  const convertJson = (node: StepAssemblyNode): Record<string, unknown> | null => {
    if (node.children.length === 0) {
      const idx = leafToPart.get(node)
      if (idx === undefined) return null
      return {
        name: node.name,
        path: node.labelPath,
        member: idx,
        ...(node.color ? { color: node.color } : {}),
        ...(node.location ? { location: node.location } : {}),
      }
    }
    const children = node.children
      .map(convertJson)
      .filter((c): c is Record<string, unknown> => c !== null)
    if (children.length === 0) return null
    return {
      name: node.name,
      path: node.labelPath,
      ...(node.color ? { color: node.color } : {}),
      ...(node.location ? { location: node.location } : {}),
      children,
    }
  }
  const convert = (node: StepAssemblyNode): ImportAssemblyNode | null => {
    if (node.children.length === 0) {
      const idx = leafToPart.get(node)
      return idx === undefined ? null : { name: node.name, partIndex: idx }
    }
    const children = node.children
      .map(convert)
      .filter((c): c is ImportAssemblyNode => c !== null)
    if (children.length === 0) return null
    return { name: node.name, children }
  }
  let assembly: ImportAssemblyNode | undefined
  if (nodes.length === 1) {
    const root = convert(nodes[0]!)
    if (root && root.partIndex === undefined) assembly = root
  } else if (nodes.length > 1) {
    const children = nodes
      .map(convert)
      .filter((c): c is ImportAssemblyNode => c !== null)
    if (children.length > 0) assembly = { name: 'imported', children }
  }
  return {
    ...(assembly ? { assembly } : {}),
    assemblyTree: nodes
      .map(convertJson)
      .filter((c): c is Record<string, unknown> => c !== null),
  }
}

/** Cached XCAF scan: key = content SHA-256, cache isolated per raw OCCT kernel instance. */
async function scanStepAssemblyCached(
  kernel: BrepEngineApi,
  rawKernel: OcctKernel,
  buffer: ArrayBuffer,
): Promise<StepAssemblyScan> {
  const hash = await contentHashHex(buffer)
  if (hash) {
    const hit = cacheGet(rawKernel, hash)
    if (hit) return hit
  }
  const scanned = await scanStepAssembly(kernel, rawKernel, buffer)
  if (hash) cacheSet(kernel, rawKernel, hash, scanned)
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

/**
 * Deterministic dedupe for export member names (same index alignment as parts).
 *
 * @param rawNames - Display names of parts in index order.
 * @returns Unique member names aligned with the input indices.
 */
export function dedupeMemberNames(rawNames: ReadonlyArray<string>): string[] {
  const used = new Set<string>()
  const out: string[] = []
  for (let i = 0; i < rawNames.length; i++) {
    const base = rawNames[i] && rawNames[i].length > 0 ? rawNames[i]! : `imported:${i}`
    let candidate = base
    let k = 2
    while (used.has(candidate)) {
      candidate = `${base} (${k})`
      k++
    }
    used.add(candidate)
    out.push(candidate)
  }
  return out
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
    setUntrackedJournal(shape)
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
    setUntrackedJournal(child)
    attachLeafIdentity(child, p, data)
    return child
  })
  const out = compound(children)
  setUntrackedJournal(out)
  const memberNames = dedupeMemberNames(parts.map((p) => p.name))
  const memberColors: Record<string, [number, number, number]> = {}
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!
    if (p.color) memberColors[memberNames[i]!] = [p.color[0], p.color[1], p.color[2]]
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
 * `cad.import_step({ assembly: true })` and `cad.load` for STEP on OCCT).
 *
 * @param kernel - OCCT kernel with XCAF support
 * @param buffer - STEP file content
 * @param opts - optional explicit display mesh mode captured at entry (defaults to current)
 * @returns the assembled model result (single shape or compound)
 */
export async function importStepAssemblyModel(
  kernel: BrepEngineApi,
  buffer: ArrayBuffer,
  opts?: { mode?: DisplayMeshMode },
): Promise<ModelImportResult> {
  if (typeof kernel.makeCompound !== 'function') {
    throw new BrepUnsupportedError(
      'E_BREP_UNSUPPORTED: import_step assembly requires an OCCT kernel with XCAF',
      undefined,
      'import_step 的装配（XCAF）需要带 XCAF 的 OCCT 内核：切换 OCCT 引擎，或关闭 assembly 选项按普通实体导入。',
    )
  }
  const rawKernel = getOcctKernelForEngine(kernel)
  if (!rawKernel) {
    throw new FaijsError(
      'E_OP_FAILED',
      '[step-model-import] active OCCT BrepEngineApi is not bound to its raw occt-wasm kernel instance; cannot run XCAF import without cross-arena handles',
      { hint: '用 createOcctPrimitives / registerOcctBrepEngine 创建 OCCT 引擎（引擎创建时会绑定底层实例）。' },
    )
  }
  const mode = opts?.mode ?? getDisplayMeshMode()
  const entryCtx = getActiveExecutionContext()
  const scanned = await scanStepAssemblyCached(kernel, rawKernel, buffer)
  const build = (): ModelImportResult => {
    // Hand out a fresh copy per part; the cache keeps only master solids.
    const copiedSolids: BrepHandle[] = []
    const parts: ModelImportPart[] = []
    try {
      for (const p of scanned.parts) {
        const solid = kernel.copy(p.masterSolid)
        copiedSolids.push(solid)
        parts.push({
          index: p.index,
          name: p.name,
          color: p.color,
          solid,
          mesh: solidToShapeWithMode(kernel, solid, undefined, undefined, mode),
          assemblyMember: p.assemblyMember,
        })
      }
    } catch (err) {
      for (const s of copiedSolids) {
        try { kernel.release(s) } catch { /* ignore */ }
      }
      throw err
    }
    return finishModelImport(kernel, {
      parts,
      ...(scanned.assembly ? { assembly: scanned.assembly } : {}),
      unit: scanned.unit,
      assemblyTree: scanned.assemblyTree,
      rootName: scanned.rootName,
    })
  }
  return entryCtx ? withExecutionContext(entryCtx, build) : build()
}