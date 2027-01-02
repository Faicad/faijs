/**
 * occt-wasm 封装层 — 替代 occt-import-js
 *
 * 提供 STEP/BREP → Mesh 转换和 Mesh → STEP 导出能力。
 * 利用 occt-wasm 的 meshShape() 获取 faceGroups（面→三角形映射），
 * 利用 wireframe() 获取边折线数据，利用 edgeToFaceMap() 获取边→面关联。
 */
import type { OcctKernel, ShapeHandle, Mesh, EdgeData, SurfaceKind, CurveKind, CurveData, BoundingBox, Vec3, XCAFDocument, LabelInfo, LabelTag } from 'occt-wasm'
import type { BrepHandle } from '../brep/engine/types'

import { getSolidColorsOrdered } from './stepColorParser'
import { SEWING_TOLERANCE } from '../tolerance'
import { computeEffectiveDeflection, type MeshDeflectionOptions } from '../brep/effective-deflection'
import { mm } from '../units'

/** A single tessellated mesh produced by the OCCT kernel. */
export interface WasmTessellatedMesh {
  positions: Float32Array
  normals: Float32Array
  indices: Uint32Array
}

/** Result of importing a shape into the OCCT kernel. */
export interface WasmImportResult {
  shapeHandle: ShapeHandle
  meshes: WasmTessellatedMesh[]
  meshWithGroups: Mesh
}

// F5 设计意图说明：
// OCCT WASM 内核是环境级单例，不是实例级。在整个浏览器页面/Node 进程中只应
// 初始化一次；多个 CadRuntime 实例共享同一个 kernel 是正确的行为。
//
// 2026-09-26 跨实例共享（随 0.18.2 发布）：
// kernelInstance / initPromise / customInitFn 从"模块级单例"提升为挂在
// globalThis 上的共享状态（与 runtime-state.ts 的 `__FAICAD_FAIJS_RUNTIME__`
// 同款设计）。原因：CDN 装载的第三方库（sheetmetal/cq-compat/faijs-gears）
// 在 jsDelivr +esm 打包时把 peer `@faicad/faijs` 外部化为**独立模块实例**
// （根入口与 /api/ 子路径是不同 URL → 不同 bundle），模块级单例导致：
// - 库实例的 occt 内核从未初始化 → `occt-wasm kernel not initialized`；
// - 各实例持有不同内核 → 句柄不互通 → `meshShape: Invalid shape ID`。
// 挂在 globalThis 后，任一实例 initOcctWasm() 产出的内核全局可见，句柄互通。
// 构建期去重（external / dedupe）仍是主手段，这里是兜底（同 runtime-state 注释）。

const OCCT_KERNEL_KEY = '__FAICAD_FAIJS_OCCT_KERNEL__'
const OCCT_KERNEL_STATE_VERSION = 1

/** occt 内核共享状态（跨 faijs 模块实例，浏览器/Node 双环境）。 */
interface OcctKernelSharedState {
  stateVersion: number
  kernelInstance: OcctKernel | null
  initPromise: Promise<OcctKernel> | null
  /** 浏览器 host 注入的 OCCT 初始化函数 */
  customInitFn: (() => Promise<OcctKernel>) | null
}

/**
 * 获取 occt 内核共享状态（单例）。
 *
 * 挂在 globalThis 上是为了让"两份 faijs 代码"（宿主 bundle 一份、第三方库
 * 外部化一份）共享同一份内核状态——否则两份 kernelInstance 导致内核各自
 * 初始化、句柄不互通（几何孤岛）。
 *
 * @returns the shared occt kernel state singleton.
 */
function getOcctKernelSharedState(): OcctKernelSharedState {
  const g = globalThis as unknown as Record<string, unknown>
  const existing = g[OCCT_KERNEL_KEY] as OcctKernelSharedState | undefined
  if (existing) {
    if (existing.stateVersion !== OCCT_KERNEL_STATE_VERSION) {
      throw new Error(
        `[faijs] occt kernel state version mismatch: loaded=${existing.stateVersion}, expected=${OCCT_KERNEL_STATE_VERSION}`,
      )
    }
    return existing
  }
  const created: OcctKernelSharedState = {
    stateVersion: OCCT_KERNEL_STATE_VERSION,
    kernelInstance: null,
    initPromise: null,
    customInitFn: null,
  }
  g[OCCT_KERNEL_KEY] = created
  return created
}

