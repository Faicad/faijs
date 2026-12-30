/**
 * define-op — single-implementation decorator for cad (BREP) geometry functions.
 *
 * `defineOp({ brep, ... })` declares the **one** implementation of a cad-side
 * geometry function (a function whose signature returns `Shape`). The wrapper:
 * - auto-collects geometry inputs via `args.filter(isGeometryInput)` — a shape
 *   that is identity-registered (`isShape`) or structurally looks like one
 *   (`isMeshShape`, positions + indices). No `inputs` field — decided at runtime
 *   by the args themselves, not the author.
 * - enforces the op's kernel identity (`kernel`, D11) **before** the
 *   implementation runs — static, no runtime fallback;
 * - wraps raw products: `fromHandle()` / `fromBrep()` (D3/D4: products must come
 *   from constructors, brep products must carry a BREP slot).
 *
 * There is no mesh implementation slot: mesh modelling lives in the separate
 * `cad_mesh` namespace (`@faicad/faijs-mesh`), which never shares this wrapper.
 *
 * Zero heavy runtime dependencies: imports only runtime-state / shape /
 * handle-bridge / shape/types (a zero-import module holding the Shape type and
 * the structural `isMeshShape` guard) — the dist/sdk.js static-import guard
 * keeps passing.
 */

import {
  CONTRACT_VERSION,
  BrepUnsupportedError,
  getBackends,
  getCurrentStmt,
  getDisplayMeshMode,
  isHandleLikeDisplayMode,
  getRuntimeState,
  nameOf,
  setName,
  getActiveExecutionContext,
  withExecutionContext,
  consumeCurrentRootOriginFrame,
  type RootOriginFrame,
} from './runtime-state'
import {
  popRootBindingSite,
  popRootOriginBindings,
  pushRootBindingSite,
  pushRootOriginBindings,
  readRootOriginMarker,
  commitOpExportBinding,
  resolveOpBirthOrigin,
} from './topology/journal/origin-context'
import { asPartName, asStmtId, type PartName, type StmtId } from './identity'
import { isShape, fromBrep, brepOf, type CompoundShape } from './shape'
import { isMeshShape } from './shape/types'
import { isSketchBuilder } from './sketch/builder'
import { fromHandle, meshHandle, isOcctHandle } from './brep/handle-bridge'
import { createHandleShapeShell } from './brep/deferred-tess'
import { positionalToObject, type SlotMap } from './api/internal/dual-form-args'
import { findNonFinite } from './api/internal/finite-guard'
import { toOpFailure, unwrapResult, OpError, type ResultLike } from './api/internal/result-unwrap'
import { getBrepApi } from './brep/handle-bridge'
import {
  attachJournal,
  propagateIdentityJournal,
  buildConstructBirthJournal,
} from './api/internal/topo-tracking'
import { TopoKeyError, failTopo } from './topology/journal/types'
import { journalOfShape, setUntrackedJournal } from './topology/journal/shape-journal'
import { inheritJournalAncestry } from './topology/journal/overlay-journal'
import { getShapeKind, isVolumetric } from './shape-kind'
import type { Shape } from './shape/types'
import type { BrepHandle } from './brep/engine/types'
import type { DimName, DimDecl, DimSpec } from './units'
import type { OpArgKeySpec } from './lang/arg-key-spec'
import { type Provenance, runtimeLineage } from './topology/naming/part-lineage'
import { flushPendingPmi, registerPmiParents, registerPmiTransform } from './api/pmi/registry'
import type { PmiAffine } from './api/pmi/affine'
import { cadKernelOf } from './api/cad-kernel-map'
import { traceEnterOp, traceSettleOp, opPublicNameOf } from './op-trace'

const AUTO_INHERIT_TOPOLOGY_OPS = new Set([
  'translate', 'rotate', 'scale', 'alignTo', 'locate', 'place', 'copy', 'clone', 'mirror',
])

/** Rejects any explicit `originKey` option/key at the single op boundary. */
function assertNoExplicitOriginKey(args: readonly unknown[]): void {
  for (const arg of args) {
    if (arg && typeof arg === 'object' && !Array.isArray(arg) && 'originKey' in (arg as Record<string, unknown>)) {
      failTopo(
        'E_TOPO_ORIGIN_INVALID',
        'faijs does not support explicit originKey; origin can only be a script Shape variable',
      )
    }
  }
}

function autoPropagateInheritedJournal(
  opName: string | undefined,
  inputs: readonly Shape[],
  out: unknown,
): void {
  const isInheritOp = opName !== undefined && AUTO_INHERIT_TOPOLOGY_OPS.has(opName)
  if (!isInheritOp) return
  if (inputs.length !== 1) return
  const input = inputs[0]!
  const output = Array.isArray(out) ? out[0] : out
  if (!output || typeof output !== 'object' || Array.isArray(output)) return
  // Multi-output ops return a record; handled by the op implementation itself.
  if (output instanceof Map) return
  if (!('positions' in (output as Record<string, unknown>))) return
  const kernel = getBrepApi()
  if (!kernel) return
  try {
    if (journalOfShape(output as object) !== undefined) return
    const journal = propagateIdentityJournal(kernel, input, output as Shape, opName!)
    if (journal) attachJournal(output as Shape, journal)
  } catch (err) {
    // Identity invariant violations are never optional.
    if (err instanceof TopoKeyError && (
      err.code === 'E_TOPO_ORIGIN_REBIND' || err.code === 'E_TOPO_ORIGIN_INVALID'
    )) throw err
    // Never break geometry execution from optional journal propagation.
  }
}

/** Raw mesh data (structurally identical to Shape; mesh impls return it). */
/**
 * Geometry-input recognition for input auto-collection.
 *
 * An input counts as geometry when it is identity-registered (`isShape`,
 * constructor product) OR structurally looks like a Shape (`positions` +
 * `indices`; hosts may hand a bare mesh-shaped record straight to an op).
 * Params objects and other scalar args are not geometry inputs.
 *
 * @param v - the candidate argument.
 * @returns true when the argument is a geometry input.
 */
export function isGeometryInput(v: unknown): v is Shape {
  return isShape(v) || isMeshShape(v)
}

/**
 * §1.4 registration guard: the StmtId whose top-level `wrapped` is currently
 * registering a lineage node. Nested op calls (an impl invoking another op /
 * itself) share the same `getCurrentStmt()` anchor and are skipped so they
 * don't trip N3 (E_TOPO_DUPLICATE_STMT) with identical content. C1 (single
 * live runtime) means at most one statement registers at a time.
 *
 * The marker lives on the runtime state and is reset at statement boundaries
 * (runtime-state.setCurrentStmt: anchor change / end-of-statement), NOT at op
 * granularity — a TS library function (cq-compat Workplane op, etc.) may call
 * several defineOps within one statement, and only the first one must register.
 */

