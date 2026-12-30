/**
 * Shared handle-mode model import routing (`cad.load` handle branch, `import_step`,
 * `import_brep`). All entry points go through the same `HostPorts.kernelHandles.importModel`
 * transport and the same shell builder (`solidToShapeWithMode`), preserving return-value
 * semantics (single part → Shape, multi-part/assembly → CompoundShape).
 */

import type { AssetSource, DisplayMeshMode, HandleImportAssemblyNode, KernelMeshHandlePort, ModelImportFormat, ModelImportResult as PortImportResult } from '../../cad-runtime/kernel-mesh-handles'
import type { BrepHandle } from '../../brep/engine/types'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import { solidToShapeWithMode } from '../../brep/brep-ops'
import { getDisplayMeshMode } from '../../runtime-state'
import { OpError } from './result-unwrap'
import { type ModelImportData, type ModelImportPart, type StepAssemblyMemberInfo } from './step-model-import'
import type { ImportAssemblyNode } from '../../shape/import-model'
import type { UnitName } from '../../units'
import type { ShapeKind } from '../../shape-kind'

/** Default linear display deflection for imported handle shapes (aligned with define-op wrapper defaults). */
export const IMPORTED_HANDLE_LINEAR_DEFLECTION = 0.1
/** Default angular display deflection (radians) for imported handle shapes (2π/32). */
export const IMPORTED_HANDLE_ANGULAR_DEFLECTION = (2 * Math.PI) / 32

type ModelSourceResolver = { resolveModelSource?: (key: string) => Promise<AssetSource> }

/** Convert a 16-element column-major transform to the 12-element row-major 3x4 form, or undefined. */
function transformTo3x4(m: readonly number[] | undefined): number[] | undefined {
  if (!Array.isArray(m) || m.length !== 16 || !m.every((n) => typeof n === 'number' && Number.isFinite(n))) return undefined
  return [m[0]!, m[4]!, m[8]!, m[12]!, m[1]!, m[5]!, m[9]!, m[13]!, m[2]!, m[6]!, m[10]!, m[14]!]
}