/**
 * Let the browser host inject the OCCT initialization function.
 *
 * The browser host calls this to register its own init logic (dev/prod/CDN/e2e
 * branches); faijs's initOcctWasm() prefers the injected function. 注入的挂点
 * 写入共享状态——任意 faijs 实例（含 CDN 外部化实例）调 initOcctWasm() 时
 * 都优先使用同一份宿主初始化函数。
 *
 * When nothing is injected, initOcctWasm() reads the WASM from node_modules in
 * a Node environment.
 *
 * @param fn - the initialization function to use, or null to clear
 */
export function setOcctWasmInitFn(fn: (() => Promise<OcctKernel>) | null): void {
  const s = getOcctKernelSharedState()
  if (s.kernelInstance && fn !== s.customInitFn) {
    throw new Error(
      '[faijs] E_OCCT_INIT_AFTER_KERNEL: OCCT kernel is already initialized; replacing setOcctWasmInitFn while it is alive would create two kernel instances and cross-arena shape handles. Dispose it first (disposeOcctWasm / resetOcctWasmForTests).',
    )
  }
  s.customInitFn = fn
  // 挂点变化后丢弃进行中的初始化（下一次 init 用新挂点重来）。
  s.initPromise = null
}

/** Test-only reset of the OCCT kernel singleton state (clears kernel/init/injected hook). */
export function resetOcctWasmForTests(): void {
  const s = getOcctKernelSharedState()
  s.kernelInstance = null
  s.initPromise = null
  s.customInitFn = null
}

const engineKernelMap = new WeakMap<object, OcctKernel>()

/**
 * Bind the raw occt-wasm kernel behind a BrepEngineApi primitives object (one kernel instance).
 *
 * @param engine - BrepEngineApi primitives object that wraps the kernel.
 * @param kernel - The exact OcctKernel instance whose arena holds the handles.
 */
export function bindOcctEngineKernel(engine: object, kernel: OcctKernel): void {
  engineKernelMap.set(engine, kernel)
}

/**
 * Resolve the raw occt-wasm kernel backing a BrepEngineApi, or null for non-OCCT engines.
 *
 * @param engine - BrepEngineApi primitives object to look up.
 * @returns The bound OcctKernel instance, or null if none is bound.
 */
export function getOcctKernelForEngine(engine: object): OcctKernel | null {
  return engineKernelMap.get(engine) ?? null
}

/**
 * Resolve the occt-wasm WASM file path (linker-agnostic).
 *
 * Walks the package exports (occt-wasm@5.6.0 exports "./dist/occt-wasm.wasm"),
 * independent of cwd / hoisting / pnpm|npm linker (verified pattern C).
 * Replaces the old 4-level `..` path guessing + process.cwd() fallback.
 *
 * Lazy-fetches node:module (Node >= 20.16 process.getBuiltinModule): a static
 * `import { createRequire } from 'node:module'` must not be used — occtKernel is
 * on the browser build's (demo vite build) import chain, and a static node:*
 * import would be externalized and error. This function is only called in the
 * Node branch (initOcctWasm); it never runs in a browser environment.
 *
 * @returns the resolved WASM file path
 */