/** BREP implementation result: a raw handle, or a handle plus optional plane hint. */
export interface BrepResult {
  solid: BrepHandle
  faceEvolution?: Map<number, number[]>
}

/** Product of a BREP implementation: a raw handle, { solid, faceEvolution }, a wrapped Shape, or (with `outputs`) a record of named products. */
export type BrepProduct =
  | BrepHandle
  | BrepResult
  | Shape
  | CompoundShape
  | Shape[]
  | Record<string, BrepHandle | BrepResult | Shape | CompoundShape>
  | ResultLike

/** BREP implementation: sync or async; returns a brep product. */
export type BrepImpl<A extends unknown[]> = (...args: A) => BrepProduct | Promise<BrepProduct>

/** Optional declaration: named multi-products (split, scheme C) + platform identity. */
export interface DualOpOptions {
  /** Op name (error messages); falls back to an anonymous prefix when absent. */
  name?: string
  /**
   * Explicit kernel tag for this op (`'common' | 'occt' | 'smlib'`).
   * Every cad member carries one — omission is not "neutral on all engines".
   * When absent, the authoritative cad kernel map supplies the value at
   * construction time so `meta.kernel` is always populated.
   */
  kernel?: 'common' | 'occt' | 'smlib'
  /** True when smlib only partially supports this op (preflight reports `partial`). */
  partial?: boolean
  outputs?: string[]
  /** L3 schema per named parameter (G1 codegen + UI panel, plain string form). */
  schema?: Record<string, string>
  /** Closed set of option keys accepted by this op (static E_ARGS_UNKNOWN_KEY). */
  argKeys?: readonly string[]
  /** Structured closed-set contract for object arguments (e.g. pattern rules). */
  argKeySpec?: OpArgKeySpec
  /**
   * D11 slot-map declaration (§4.2): the positional→object boxing table
   * (SlotMap) mapping a positional call onto this op's native
   * object form. Ops without it accept only the form their implementation
   * natively takes.
   */
  slotMap?: SlotMap
  /**
   * Static positional parameter-name order (shape, angle, options, …). Used by
   * the AST dimension checker for ops without a runtime `slotMap`; it does not
   * participate in argument boxing.
   */
  argNames?: string[]
  /**
   * Topology identity provenance (plan §4.4 / Phase 2.3, **required**).
   * Declares the op's face-mapping category + new-face vocabulary.
   * The lineage registrar (§4.3) reads this to build the blood-line graph;
   * missing naming = compile-time error (G4: no undeclared ops).
   */
  naming: Provenance
/**
* Script-side dimension declaration (unit-system D8): per-parameter dim for
* the static `dimension` check stage. `'plain'` means a pure number with no
* physical dimension (design doc §3.1). Params absent here are treated as
* dimensionless and exempt from the check.
*/
paramDims?: Record<string, DimDecl>
  /** Return dimension declaration (D8): the value produced carries this dim. */
  retDim?: DimName
  /** D8+: recursive DimSpec for structured params (e.g. cad.createSketch's shapes[]/constraints[]). */
  spec?: DimSpec
  /** D8+: dimension check mode: 'error' (default, blocks) or 'warn' (warns without blocking). */
  dimCheck?: 'error' | 'warn'
  /**
   * 坐标变换声明（PMI 裸世界坐标补偿）：本 op 是**变换类**吗——把输入几何整体
   * 施加了什么仿射。返回 `undefined` = 坐标系没变（不登记）。
   *
   * 用途只有一个：`PmiLocalNote.anchor` / `PmiThreadHole.axis` 这类**裸世界坐标**
   * 不随几何自动跟随（`TopoRef` 会，它有语句级因果坐标）。登记后聚合时沿父链
   * 把矩阵乘上去（`api/pmi/affine.ts`），**标注数据本身一个字节不改**。
   *
   * 只有 `translate` / `rotate` / `scale` / `place` 声明。布尔 op 虽然
   * 会改面，但不改坐标系，所以不声明——这不是遗漏。
   *
   * 在 impl **成功返回之后**调用（参数此时已校验），签名拿到的是归一化后的
   * 参数对象；矩阵构造失败（参数缺失/非有限数）应返回 `undefined` 而不是抛错。
   */
  pmiRemap?: (params: Record<string, unknown>, callArgs?: readonly unknown[]) => PmiAffine | undefined
  /**
   * 弃用说明（一句话写清替代名）：非空 = 该 op 只作为兼容入口存在。
   *
   * 文档生成器（`scripts/gen-skill-docs.ts`）据此过滤——新用户不该在 API 参考里
   * 看到一个已弃用的名字。别名不靠这个字段区分（别名与本体是**同一个函数对象**，
   * 共享元数据），别名由装配点的名字清单过滤（见 `SKETCH_OP_ALIASES`）。
   */
  deprecated?: string
  /**
   * 输入必须是**实体**（承载体积）：第一个几何入参不是 solid / compsolid / 含实体的
   * compound 时，在调用实现前抛 `E_OP_NEEDS_SOLID`。
   *
   * 面 / 线框上没有"选边选面"的语义（`cad.fillet(face, …)` 是无效组合），让它落进
   * 内核深层只会在 STEP 边界撞出一句看不懂的错。这个声明**不是**产物分层声明
   * （那种声明被否掉过，见 docs/api-contract.md §7），只是"输入维度"断言。
   */
  needsSolid?: boolean
  /**
   * Optional explicit geometry-input collection (default: top-level
   * `args.filter(isGeometryInput)`). Ops whose operand shapes live inside arrays
   * or an object bundle (e.g. `cad.boolean([a], [b, c], 'subtract')`) override
   * this so lineage and evolution snapshots see the real operands in kernel order.
   */
  collectInputs?: (callArgs: readonly unknown[]) => Shape[]
}

/** Implementation set (at least one of mesh/brep is required, D1/D1b); options are siblings of the implementations. */
export type DualOpImpls<A extends unknown[]> = DualOpOptions & { brep: BrepImpl<A> }

