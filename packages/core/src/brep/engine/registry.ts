/**
 * engine/registry — BREP / mesh 双槽位注册表（§6.2，R8 构建时切换）
 *
 * 分面澄清：`cad` 命名空间只支持 BREP，不支持 mesh；不存在 `cad` 内的 mesh 执行模式。
 * 槽位 2（mesh 引擎）只服务独立的 `cad_mesh` 命名空间，`cad` op 执行从不读取它；
 * mesh 完全不支持拓扑，只有 BREP 形状支持拓扑。
 *
 * 首个注册者为默认，但两张表、两套 getter——
 * 这是 R2（双槽位正交：mesh 引擎与 BREP 引擎独立注册、单独切换）的直接落地。
 *
 * BREP 槽以「异步 provider」注册：引擎可能需异步初始化（occt-wasm 加载、
 * 外部内核 wasm 下载等），provider 只解析一次，结果缓存。
 *
 * 注册只发生在宿主启动装配期（R8）：构建时选定的适配器包在初始化时完成注册，
 * 之后注册表运行期只读。不提供运行时的 unregister / setDefault / 切换 API；
 * 装配完成后调用 freezeEngineRegistries() 冻结，冻结后任何注册尝试抛错（E2 验收）。
 */

import type { BrepEngineApi } from './primitives'
import { FaijsError } from '../../api/faijs-error'
import { engineRegistryState as state } from './registry-state'

/** BREP 引擎实例（槽位 1）：原语契约。引擎能做什么由实现本身决定，没有能力声明面。 */
export interface BrepEngine {
  readonly id: string
  readonly primitives: BrepEngineApi
}

/** BREP 引擎异步提供者（宿主装配时注册；引擎初始化完成后 resolve）。 */
export type BrepEngineProvider = () => Promise<BrepEngine>

/**
 * mesh 引擎实例（槽位 2）——与 BREP 槽完全独立（R2）。
 *
 * mesh 引擎只服务独立的 `cad_mesh` 命名空间（裸网格后端）；网格文件导入已随
 * `@faicad/faijs-mesh` 迁出。mesh 完全不支持拓扑，只有 BREP 面支持拓扑。
 */
export interface MeshEngine {
  readonly id: string
}

/**
 * 冻结注册表：宿主启动装配完成后调用（R8）。
 * 冻结后任何 registerBrepEngine / registerMeshEngine 尝试抛错。
 * 已解析的引擎实例仍可读取（运行期只读，不冻结读取）。
 */
export function freezeEngineRegistries(): void {
  state.frozen = true
}

/**
 * Register a BREP engine (slot 1). The first registrant automatically becomes the default.
 * @param id - the engine registration id.
 * @param provider - the async provider that resolves the engine instance.
 */
export function registerBrepEngine(id: string, provider: BrepEngineProvider): void {
  if (state.frozen) {
    throw new FaijsError('E_ENGINE_REGISTRY_FROZEN', `[engine/registry] registry frozen — cannot register BREP engine '${id}' after assembly (R8)`, { hint: '引擎注册表在装配完成后已冻结：在创建 runtime 之前完成 registerBrepEngine/registerMeshEngine。' })
  }
  if (state.providers.has(id)) {
    throw new FaijsError('E_BREP_ENGINE_ALREADY_REGISTERED', `[engine/registry] BREP engine '${id}' already registered`, { hint: '同 id 的 BREP 引擎已注册：不要重复 registerBrepEngine（测试中用 reset helper 清空）。' })
  }
  state.providers.set(id, provider)
  if (state.defaultBrepId === null) state.defaultBrepId = id
}

/**
 * Register a mesh engine (slot 2). The first registrant automatically becomes the default.
 * @param id - the engine registration id.
 * @param engine - the engine instance to register.
 */
export function registerMeshEngine(id: string, engine: MeshEngine): void {
  if (state.frozen) {
    throw new FaijsError('E_ENGINE_REGISTRY_FROZEN', `[engine/registry] registry frozen — cannot register mesh engine '${id}' after assembly (R8)`, { hint: '引擎注册表在装配完成后已冻结：在创建 runtime 之前完成 registerBrepEngine/registerMeshEngine。' })
  }
  if (state.meshEngines.has(id)) {
    throw new FaijsError('E_MESH_ENGINE_ALREADY_REGISTERED', `[engine/registry] mesh engine '${id}' already registered`, { hint: '同 id 的网格引擎已注册：不要重复注册。' })
  }
  state.meshEngines.set(id, engine)
  if (state.defaultMeshId === null) state.defaultMeshId = id
}

/**
 * Whether the given mesh engine is registered (used for idempotent adapter registration).
 * @param id - the mesh engine registration id to look up.
 * @returns true when the engine is registered.
 */
export function isMeshEngineRegistered(id: string): boolean {
  return state.meshEngines.has(id)
}

