/**
 * Kernel mesh/shape handle contracts (additive, optional HostPorts injection).
 *
 * Single source of truth for kernel handle identity, buffer descriptors and
 * background import/mesh jobs. Coordinates stay in kernel-owned buffers; JS
 * only holds small descriptors with `{ backend, kind, id, generation }`.
 */

import type { ImportAssemblyNode } from '../shape/import-model'

/** Kernel backend family that owns mesh/shape handles. */
export type MeshBackendKind = 'occt-native' | 'occt-wasm'

/** Kind of object referenced by a KernelHandle. */
export type KernelHandleKind = 'shape' | 'mesh' | 'job' | 'topology'

/** Small JSON-safe reference to a kernel-owned object; stale generations are rejected by the kernel. */
export interface KernelHandle {
  backend: MeshBackendKind
  kind: KernelHandleKind
  id: number
  /** shape: native kernel epoch; mesh/topology: registry generation; job: JobRegistry generation. */
  generation: number
}

/** Semantic slot of a buffer inside a mesh. */
export type MeshBufferKind =
  | 'positions' | 'normals' | 'uvs' | 'indices' | 'faceGroups' | 'faceGroupsIndexed'

/** Descriptor of a sub-range of a kernel-owned buffer; does not copy data. */
export interface MeshBufferRef {
  kind: MeshBufferKind
  /** Byte offset relative to the start of this buffer (whole buffer = 0). */
  offsetBytes: number
  /** Length in bytes. */
  byteLength: number
  elementType: 'f32' | 'u32' | 'i32'
  /** Number of elements (not bytes); byteLength === count * sizeof(elementType). */
  count: number
  /** Optional C ABI numeric buffer kind used by native GetBufferPtr calls. */
  kindCode?: number
}

/** Metadata and buffer descriptors for a kernel-owned mesh. */
export interface MeshInfo {
  mesh: KernelHandle
  vertexCount: number
  triangleCount: number
  bbox: [number, number, number, number, number, number]
  positions: MeshBufferRef
  /** Non-null normals; ports reject mesh/keep when normals are missing. */
  normals: MeshBufferRef
  uvs?: MeshBufferRef
  indices: MeshBufferRef
  /** 3 x i32 per face: [indexOffset, indexCount, faceHash]. */
  faceGroups?: MeshBufferRef
  faceGroupsIndexed?: MeshBufferRef
  /** Kernel-side content/parameter hash used for deduplication and cache keys. */
  contentKey: string
  shapeId?: number
  linearDeflection?: number
  angularDeflection?: number
}

/** Source of a model import: a host file path or pre-registered asset bytes key. */
export type AssetSource =
  | { kind: 'nativeFile'; path: string; fileName: string; format: 'step' | 'stp' | 'stpz' | 'brep' }
  | { kind: 'assetBytes'; assetKey: string; fileName: string; format: 'step' | 'stp' | 'stpz' | 'brep' }

/** Import request reference resolved by the host AssetResolver before entering the kernel. */
export type ImportSourceRef =
  | { kind: 'nativeFile'; path: string; fileName: string }
  | { kind: 'assetKey'; key: string; fileName: string }

/** Effective tessellation deflections in model units and radians. */
export interface ResolvedMeshDeflection {
  linearDeflection: number
  /** Radians (faijs convention: angles are radians). */
  angularDeflection: number
}

/** One part entry produced by model import, referencing a kernel-owned shape. */
export interface ModelPartInfo {
  leafIndex: number
  parentIndex: number | null
  labelId: string
  name: string
  /** kind:'shape'; shares the native uint32 arena shape id space. */
  shape: KernelHandle
  /** 16 column-major doubles; descriptive location metadata (shape geometry is already located). */
  localTransform: number[]
  occurrencePath?: string
  color?: [number, number, number] | null
}

/** Result of a model import containing BREP shape handles and assembly metadata. */
export interface ModelImportResult {
  unit: string
  contentHash: string
  parts: ModelPartInfo[]
  rootIndices: number[]
  assembly?: ImportAssemblyNode
}

/**
 * Lightweight render descriptor for handle mode. Carries no BufferRef arrays:
 * native renderers query MeshInfo / topology layouts directly from the kernel
 * using the `mesh` / `topology` handles so buffer offsets never go stale in JSON.
 */
export interface RenderMeshDescriptor {
  scopedId: string
  innerId: string
  occurrenceId: string
  ownerPartName: string
  partLabel: string
  mesh: KernelHandle
  meshVersion: number
  bbox: [number, number, number, number, number, number]
  modelTransform: number[]
  appearance?: { color: [number, number, number]; opacity: number; roughness?: number; metalness?: number } | null
  topology: KernelHandle | null
}

/** Kind of background handle job tracked by JobStatus. */
export type JobKind = 'import-model' | 'mesh-shape'

/** Progress and terminal result of a background import or meshing job. */
export interface JobStatus {
  job: KernelHandle
  kind: JobKind
  state: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  stage: string
  current: number
  total: number
  percent: number
  /** Delivered on the first successful full read of a succeeded job; omitted afterwards. */
  result?:
    | { kind: 'import-model'; model: ModelImportResult }
    | { kind: 'mesh-shape'; mesh: KernelHandle; info: MeshInfo }
  error?: { code: string; message: string }
}

/** Handle mesh port injected by a handle-mode host through HostPorts.kernelHandles. */
export interface KernelMeshHandlePort {
  readonly backend: MeshBackendKind
  readonly capabilities: {
    meshTransport: 'native-buffer' | 'wasm-memory-view' | 'chunk'
    supportsModelSourceImport: boolean
    limits: {
      maxStepBytes?: number
      maxScriptLines?: number
      maxAssetBytes?: number
      maxTriangles?: number
    }
  }
  importModel(
    source: AssetSource,
    options?: { signal?: AbortSignal; onProgress?: (status: JobStatus) => void },
  ): Promise<ModelImportResult>
  /** Produces a retained mesh handle; the caller owns one logical reference and must releaseMesh it. */
  meshShapeHandle(
    shape: KernelHandle,
    deflection: ResolvedMeshDeflection,
    options?: { signal?: AbortSignal; onProgress?: (status: JobStatus) => void },
  ): Promise<KernelHandle>
  meshInfo(mesh: KernelHandle): MeshInfo
  retainMesh(mesh: KernelHandle): void
  releaseMesh(mesh: KernelHandle): void
  withMeshMemoryView?(mesh: KernelHandle, ref: MeshBufferRef, fn: (view: ArrayBufferView) => void): void
  copyMeshChunk?(mesh: KernelHandle, ref: MeshBufferRef, offsetBytes: number, dst: Uint8Array): number
}

/**
 * Type guard for JSON-safe kernel handle descriptors.
 * @param value - Candidate value to test.
 * @returns True when value is a well-formed KernelHandle descriptor.
 */
export function isKernelMeshHandle(value: unknown): value is KernelHandle {
  if (value === null || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return (
    (v.backend === 'occt-native' || v.backend === 'occt-wasm') &&
    (v.kind === 'shape' || v.kind === 'mesh' || v.kind === 'job' || v.kind === 'topology') &&
    typeof v.id === 'number' && Number.isSafeInteger(v.id) && v.id >= 0 &&
    typeof v.generation === 'number' && Number.isSafeInteger(v.generation) && v.generation >= 0
  )
}