/** Metadata hung on the wrapped function object (K5: function info is data). */
export interface DualOpMeta {
  kind: 'dual-op'
  brep?: unknown
  /** Op name (error messages). */
  name?: string
  /** Explicit kernel tag (mirrors DualOpOptions.kernel). */
  kernel?: 'common' | 'occt' | 'smlib'
  /** Partially supported on smlib (mirrors DualOpOptions.partial). */
  partial?: boolean
  outputs?: string[]
  schema?: Record<string, string>
  /** Closed set of option keys accepted by this op (static E_ARGS_UNKNOWN_KEY). */
  argKeys?: readonly string[]
  /** Structured closed-set contract for object arguments (e.g. pattern rules). */
  argKeySpec?: OpArgKeySpec
  /** D11 slot-map declaration (positional → object boxing table, §9 naming). */
  slotMap?: SlotMap
  /** Static positional parameter-name order for the AST dimension checker. */
  argNames?: string[]
  /** Topology identity provenance (Phase 2.3, mirrors DualOpOptions.naming). */
  naming: Provenance
/** Script-side dimension declaration (D8, mirrors DualOpOptions.paramDims). */
paramDims?: Record<string, DimDecl>
  /** Return dimension declaration (D8). */
  retDim?: DimName
  /** D8+: recursive DimSpec (mirrors DualOpOptions.spec). */
  spec?: DimSpec
  /** D8+: dimension check mode (mirrors DualOpOptions.dimCheck). */
  dimCheck?: 'error' | 'warn'
  /** 坐标变换声明（镜像 DualOpOptions.pmiRemap）：变换类 op 的仿射矩阵工厂。
   * 第二参 `callArgs` 是归一后的完整实参表，供参数不是末位对象（如 `applyMatrix(shape, matrix4x4)` 的数组矩阵）的 op 读取原始参数。 */
  pmiRemap?: (params: Record<string, unknown>, callArgs?: readonly unknown[]) => PmiAffine | undefined
  /** 弃用说明（镜像 DualOpOptions.deprecated）：非空 = 文档生成器不再把它当新入口。 */
  deprecated?: string
  /** 输入必须是实体（镜像 DualOpOptions.needsSolid）：面/线框入参在实现前被拒。 */
  needsSolid?: boolean
  /** Explicit geometry-input collector (mirrors DualOpOptions.collectInputs). */
  collectInputs?: (callArgs: readonly unknown[]) => Shape[]
}

/** Property key carrying DualOpMeta on wrapped functions. */
export const DUAL_OP_META = '__faijs__dualOp'

type MetaCarrier = { [DUAL_OP_META]?: DualOpMeta }

/** Collect the geometry shapes produced by an op product (single shape or shape array). */
function outputShapesOf(out: unknown): Shape[] {
  if (isShape(out)) return [out]
  if (Array.isArray(out)) return out.filter((v): v is Shape => isShape(v))
  return []
}

/** Nesting depth of active wrapped op calls (outermost call builds snapshots). */
/** Cached dynamic import for public evolution snapshots (shared, context-safe). */
let evolutionQueryPromise: Promise<typeof import('./topology/evolution-query')> | undefined
function getEvolutionQueryModule(): Promise<typeof import('./topology/evolution-query')> {
  return (evolutionQueryPromise ??= import('./topology/evolution-query'))
}

function isThenableValue(v: unknown): v is PromiseLike<unknown> {
  return v !== null && (typeof v === 'object' || typeof v === 'function') && typeof (v as PromiseLike<unknown>).then === 'function'
}

function wrapBrepOne(v: unknown): Shape {
  if (isShape(v)) return v
  // Shape-array product (e.g. cad.pattern(..., { as: 'shapes' })): wrap element-wise,
  // keeping the array shape so callers can hand it to multi-operand ops directly.
  if (Array.isArray(v)) return v.map((el) => wrapBrepOne(el)) as unknown as Shape
  if (v !== null && typeof v === 'object' && 'faceEvolution' in v) {
    const res = v as BrepResult
    // handle display mode: never tessellate in JS; attach a handle descriptor shell and
    // let the runtime materialize terminal shapes through the kernel handle port.
    if (isHandleLikeDisplayMode(getDisplayMeshMode())) {
      return fromBrep(createHandleShapeShell({
        solid: res.solid,
        linearDeflection: 0.1,
        angularDeflection: (2 * Math.PI) / 32,
      }), res)
    }
    return fromBrep(meshHandle(res.solid), res)
  }
  // A plain object that is not a Shape and not an OCCT handle is a data
  // product (e.g. a compat fn returning a sheetmetal-style record), not a
  // geometry handle — pass it through so it lands in the engine's value
  // store instead of being tessellated as if it were a bare handle. Native
  // OCCT handles from an implementation are hand-computed shape numbers
  // (from a branded number return) or objects; only the number path reaches
  // fromHandle. The handle/data distinction must go through the shared
  // isOcctHandle leaf (handle-bridge) — never a hardcoded '__occtWasm' in v.
  if (v !== null && typeof v === 'object' && !isOcctHandle(v)) {
    return v as unknown as Shape
  }
  return fromHandle(v)
}

function wrapByKeys(r: unknown, keys: string[], wrapOne: (v: unknown) => Shape): Record<string, Shape> {
  const src = (r ?? {}) as Record<string, unknown>
  const out: Record<string, Shape> = {}
  for (const k of keys) {
    const v = src[k]
    // An output may be an array (e.g. the compat adapter adopts each element of
    // an array-valued `outputs` field); wrap element-wise so arrays stay arrays.
    out[k] = Array.isArray(v) ? (v.map(wrapOne) as unknown as Shape) : wrapOne(v)
  }
  // Pass through non-shape data keys (e.g. autoHeal's `report`): declared
  // outputs are the geometry that gets Shape-wrapped, but sibling data products
  // of the same op result must survive the statement boundary (§5.4).
  for (const k of Object.keys(src)) {
    if (!keys.includes(k)) out[k] = src[k] as unknown as Shape
  }
  return out
}

/**
 * 外观继承（设计文档 2026-10-05 v2 §6.1）：几何 op 返回新 Shape 时，默认继承
 * 第一个携带外观的几何输入（`inputs.find(appearance !== undefined)`）；产物
 * 已有外观则不动（后置 setColor 优先）。实现集中在产物包装点，避免每个 op
 * 手写——mesh 与 brep 两条路径的产物都经此补齐。
 */
function inheritInputAppearance(out: Shape | Shape[] | Record<string, Shape>, inputs: Shape[]): void {
  const src = inputs.find((i) => i.appearance !== undefined)
  if (!src?.appearance) return
  const setIfEmpty = (v: unknown): void => {
    if (v !== null && typeof v === 'object' && 'positions' in v && !(v as Shape).appearance) {
      ;(v as Shape).appearance = src.appearance
    }
  }
  if (isShape(out)) {
    setIfEmpty(out)
    return
  }
  for (const k of Object.keys(out)) {
    const v = (out as Record<string, unknown>)[k]
    if (Array.isArray(v)) (v as unknown[]).forEach(setIfEmpty)
    else setIfEmpty(v)
  }
}

