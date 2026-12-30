/**
 * handle-bridge — OCCT 句柄 → faijs Shape 的 SDK 桥接（B1）
 *
 *
 * 第三方库要造 BREP 产物，需要"OCCT handle → mesh"。SDK 绝不能 import
 * heavy 几何库（会把它们拉进 SDK bundle，违反 `src/sdk.test.ts` 的零 heavy
 * 依赖守卫）。本文件在**新建的零依赖模块**中实现，直接调运行时注入的
 * `kernel.meshShape`。
 *
 * 依赖约束（硬性）：只允许 import `runtime-state`、`api/shape`、type-only
 * `mesh/types`——任何新增依赖必须保持 dist/sdk.js 零 heavy 依赖守卫通过。
 */

import { BREP_HANDLE_TESS, type Shape } from '../shape/types'
import type { BrepHandle } from './engine/primitives'
import { getBackends, getDisplayMeshMode, isHandleLikeDisplayMode } from '../runtime-state'
import { fromBrep } from '../shape'
import { FaijsError } from '../api/faijs-error'

/** Shared empty typed arrays for un-materialized handle shells (zero JS-array allocation). */
const EMPTY_POSITIONS = new Float32Array(0)
const EMPTY_INDICES = new Uint32Array(0)

/** 结构化内核接口（不 import occt-wasm，只做结构匹配，避免 heavy 依赖） */
interface MeshableKernel {
  meshShape(
    handle: unknown,
    opts: { linearDeflection: number; angularDeflection: number },
  ): { positions: ArrayLike<number>; indices: ArrayLike<number> }
}

/** The slot value as stored by the runtime — `unknown` because the slot type is dependency-free. */
function rawKernelOrNull(): unknown {
  return getBackends().kernel.brep
}

/**
 * The current engine's raw kernel instance (untyped) — **internal to this file**.
 *
 * This is NOT an exit. The "current engine's raw kernel" is whatever the current
 * engine happens to be (occt today, brepkit in a weapp session) and carries no
 * contract; the former exported `getKernel()` was deleted (2026-10-14) because its
 * name claimed OCCT while its value was engine-dependent, colliding with
 * `occt-kernel/occtKernel.ts`'s `getKernel()` (the real OCCT platform face). The
 * error message below was engine-neutralised for the same reason.
 *
 * Only `meshHandle` uses it, to call the kernel's own `meshShape` — a kernel-level
 * method every engine must have (it is what materialises a handle into a Shape).
 *
 * @returns the current BREP engine's kernel instance.
 * @throws when the kernel is not ready (mesh mode or uninitialized) — never silently returns null.
 */
function requireRawKernel(): unknown {
  const kernel = rawKernelOrNull()
  if (!kernel) {
    throw new FaijsError('E_BREP_KERNEL_NOT_AVAILABLE',
      '[faijs/bridge] BREP kernel not available: tessellating a handle requires an initialized kernel',
    { hint: 'BREP 内核未初始化或不可用：先在宿主初始化并注册 OCCT 引擎再三角化。' })
  }
  return kernel
}

/**
 * Get the current BREP engine as the **L1 core surface** (`BrepEngineApi`).
 *
 * The one exit for neutral op code to reach the kernel: replaces the
 * `getBackends().kernel.brep as BrepEngineApi` assertion at every call site.
 *
 * Why the `as` here is honest (and stays): this file is the L1 contract's
 * registration point — `registerBrepEngine(id, provider)` is only ever handed a
 * `BrepEngineApi` instance (`brep/engine/adapters/occt.ts` and `.../brepkit.ts`
 * build theirs via `createOcctPrimitives()` / `createBrepkitPrimitives()`, both
 * typed against `BrepEngineApi`), and `brep-chain.ts` stores exactly
 * `engine.primitives` into the slot this reads. So the slot's value IS the L1
 * surface; the cast removes the `unknown` the zero-dependency slot type must use.
 * Platform-only code (whatever L1 does not expose) goes through
 * `getOcctKernel()` / `getBrepKitKernel()` instead.
 *
 * The slot restriction above is pinned by `test/brep/l1-slot-provenance.test.ts`.
 *
 * @returns the current engine's L1 contract surface (`BrepEngineApi`) — typed, engine-neutral.
 * @throws when no BREP engine is registered (uninitialized) — never silently returns null.
 */
export function getBrepApi(): import('./engine/primitives').OcctBrepEngineApi {
  const kernel = rawKernelOrNull()
  if (!kernel) {
    throw new FaijsError('E_BREP_ENGINE_NOT_AVAILABLE',
      '[faijs/bridge] BREP engine API not available: BREP operations require an initialized engine',
    { hint: 'BREP 引擎 API 不可用：检查引擎注册与初始化（registerOcctBrepEngine/initOcctWasm）。' })
  }
  return kernel as import('./engine/primitives').OcctBrepEngineApi
}

/**
 * OCCT 扩展面入口：返回当前引擎 api 并窄化到 `OcctBrepEngineApi`。
 * 仅用于已声明 `kernel: 'occt'` 的能力（这些方法 smlib 不实现，已在
 * `BrepEngineApi` 去桩时移出共同契约）；在 smlib 上调用会因方法缺失暴露错误。
 */
/**
 * OCCT extension exit: the current engine api narrowed to `OcctBrepEngineApi`.
 *
 * @returns the current engine api typed as the OCCT extension surface.
 */
export function getOcctBrepApi(): import('./engine/primitives').OcctBrepEngineApi {
  return getBrepApi() as import('./engine/primitives').OcctBrepEngineApi
}