/**
 * Whether a default BREP engine is registered. Absence means no BREP engine is
 * assembled (so `cad` cannot execute); it is not a mesh execution mode.
 * @returns true when a default BREP engine is registered.
 */
export function hasBrepEngine(): boolean {
  return state.defaultBrepId !== null
}

/**
 * Whether the given BREP engine is registered (used for idempotent adapter registration).
 * @param id - the engine registration id to look up.
 * @returns true when the engine is registered.
 */
export function isBrepEngineRegistered(id: string): boolean {
  return state.providers.has(id)
}

/**
 * Resolve a **named** BREP engine (asynchronously, resolving its provider; throws
 * when not registered). Assembly-time and diagnostic use only — library code must
 * take the neutral surface via `getBrepApi()` or the platform face via
 * `getOcctKernel()` / `getBrepKitKernel()`, never an engine by id.
 *
 * `id` is REQUIRED: this function means exactly one thing — "look up the engine
 * registered under this id". Taking the current engine is a different intent and
 * has its own exit, {@link getActiveBrepEngine} (symmetric with
 * {@link getActiveBrepEngineId}).
 *
 * @param id - the engine registration id to resolve.
 * @returns a Promise resolving to the BREP engine instance.
 */
export async function getBrepEngine(id: string): Promise<BrepEngine> {
  const cached = state.cache.get(id)
  if (cached) return cached
  const provider = state.providers.get(id)
  if (!provider) {
    throw new FaijsError('E_BREP_ENGINE_NOT_REGISTERED', `[engine/registry] BREP engine '${id}' not registered`, { hint: '目标 BREP 引擎尚未注册：在宿主装配阶段调用 registerBrepEngine() 注册对应引擎。' })
  }
  const engine = await provider()
  state.cache.set(id, engine)
  return engine
}

/**
 * Resolve the **current** BREP engine (the first registrant, R8).
 *
 * The single way to ask "which engine is this session running on": symmetric with
 * {@link getActiveBrepEngineId}, which answers the same question with the id only.
 *
 * @returns a Promise resolving to the active BREP engine instance.
 * @throws when no BREP engine is registered (host not assembled; `cad` has no mesh fallback).
 */
export async function getActiveBrepEngine(): Promise<BrepEngine> {
  if (state.defaultBrepId === null) {
    throw new FaijsError('E_BREP_ENGINE_NOT_REGISTERED', '[engine/registry] no BREP engine registered — call registerBrepEngine() during host assembly (R8)', { hint: '目标 BREP 引擎尚未注册：在宿主装配阶段调用 registerBrepEngine() 注册对应引擎。' })
  }
  return getBrepEngine(state.defaultBrepId)
}

/**
 * Synchronously peek the already-resolved active BREP engine (no provider invocation).
 * Used by static capability gates (e.g. handle display mode `supportsBrepEngine`) that
 * must decide at runtime construction time without forcing async engine initialization.
 * @returns the cached active engine, or undefined when the provider has not resolved yet.
 */
export function peekActiveBrepEngine(): BrepEngine | undefined {
  if (state.defaultBrepId === null) return undefined
  return state.cache.get(state.defaultBrepId)
}

/**
 * Get a **named** mesh engine (throws when not registered). Assembly-time and
 * diagnostic use; `id` is required for the same reason as {@link getBrepEngine}
 * — taking the current engine is {@link getActiveMeshEngine}'s job.
 * @param id - the mesh engine registration id to resolve.
 * @returns the mesh engine instance.
 */
export function getMeshEngine(id: string): MeshEngine {
  const engine = state.meshEngines.get(id)
  if (!engine) {
    throw new FaijsError('E_MESH_ENGINE_NOT_REGISTERED', `[engine/registry] mesh engine '${id}' not registered`, { hint: '目标网格引擎尚未注册：在宿主装配阶段调用 registerMeshEngine() 注册对应引擎。' })
  }
  return engine
}

/**
 * Get the **current** mesh engine (the first registrant).
 * @returns the active mesh engine instance.
 * @throws when no mesh engine is registered.
 */
export function getActiveMeshEngine(): MeshEngine {
  if (state.defaultMeshId === null) {
    throw new FaijsError('E_MESH_ENGINE_NOT_REGISTERED', '[engine/registry] mesh engine \'<none>\' not registered', { hint: '目标网格引擎尚未注册：在宿主装配阶段调用 registerMeshEngine() 注册对应引擎。' })
  }
  return getMeshEngine(state.defaultMeshId)
}

/**
 * The current default BREP engine id (null when none is registered).
 * @returns the active BREP engine id or null.
 */
export function getActiveBrepEngineId(): string | null {
  return state.defaultBrepId
}

/**
 * The current default mesh engine id (null when none is registered).
 * @returns the active mesh engine id or null.
 */
export function getActiveMeshEngineId(): string | null {
  return state.defaultMeshId
}