/**
 * 元数据继承（设计文档 2026-10-05-meta §2 ③）：几何 op 返回新 Shape 时，默认
 * 继承第一个携带 meta 的几何输入（`inputs.find(meta !== undefined)`），对象引用
 * 共享；产物已有 meta 则不动（后置 setName 优先）。实现集中在产物包装点，mesh
 * 与 brep 两条路径的产物都经此补齐。名称是显式声明，继承只是保底——需要新名的
 * 产物（组合/变换后）由用户显式 `setName` 覆盖。
 */
function inheritInputMeta(out: Shape | Shape[] | Record<string, Shape>, inputs: Shape[]): void {
  const src = inputs.find((i) => i.meta !== undefined)
  if (!src?.meta) return
  const setIfEmpty = (v: unknown): void => {
    if (v !== null && typeof v === 'object' && 'positions' in v && !(v as Shape).meta) {
      ;(v as Shape).meta = src.meta
    }
  }
  if (isShape(out)) {
    setIfEmpty(out)
    return
  }
  for (const k of Object.keys(out)) {
    const v = (out as Record<string, unknown>)[k]
    if (Array.isArray(v)) (v as unknown[]).forEach(setIfEmpty)
    else setIfEmpty(v)
  }
}

/**
 * 无语句上下文时的字段兜底：把输入的 `pmi` 条目合并进产物的 `pmi` 字段。
 *
 * 只在 `anchor == null` 时调用——即 op 被**直接调用**（测试、包内复用、宿主直接
 * 调 API）而不是经由脚本语句执行。这条路径没有 `PartName`，注册表按名字索引
 * 用不上，标注只能靠 Shape 的纯数据字段承载；不合并的话，第二次调用钻孔就会把
 * 第一次的标注冲掉（产物是 `fromBrep` 新建的，字段为空）。
 *
 * 有语句上下文时**不做**：那条路径由 `api/pmi/registry.ts` 按零件名聚合，数据
 * 零拷贝。这里合并不是"因为几何变更而搬运"，而是"没有身份层时字段就是唯一载体"
 * 的降级约定。
 *
 * @param out - the op product (or its named outputs).
 * @param inputs - the op's geometry inputs.
 */
function inheritInputPmiWhenAnonymous(out: Shape | Shape[] | Record<string, Shape>, inputs: readonly Shape[]): void {
  const inherited = inputs.flatMap((i) => (i.pmi?.items ?? []) as unknown[])
  if (inherited.length === 0) return
  const mergeInto = (v: unknown): void => {
    if (v === null || typeof v !== 'object' || !('positions' in v)) return
    const shape = v as Shape
    const own = shape.pmi?.items ?? []
    shape.pmi = { items: [...(inherited as never[]), ...own] }
  }
  if (isShape(out)) {
    mergeInto(out)
    return
  }
  for (const k of Object.keys(out)) {
    const v = (out as Record<string, unknown>)[k]
    if (Array.isArray(v)) (v as unknown[]).forEach(mergeInto)
    else mergeInto(v)
  }
}

/** Human-readable op label for error messages (falls back when unnamed). */
function opLabel(meta: DualOpMeta): string {
  return meta.name ?? '<anon>'
}

/**
 * 从归一化后的实参里取出"参数对象"（最后一个非几何入参）。
 *
 * D11 之后 op 的实参形态统一为 `(input, params?)`；`positionalToObject` 已把
 * 位置形态装箱成对象，所以这里取最后一个既不是 Shape 也不是数组的对象即可。
 *
 * @param callArgs - the normalized argument list.
 * @returns the params object, or undefined when the call has none.
 */
function lastParamsOf(callArgs: readonly unknown[]): Record<string, unknown> | undefined {
  for (let i = callArgs.length - 1; i >= 0; i -= 1) {
    const a = callArgs[i]
    if (a === null || typeof a !== 'object' || Array.isArray(a)) continue
    if (isGeometryInput(a)) continue
    return a as Record<string, unknown>
  }
  return undefined
}

/**
 * 语句出口的 PMI 收尾：把 impl 写在无名产物上的标注归位 + 登记本语句的坐标变换。
 *
 * 两件事都只能在这里做：
 * - **归位**：`fai_drill` 在 impl 内部 `appendPmiItem(drilled.shape, …)`，而那个
 *   Shape 由 `fromBrep` 新建、此刻还没被 executor 命名，注册表按零件名索引收不到。
 * - **坐标变换**：变换矩阵是 op 的知识（`pmiRemap` 声明），而语句 id 是
 *   `defineOp.wrapped` 的知识，两者只在这个出口相遇。
 *
 * 只在最外层调用（`isOuter`）：嵌套 op 调用是实现细节，它们的类目标注最终都该
 * 归到最外层产物上，变换也只由最外层那条语句登记。
 *
 * @param meta - the op metadata (reads `pmiRemap`).
 * @param stmtId - the current statement id.
 * @param part - the statement's product part name (undefined when unnamed).
 * @param callArgs - the normalized argument list (source of the params object).
 */
function finalizePmi(
  meta: DualOpMeta,
  stmtId: StmtId,
  part: PartName | undefined,
  callArgs: readonly unknown[],
): void {
  if (part !== undefined) flushPendingPmi(part)
  const remap = meta.pmiRemap
  if (remap === undefined) return
  // `?? {}`：pmiRemap 带缺省值的 op（mirror 的默认镜像面 x=0）在没有参数对象时
  // 也要登记——否则 `cad.mirror(p)`（无 options）的几何镜像了、标注补偿却缺席。
  const params = lastParamsOf(callArgs) ?? {}
  let affine: PmiAffine | undefined
  try {
    affine = remap(params, callArgs)
  } catch {
    // 参数不全/非法：坐标系未知。宁可不补偿（标注留在原坐标）也不要为一个
    // 纯显示问题中断整段建模。
    affine = undefined
  }
  registerPmiTransform(stmtId, affine)
}

/**
 * Run one implementation through the unified Result boundary (§5.2, D1).
 *
 * Transition contract: an implementation may
 *   ① return a `Result`  → unwrapped here (`err` becomes a throw);
 *   ② throw              → normalized into an op-labelled error;
 *   ③ return a plain product → passed through untouched.
 *
 * The engine-level routing error keeps its class: `runtime.ts` matches
 * `BrepUnsupportedError` by `instanceof` to turn it into
 * `ExecutionResult.failedAt`, so it must not be re-wrapped.
 *
 * @param meta - the op's metadata (name).
 * @param impl - the implementation to run.
 * @param args - the normalized argument list.
 * @returns the (unwrapped) implementation product.
 */