function buildAssemblyColumns(
  parts: ReadonlyArray<{ name: string; color: [number, number, number] | null; kind?: ShapeKind }>,
  occurrencePaths: Array<string | undefined>,
  locations: Array<number[] | undefined>,
  assembly: HandleImportAssemblyNode | undefined,
): {
  assemblyTree: unknown[]
  rootName: string
  assemblyNode?: ImportAssemblyNode
  leafLocations: Map<number, number[] | undefined>
} {
  const leafLocations = new Map<number, number[] | undefined>()
  const flatTree = (): unknown[] => parts.map((p, idx) => ({
    name: p.name,
    path: occurrencePaths[idx] ?? `o${idx}`,
    member: idx,
    ...(p.kind ? { kind: p.kind } : {}),
    ...(p.color ? { color: p.color } : {}),
    ...(locations[idx] ? { location: locations[idx] } : {}),
  }))
  if (!assembly) {
    // Single leaf root (public `assembly` omitted) or flat port without tree metadata.
    return {
      assemblyTree: flatTree(),
      rootName: parts.length === 1 ? parts[0]!.name : 'imported',
      leafLocations,
    }
  }

  // Mirrors step-model-import.buildFromPrunedNodes on the shared JS XCAF path:
  // - rich nodes (native port, `path` present) carry their own path/color/location
  //   (synthetic leaves deliberately have no location);
  // - legacy nodes fall back to parts[].occurrencePath / color / localTransform.
  let leafCounter = 0
  const convertJson = (node: HandleImportAssemblyNode): Record<string, unknown> | null => {
    const children = node.children ?? []
    const rich = typeof node.path === 'string'
    if (children.length === 0) {
      const idx = node.partIndex
      if (idx === undefined || idx < 0 || idx >= parts.length) return null
      const path = node.path ?? occurrencePaths[idx] ?? `o${leafCounter}`
      if (!rich) leafCounter++
      const color = (rich ? node.color : parts[idx]!.color) ?? null
      const loc = rich ? node.location : locations[idx]
      const kind = node.kind ?? parts[idx]!.kind
      leafLocations.set(idx, loc)
      return {
        name: node.name,
        path,
        member: idx,
        ...(kind ? { kind } : {}),
        ...(color ? { color } : {}),
        ...(loc ? { location: loc } : {}),
      }
    }
    const converted = children
      .map(convertJson)
      .filter((c): c is Record<string, unknown> => c !== null)
    if (converted.length === 0) return null
    const path = node.path ?? occurrencePaths[node.partIndex ?? -1] ?? `o${leafCounter}`
    if (!rich) leafCounter++
    const color = rich ? (node.color ?? null) : null
    const loc = rich ? node.location : undefined
    return {
      name: node.name,
      path,
      ...(color ? { color } : {}),
      ...(loc ? { location: loc } : {}),
      children: converted,
    }
  }
  const tree = [convertJson(assembly)].filter((c): c is Record<string, unknown> => c !== null)
  if (tree.length === 0) {
    leafLocations.clear()
    return {
      assemblyTree: flatTree(),
      rootName: parts.length === 1 ? parts[0]!.name : 'imported',
      leafLocations,
    }
  }

  const convertPublic = (node: HandleImportAssemblyNode): ImportAssemblyNode | null => {
    const children = node.children ?? []
    if (children.length === 0) {
      const idx = node.partIndex
      if (idx === undefined || idx < 0 || idx >= parts.length) return null
      return { name: node.name, partIndex: idx }
    }
    const converted = children
      .map(convertPublic)
      .filter((c): c is ImportAssemblyNode => c !== null)
    if (converted.length === 0) return null
    return { name: node.name, children: converted }
  }
  const root = convertPublic(assembly)
  // Public `assembly` matches the shared XCAF path: a single leaf root is omitted
  // (only the shape + parts are exposed); group roots (incl. `{name:'imported'}` wrappers) are kept.
  const assemblyNode = root && root.partIndex === undefined ? root : undefined
  const rootName = assembly.name.length > 0 ? assembly.name : 'imported'
  return {
    assemblyTree: tree,
    rootName,
    ...(assemblyNode ? { assemblyNode } : {}),
    leafLocations,
  }
}

/**
 * Convert a port import result into the shared `ModelImportData` part list (BREP handles,
 * display shells built via the explicit display mode, and structural assembly metadata).
 * Never measures members — volume/center of mass/bbox/face count are explicit queries on
 * the imported shapes after import. Used by every handle-mode import entry.
 *
 * @param kernel - active BREP engine
 * @param result - port import result (`parts` + optional `assembly` + `unit`).
 * @param opts - explicit display mesh mode captured at entry (defaults to current).
 * @returns unified model import data for `finishModelImport`.
 */
const REPRESENTABLE_KINDS = new Set(['solid', 'compsolid', 'compound', 'shell', 'face', 'wire', 'edge', 'vertex'])
function keepImportedPart(p: PortImportResult['parts'][number]): boolean {
  if (p.solidCount === undefined) return true
  if (p.solidCount > 0) return true
  return p.kind !== undefined && REPRESENTABLE_KINDS.has(p.kind)
}
function pruneAssemblyByRemap(
  node: HandleImportAssemblyNode,
  oldToNew: Map<number, number>,
): HandleImportAssemblyNode | null {
  const children = node.children ?? []
  if (children.length === 0) {
    if (node.partIndex === undefined) return node
    const mapped = oldToNew.get(node.partIndex)
    return mapped === undefined ? null : { ...node, partIndex: mapped }
  }
  const converted = children
    .map((ch) => pruneAssemblyByRemap(ch, oldToNew))
    .filter((c): c is HandleImportAssemblyNode => c !== null)
  if (converted.length === 0) return null
  return { ...node, children: converted }
}