/**
 * Options controlling how a handle is tessellated.
 */
export interface MeshHandleOptions {
  /** linear deflection (mm), default 0.1 — matches the built-in ops (src/brep/brep-ops.ts:27). */
  linearDeflection?: number
  /** angular segment count, default 32 — angularDeflection = 2π / segments. */
  segments?: number
}

/**
 * OCC 句柄身份契约判别（单一真源）。
 *
 * occt-wasm 的 `handle()` 工厂（occtWasm helpers.ts:25）构造的句柄对象
 * 统一携带 `__occtWasm: true`。本叶子是 faijs 侧唯一允许的判据：
 * define-op 的 `wrapBrepOne` 用它区分"几何句柄"与"纯数据记录"，本文件
 * `fromHandle`/`meshHandle` 入口用它做形态断言。禁止在其他文件硬编码
 * `'__occtWasm' in v` 字符串直查——句柄/数据判定的任何新消费点都必须引用本叶子。
 * @param v - 待判别的值。
 * @returns `true` 当且仅当 `v` 是携带 `__occtWasm: true` 标记的句柄对象。
 */
export function isOcctHandle(v: unknown): boolean {
  return typeof v === 'object' && v !== null && (v as { __occtWasm?: unknown }).__occtWasm === true
}

/** 合法句柄输入：branded numeric id（occt-wasm 的 `ShapeHandle` 运行时形态）或
 *  `__occtWasm` 标记对象（`handle()` 工厂产物）。 */
function isHandleLike(v: unknown): boolean {
  return typeof v === 'number' || isOcctHandle(v)
}

/**
 * 入口形态断言：拒绝把纯数据记录当句柄三角化。
 * 纯数据记录（无 `__occtWasm` 标记的 plain object，如 sheetmetal part 数据）
 * 必须在 SDK 边界被显式拒绝（E_BAD_HANDLE），而不是在 kernel 深处以
 * `OcctError: meshShape: Invalid shape ID 0` 崩溃——define-op 的 wrapBrepOne
 * 已在第一道透传过滤，本断言是第二道防线（防未来未带标记的新句柄形态漏网）。
 */
function requireHandle(handle: unknown, caller: string): void {
  if (!isHandleLike(handle)) {
    throw new FaijsError('E_BAD_HANDLE',
      `[faijs/bridge] ${caller}: E_BAD_HANDLE: expected an OCCT handle (numeric id or ` +
        `__occtWasm-tagged object); got ${handle === null ? 'null' : typeof handle}. ` +
        `Plain data records must not be tessellated as handles.`,
    { hint: '句柄类型不正确：传入内核返回的数字句柄或带 __occtWasm 标记的句柄对象。' })
  }
}

/**
 * Tessellate an OCCT handle into a Shape (without registering a BREP slot).
 * @param handle - the OCCT solid handle to tessellate (numeric id or `__occtWasm`-tagged object).
 * @param opts - optional tessellation options.
 * @returns the tessellated Shape.
 */
export function meshHandle(handle: unknown, opts?: MeshHandleOptions): Shape {
  if (isHandleLikeDisplayMode(getDisplayMeshMode())) {
    throw new FaijsError('E_DISPLAY_MESH_MODE',
      `[faijs/bridge] meshHandle() is not available in displayMeshMode "${getDisplayMeshMode()}": display tessellation is owned by the kernel mesh handle port, not by JS arrays`,
    { hint: 'handle/none 显示模式下三角化由 runtime 收尾（ensureDisplayMesh / retessellateHandles）经 kernelHandles 端口完成，不再调用 meshHandle。' })
  }
  requireHandle(handle, 'meshHandle')
  const kernel = requireRawKernel() as MeshableKernel
  const mesh = kernel.meshShape(handle, {
    linearDeflection: opts?.linearDeflection ?? 0.1,
    angularDeflection: (2 * Math.PI) / Math.max(3, opts?.segments ?? 32),
  })
  return {
    positions: new Float32Array(mesh.positions as ArrayLike<number>),
    indices: new Uint32Array(mesh.indices as ArrayLike<number>),
  }
}

/**
 * Default path (recommended): tessellate + register the BREP slot in one step.
 * Equivalent to meshHandle(h) + fromBrep(sh, { solid: h }).
 * Library authors only fall back to the meshHandle + fromBrep combination when
 * they need custom tessellation precision.
 * @param handle - the OCCT solid handle to bridge (numeric id or `__occtWasm`-tagged object).
 * @param opts - optional tessellation options.
 * @returns the registered Shape, as returned by fromBrep.
 */
export function fromHandle(handle: unknown, opts?: MeshHandleOptions): ReturnType<typeof fromBrep> {
  requireHandle(handle, 'fromHandle')
  // handle display mode: no tessellation at op time — attach a handle descriptor shell;
  // the runtime materializes visible terminals in-lock (or on demand).
  if (isHandleLikeDisplayMode(getDisplayMeshMode())) {
    const shell: Shape = { positions: EMPTY_POSITIONS, indices: EMPTY_INDICES }
    shell[BREP_HANDLE_TESS] = {
      solid: handle as BrepHandle,
      linearDeflection: opts?.linearDeflection ?? 0.1,
      angularDeflection: (2 * Math.PI) / Math.max(3, opts?.segments ?? 32),
    }
    return fromBrep(shell, { solid: handle })
  }
  return fromBrep(meshHandle(handle, opts), { solid: handle })
}