export function resolveOcctWasmPath(): string {
  const builtin = (process as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule?.('node:module') as
    | { createRequire: (filename: string) => { resolve: (id: string) => string } }
    | undefined
  if (!builtin) {
    throw new Error('[faijs] resolveOcctWasmPath requires Node.js (process.getBuiltinModule)')
  }
  return builtin.createRequire(import.meta.url).resolve('occt-wasm/dist/occt-wasm.wasm')
}

/**
 * Initialize the occt-wasm kernel (singleton).
 *
 * - Node.js test environment: read the WASM file from node_modules, pass an ArrayBuffer.
 * - Development: direct ESM import, Vite resolves node_modules. The WASM file is loaded from public/wasm/occt-wasm.wasm.
 * - Production: dynamically import the whole module + WASM from a CDN.
 *
 * @returns the initialized raw OCCT kernel (native L2 face — NOT BrepEngineApi;
 *          the L1 contract face is built separately by createOcctPrimitives()
 *          in brep/engine/adapters/occt.ts as an explicit object literal).
 */
export async function initOcctWasm(): Promise<OcctKernel> {
  const s = getOcctKernelSharedState()
  if (s.kernelInstance) return s.kernelInstance
  if (s.initPromise) return s.initPromise

  s.initPromise = (async () => {
    // 优先使用浏览器 host 注入的初始化函数（共享挂点，跨实例生效）
    if (s.customInitFn) {
      s.kernelInstance = await s.customInitFn()
      return s.kernelInstance
    }

    // Node.js 环境：从 node_modules 读取 WASM 文件
    if (typeof process !== 'undefined' && process.versions?.node) {
      const { OcctKernel: Ctor } = await import('occt-wasm')
      // 与 resolveOcctWasmPath 同款：经 process.getBuiltinModule 取 node:fs，
      // 不用 `await import('node:fs')`——后者会被 vite 打包器静态分析 externalize
      // 并在浏览器构建时报 "node:fs has been externalized" warning（本分支运行时
      // 不会在浏览器执行，但打包器仍会对动态 import 字符串告警）。
      const fsBuiltin = (process as { getBuiltinModule?: (id: string) => unknown }).getBuiltinModule?.('node:fs') as
        | { readFileSync: (p: string) => Buffer }
        | undefined
      if (!fsBuiltin) {
        throw new Error('[faijs] occt-wasm init requires Node.js (process.getBuiltinModule)')
      }
      const wasmPath = resolveOcctWasmPath()
      const buf = fsBuiltin.readFileSync(wasmPath)
      const wasmBinary = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer
      // Route OCCT stdout/stderr through a runtime filter hook so callers (e.g.
      // exportModel quiet mode) can suppress kernel banners even though Emscripten
      // binds console.log once at module init.
      const routeOutput = (isErr: boolean) => (text: unknown): void => {
        const msg = typeof text === 'string' ? text : String(text)
        const filter = (globalThis as unknown as {
          __FAICAD_OCCT_LOG_FILTER__?: (text: string, isErr: boolean) => boolean
        }).__FAICAD_OCCT_LOG_FILTER__
        if (typeof filter === 'function' && filter(msg, isErr)) return
        if (isErr) console.error(msg)
        else console.log(msg)
      }
      const factorySpecifier = 'occt-wasm/dist/occt-wasm.js'
      const factoryMod = await import(/* @vite-ignore */ factorySpecifier) as {
        default: (opts: Record<string, unknown>) => Promise<OcctKernel>
      }
      s.kernelInstance = await Ctor.init({
        wasm: wasmBinary,
        createModule: (moduleOpts: Record<string, unknown>) => factoryMod.default({
          ...moduleOpts,
          print: routeOutput(false),
          printErr: routeOutput(true),
        }),
      } as never)
      return s.kernelInstance
    }

    throw new Error('initOcctWasm: no init function set and not in Node environment. Call setOcctWasmInitFn() first.')
  })()

  return s.initPromise
}

/**
 * Get the initialized kernel instance (initOcctWasm must be called first).
 *
 * @returns the initialized OCCT kernel
 */
export function getKernel(): OcctKernel {
  const k = getOcctKernelSharedState().kernelInstance
  if (!k) throw new Error('occt-wasm kernel not initialized — call initOcctWasm() first')
  return k
}

/**
 * Native-face alias for getKernel() (plan D3 ②): symmetric with
 * getSmlibKernel() on the smlib side. Platform-specific code uses this
 * name; the original getKernel() stays for existing host code.
 */
export const getOcctKernel = getKernel

/** Release the kernel instance (call when the app unloads). */
export function disposeOcctWasm(): void {
  const s = getOcctKernelSharedState()
  if (s.kernelInstance) {
    s.kernelInstance[Symbol.dispose]()
    s.kernelInstance = null
    s.initPromise = null
  }
}

/** Options controlling mesh deflection during tessellation. */
export type { MeshDeflectionOptions } from '../brep/effective-deflection'

/**
 * Compute the effective linear deflection, applying relative scaling
 * exactly as OCCT does internally: `linDefl * bboxDiagonal` when relative=true.
 *
 * 实现已移到引擎中立的 `brep/effective-deflection.ts`（函数体只用
 * `getBoundingBox`，与 OCCT 无关）——此处 re-export 保持既有导入面零迁移。
 * 本模块内部仍要用它，故 import 后再 re-export（纯 re-export 不产生本地绑定）。
 *
 * @param kernel - the OCCT kernel
 * @param shape - the shape whose bounding box drives relative scaling
 * @param options - the requested deflection options
 * @returns the effective linear and angular deflection values
 */
export { computeEffectiveDeflection }

/**
 * Import a STEP file to ShapeHandle + Mesh (including face groups).
 *
 * Uses meshShape() rather than tessellate(), so face-group data is available
 * (each face's triangle range [triStart, triCount, faceHash]).
 *
 * @param stepData - STEP file bytes
 * @param deflection - optional mesh deflection options
 * @returns the import result with shape handle and meshes
 */
export async function importStepToMesh(
  stepData: ArrayBuffer | Uint8Array,
  deflection?: MeshDeflectionOptions,
): Promise<WasmImportResult> {
  const kernel = await initOcctWasm()
  const ab = stepData instanceof Uint8Array ? stepData.buffer.slice(stepData.byteOffset, stepData.byteOffset + stepData.byteLength) as ArrayBuffer : stepData
  const shape = kernel.importStep(ab)

  const eff = computeEffectiveDeflection(kernel, shape, deflection)
  const mesh = kernel.meshShape(shape, { linearDeflection: eff.linearDeflection, angularDeflection: eff.angularDeflection })

  return {
    shapeHandle: shape,
    meshes: [{
      positions: mesh.positions,
      normals: mesh.normals,
      indices: mesh.indices,
    }],
    meshWithGroups: mesh,
  }
}

// ── Assembly (XCAF) support ──

/** A node in the XCAF assembly tree (mirrors the STEP_T occurrence concept). */
export interface AssemblyPartNode {
  /** Dotted path: 'o0', 'o0.o1', 'o0.o1.o2' — matches STEP_T occurrence path. */
  labelPath: string
  /** XCAF label name (falls back to labelPath if empty). */
  name: string
  /** True if this node is an assembly (has child components). */
  isAssembly: boolean
  /**
   * True when `isAssembly` was **synthesised by this reader**, not read from the
   * file: a single XCAF product holding a multi-solid compound gets split into
   * virtual children so each solid becomes its own scene node.
   *
   * The distinction matters to callers that must answer "is this file really an
   * assembly?" — e.g. `Assembly.importStep` parity, where upstream rejects a STEP
   * with no assembly structure (`shape_tool.IsAssembly_s` is false for such a
   * product). Without this flag a flat multi-solid STEP looks like an assembly.
   */
  syntheticGroup?: boolean
  /** True if this node is a component reference (leaf part with location). */
  isComponent: boolean
  /** Shape handle with location baked in (for components) or raw shape (for roots).
   *  Caller must release this handle. Null for empty assembly labels. */
  shapeHandle: ShapeHandle | null
  /** Deduplication key for prototype shapes (same geometry = same key).
   *  Only set for leaf (non-assembly) nodes. */
  prototypeKey: string | null
  /** RGB color [r,g,b] in 0..1 range, or null if no color. */
  color: [number, number, number] | null
  /** 3x4 row-major local placement matrix (XCAF getLocation), when available. */
  location?: number[]
  /** Child nodes (recursive). Empty for leaf parts. */
  children: AssemblyPartNode[]
}

const IDENTITY_MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]