function mapImplError(e: unknown, label: string): unknown {
  if (e instanceof BrepUnsupportedError) return e
  // An OpError is already the engine-recognizable statement failure (thrown
  // by the compat adapter's Result unwrap, or by impls returning a Result);
  // re-wrapping it into a plain Error would make CadRuntime treat it as an
  // uncaught bug instead of a statement failure.
  if (e instanceof OpError) return e
  return toOpFailure(label, e)
}

/**
 * Run an op implementation, preserving sync-vs-async shape: a sync impl returns
 * synchronously (no microtask boundary, so the active ExecutionContext stays
 * intact for post-processing); a promise-returning impl returns a normalized
 * rejected/resolved promise.
 */
function runImpl(
  meta: DualOpMeta,
  impl: ((...a: unknown[]) => unknown) | undefined,
  args: unknown[],
): unknown | Promise<unknown> {
  const label = opLabel(meta)
  // P2：草图 builder 不是几何。把这个误用在**几何入参入口**统一挡住（只这一处），
  // 文案给出下一步（`.build()`），而不是让下游报「不是 Shape」或静默产出空几何。
  for (const a of args) {
    if (isSketchBuilder(a)) {
      throw new OpError(
        label,
        'E_SKETCH_BUILDER_UNBUILT',
        `[faijs/op] ${label}: E_SKETCH_BUILDER_UNBUILT: sketch builder has no geometry yet — call sk.build() first`,
        { hint: 'call sk.build() before passing the sketch to a geometry op' },
      )
    }
  }
  let product: unknown
  try {
    product = (impl as (...a: unknown[]) => unknown)(...args)
  } catch (e) {
    throw mapImplError(e, label)
  }
  if (isThenableValue(product)) {
    return Promise.resolve(product).then(
      (v) => unwrapResult(v, label),
      (e) => { throw mapImplError(e, label) },
    )
  }
  return unwrapResult(product, label)
}

/**
 * Declare a cad (BREP) geometry function's single implementation.
 *
 * The `brep` implementation is required — enforced at compile time by the type
 * and at construction time by a runtime check. Geometry inputs are
 * auto-collected by identity-or-structure (`args.filter(isGeometryInput)` =
 * `isShape` ∨ `isMeshShape`); raw brep products are wrapped by
 * `fromHandle()` / `fromBrep()`. Engine identity (`kernel` / `partial`) is
 * checked before the implementation runs — the author never writes an
 * `if (path)` branch.
 *
 * @param decl - the declaration object: `{ brep }` plus optional `kernel`
 * (`'common' | 'occt' | 'smlib'`, with optional `partial`) and `outputs`
 * (named multi-products, e.g. split) as siblings.
 * @returns the wrapped geometry function with dual-op metadata attached.
 */
export function defineOp<A extends unknown[]>(
  decl: DualOpImpls<A> & { outputs: string[] },
): ((...args: A) => Promise<Record<string, Shape>>) & MetaCarrier
/**
 * Overload without `outputs`: single-product functions resolve to a `Promise<Shape>`.
 * @param decl - the declaration object: the single `{ brep }` implementation.
 * @returns the wrapped geometry function with dual-op metadata attached.
 */