/**
 * Convert a kernel handle-port import result into faijs `ModelImportData`,
 * retaining representable non-solid leaf parts (wire/face/shell/edge/vertex).
 * @param kernel active BREP engine primitives used to retain imported handles.
 * @param result raw import result returned by `KernelMeshHandlePort.importModel`.
 * @param opts conversion options, including the active display mesh mode.
 * @returns normalized import data (`parts`, assembly tree/columns, colors, unit).
 */
export function handleImportResultToData(
  kernel: BrepEngineApi,
  result: PortImportResult,
  opts?: { mode?: DisplayMeshMode },
): ModelImportData {
  const mode = opts?.mode ?? getDisplayMeshMode()
  const oldToNew = new Map<number, number>()
  const keptParts: PortImportResult['parts'] = []
  for (let idx = 0; idx < result.parts.length; idx++) {
    const p = result.parts[idx]!
    if (!keepImportedPart(p)) continue
    oldToNew.set(idx, keptParts.length)
    keptParts.push(p)
  }
  const trimmedResult: PortImportResult = {
    ...result,
    parts: keptParts,
    ...(result.assembly ? { assembly: pruneAssemblyByRemap(result.assembly, oldToNew) ?? undefined } : {}),
  }
  const occurrencePaths: Array<string | undefined> = []
  const locations: Array<number[] | undefined> = []
  const partSummaries: Array<{ name: string; color: [number, number, number] | null; kind?: ShapeKind }> = []
  const names: string[] = []
  const colors: Array<[number, number, number] | null> = []
  for (let idx = 0; idx < trimmedResult.parts.length; idx++) {
    const p = trimmedResult.parts[idx]!
    const name = p.name || `imported:${idx}`
    const color = p.color ?? null
    const location = transformTo3x4(p.localTransform)
    occurrencePaths.push(p.occurrencePath)
    locations.push(location)
    names.push(name)
    colors.push(color)
    partSummaries.push({ name, color, ...(p.kind ? { kind: p.kind } : {}) })
  }
  const { assemblyTree, rootName, assemblyNode, leafLocations } = buildAssemblyColumns(
    partSummaries, occurrencePaths, locations, trimmedResult.assembly)
  const parts: ModelImportPart[] = trimmedResult.parts.map((p, idx) => {
    const solid = p.shape.id as BrepHandle
    const name = names[idx]!
    const color = colors[idx]!
    // Rich native tree leaves carry their own location (synthetic leaves omit it, matching
    // the shared XCAF walker); fall back to part.localTransform for legacy/flat ports.
    const location = leafLocations.has(idx) ? leafLocations.get(idx) : locations[idx]
    const assemblyMember: StepAssemblyMemberInfo = {
      name,
      color,
      ...(location ? { location } : {}),
      path: p.occurrencePath ?? `o${idx}`,
      ...(p.kind ? { kind: p.kind } : {}),
      ...(p.solidCount !== undefined ? { solidCount: p.solidCount } : {}),
    }
    return {
      index: idx,
      name,
      color,
      solid,
      ...(p.kind ? { kind: p.kind } : {}),
      ...(p.solidCount !== undefined ? { solidCount: p.solidCount } : {}),
      mesh: solidToShapeWithMode(kernel, solid, undefined, undefined, mode),
      assemblyMember,
    }
  })
  return {
    parts,
    ...(assemblyNode ? { assembly: assemblyNode } : {}),
    assemblyTree,
    rootName,
    unit: ((trimmedResult.unit || 'mm') as UnitName),
  }
}

/**
 * Resolve a model source by key through the host asset resolver and import it via the kernel
 * handle port, with static format gating (`port.supportedModelFormats`).
 *
 * @param port - kernel handle port.
 * @param assets - host asset resolver (must expose `resolveModelSource`).
 * @param key - host model source key (file name / path).
 * @param opName - op name for error attribution.
 * @param opts - optional format restrictions (e.g. `import_brep` accepts only `brep`).
 * @returns port import result (caller builds the shape via `handleImportResultToData` +
 *          `finishModelImport`).
 * @throws OpError E_OP_FAILED / E_IMPORT_FORMAT_UNSUPPORTED.
 */