/**
 * Import a STEP file via XCAF (STEPCAFControl_Reader), preserving the assembly
 * tree, names, colors, and per-component locations.
 *
 * Unlike `importStepToMesh` (which flattens via STEPControl_Reader.OneShape()),
 * this function returns the full assembly tree structure.
 *
 * The caller is responsible for releasing all shapeHandle values in the tree
 * (use `releaseAssemblyTree`).
 *
 * @param stepData - STEP file bytes
 * @returns the root assembly-part nodes
 */
export async function importAssemblyFromStep(
  stepData: ArrayBuffer | Uint8Array,
): Promise<AssemblyPartNode[]> {
  const kernel = (await initOcctWasm()) as unknown as OcctKernel
  return importAssemblyFromStepWithKernel(kernel, stepData)
}

/**
 * Same as {@link importAssemblyFromStep} but on an explicit OCCT kernel instance.
 * Callers that already hold a BrepEngineApi must pass the exact kernel instance
 * behind it so XCAF shapes and BREP handles live in the same arena.
 *
 * @param kernel - Explicit OcctKernel instance used for XCAF parsing and shape handles.
 * @param stepData - STEP file bytes or text-equivalent ArrayBuffer.
 * @returns Root XCAF assembly nodes; caller owns and must release their shape handles.
 */
