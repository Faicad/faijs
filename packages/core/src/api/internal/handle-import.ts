/**
 * Shared handle-mode model import routing (`cad.load` handle branch, `import_step`,
 * `import_brep`). All entry points go through the same `HostPorts.kernelHandles.importModel`
 * transport and the same shell builder (`solidToShapeWithMode`), preserving return-value
 * semantics (single part → Shape, multi-part/assembly → CompoundShape).
 */

import type { AssetSource, DisplayMeshMode, KernelMeshHandlePort, ModelImportFormat, ModelImportResult as PortImportResult } from '../../cad-runtime/kernel-mesh-handles'
import type { BrepHandle } from '../../brep/engine/types'
import type { BrepEngineApi } from '../../brep/engine/primitives'
import { solidToShapeWithMode } from '../../brep/brep-ops'
import { getDisplayMeshMode } from '../../runtime-state'
import { OpError } from './result-unwrap'
import { measureMember, type ModelImportData, type ModelImportPart, type StepAssemblyMemberInfo } from './step-model-import'
import type { ImportAssemblyNode } from '../../shape/import-model'
import type { UnitName } from '../../units'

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
  parts: ModelImportPart[],
  occurrencePaths: Array<string | undefined>,
  locations: Array<number[] | undefined>,
  assembly: ImportAssemblyNode | undefined,
): { assemblyTree: unknown[]; rootName: string; assemblyNode?: ImportAssemblyNode } {
  let leafCounter = 0
  const convertJson = (node: ImportAssemblyNode): Record<string, unknown> | null => {
    if (!node.children || node.children.length === 0) {
      const idx = node.partIndex
      if (idx === undefined || idx < 0 || idx >= parts.length) return null
      const path = occurrencePaths[idx] ?? `o${leafCounter}`
      leafCounter++
      const loc = locations[idx]
      return {
        name: node.name,
        path,
        member: idx,
        ...(parts[idx]!.color ? { color: parts[idx]!.color } : {}),
        ...(loc ? { location: loc } : {}),
      }
    }
    const children = node.children
      .map(convertJson)
      .filter((c): c is Record<string, unknown> => c !== null)
    if (children.length === 0) return null
    return { name: node.name, path: occurrencePaths[node.partIndex ?? -1] ?? `o${leafCounter}`, children }
  }
  const tree = assembly ? [convertJson(assembly)].filter((c): c is Record<string, unknown> => c !== null) : []
  if (tree.length === 0) {
    // Flat parts: synthesize one explicit leaf node per part for the JSON tree.
    const flat = parts.map((p, idx) => ({
      name: p.name,
      path: occurrencePaths[idx] ?? `o${idx}`,
      member: idx,
      ...(p.color ? { color: p.color } : {}),
      ...(locations[idx] ? { location: locations[idx] } : {}),
    }))
    return {
      assemblyTree: flat,
      rootName: parts.length === 1 ? parts[0]!.name : 'imported',
      ...(assembly ? { assemblyNode: assembly } : {}),
    }
  }
  const singleRoot = tree.length === 1 ? tree[0]! : undefined
  const rootName = singleRoot && typeof singleRoot.name === 'string' && singleRoot.name.length > 0
    ? singleRoot.name
    : 'imported'
  return { assemblyTree: tree, rootName, ...(assembly ? { assemblyNode: assembly } : {}) }
}

/**
 * Convert a port import result into the shared `ModelImportData` part list (BREP handles,
 * display shells built via the explicit display mode, and assembly metadata measured by the
 * active kernel). Used by every handle-mode import entry.
 *
 * @param kernel - active BREP engine (measures member metadata)
 * @param result - port import result (`parts` + optional `assembly` + `unit`).
 * @param opts - explicit display mesh mode captured at entry (defaults to current).
 * @returns unified model import data for `finishModelImport`.
 */
export function handleImportResultToData(
  kernel: BrepEngineApi,
  result: PortImportResult,
  opts?: { mode?: DisplayMeshMode },
): ModelImportData {
  const mode = opts?.mode ?? getDisplayMeshMode()
  const occurrencePaths: Array<string | undefined> = []
  const locations: Array<number[] | undefined> = []
  const parts: ModelImportPart[] = result.parts.map((p, idx) => {
    const solid = p.shape.id as BrepHandle
    const name = p.name || `imported:${idx}`
    const color = p.color ?? null
    const location = transformTo3x4(p.localTransform)
    occurrencePaths.push(p.occurrencePath)
    locations.push(location)
    const assemblyMember: StepAssemblyMemberInfo = {
      name,
      color,
      ...(location ? { location } : {}),
      path: p.occurrencePath ?? `o${idx}`,
      ...measureMember(kernel, solid),
    }
    return {
      index: idx,
      name,
      color,
      solid,
      mesh: solidToShapeWithMode(kernel, solid, undefined, undefined, mode),
      assemblyMember,
    }
  })
  const { assemblyTree, rootName, assemblyNode } = buildAssemblyColumns(parts, occurrencePaths, locations, result.assembly)
  return {
    parts,
    ...(assemblyNode ? { assembly: assemblyNode } : {}),
    assemblyTree,
    rootName,
    unit: ((result.unit || 'mm') as UnitName),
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
  const imported = await port.importModel(resolved)
  if (!imported.parts || imported.parts.length === 0) {
    throw new OpError(opName, 'E_LOAD_BREP_ASSEMBLY_NO_SOLID',
      `[api/${opName}] imported model contains no solid leaf parts`,
      { hint: '导入的装配文件不含实体零件：确认 STEP 中包含可用 solid。' })
  }
  return imported
}