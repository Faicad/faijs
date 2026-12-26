/**
 * Shared handle-mode model import routing (`cad.load` handle branch, `import_step`,
 * `import_brep`). All entry points go through the same `HostPorts.kernelHandles.importModel`
 * transport and the same shell builder (`createHandleShapeShell`), preserving return-value
 * semantics (single part → Shape, multi-part/assembly → CompoundShape).
 */

import type { AssetSource, KernelMeshHandlePort, ModelImportFormat, ModelImportResult as PortImportResult } from '../../cad-runtime/kernel-mesh-handles'
import type { BrepHandle } from '../../brep/engine/types'
import { createHandleShapeShell } from '../../brep/deferred-tess'
import { OpError } from './result-unwrap'
import type { ModelImportData } from './step-model-import'
import type { UnitName } from '../../units'

/** Default linear display deflection for imported handle shapes (aligned with define-op wrapper defaults). */
export const IMPORTED_HANDLE_LINEAR_DEFLECTION = 0.1
/** Default angular display deflection (radians) for imported handle shapes (2π/32). */
export const IMPORTED_HANDLE_ANGULAR_DEFLECTION = (2 * Math.PI) / 32

type ModelSourceResolver = { resolveModelSource?: (key: string) => Promise<AssetSource> }

/**
 * Convert a port import result into the shared `ModelImportData` part list (handle shells +
 * BREP handles). Used by every handle-mode import entry.
 *
 * @param result - port import result (`parts` + optional `assembly` + `unit`).
 * @returns unified model import data for `finishModelImport`.
 */
export function handleImportResultToData(result: PortImportResult): ModelImportData {
  return {
    parts: result.parts.map((p, idx) => {
      const solid = p.shape.id as BrepHandle
      const shell = createHandleShapeShell({
        solid,
        linearDeflection: IMPORTED_HANDLE_LINEAR_DEFLECTION,
        angularDeflection: IMPORTED_HANDLE_ANGULAR_DEFLECTION,
      })
      return { index: idx, name: p.name || `imported:${idx}`, color: p.color ?? null, mesh: shell, solid }
    }),
    ...(result.assembly ? { assembly: result.assembly } : {}),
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