export async function importAssemblyFromStepWithKernel(
  kernel: OcctKernel,
  stepData: ArrayBuffer | Uint8Array,
): Promise<AssemblyPartNode[]> {
  const stepText = stepData instanceof Uint8Array
    ? new TextDecoder().decode(stepData)
    : new TextDecoder().decode(new Uint8Array(stepData))

  // Parse sub-shape colors from STEP text (fallback for when XCAF label has no color).
  // STEP files from NX/SolidWorks often store colors as STYLED_ITEM on individual
  // solids rather than on XCAF labels, so getLabelInfo returns hasColor=false.
  const solidColors = getSolidColorsOrdered(stepText)

  // XCAFDocument.fromSTEP uses STEPCAFControl_Reader with color/name/layer modes
  const doc = kernel.importXCAFFromSTEP(stepText)
  try {
    const rootTags = doc.getRoots()
    const nodes: AssemblyPartNode[] = []
    const cursor = { idx: 0 }
    for (let i = 0; i < rootTags.length; i++) {
      const node = walkLabel(kernel, doc, rootTags[i], `o${i}`, solidColors, cursor, {
        parentAccum: IDENTITY_MATRIX.slice(),
        ancestors: new Set<number>(),
      })
      if (node) nodes.push(node)
    }
    // P2 修复（2026-10-06）：文档关闭前把全部 leaf shapeHandle 提升为独立副本。
    for (const n of nodes) liftShapesFromDocument(kernel, n)
    return nodes
  } finally {
    doc.close()
  }
}

/** 递归把节点树中所有 leaf shapeHandle 从文档句柄提升为独立副本（P2，2026-10-06）。 */
function liftShapesFromDocument(kernel: OcctKernel, node: AssemblyPartNode): void {
  if (node.shapeHandle) {
    const copied = kernel.copy(node.shapeHandle)
    kernel.release(node.shapeHandle)
    node.shapeHandle = copied
  }
  for (const child of node.children) liftShapesFromDocument(kernel, child)
}

/** Walk-context: tracks the current position in the solidColors array across
 *  recursive walkLabel calls so that multi-solid compounds consume colors in order. */
interface WalkCtx {
  idx: number
}

/** Accumulated placement context for one recursion branch. */
interface WalkState {
  /** Accumulated parent instance matrix (3x4 row-major) applied to this label. */
  parentAccum: number[]
  /** Prototype labelIds on the current recursion stack (cycle protection). */
  ancestors: ReadonlySet<number>
}

function isIdentityMat(m: readonly number[]): boolean {
  for (let i = 0; i < 12; i++) {
    const want = i === 0 || i === 5 || i === 10 ? 1 : 0
    if (Math.abs((m[i] ?? 0) - want) > 1e-12) return false
  }
  return true
}

/** Compose two 3x4 row-major affine matrices: returns a*b (apply b first, then a). */
function composeMat(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(12)
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      let v = (a[r * 4] ?? 0) * (b[c] ?? 0) +
        (a[r * 4 + 1] ?? 0) * (b[4 + c] ?? 0) +
        (a[r * 4 + 2] ?? 0) * (b[8 + c] ?? 0)
      if (c === 3) v += a[r * 4 + 3] ?? 0
      out[r * 4 + c] = v
    }
  }
  return out
}