export function defineOp<A extends unknown[]>(
  decl: DualOpImpls<A>,
): ((...args: A) => Promise<Shape>) & MetaCarrier
/** Implementation signature (not visible to callers); matches the union of both overloads. */
export function defineOp<A extends unknown[]>(
  decl: DualOpImpls<A>,
): ((...args: A) => Promise<Shape | Record<string, Shape>>) & MetaCarrier {
  // Construction-time check (②): the single implementation must be a function.
  if (typeof decl.brep !== 'function') {
    throw new Error('[faijs/defineOp] brep implementation is required')
  }
  if ((decl as { engines?: unknown }).engines !== undefined) {
    throw new Error(
      "[faijs/defineOp] 'engines' declaration was removed; declare kernel: 'common' | 'occt' | 'smlib' instead",
    )
  }

  const meta: DualOpMeta = {
    kind: 'dual-op',
    brep: decl.brep,
    name: decl.name,
    kernel: decl.kernel,
    partial: decl.partial,
    outputs: decl.outputs,
    schema: decl.schema,
    argKeys: decl.argKeys,
    argKeySpec: decl.argKeySpec,
    slotMap: decl.slotMap,
    argNames: decl.argNames,
    naming: decl.naming,
    paramDims: decl.paramDims,
    retDim: decl.retDim,
    spec: decl.spec,
    dimCheck: decl.dimCheck,
    pmiRemap: decl.pmiRemap,
    deprecated: decl.deprecated,
    needsSolid: decl.needsSolid,
    collectInputs: decl.collectInputs,
  }

  // Every cad member carries an explicit kernel tag: explicit declaration wins,
  // otherwise the generated cad kernel map supplies it.
  if (meta.kernel === undefined && meta.name !== undefined) {
    const entry = cadKernelOf(meta.name)
    if (entry) {
      meta.kernel = entry.kernel
      if (meta.partial === undefined && entry.partial !== undefined) meta.partial = entry.partial
    }
  }

  // Async wrapper: implementations may be sync or async (api mesh paths are
  // often async, e.g. drill/engrave/boolean). The compiled .faijs product always
  // awaits the call, so returning a Promise is transparent.
  const wrapped = (...args: A): Promise<Shape | Record<string, Shape>> => {
    const capturedCtx = getActiveExecutionContext()
    const runCtx = <T>(fn: () => T): T => (capturedCtx ? withExecutionContext(capturedCtx, fn) : fn())
    const st = getRuntimeState()
    const opDepth = st.opDepth ?? 0
    // Root RHS origin: VM rewrite appends a marker object after argument
    // evaluation (never visible to nested arg calls); the interpreter installs
    // one-shot bindings at its root call boundary.
    let rawArgs = args as unknown[]
    const lastRaw = rawArgs[rawArgs.length - 1]
    const marker = readRootOriginMarker(lastRaw)
    if (marker !== undefined) rawArgs = rawArgs.slice(0, -1)
    const markerSite = marker !== undefined && typeof lastRaw === 'object' && lastRaw !== null
      ? (lastRaw as Record<string, unknown>).__faijsRootBindingSite as RootOriginFrame['site']
      : undefined
    // Only the outermost op consumes the one-shot root frame; nested ops called
    // inside an implementation must not steal the outer statement's binding.
    const frame = marker !== undefined
      ? { bindings: marker, ...(markerSite ? { site: markerSite } : {}) }
      : (opDepth === 0 ? consumeCurrentRootOriginFrame() : undefined)
    const rootOriginBindings = marker ?? (opDepth === 0 ? frame?.bindings : undefined)
    assertNoExplicitOriginKey(rawArgs)
    // D11 (§4.2): faijs-native ops declare an object-form implementation, so a
    // positional call is boxed into the object form here — before
    // dispatch, so geometry inputs are collected from the normalized arg list.
    const callArgs = (
      meta.slotMap ? positionalToObject(rawArgs as unknown[], meta.slotMap, opLabel(meta)) : rawArgs
    ) as A
    assertNoExplicitOriginKey(callArgs as unknown[])
    // Read-only op trace (M1, op-trace.ts): undefined when no trace is active.
    const traceFrame = traceEnterOp(opPublicNameOf(wrapped) ?? opLabel(meta), callArgs as unknown[])
    st.opDepth = opDepth + 1
    pushRootOriginBindings(rootOriginBindings)
    pushRootBindingSite(frame?.site)
    let settled = false
    let prevOpInputs = st.currentOpInputs
    const cleanup = (): void => {
      st.opDepth = Math.max(0, (st.opDepth ?? 0) - 1)
      st.currentOpInputs = prevOpInputs
      popRootBindingSite()
      popRootOriginBindings()
    }
    const settle = (out: unknown): void => {
      if (settled) return
      settled = true
      runCtx(() => traceSettleOp(traceFrame, out))
    }
    const settleErr = (err: unknown): void => {
      if (settled) return
      settled = true
      runCtx(() => traceSettleOp(traceFrame, undefined, err))
    }
    try {
    // Geometry inputs: identity-or-structure auto collection (execution-time
    // read, same nature as hasBrep — decided before the implementation runs).
    // Compat: bare ManifoldMeshData args (host geoToManifoldMesh output) are
    // geometry inputs too — old form passed [input] so they reached the mesh path.
    const inputs = (
      meta.collectInputs
        ? meta.collectInputs(callArgs as unknown[])
        : (callArgs as unknown[]).filter(isGeometryInput)
    ) as Shape[]
    prevOpInputs = st.currentOpInputs
    st.currentOpInputs = inputs
    // 闸二（方案 2026-12-14-common-sense-gaps §5.3）：内核边界的 non-finite 守门。
    // NaN / Infinity 进 OCCT 不会报错，而是让布尔/变换进入不可终止状态、挂死进程
    // ——用户看到"机器卡了"而不是"参数写错了"。所以在**任何实现之前**统一扫一遍
    // 调用实参（几何内部浮点由内核自己管，整块跳过），命中就报错。
    const nonFiniteAt = findNonFinite(callArgs as unknown[])
    if (nonFiniteAt !== undefined) {
      throw new OpError(
        opLabel(meta),
        'E_ARGS_NOT_FINITE',
        `${opLabel(meta)}: E_ARGS_NOT_FINITE: ${nonFiniteAt} is not a finite number (NaN / Infinity). ` +
          'Non-finite values hang the geometry kernel — check the values you pass ' +
          '(a division by zero, a missing argument, or an angle computed from undefined).',
        { hint: '实参中出现 NaN 或 Infinity：检查除法、缺失参数或未初始化变量，所有数值必须有限。', docsRef: '#conventions' },
      )
    }
    // 输入维度断言（needsSolid）：面 / 线框喂给实体 op 是**无效组合**，不是内核失败。
    // 在实现前挡住，文案给出下一步（"先用 extrude 变成实体"），错误码可被宿主分类。
    if (meta.needsSolid) {
      const nonSolid = inputs.find((s) => !isVolumetric(s))
      if (nonSolid !== undefined) {
        throw new OpError(
          opLabel(meta),
          'E_OP_NEEDS_SOLID',
          `${opLabel(meta)} needs a solid input — got ${getShapeKind(nonSolid)}. ` +
            'Faces/wires are not solids: turn the profile into a solid first (e.g. cad.extrude(profile, height)).',
          { hint: '该 op 需要实体输入，却收到了面/线框：先用 cad.extrude 等把轮廓变成实体。', docsRef: '#conventions' },
        )
      }
    }
    // 注：这里**不**校验/搬运 PMI。标注归零件名所有（`api/pmi/registry.ts`），
    // 几何 op 消费带标注的零件是合法的（先钻孔后倒角是常规工艺），产物既不需要
    // 继承也不需要拦截——查询时沿这条语句登记的血缘图聚合即可。
    // §1.4 lineage registration (plan §4.3): every top-level dual-op execution
    // records a blood-line node via `runtimeLineage.register`, which enforces
    // N1 (untracked input → throw, never default to chain-root) / N2
    // (stmt↔anchor mismatch) / N3 (conflicting re-register). The graph is
    // cleared per program execution (direct-executor runCode) and C1 guarantees
    // a single live runtime, so the anchor is authoritative inside a statement.
    // Skip when no anchor is set (the op was invoked outside a statement
    // context — there is no lineage to record, and N2 must not fire on a context
    // that legitimately has none).
    //
    // Guard: a statement executes exactly one *top-level* op; an op's
    // implementation may invoke other ops (or itself) internally, and those
    // nested calls share the same `getCurrentStmt()` anchor. They are
    // implementation details, not statements, so they must NOT register a second
    // node under the same StmtId — that would trip N3 (E_TOPO_DUPLICATE_STMT)
    // on identical content. Only the outermost `wrapped` for the current
    // statement registers; the flag below stays set for the *entire* statement
    // execution (including the awaited impl), so nested calls see it and skip.
    const anchor = getCurrentStmt()
    const isOuter = anchor != null && st.registeredStmtId !== anchor.id
    if (isOuter) st.registeredStmtId = asStmtId(anchor.id)
    if (isOuter && anchor) {
        // PMI 父链快照必须**先于** register：register 会把 partOwner 覆盖成本条
        // 语句，之后 `stmtOf(input)` 就指向自己了（重赋值时输入名 == 输出名，
        // 聚合会自环断链）。见 api/pmi/registry.ts 文件头。
        registerPmiParents(asStmtId(anchor.id), inputs)
        // Inline temporaries (`cad.subtract(base, cad.compound({ members: [t1, t2] }))`)
        // are op-produced Shapes that were never bound to a variable, so they have no
        // PartName yet. Give each one a deterministic synthetic identity derived from
        // the consuming statement instead of failing N1. Bare mesh literals are not
        // identity-registered Shapes (`isShape` false) and still fail N1 as before.
        for (let i = 0; i < inputs.length; i++) {
          const input = inputs[i]!
          if (nameOf(input) === undefined && isShape(input)) {
            setName(input, asPartName(`__inline__${anchor.id}_${i}`))
          }
        }
        runtimeLineage.register(
          {
            stmt: asStmtId(anchor.id),
            op: opLabel(meta),
            inputs,
            outputs: anchor.outputs as [PartName, ...PartName[]],
            provenance: meta.naming,
          },
          {
            nameOf,
            currentStmt: () => {
              const a = getCurrentStmt()
              return a ? { id: a.id } : undefined
            },
          },
        )
      }
    // 引擎身份校验（原 dispatchPath 的 D11-2/D11-4 责任）：引擎不匹配时没有别的
    // 可谈——在实现调用前静态抛 `BrepUnsupportedError`，而不是跑进实现再炸。
    // D11-3（mock 豁免，**有意为之**）：brep_mock 是测试替身，不代表任何真实平台。
    // kernel 是唯一的内核范围声明：'occt' 只允许 occt（legacy brepkit 例外保留），
    // 'smlib' 只允许 smlib，'common' 不设门禁。
    const requiredKernel: 'occt' | 'smlib' | undefined =
      meta.kernel === 'occt' ? 'occt' : meta.kernel === 'smlib' ? 'smlib' : undefined
    if (requiredKernel) {
      const engineId = getBackends().config.brepEngineId
      // brepkit is deprecated but retained for backward compatibility: kernel-derived
      // 'occt' restrictions do not block legacy brepkit execution.
      const legacyBrepkit = engineId === 'brepkit' && requiredKernel === 'occt'
      if (engineId !== 'brep_mock' && !legacyBrepkit && engineId !== requiredKernel) {
        throw new BrepUnsupportedError(
          `E_BREP_UNSUPPORTED: op${meta.name ? ` '${meta.name}'` : ''} requires kernel ${requiredKernel} (current=${engineId ?? '<none>'})`,
          getCurrentStmt(),
          '该 op 需要指定 BREP 内核：换用当前引擎支持的等价 op，或在要求的引擎下运行。',
        )
      }
    }
    const finalize = (out: Shape | Record<string, Shape>, evoMod?: typeof import('./topology/evolution-query')): Shape | Record<string, Shape> => {
      const outShapes = outputShapesOf(out)
      const outShape = outShapes[0]
      // Journal invariant: every Shape produced by an op carries a TopoJournal
      // (semantic birth journal for construct primitives, explicit noTracking
      // otherwise). Never leave journalOfShape === undefined.
      let anonymousOutputBound = false
      for (const shape of outShapes) {
        const outputKey = meta.outputs && !Array.isArray(out)
          ? Object.keys(out).find((k) => (out as Record<string, unknown>)[k] === shape)
          : undefined
        // A variable bound to a compound result of independent copies (e.g.
        // `as: "shapes"`) owns one canonical export name; only the first output
        // Shape may claim it, the rest stay unbound for export.
        const claimsBinding = outputKey !== undefined || !anonymousOutputBound
        const birthOrigin = claimsBinding ? resolveOpBirthOrigin(shape, outputKey) : undefined
        if (outputKey === undefined) anonymousOutputBound = true
        if (journalOfShape(shape) === undefined) {
          const solid = brepOf(shape) as BrepHandle | undefined
          let mounted = false
          if (birthOrigin !== undefined && meta.naming?.kind === 'construct' && solid !== undefined) {
            let kernel: ReturnType<typeof getBrepApi> | undefined
            try { kernel = getBrepApi() } catch { kernel = undefined }
            if (kernel !== undefined) {
              const journal = buildConstructBirthJournal(meta.name ?? (opPublicNameOf(wrapped) ?? ''), kernel, solid, birthOrigin)
              if (journal.noTracking !== true) {
                attachJournal(shape, journal)
                mounted = true
              }
            }
          }
          if (!mounted) setUntrackedJournal(shape)
        }
        const outputJournal = journalOfShape(shape)
        if (outputJournal?.noTracking === true) {
          inheritJournalAncestry(outputJournal, inputs.map((input) => journalOfShape(input)))
        }
        // Export-name binding is committed only after the output journal is in
        // place: a same-name derived write-back re-anchors this journal.
        if (claimsBinding) commitOpExportBinding(shape, outputKey)
      }
      // Public evolution snapshots (cad.evolution): captured once here so the query
      // is O(1) and JSON-safe. Only the outermost op call builds snapshots (nested op
      // calls inside an implementation are intermediate products). The snapshot is
      // derived from the shape's own journal (R5: slot evolution carriers removed).
      if (opDepth === 0 && outShapes.length > 0 && evoMod) {
        const { buildEvolutionSnapshot } = evoMod
        for (const shape of outShapes) {
          const journal = journalOfShape(shape)
          if (journal !== undefined && journal.noTracking !== true && journal.lastOp !== undefined) {
            const snapshot = buildEvolutionSnapshot(
              opPublicNameOf(wrapped) ?? meta.name ?? null,
              inputs,
              shape,
            )
            ;(journal as { lastOp?: import('./topology/journal/types').JournalLastOp }).lastOp = {
              op: journal.lastOp.op,
              snapshot,
            }
          }
        }
      }
      if (outShape && anchor && anchor.outputs.length > 0) {
        const stmtId = asStmtId(anchor.id)
        // PMI 收尾：impl 内部写在未命名中间产物上的标注归位到产物名下；
        // 变换类 op 在这里登记坐标矩阵（标注数据不改，读时补偿）。
        // 只在 `isOuter` 时做——嵌套调用的标注留着，最终都归最外层产物。
        if (isOuter) finalizePmi(meta, stmtId, anchor.outputs[0] as PartName, callArgs)
      }
      return out
    }

    const proceed = (r: unknown): Shape | Record<string, Shape> | Promise<Shape | Record<string, Shape>> => {
      const out = meta.outputs ? wrapByKeys(r, meta.outputs, wrapBrepOne) : wrapBrepOne(r)
      autoPropagateInheritedJournal(meta.name, inputs, out)
      inheritInputAppearance(out, inputs)
      inheritInputMeta(out, inputs)
      if (anchor == null) inheritInputPmiWhenAnonymous(out, inputs)
      if (opDepth === 0 && outputShapesOf(out).length > 0) {
        return getEvolutionQueryModule().then((mod) => runCtx(() => finalize(out, mod)))
      }
      return finalize(out)
    }

    const raw = runImpl(meta, decl.brep as unknown as ((...a: unknown[]) => unknown) | undefined, callArgs)
    if (isThenableValue(raw)) {
      return Promise.resolve(raw)
        .then((r) => runCtx(() => proceed(r)))
        .then(
          (out) => { settle(out); return out as Shape | Record<string, Shape> },
          (err) => { settleErr(err); throw err },
        )
        .finally(cleanup)
    }
    const res = proceed(raw)
    if (isThenableValue(res)) {
      return Promise.resolve(res)
        .then(
          (out) => { settle(out); return out as Shape | Record<string, Shape> },
          (err) => { settleErr(err); throw err },
        )
        .finally(cleanup)
    }
    settle(res)
    cleanup()
    return Promise.resolve(res as Shape | Record<string, Shape>)
    } catch (err) {
      settleErr(err)
      cleanup()
      return Promise.reject(err)
    }
  }
  Object.defineProperty(wrapped, DUAL_OP_META, { value: meta, enumerable: false })
  return wrapped as ((...args: A) => Promise<Shape | Record<string, Shape>>) & MetaCarrier
}

