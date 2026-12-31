/**
 * Kernel mesh/shape handle contracts (additive, optional HostPorts injection).
 *
 * Single source of truth for kernel handle identity, buffer descriptors and
 * background import/mesh jobs. Coordinates stay in kernel-owned buffers; JS
 * only holds small descriptors with `{ backend, kind, id, generation }`.
 */

import type { ImportAssemblyNode } from '../shape/import-model'
import type { ShapeKind } from '../shape-kind'
import type { BrepEngineApi } from '../brep/engine/primitives'
import type { BrepHandle } from '../brep/engine/types'

/** Kernel backend family that owns mesh/shape handles. */
export type MeshBackendKind = 'occt-native' | 'occt-wasm'

/**
 * Display-mesh ownership mode of a runtime instance.
 * - `'arrays'`: legacy per-op eager/deferred JS typed arrays.
 * - `'handle'`: display tessellation stays in kernel-owned buffers; JS only holds
 *   `Shape.mesh: KernelHandle` plus lightweight `MeshInfo` metadata.
 * - `'none'`: handle BREP ownership with no default display-mesh materialization.
 *   Display meshes are produced only on explicit `ensureDisplayMesh`/`retessellateHandles`.
 */
export type DisplayMeshMode = 'arrays' | 'handle' | 'none'

/** Zero-length placeholder positions array used by handle-mode Shape shells (never grows). */
export const HANDLE_EMPTY_POSITIONS: Float32Array = new Float32Array(0)
/** Zero-length placeholder indices array used by handle-mode Shape shells (never grows). */
export const HANDLE_EMPTY_INDICES: Uint32Array = new Uint32Array(0)

/** Model formats a kernel mesh handle port can import directly (compressed `.stpz` is decompressed by the host first). */
export type ModelImportFormat = 'step' | 'stp' | 'brep'

/** Per-BREP-face triangle range (triangle units) mapped from kernel face groups. */
export interface MeshFaceRange {
  /** Native face-group row index (preserves gaps when a face is not tessellated). */
  faceGroupRow: number
  /** Kernel face hash for the group. */
  faceHash: string
  /** First triangle index (triangle units, not index units). */
  start: number
  /** Triangle count. */
  count: number
}

/** Display topology layout status reported on render descriptors and results. */
export type TopologyLayoutStatus = 'not-built' | 'ready' | 'not-supported'

/**
 * Metadata about a display topology layout handle. A layout is a native buffer bound to one
 * `(mesh.id, mesh.generation)`; it is NOT a persistent `EntityRef` identity.
 */
export interface TopologyLayoutInfo {
  topology: KernelHandle
  mesh: KernelHandle
  faceGroupCount: number
  edgeGroupCount: number
  /** Number of sampled polyline points for edge groups (not BREP vertex count). */
  polylinePointCount: number
  linearDeflection: number
}

/**
 * Native display-topology layout port (optional capability group). A layout handle holds
 * `+1` reference on its source mesh; callers must release it before releasing the mesh.
 */
export interface KernelMeshTopologyLayoutPort {
  /** Builds a layout for `mesh`; the returned handle is retained for the caller. */
  buildForMesh(mesh: KernelHandle, options: { deflection: number; source: string }): Promise<KernelHandle>
  info(topology: KernelHandle): TopologyLayoutInfo
  retain(topology: KernelHandle): void
  release(topology: KernelHandle): void
}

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
  /** Kernel-computed surface area of the source BREP shape (model units squared). */
  surfaceArea?: number
  /** Kernel-computed enclosed volume of the source BREP shape (model units cubed). */
  volume?: number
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
  /** Topological shape kind reported by the importer (solid/compsolid/compound/shell/face/wire/edge/vertex). */
  kind?: ShapeKind
  /** Number of solids contained in the part shape (0 for non-solid geometry leaves). */
  solidCount?: number
}

/**
 * Assembly-tree node carried by handle-mode import ports. Extends the public
 * `ImportAssemblyNode` with the per-node metadata the XCAF walker records
 * (`path`, `color`, `location`, `syntheticGroup`), so the handle-mode import data
 * can rebuild the same `faijs:assembly` JSON tree and member list as the shared
 * JS XCAF path. Non-native ports omit these fields and fall back to the flat shape.
 */
export interface HandleImportAssemblyNode extends ImportAssemblyNode {
  /** XCAF label path (`o0.o1...`, synthetic children `.sN`). */
  path?: string
  /** Node display colour (own/prototype/STYLED_ITEM fallback per walker rules). */
  color?: [number, number, number] | null
  /** Local label placement (12-element row-major 3x4); omitted on synthetic leaves. */
  location?: number[]
  syntheticGroup?: boolean
  kind?: ShapeKind
  solidCount?: number
  children?: HandleImportAssemblyNode[]
}

/** Result of a model import containing BREP shape handles and assembly metadata. */
export interface ModelImportResult {
  unit: string
  contentHash: string
  parts: ModelPartInfo[]
  rootIndices: number[]
  assembly?: HandleImportAssemblyNode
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
  /** State of the display topology layout for this mesh generation. */
  topologyLayoutStatus?: TopologyLayoutStatus
  /** Increments when only the topology layout changes (same `meshVersion`; vertices are not re-uploaded). */
  topologyRevision?: number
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
    /**
     * Static capability: `importModel` reads STEP through XCAF with assembly hierarchy
     * (`xcafImportSTEP` + label walk). Only the native OCCT port declares `true`;
     * `wasm-handle-kernel` is a flat STEP reader and declares `false`/omits it.
     */
    xcafAssemblyImport?: boolean
    /** Static capability: XCAF import keeps non-solid geometry leaves (solidCount === 0: wire/face/shell/edge/vertex). */
    nonSolidImport?: boolean
    /** Static capability: `AssetSource.kind`s this port's `importModel` accepts. */
    importModelSourceKinds?: ReadonlyArray<'nativeFile' | 'assetBytes'>
    limits: {
      maxStepBytes?: number
      maxScriptLines?: number
      maxAssetBytes?: number
      maxTriangles?: number
    }
  }
  /** Declared direct-import formats of this port; requests for other formats fail statically. */
  readonly supportedModelFormats: ReadonlyArray<ModelImportFormat>
  /** Static identity check: true only when `kernel` is the very BREP engine this port wraps. */
  supportsBrepEngine(kernel: BrepEngineApi): boolean
  /** Maps a BREP engine handle into the port's shape-handle domain (real generation, never fabricated). */
  shapeHandleOf(brepHandle: BrepHandle): KernelHandle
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
  /** Lightweight per-face triangle ranges (triangle units) read from kernel face groups. */
  meshFaceRanges(mesh: KernelHandle): ReadonlyArray<MeshFaceRange>
  /** Optional native display topology layout capability (absent when the backend has no layout registry). */
  readonly meshTopology?: KernelMeshTopologyLayoutPort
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
