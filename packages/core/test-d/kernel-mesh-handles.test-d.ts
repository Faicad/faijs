/**
 * kernel-mesh-handles.test-d.ts — additive handle contract compile-time checks.
 * Standalone tsc (not vitest runtime), matching public-contracts.test-d.ts conventions.
 */
import { expectTypeOf } from 'vitest'
import type {
  KernelHandle, KernelMeshHandlePort, MeshInfo, AssetSource, ModelImportResult, JobStatus,
} from '@faicad/faijs'
import type { HostPorts, AssetResolver } from '@faicad/faijs'

expectTypeOf<KernelHandle['kind']>().toEqualTypeOf<'shape' | 'mesh' | 'job' | 'topology'>()
expectTypeOf<KernelMeshHandlePort['backend']>().toEqualTypeOf<'occt-native' | 'occt-wasm'>()

const port: KernelMeshHandlePort | undefined = undefined
const hp: HostPorts = {
  events: { emit: () => {} },
  ...(port ? { kernelHandles: port } : {}),
}
expectTypeOf(hp.kernelHandles).toEqualTypeOf<KernelMeshHandlePort | undefined>()

const info = {} as MeshInfo
expectTypeOf(info.positions).toMatchTypeOf<{ kind: 'positions' | 'normals' | 'uvs' | 'indices' | 'faceGroups' | 'faceGroupsIndexed' }>()
expectTypeOf(info.normals.elementType).toEqualTypeOf<'f32' | 'u32' | 'i32'>()

const src: AssetSource = { kind: 'nativeFile', path: '/p/a.step', fileName: 'a.step', format: 'step' }
expectTypeOf<AssetSource['kind']>().toEqualTypeOf<'nativeFile' | 'assetBytes'>()

const r = {} as ModelImportResult
expectTypeOf(r.parts).toBeArray()
const st = {} as JobStatus
expectTypeOf(st.state).toEqualTypeOf<'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'>()

// @ts-expect-error bare numbers are not KernelHandle descriptors
const badHandle: KernelHandle = { backend: 'occt-native', kind: 'mesh', id: -1, generation: 'x' }

// @ts-expect-error resolveModelSource returns Promise<AssetSource>, not ArrayBuffer
const badAsset: AssetResolver['resolveModelSource'] = async () => new ArrayBuffer(4)

void src
void badHandle
void badAsset
void r
void st