/**
 * Assembly-time validation (③, strict mode, D-4): a library that exports any
 * dual-op function must carry a matching `contractVersion`, and every exported
 * dual-op must be structurally valid (brep a function when kind is dual-op,
 * kernel/partial/outputs well-formed). Called by `registerLib`.
 *
 * Functions without dual-op metadata are left untouched (declarative
 * enforcement boundary — K5 forbids name-based classification).
 *
 * @param lib - the library namespace object being registered.
 */
/**
 * Detect whether a library namespace exports any dual-op function (carries
 * `DUAL_OP_META`). Used by `registerLib`'s inferred `autoLift` default: a
 * library that already declares dual-ops does not need bare-function lifting.
 *
 * @param ns - the library namespace object.
 * @returns `true` if at least one exported value is a dual-op function.
 */
export function hasDualOp(ns: Record<string, unknown>): boolean {
  const values = Object.values(ns)
  return values.some((v) => typeof v === 'function' && (v as MetaCarrier)[DUAL_OP_META])
}

/**
 * Read the dual-op metadata of a wrapped function (unit-system D8 declaration
 * surface). Returns `undefined` when the function carries no dual-op metadata,
 * so callers never probe the private key directly.
 *
 * @param fn - a function that may have been produced by `defineOp`/`compatOp`.
 * @returns the op's metadata, or `undefined`.
 */