export async function importModelViaHandlePort(
  port: KernelMeshHandlePort,
  assets: ModelSourceResolver | undefined | null,
  key: string,
  opName: string,
  opts?: { allowedFormats?: ReadonlyArray<ModelImportFormat> },
): Promise<PortImportResult> {
  if (port.capabilities.supportsModelSourceImport !== true) {
    throw new OpError(opName, 'E_OP_FAILED',
      `[api/${opName}] HostPorts.kernelHandles is provided with supportsModelSourceImport=false; handle-mode import requires model source import support`,
      { hint: '宿主 kernelHandles 端口未声明 supportsModelSourceImport：保持 displayMeshMode "arrays" 或升级宿主端口。' })
  }
  if (!assets || typeof assets.resolveModelSource !== 'function') {
    throw new OpError(opName, 'E_OP_FAILED',
      `[api/${opName}] HostPorts.kernelHandles requires assets.resolveModelSource; host asset port is not upgraded for handle-mode import`,
      { hint: '宿主 assets 端口需要实现 resolveModelSource（返回原生文件路径或预注册资产字节键）。' })
  }
  const resolved: AssetSource = await assets.resolveModelSource(key)
  const fmt = resolved.format
  if (!port.supportedModelFormats.includes(fmt as ModelImportFormat)) {
    throw new OpError(opName, 'E_IMPORT_FORMAT_UNSUPPORTED',
      `[api/${opName}] handle-mode import does not support format ${JSON.stringify(fmt)} (supported: ${port.supportedModelFormats.join(', ') || 'none'})`,
      { hint: '宿主内核不提供该格式的直接 BREP 导入（SVG/DXF 在 handle 宿主要么由宿主转 STEP，要么声明格式不支持）；压缩 .stpz 需宿主先解压为 step 并以 format:"step" 返回。' })
  }
  if (opts?.allowedFormats && !opts.allowedFormats.includes(fmt as ModelImportFormat)) {
    throw new OpError(opName, 'E_IMPORT_FORMAT_UNSUPPORTED',
      `[api/${opName}] handle-mode import accepts only ${opts.allowedFormats.join('/')} sources, got ${JSON.stringify(fmt)}`,
      { hint: '该入口的源格式与解析后的源格式不一致：核对宿主 resolveModelSource 返回的 format。' })
  }
  let imported: PortImportResult
  try {
    imported = await port.importModel(resolved)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/STEP produced no geometry leaves|no geometry leaves/i.test(msg)) {
      throw new OpError(opName, 'E_LOAD_BREP_ASSEMBLY_NO_GEOMETRY',
        `[api/${opName}] imported model contains no geometry leaf parts: ${msg}`,
        { cause: err, hint: '导入的装配文件不含任何几何叶子：确认 STEP/BREP 包含实体或线框/面几何。' })
    }
    throw err
  }
  if (!imported.parts || imported.parts.length === 0) {
    throw new OpError(opName, 'E_LOAD_BREP_ASSEMBLY_NO_GEOMETRY',
      `[api/${opName}] imported model contains no geometry leaf parts`,
      { hint: '导入的装配文件不含任何几何叶子：确认 STEP/BREP 包含实体或线框/面几何。' })
  }
  const NON_SOLID_SHAPE_KINDS = new Set<string>(['vertex', 'edge', 'wire', 'face', 'shell'])
  const hasNonSolid = imported.parts.some((p) =>
    p.solidCount === 0 ||
    (p.solidCount === undefined && p.kind !== undefined && NON_SOLID_SHAPE_KINDS.has(p.kind)))
  if (hasNonSolid && port.capabilities.nonSolidImport !== true) {
    throw new OpError(opName, 'E_LOAD_NON_SOLID_UNSUPPORTED',
      `[api/${opName}] imported model contains non-solid geometry leaf parts but kernelHandles.capabilities.nonSolidImport is not true`,
      { hint: '宿主内核端口需声明 nonSolidImport:true 才能保留线框/面/壳等非实体叶；不要静默丢叶。' })
  }
  return imported
}