function readDocLocation(doc: XCAFDocument, tag: LabelTag): number[] {
  try {
    const loc = doc.getLocation(tag) as unknown
    if (Array.isArray(loc) && loc.length === 12 && loc.every((n) => typeof n === 'number' && Number.isFinite(n))) {
      return loc.slice() as number[]
    }
    if (Array.isArray(loc) && loc.length === 16) {
      // column-major 4x4 -> row-major 3x4
      return [loc[0], loc[4], loc[8], loc[12], loc[1], loc[5], loc[9], loc[13], loc[2], loc[6], loc[10], loc[14]] as number[]
    }
  } catch { /* location optional */ }
  return IDENTITY_MATRIX.slice()
}

function colorOf(info: LabelInfo): [number, number, number] | null {
  return info.hasColor ? [info.color[0], info.color[1], info.color[2]] as [number, number, number] : null
}

function safeSolidsOf(kernel: OcctKernel, h: ShapeHandle): ShapeHandle[] {
  try {
    return kernel.getSubShapes(h, 'solid')
  } catch {
    return []
  }
}

function releaseAll(kernel: OcctKernel, handles: readonly ShapeHandle[]): void {
  for (const s of handles) {
    try { kernel.release(s) } catch { /* ignore */ }
  }
}

function protoKeyOf(kernel: OcctKernel, h: ShapeHandle): string | null {
  try {
    return String(kernel.hashCode(h, 2147483647))
  } catch {
    return null
  }
}

function placeShape(kernel: OcctKernel, h: ShapeHandle, accum: readonly number[]): ShapeHandle {
  if (isIdentityMat(accum)) return h
  const placed = kernel.located(h, accum.slice())
  kernel.release(h)
  return placed
}