export function dualOpMetaOf(fn: unknown): DualOpMeta | undefined {
  if (typeof fn !== 'function') return undefined
  return (fn as MetaCarrier)[DUAL_OP_META]
}

/**
 * Assert that a library conforms to the dual-op contract: if it exports any
 * dual-op function, it must also export `contractVersion` matching the engine's.
 *
 * @param lib - the library namespace object being registered.
 * @throws {Error} when dual-op functions are present without a matching contract version.
 */
export function assertLibConforms(lib: Record<string, unknown>): void {
  if (hasDualOp(lib) && lib.contractVersion !== CONTRACT_VERSION) {
    throw new Error(
      `[faijs] library with dual-op functions must export contractVersion = ${CONTRACT_VERSION} (got ${String(lib.contractVersion)})`,
    )
  }

  for (const [name, value] of Object.entries(lib)) {
    if (typeof value !== 'function') continue
    const meta = (value as MetaCarrier)[DUAL_OP_META]
    if (!meta || meta.kind !== 'dual-op') continue
    if (typeof meta.brep !== 'function') {
      throw new Error(`[faijs] lib function '${name}' declares dual-op without a brep implementation`)
    }
    if ((meta as { engines?: unknown }).engines !== undefined) {
      throw new Error(
        `[faijs] lib function '${name}' declares removed 'engines' field; use kernel: 'common' | 'occt' | 'smlib' instead`,
      )
    }
    if (
      meta.outputs !== undefined
      && (!Array.isArray(meta.outputs) || meta.outputs.some((k) => typeof k !== 'string'))
    ) {
      throw new Error(`[faijs] lib function '${name}' declares invalid outputs (expected string[])`)
    }
    if (meta.schema !== undefined && !isValidSchema(meta.schema)) {
      throw new Error(`[faijs] lib function '${name}' declares invalid schema (expected Record<string, string>)`)
    }
    if (meta.name !== undefined && typeof meta.name !== 'string') {
      throw new Error(`[faijs] lib function '${name}' declares invalid name (expected string)`)
    }
    if (meta.kernel !== undefined && !['common', 'occt', 'smlib'].includes(meta.kernel)) {
      throw new Error(`[faijs] lib function '${name}' declares invalid kernel (expected common/occt/smlib)`)
    }
    if (meta.partial !== undefined && typeof meta.partial !== 'boolean') {
      throw new Error(`[faijs] lib function '${name}' declares invalid partial flag (expected boolean)`)
    }
    if (meta.slotMap !== undefined && !isValidSlotMap(meta.slotMap)) {
      throw new Error(
        `[faijs] lib function '${name}' declares invalid slotMap (expected { keys: string[]; vec3Keys?: string[]; shapeArity?: number })`,
      )
    }
  }
}

/** True when the D11 slot-map declaration has a non-empty string `keys` list. */
function isValidSlotMap(form: unknown): form is SlotMap {
  if (form === null || typeof form !== 'object') return false
  const keys = (form as { keys?: unknown }).keys
  if (!Array.isArray(keys) || keys.some((k) => typeof k !== 'string')) return false
  const vec3 = (form as { vec3Keys?: unknown }).vec3Keys
  if (vec3 !== undefined && (!Array.isArray(vec3) || vec3.some((k) => typeof k !== 'string'))) return false
  const arity = (form as { shapeArity?: unknown }).shapeArity
  if (arity !== undefined && (typeof arity !== 'number' || !Number.isInteger(arity) || arity < 0)) return false
  const trailing = (form as { trailingVec3Key?: unknown }).trailingVec3Key
  if (trailing !== undefined && (typeof trailing !== 'string' || trailing.length === 0)) return false
  const usage = (form as { usage?: unknown }).usage
  if (usage !== undefined && typeof usage !== 'string') return false
  return true
}

/** True when every schema value is a non-empty string. */
function isValidSchema(schema: unknown): schema is Record<string, string> {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) return false
  return Object.values(schema).every((v) => typeof v === 'string' && v.length > 0)
}