function walkLabel(
  kernel: OcctKernel,
  doc: XCAFDocument,
  tag: LabelTag,
  path: string,
  solidColors: ([number, number, number] | null)[],
  ctx: WalkCtx,
  st: WalkState,
): AssemblyPartNode | null {
  const info: LabelInfo = doc.getLabelInfo(tag)
  const loc = readDocLocation(doc, tag)
  const name = info.name || path
  const ownColor = colorOf(info)
  const accum = composeMat(st.parentAccum, loc)
  const referred = doc.getReferredLabel(tag)

  if (referred !== null) {
    // Component reference: the component itself never owns geometry; walk the prototype.
    if (info.shapeHandle) kernel.release(info.shapeHandle)
    const rInfo = doc.getLabelInfo(referred)
    const protoColor = colorOf(rInfo)
    if (rInfo.isAssembly) {
      if (rInfo.shapeHandle) kernel.release(rInfo.shapeHandle)
      if (st.ancestors.has(rInfo.labelId)) {
        throw new Error(
          `E_XCAF_ASSEMBLY_CYCLE: XCAF assembly cycle detected at ${path} (labelId=${rInfo.labelId}); refusing to recurse infinitely`,
        )
      }
      const nextAnc = new Set(st.ancestors)
      nextAnc.add(rInfo.labelId)
      const childTags = doc.getChildren(referred)
      const children: AssemblyPartNode[] = []
      for (let i = 0; i < childTags.length; i++) {
        const c = walkLabel(kernel, doc, childTags[i], `${path}.o${i}`, solidColors, ctx, {
          parentAccum: accum, ancestors: nextAnc,
        })
        if (c) children.push(c)
      }
      if (children.length === 0) return null
      return {
        labelPath: path,
        name: info.name || rInfo.name || path,
        isAssembly: true,
        isComponent: false,
        shapeHandle: null,
        prototypeKey: null,
        color: ownColor ?? protoColor,
        children,
        location: loc,
      }
    }
    // Leaf component: prototype geometry is unlocated; place it by the accumulated instance matrix.
    const protoHandle = rInfo.shapeHandle
    if (!protoHandle) return null
    const solids = safeSolidsOf(kernel, protoHandle)
    releaseAll(kernel, solids)
    const placed = placeShape(kernel, protoHandle, accum)
    const finalColor = ownColor ?? protoColor
    // Non-solid leaves (wire/edge/face/shell) are returned as nodes without consuming the
    // solid-color cursor; solid consumers (load/import_model) prune them and release handles.
    if (solids.length === 0) {
      return {
        labelPath: path,
        name: info.name || rInfo.name || path,
        isAssembly: false,
        isComponent: true,
        shapeHandle: placed,
        prototypeKey: protoKeyOf(kernel, placed),
        color: finalColor,
        children: [],
        location: loc,
      }
    }
    const fallback = solidColors[ctx.idx] ?? null
    ctx.idx++
    const solidColor = finalColor ?? fallback
    return {
      labelPath: path,
      name: info.name || rInfo.name || path,
      isAssembly: false,
      isComponent: true,
      shapeHandle: placed,
      prototypeKey: protoKeyOf(kernel, placed),
      color: solidColor,
      children: [],
      location: loc,
    }
  }

  if (info.isAssembly) {
    if (info.shapeHandle) kernel.release(info.shapeHandle)
    const childTags = doc.getChildren(tag)
    const children: AssemblyPartNode[] = []
    for (let i = 0; i < childTags.length; i++) {
      const c = walkLabel(kernel, doc, childTags[i], `${path}.o${i}`, solidColors, ctx, {
        parentAccum: accum, ancestors: st.ancestors,
      })
      if (c) children.push(c)
    }
    if (children.length === 0) return null
    return {
      labelPath: path,
      name,
      isAssembly: true,
      isComponent: false,
      shapeHandle: null,
      prototypeKey: null,
      color: ownColor,
      children,
      location: loc,
    }
  }

  // Plain (non-component) leaf/root label.
  const h = info.shapeHandle
  if (!h) return null
  const solids = safeSolidsOf(kernel, h)
  if (solids.length === 0) {
    releaseAll(kernel, solids)
    const placed = placeShape(kernel, h, accum)
    return {
      labelPath: path,
      name,
      isAssembly: false,
      isComponent: info.isComponent,
      shapeHandle: placed,
      prototypeKey: protoKeyOf(kernel, placed),
      color: ownColor,
      children: [],
      location: loc,
    }
  }

  if (solids.length > 1) {
    const children: AssemblyPartNode[] = []
    for (let si = 0; si < solids.length; si++) {
      const placed = placeShape(kernel, solids[si]!, accum)
      const fallback = solidColors[ctx.idx] ?? null
      ctx.idx++
      children.push({
        labelPath: `${path}.s${si}`,
        name: `${name} [${si + 1}]`,
        isAssembly: false,
        isComponent: false,
        shapeHandle: placed,
        prototypeKey: protoKeyOf(kernel, placed),
        color: ownColor ?? fallback,
        children: [],
      })
    }
    kernel.release(h)
    return {
      labelPath: path,
      name,
      isAssembly: true,
      syntheticGroup: true,
      isComponent: false,
      shapeHandle: null,
      prototypeKey: null,
      color: ownColor,
      children,
      location: loc,
    }
  }

  // Single solid (or non-solid compound holding one solid): keep the label shape.
  releaseAll(kernel, solids)
  const placed = placeShape(kernel, h, accum)
  const fallback = solidColors[ctx.idx] ?? null
  ctx.idx++
  return {
    labelPath: path,
    name,
    isAssembly: false,
    isComponent: info.isComponent,
    shapeHandle: placed,
    prototypeKey: protoKeyOf(kernel, placed),
    color: ownColor ?? fallback,
    children: [],
    location: loc,
  }
}

/** Recursively release all shapeHandle values in an assembly tree.
 *
 * @param kernel - the OCCT kernel used to release handles
 * @param nodes - the assembly tree nodes to release
 */
export function releaseAssemblyTree(kernel: OcctKernel, nodes: AssemblyPartNode[]): void {
  for (const node of nodes) {
    if (node.shapeHandle) kernel.release(node.shapeHandle)
    if (node.children.length > 0) releaseAssemblyTree(kernel, node.children)
  }
}

/** Collect all leaf (non-assembly) nodes from an assembly tree.
 *
 * @param nodes - the assembly tree nodes to traverse
 * @returns the collected leaf part nodes in depth-first order
 */
export function collectLeafParts(nodes: AssemblyPartNode[]): AssemblyPartNode[] {
  const leaves: AssemblyPartNode[] = []
  function walk(node: AssemblyPartNode) {
    if (node.isAssembly) {
      for (const child of node.children) walk(child)
    } else {
      leaves.push(node)
    }
  }
  for (const node of nodes) walk(node)
  return leaves
}

/**
 * Import BREP text to ShapeHandle + Mesh.
 *
 * @param brepData - BREP file content as a string
 * @param deflection - optional mesh deflection options
 * @returns the import result with shape handle and meshes
 */
export async function importBrepToMesh(
  brepData: string,
  deflection?: MeshDeflectionOptions,
): Promise<WasmImportResult> {
  const kernel = await initOcctWasm()
  const shape = kernel.fromBREP(brepData)

  const eff = computeEffectiveDeflection(kernel, shape, deflection)
  const mesh = kernel.meshShape(shape, { linearDeflection: eff.linearDeflection, angularDeflection: eff.angularDeflection })

  return {
    shapeHandle: shape,
    meshes: [{
      positions: mesh.positions,
      normals: mesh.normals,
      indices: mesh.indices,
    }],
    meshWithGroups: mesh,
  }
}

/**
 * Mesh → STEP export: rebuild a STEP solid from a triangle mesh.
 * Follows the pattern from occt-wasm/examples/stl2step.mjs.
 *
 * @param positions - vertex array [x0,y0,z0, x1,y1,z1, ...]
 * @param indices - index array [i0,i1,i2, i3,i4,i5, ...]
 * @param tolerance - sewing tolerance in mm (default 0.01)
 * @returns the STEP file content string
 */
export function meshesToStep(
  positions: Float32Array,
  indices: Uint32Array,
  tolerance = SEWING_TOLERANCE.as(mm),
): string {
  const kernel = getKernel()
  const faces: ShapeHandle[] = []
  let solid: ShapeHandle | null = null

  try {
    for (let i = 0; i < indices.length; i += 3) {
      const ia = indices[i] * 3
      const ib = indices[i + 1] * 3
      const ic = indices[i + 2] * 3
      const face = kernel.buildTriFace(
        { x: positions[ia], y: positions[ia + 1], z: positions[ia + 2] },
        { x: positions[ib], y: positions[ib + 1], z: positions[ib + 2] },
        { x: positions[ic], y: positions[ic + 1], z: positions[ic + 2] },
      )
      faces.push(face)
    }

    solid = kernel.sewAndSolidify(faces, tolerance)
    const unified = kernel.unifySameDomain(solid)
    kernel.release(solid)
    solid = unified
    return kernel.exportStep(solid)
  } finally {
    if (solid !== null) kernel.release(solid)
    for (const f of faces) kernel.release(f)
  }
}

/**
 * Release a shape handle.
 *
 * @param handle - the shape handle to release
 */
export function releaseShape(handle: ShapeHandle): void {
  const k = getOcctKernelSharedState().kernelInstance
  if (k) k.release(handle)
}

/**
 * Convert a faijs BREP handle into the occt-wasm shape handle carrier.
 *
 * @param handle - faijs BREP handle
 * @returns the equivalent occt-wasm shape handle
 */
export function toOcctShapeHandle(handle: BrepHandle): ShapeHandle {
  return handle as unknown as ShapeHandle
}

/**
 * Convert an occt-wasm shape handle into the faijs BREP handle carrier.
 *
 * @param handle - occt-wasm shape handle
 * @returns the equivalent faijs BREP handle
 */
export function fromOcctShapeHandle(handle: ShapeHandle): BrepHandle {
  return handle as unknown as BrepHandle
}

/**
 * Convert occt-wasm shape handles into faijs BREP handles.
 *
 * @param handles - occt-wasm shape handles, or undefined
 * @returns equivalent faijs BREP handles in the same order
 */
export function fromOcctShapeHandles(handles: readonly ShapeHandle[] | undefined): BrepHandle[] {
  return (handles ?? []).map(fromOcctShapeHandle)
}

/** 导出类型供外部使用 */
export type { OcctKernel, ShapeHandle, Mesh, EdgeData, SurfaceKind, CurveKind, CurveData, BoundingBox, Vec3, XCAFDocument, LabelInfo, LabelTag }
