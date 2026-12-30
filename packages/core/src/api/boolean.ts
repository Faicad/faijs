/**
 * api boolean — 布尔库函数（union/subtract/intersect，多输入）
 *
 *
 * 实现在唯一 BREP 链上运行，用 *WithHistory 收集面演化。
 *
 * 阶段 1：拆为三个薄函数 union/subtract/intersect + 兼容 boolean 导出（过渡）。
 * 阶段 3 将删除 boolean 兼容导出。
 */

import type { Shape } from '../shape/types'
import { isMeshShape } from '../shape/types'
// B3 correction (2026-10-06): no library-face cad aggregate — import the impl from its own module.
import { solidToShape } from '../brep/brep-ops'
import {
  booleanWithHistory,
  decodeHashEvolution,
} from '../brep/face-evolution'
import { getCurrentStmt, getConfiguredBrepEngineId, nameOf, reportRuntimeNotice } from '../runtime-state'
import { getBrepApi } from '../brep/handle-bridge'
import { fromBrep, brepOf, isShape } from '../shape'
import { getActiveBrepEngineId } from '../brep/engine/registry'
import { OpError } from './internal/result-unwrap'
import { attachBooleanJournalSafely } from './internal/topo-tracking'
import { shapeOpKeyOf } from './internal/shape-op-key'
import type { HistoryMapping, SubShapeHistory } from '../topology/journal/overlay-journal'

/** Face-level history captured from a boolean chain for journal propagation. */
const booleanJournalHistories = new WeakMap<Shape, SubShapeHistory>()
import { defineOp } from '../sdk'
import { hasNativeHistory } from '../brep/engine/native-history'
import type { Provenance } from '../topology/naming/part-lineage'
import type { BrepEvolutionKind, BrepHandle } from '../brep/engine/types'
import {
  booleanBrep as booleanOpBrep,
  runBooleanOpOnceForRecovery,
  unifyBooleanResult,
} from './boolean-op'

type BooleanOperation = 'union' | 'subtract' | 'intersect'

// ── OpenSCAD 语义：操作数网格闭合性校验（方案 2026-10-28 v2）───────────────────
//
// 开关、判据与空实体构造都在 `./internal/boolean-closure`（`api/boolean-op` 的
// `cad.boolean` 也复用同一套语义）。要点：
// - 只校验**带 AUTHORED_LEAF 标记的叶子网格**（CGAL 的 PolySet→Nef 校验边界，
//   Nef→Nef 不校验）；对所有操作数一律校验会把 issue591 group B 误丢、整树变空；
// - 判据是网格**无向边使用次数**，不是 BREP shapeType（后者对 4 例完全空转）。
import {
  setBooleanOperandValidation,
  getBooleanOperandValidation,
  isClosedOperandForBooleanOp,
  emptyBrepShape as emptySolid,
  debugOperand,
} from './internal/boolean-closure'
// 贴面减除兼容分支（已废弃）：仅当显式传 `clearance > 0` 时按旧 bbox 外扩实现
// 在 tool 上补薄壳；默认 `clearance = 0`，零体积相交由正则化布尔（内核 no-op）处理。
import { coincidentCutProtect } from './internal/coincident-cut'
import { isZeroVolumeCut, isZeroVolumeCutTool } from './internal/zero-volume-cut'
import type { BooleanOptions } from './boolean-op'
import { collectBooleanDetails, emitBooleanDiagnoseNotice } from './internal/boolean-diagnostics'
import { normalizeBooleanOperands } from './internal/option-normalize'
// 布尔产物体检（体积/包围盒不变量）与确定性恢复（compound 拆 solid 成员重算）。
// 背景与判据见这两个模块的头注（真实件实测表）。
import { finalizeBooleanHealth, measurableSolidHandles } from './internal/boolean-guard'
import {
  runGuardedBoolean,
  isContainerShape,
  explodeCompoundSolids,
  kernelOptionsForRecovery,
} from './internal/boolean-recover'

export { setBooleanOperandValidation }

// ── 共享内部实现 ──

/**
 * Extract trailing options from a variadic shapes array.
 *
 * A2 (建模实测问题整改): `union`/`subtract`/`intersect` now accept an optional
 * trailing `BooleanOptions` object (same shape as `cad.boolean`'s options).
 * When the last argument is not a Shape (not `isShape` and not `isMeshShape`),
 * it is treated as options and stripped from the shapes array.
 *
 * @param shapes - the raw variadic arguments.
 * @returns the shapes array and optional options.
 */
function extractOptions<T>(shapes: T[]): { shapes: T[]; options?: BooleanOptions } {
  if (shapes.length === 0) return { shapes }
  const last = shapes[shapes.length - 1]
  // A Shape is identity-registered (`isShape`) or structurally a mesh (`isMeshShape`).
  // Anything else in the last position is treated as options, EXCEPT a `{ base, tools }`
  // operand bundle (runtime alias for subtract/union/intersect) which is kept as an operand.
  if (Array.isArray(last)) return { shapes }
  if (!isShape(last as Shape) && !isMeshShape(last as Shape) && typeof last === 'object' && last !== null) {
    const o = last as Record<string, unknown>
    if ('base' in o || ('shapes' in o && Array.isArray(o.shapes))) {
      const rest: Record<string, unknown> = { ...o }
      delete rest.base
      delete rest.tools
      delete rest.shapes
      delete rest.kind
      const hasOpts = Object.keys(rest).length > 0
      const head = shapes.slice(0, -1)
      const operands: T[] = []
      if (o.base !== undefined) operands.push(o.base as T)
      if (Array.isArray(o.tools)) operands.push(...(o.tools as T[]))
      if (Array.isArray(o.shapes)) operands.push(...(o.shapes as T[]))
      return { shapes: head.concat(operands), options: hasOpts ? (rest as unknown as BooleanOptions) : undefined }
    }
    return { shapes: shapes.slice(0, -1), options: last as unknown as BooleanOptions }
  }
  return { shapes }
}


/**
 * 布尔工具侧的容器归一（WP1）：subtract/intersect 的工具若是 compound/compsolid
 * 且含 solid 成员，拆成独立工具 Shape（与 `cad.boolean([base], [t1, t2], ...)`
 * 的成组语义一致）。非实体成员（wire/face 等）跳过；不含 solid 的容器原样保留，
 * 让后续 `assertSolidBooleanTools` 给明确的非实体刀具报错。
 *
 * union 不做拆分（多实体合流本来就吃 compound）。
 *
 * @param inputs - 已归一化为扁平形态的操作数（inputs[0] 为 base）。
 * @param operation - 布尔操作。
 * @returns 工具侧展开后的操作数列表；无变化时返回原数组。
 */
function expandBooleanToolContainers(inputs: Shape[], operation: BooleanOperation): Shape[] {
  if (operation === 'union' || inputs.length < 2) return inputs
  const kernel = getBrepApi()
  const out: Shape[] = [inputs[0]!]
  let changed = false
  for (let i = 1; i < inputs.length; i++) {
    const s = inputs[i]!
    const h = brepOf(s) as BrepHandle | undefined
    if (h === undefined) {
      out.push(s)
      continue
    }
    let type = ''
    try {
      type = String(kernel.shapeType(h)).toLowerCase()
    } catch {
      /* 无 shapeType：不拆 */
    }
    if (type !== 'compound' && type !== 'compsolid') {
      out.push(s)
      continue
    }
    let solids: BrepHandle[]
    try {
      solids = kernel.getSubShapes(h, 'solid') as BrepHandle[]
    } catch {
      solids = []
    }
    if (solids.length <= 1) {
      // A one-solid container is geometrically identical to that solid; keep the
      // original handle instead of re-wrapping (re-wrapping triggers an extra
      // eager tessellation and changes the tool identity for no semantic gain).
      out.push(s)
      continue
    }
    changed = true
    for (const sub of solids) {
      out.push(fromBrep(solidToShape(kernel, sub), { solid: sub }))
    }
  }
  return changed ? out : inputs
}

/**
 * 布尔内核错误的分类（WP1）：把 occt-wasm / brepkit 的底层字符串翻成稳定错误码 +
 * 可执行的下一步提示。纯消息判别，不探测几何。
 *
 * @param message - 内核抛出的原始消息。
 * @param operation - 当前布尔操作名。
 * @returns 稳定错误码与 hint。
 */
export function classifyBooleanError(
  message: string,
  operation: BooleanOperation,
): { code: 'E_BOOLEAN_INPUT_FAILED' | 'E_BOOLEAN_TOOL_FAILED' | 'E_BOOLEAN_FAILED'; hint: string } {
  const lower = message.toLowerCase()
  const toolHint =
    `Tool operand failed during boolean ${operation}: check that every tool is a solid ` +
    `(a compound tool is accepted and split into its solid members). ` +
    `If the geometry is near-tangent, try cad.${operation === 'union' ? 'union' : operation}(a, b, { fuzzyValue: 1e-6 }).`
  const inputHint =
    `Input operand failed during boolean ${operation}: check that every input is a valid solid ` +
    `(empty compounds, wires/faces, or self-intersecting shapes are rejected upstream). ` +
    `If the geometry is near-tangent, try fuzzyValue: 1e-6 or glue: 1.`
  const genericHint =
    `Boolean ${operation} failed inside the geometry kernel. ` +
    `Try: cad.subtract(a, b, { fuzzyValue: 1e-6 }) to merge near-coincident geometry, ` +
    `or cad.subtract(a, b, { glue: 1 }) for coplanar faces. ` +
    `If still failing, verify with volume/section comparison instead of boolean.`
  // "shape has no geometry" / "getBoundingBox" from occt-wasm on empty containers → input
  if (/no geometry|getboundingbox|empty shape|null shape|e_shape_id|no faces|no edges|no solids/.test(lower)) {
    return { code: 'E_BOOLEAN_INPUT_FAILED', hint: inputHint }
  }
  if (/\btool\b|\bcut\b|\bcommon\b|\bintersect\b/.test(lower)) {
    return { code: 'E_BOOLEAN_TOOL_FAILED', hint: toolHint }
  }
  if (/\bargument\b|\boperand\b|\binvalid\b|\bfuse\b|\binput\b/.test(lower)) {
    return { code: 'E_BOOLEAN_INPUT_FAILED', hint: inputHint }
  }
  return { code: 'E_BOOLEAN_FAILED', hint: genericHint }
}

/**
 * BREP 路径：fuse/cut/intersect。
 *
 * A2: 当 options 存在时（glue/fuzzy/simplify），委托给 `cad.boolean` 的
 * `booleanOp` 路径（occt 原生带选项布尔）；无 options 时走原有链式路径。
 *
 * 静态双轨（无运行时 try-catch 回退——按引擎事实在执行前定轨）：
 * - 引擎原生有对应 `*WithHistory`（occt 三员全有）→ `booleanWithRoleTable`：
 *   一次内核调用同时产出结果 + 面演化（faceEvolution）+ roleTable 合流（§3.4）。
 * - 引擎只有裸布尔方法（brepkit：有 `intersect` 但**没有** `intersectWithHistory`）
 *   → 走 L1 裸 `kernel[op](a,b)`：几何正确，但**不产生面演化、不传播 roleTable**。
 *   这是如实降级——绝不用「恒等映射」伪造一张把输入面 hash 指到结果面 hash 的演化表
 *   （结果实体的面 hash 与输入根本不同，恒等映射是假身份）。
 *
 * 定轨只读引擎事实 `hasNativeHistory`（`brep/engine/native-history.ts`），op 侧不声明能力。
 */
function booleanBrepPrimary(rawInputs: Shape[], operation: BooleanOperation, options?: BooleanOptions): Shape {
  const hint =
    operation === 'subtract'
      ? 'cad.subtract(base, tool) 或 cad.subtract(base, [t1, t2])'
      : operation === 'union'
        ? 'cad.union(a, b) 或 cad.union([a, b, c])'
        : 'cad.intersect(a, b) 或 cad.intersect([a, b, c])'
  const inputs = normalizeBooleanOperands(rawInputs, operation, hint)
  if (operation === 'subtract' && inputs.length === 1) {
    // Empty tool set: return the base and announce the no-op (C-tier notice).
    reportRuntimeNotice(
      `[faijs] ${operation}: no tool shapes supplied; returning the base shape unchanged`,
      { code: 'I_BOOLEAN_EMPTY_TOOLS', severity: 'info', op: `boolean/${operation}`, details: { tools: [] } },
    )
    return inputs[0]!
  }
  // A2: When options are provided (glue/fuzzy/simplify), delegate to cad.boolean's
  // booleanOp path which supports these options natively (occt only).
  if (options && (options.glue !== undefined || options.fuzzyValue !== undefined || options.simplifyAngularTolerance !== undefined)) {
    const kind: 'fuse' | 'cut' | 'common' =
      operation === 'union' ? 'fuse' : operation === 'subtract' ? 'cut' : 'common'
    // Delegate to boolean-op's booleanBrep (same as cad.boolean).
    // This preserves the existing semantics: args[0] is the base, rest are tools.
    const args = [inputs[0]!] as Shape[]
    const tools = inputs.slice(1)
    const result = booleanOpBrep(args, tools, kind, options, operation)
    // B3: unify option — post-boolean unifySameDomain to merge redundant coplanar faces.
    if (options?.unify === true) return unifyBooleanResult(result)
    return result
  }

  const kernel = getBrepApi()

  const inputSolids = inputs.map((s) => brepOf(s) as BrepHandle | undefined)
  // 句柄判空必须用 undefined 比较而非 truthiness：BrepHandle 是 number，
  // brepkit 从 0 开始分配句柄——`!0 === true` 会把合法句柄 0 误判为无句柄
  // （用户场景「box 句柄 0 + union/subtract」稳定误报 E_BREP_UNSUPPORTED）。
  if (inputSolids.some((s) => s === undefined)) {
    // V-C8 (C6): a non-solid import (wire/face/shell via cad.import_brep) has
    // no OCCT handle yet — booleans must fail HERE with an explicit, op-named
    // error, not with OCCT's raw "boolean operation failed" (or silently).
    const offenders = inputs
      .map((s, i) => (inputSolids[i] === undefined ? nameOf(s) ?? `input[${i}]` : undefined))
      .filter((x): x is string => x !== undefined)
    throw new OpError(
      `boolean/${operation}`,
      'E_BREP_UNSUPPORTED',
      `[api/boolean] ${operation}: input is not on the BREP chain (no OCCT handle) — ` +
      `non-solid geometry (wire/face/shell) cannot take part in a boolean. offenders: ${offenders.join(', ')}`,
    { hint: '当前 BREP 引擎不支持该 op 或当前引擎未初始化：按错误信息切换/注册引擎，或改用引擎支持的等价 op。' })
  }

  let resultSolid: BrepHandle

  // 链式布尔：每步 target（累积结果）与下一个 tool 合流
  const op: 'fuse' | 'cut' | 'intersect' =
    operation === 'union' ? 'fuse' : operation === 'subtract' ? 'cut' : 'intersect'

  // F 组（2026-10-03，FAULHABER/Beam-coupling 语料）：import_brep 资产可能是
  // wire/face（ShapeBinder 冻结几何）——它们带 OCCT handle、能通过上面的
  // 「无 handle」守卫，但 OCCT 的 BOP 只接受 solid：fuse(wire, solid) 直接
  // "operation failed"（内核直测实证，PartShape5/PartShape6/PartShape93 均
  // wire/face、vol=0）。C3c-1 已实证 0 体积线框成员对 compound invariants
  // 零影响 ⇒ union 的语义是 solid 合流，非 solid 输入如实跳过；全非 solid 才抛错。
  // cut/intersect 语义不变（工具/交域必须 solid）。
  // OpenSCAD 闭合性校验（默认关，仅 OpenSCAD 翻译文件开启）：非闭合的**叶子**操作数
  // 按 OpenSCAD 规则丢弃——union 丢坏操作数、difference 的 base 被丢⇒空、
  // intersection 任一被丢⇒空。判定见 `isClosedOperand`。
  const validate = getBooleanOperandValidation()
  const closed = validate
    ? inputSolids.map((h, i) => {
        const r = isClosedOperandForBooleanOp(kernel, h, inputs[i]!)
        if (process.env.BOOL_DEBUG) debugOperand(operation, i, r)
        return r.closed
      })
    : null
  const NON_SOLID = new Set(['wire', 'face', 'shell', 'vertex', 'edge'])
  const inputTypes = inputSolids.map((h) => {
    try { return h ? kernel.shapeType(h) : 'solid' } catch { return 'solid' }
  })

  let boolIdx: number[]
  if (validate && closed) {
    if (operation === 'union') {
      // OpenSCAD：丢坏操作数，其余照常；全被丢 ⇒ 空实体。
      boolIdx = closed.map((c, i) => (c ? i : -1)).filter((i) => i >= 0)
      if (boolIdx.length === 0) {
        return emptySolid(kernel)
      }
    } else if (operation === 'subtract') {
      // OpenSCAD：base 被丢 ⇒ 整树为空；tool 被丢 ⇒ 跳过该 tool。
      if (!closed[0]) {
        return emptySolid(kernel)
      }
      const tools = inputs.map((_, i) => i).slice(1).filter((i) => closed[i])
      if (tools.length === 0) {
        return inputs[0]!
      }
      boolIdx = [0, ...tools]
    } else {
      // OpenSCAD：intersection 任一被丢 ⇒ 空。
      if (closed.some((c) => !c)) {
        return emptySolid(kernel)
      }
      boolIdx = inputs.map((_, i) => i)
    }
  } else {
    // compound/compsolid 可能含 solid，是合法 fuse 输入——只跳过确定的非 solid 类型。
    boolIdx = operation === 'union'
      ? inputTypes.map((t, i) => (NON_SOLID.has(t) ? -1 : i)).filter((i) => i >= 0)
      : inputs.map((_, i) => i)
    if (operation === 'union' && boolIdx.length === 0) {
      throw new OpError(
        `boolean/${operation}`,
        'E_BREP_UNSUPPORTED',
        `[api/boolean] ${operation}: no solid input — wire/face/shell geometry cannot fuse (types: ${inputTypes.join(', ')})`,
      { hint: '当前 BREP 引擎不支持该 op 或当前引擎未初始化：按错误信息切换/注册引擎，或改用引擎支持的等价 op。' })
    }
  }

  // 静态定轨：当前引擎是否原生实现本 op 的面演化核函数（引擎事实，非运行时探测）。
  // fuse/cut 的 brep 实现调 `*WithHistory`，在只提供裸布尔的引擎上走不了历史轨——
  // 该分叉由 hasNativeHistory 回答，op 侧不声明任何能力。
  const historyCap: BrepEvolutionKind = op === 'fuse' ? 'fuseWithHistory' : op === 'cut' ? 'cutWithHistory' : 'intersectWithHistory'
  const useHistory = !(globalThis as any).__FAIJS_SKIP_BOOL_JOURNAL && hasNativeHistory(historyCap)

  // 首个 solid 输入作为 target 起点（F 组：可能不是 inputs[0] —— wire/face
  // 资产常排在前面作为 profile/binder）。
  resultSolid = inputSolids[boolIdx[0]!]!
  // Per-original-input face ordinal mappings through the boolean chain.
  const chainMaps: Array<Map<number, number[]>> = inputs.map(() => new Map())
  if (useHistory) {
    const baseIndex = boolIdx[0]!
    const baseFaces = kernel.subShapeHashes(resultSolid, 'face', 2147483647)
    for (let ord = 0; ord < baseFaces.length; ord++) chainMaps[baseIndex]!.set(ord, [ord])
  }

  // ── I2（2026-11-14）：多输入 union 改走内核 `fuseAll`（一次调用）───────────
  // 链式 fuse 在 ≥3 输入时给出脏结果：
  //   ① case8（drawing 项目）五段圆管 union → 368 条非流形边、预览成锥形怪块；
  //   ② 本仓 test/api/validate-solid.test.ts V2 实测：五个相交 box 链式 union
  //      体积只 2000（理论 3000，末个操作数丢在链上）。
  // `fuseAll` 是内核的 N 输入一次合并（BOP 一步定形状），不重采样 N-1 次。
  // **代价（如实记录，不伪造）**：内核 fuseAll 不产面演化/roleTable ⇒ 结果面命名
  // 退化为 nameless（`faceRef` 拿不到名字）。已定条件：若 naming 退化到不可接受，
  // 退回「链式 + 强制 unifySameDomain」；naming 断言见 test/api/union-multi.test.ts。
  // 只对 union：cut 的逐对 target/tool 语义（含已废弃的显式 clearance 兼容分支）、
  // intersect 的交域语义都依赖逐对关系，一次合并表达不了。
  if (op === 'fuse' && boolIdx.length >= 3) {
    // occt：N 输入一次成组布尔走 `booleanOp`（与 `fuseAll` 同一 OCCT BOP 算法），
    // 同时带回输入面/边演化；输入顺序与语句 inputs 一一对应时才挂演化。
    const contiguous = boolIdx.every((v, idx) => v === idx) && boolIdx.length === inputs.length
    if (canUseOcctGrouped() && contiguous) {
      try {
        return booleanOpBrep([inputs[0]!], inputs.slice(1), 'unite', {}, operation)
      } catch {
        // 降级回 fuseAll 链（保持既有可用性与几何，但无演化）
      }
    }
    try {
      const merged = kernel.fuseAll(boolIdx.map((i) => inputSolids[i]!)) as BrepHandle
      // 无面演化、无 roleTable：内核 fuseAll 不产演化表，造一张恒等映射就是假身份
      // （与裸布尔降级同一条纪律）。
      return fromBrep(solidToShape(kernel, merged), { solid: merged })
    } catch {
      // 降级回链式：后端不提供 fuseAll 或本次失败时，保持既有行为（不改变可用性）
    }
  }

  if (op === 'cut' && boolIdx.length >= 3 && !useHistory && canUseOcctGrouped()) {
    try {
      const shapes = boolIdx.map((bi) => inputs[bi]!)
      return runBooleanOpOnceForRecovery(shapes, 'cut', options)
    } catch {
      // 降级回逐刀链式
    }
  }

  for (let bi = 1; bi < boolIdx.length; bi++) {
    const i = boolIdx[bi]!
    const prev = resultSolid
    const tool = inputSolids[i]!

    // 贴面减除兼容分支（已废弃）：默认 clearance = 0，走正则化布尔（零体积相交
    // 内核返回 base 原样）；仅显式 clearance > 0 时按旧 bbox 外扩实现补薄壳。
    let guardedTool: BrepHandle | undefined
    const explicitClearance = op === 'cut' ? (options?.clearance ?? 0) : 0
    if (explicitClearance > 0) {
      guardedTool = coincidentCutProtect(kernel, prev, tool, explicitClearance)
      if (guardedTool !== undefined) {
        const stmtId = getCurrentStmt()?.id ?? ''
        reportRuntimeNotice(
          `[faijs] coincident-cut guard（deprecated clearance 兼容分支）: ${operation} 检测到 tool 与 base 贴面` +
          `（旧 bbox 外扩），已外扩 ${explicitClearance}mm` +
          (stmtId !== '' ? `（语句 #${stmtId}）` : ''),
          { code: 'W_COINCIDENT_CUT_GUARD', op: operation },
        )
      }
    }

    if (
      op === 'cut' &&
      guardedTool === undefined &&
      isZeroVolumeCutTool(kernel, tool)
    ) {
      const __zv = isZeroVolumeCut(kernel, prev, tool)
      if (__zv) continue
    }

    if (useHistory) {
      // 主路径单次干净尝试：*WithHistory 抛错时由出口恢复阶梯处理（不再内嵌裸布尔/
      // unify 重试，避免两处重试叠加与语义分叉）。内核裸错误在此包一层——带上 op 名、
      // 两个输入的变量名与 cause。
      let r: ReturnType<typeof booleanWithHistory>
      try {
        r = booleanWithHistory(kernel, op, prev, guardedTool ?? tool)
      } catch (cause) {
        const msg = cause instanceof Error ? cause.message : String(cause)
        const cls = classifyBooleanError(msg, operation)
        throw new OpError(
          `boolean/${operation}`,
          cls.code,
          `[api/boolean] ${operation}: kernel ${op} failed for inputs ` +
          `${nameOf(inputs[0]!) ?? 'input[0]'} × ${nameOf(inputs[i]!) ?? `input[${i}]`} — ${msg}`,
          {
            cause,
            hint: cls.hint,
            docsRef: 'docs/ops-api-inventory.md#boolean',
          },
        )
      }
      resultSolid = r.result
      // Compose this step's face history into the per-original-input maps.
      const raw = decodeHashEvolution(r.evolution)
      const prevHashes = kernel.subShapeHashes(prev, 'face', 2147483647)
      const toolHashes = kernel.subShapeHashes(guardedTool ?? tool, 'face', 2147483647)
      const outHashes = kernel.subShapeHashes(r.result, 'face', 2147483647)
      const outHashToOrd = new Map<number, number>()
      outHashes.forEach((h, ord) => { if (!outHashToOrd.has(h)) outHashToOrd.set(h, ord) })
      const buildOrdMap = (hashes: readonly number[]): Map<number, number[]> => {
        const m = new Map<number, number[]>()
        for (let ord = 0; ord < hashes.length; ord++) {
          const h = hashes[ord]!
          const outs = raw.modified.get(h)
          if (outs !== undefined) {
            m.set(ord, outs.map((oh) => outHashToOrd.get(oh)).filter((o): o is number => o !== undefined))
          } else if (raw.deleted.has(h)) {
            m.set(ord, [])
          } else {
            const same = outHashToOrd.get(h)
            m.set(ord, same !== undefined ? [same] : [])
          }
        }
        return m
      }
      const prevOrdMap = buildOrdMap(prevHashes)
      const toolOrdMap = buildOrdMap(toolHashes)
      for (let oi = 0; oi < inputs.length; oi++) {
        const oldMap = chainMaps[oi]!
        const next = new Map<number, number[]>()
        if (oi === i) {
          for (const [ord, outs] of toolOrdMap) next.set(ord, outs)
        } else {
          for (const [origOrd, prevOrds] of oldMap) {
            const outs: number[] = []
            for (const po of prevOrds) {
              const mapped = prevOrdMap.get(po)
              if (mapped !== undefined) outs.push(...mapped)
            }
            next.set(origOrd, [...new Set(outs)])
          }
        }
        chainMaps[oi] = next
      }
    } else {
      // 裸布尔降级路径：几何正确，但无面演化、无 roleTable 传播（如实降级，不伪造映射）。
      //
      // ── cut × 多 solid compound 工具特例（2026-10-28 用户拍板，只此一例）─────────
      // 多字符 `cad.text` 返回 compound（虚拟容器，smlibKernel makeCompound），而
      // smlib 等裸内核的 cut 只吃 solid 句柄 —— 整块送 cut 直接炸（端侧探针实证：
      // "a.get(...) is not a function"）。先把工具成员 fuseAll 成整体、再切一次。
      // 边界（用户明示）：① 只针对 cut —— union / intersect 不做（凸出雕刻不发布尔，
      // 不存在这个场景）；② 只走裸路径 —— occt 恒走上方 history 路径且原生吃
      // compound，一个字节都不动；③ 非 compound / 单 solid 工具原样传递，行为零变化。
      let effectiveTool = guardedTool ?? tool
      let fusedTool: BrepHandle | undefined
      if (op === 'cut') {
        try {
          const subs = kernel.getSubShapes(tool, 'solid') as BrepHandle[]
          if (subs.length > 1) {
            fusedTool = kernel.fuseAll(subs)
            for (const s of subs) {
              try { kernel.release(s) } catch { /* 已释放 */ }
            }
            effectiveTool = fusedTool
          }
        } catch { /* 非 compound（或无 getSubShapes）：原句柄照常走 */ }
      }
      try {
        resultSolid = kernel[op](prev, effectiveTool)
      } catch (cause) {
        if (fusedTool !== undefined) {
          try { kernel.release(fusedTool) } catch { /* 已释放 */ }
        }
        const msg = cause instanceof Error ? cause.message : String(cause)
        const cls = classifyBooleanError(msg, operation)
        throw new OpError(
          `boolean/${operation}`,
          cls.code,
          `[api/boolean] ${operation}: kernel ${op} failed for inputs ` +
          `${nameOf(inputs[0]!) ?? 'input[0]'} × ${nameOf(inputs[i]!) ?? `input[${i}]`} — ${msg}`,
          {
            cause,
            hint: cls.hint,
            docsRef: 'docs/ops-api-inventory.md#boolean',
          },
        )
      }
      // fusedTool 是本实现造的中间句柄：cut 消费后及时释放（输入句柄照旧不碰）。
      if (fusedTool !== undefined) {
        try { kernel.release(fusedTool) } catch { /* 已释放 */ }
      }
      }
    if (i > 1) kernel.release(prev)
    // guardedTool 是本实现造的中间句柄（fuse 薄壳产物）：布尔消费后释放（输入不碰）。
    if (guardedTool !== undefined) {
      try { kernel.release(guardedTool) } catch { /* 已释放 */ }
    }
  }

  // B3: unify option on the chain path — post-boolean unifySameDomain.
  if (options?.unify === true) return unifyBooleanResult(
    fromBrep(solidToShape(kernel, resultSolid), { solid: resultSolid }),
  )
  const outShape = fromBrep(solidToShape(kernel, resultSolid), { solid: resultSolid })
  if (useHistory) {
    const modified: HistoryMapping[] = []
    const deleted: HistoryMapping[] = []
    chainMaps.forEach((map, inputIndex) => {
      for (const [inputOrdinal, outputs] of map) {
        const mapping: HistoryMapping = { kind: 'face', inputIndex, inputOrdinal, outputs }
        if (outputs.length === 0) deleted.push(mapping)
        else modified.push(mapping)
      }
    })
    booleanJournalHistories.set(outShape, { modified, deleted })
  }
  return outShape
}

/** 是否委托给 `cad.boolean`（boolean-op）路径——该模块出口自带体检，避免双份。 */
function delegatesToBooleanOp(options?: BooleanOptions): boolean {
  return options !== undefined &&
    (options.glue !== undefined || options.fuzzyValue !== undefined || options.simplifyAngularTolerance !== undefined)
}

/** 是否可走 occt 原生成组布尔（恢复 R3/R4 的引擎门；静态事实，不探测）。 */
function canUseOcctGrouped(): boolean {
  const active = getActiveBrepEngineId()
  if (active !== null) return active === 'occt'
  const configured = getConfiguredBrepEngineId()
  return configured === null || configured === 'occt'
}

/**
 * 成组一次布尔（恢复阶梯 R3/R4）。
 * - union 的普通成组：`kernel.fuseAll`（L1 中立；含 compound 输入时跳过，交给 R1/R4）；
 * - cut/common 与 fuzzy 级：occt 原生 `booleanOp` 全工具成组（非 occt 引擎跳过）。
 */
function groupedRecovery(
  shapes: Shape[],
  kind: 'fuse' | 'cut' | 'common',
  options: BooleanOptions | undefined,
  fuzzyValue?: number,
): Shape | undefined {
  const kernel = getBrepApi()
  if (kind === 'fuse' && fuzzyValue === undefined) {
    const effective = shapes.some((s) => isContainerShape(s))
      ? explodeCompoundSolids(shapes).shapes
      : shapes
    if (effective.some((s) => isContainerShape(s))) return undefined
    const handles = measurableSolidHandles(effective)
    if (handles.length < 2) return undefined
    const merged = kernel.fuseAll(handles) as BrepHandle
    return fromBrep(solidToShape(kernel, merged), { solid: merged })
  }
  if (!canUseOcctGrouped()) return undefined
  return runBooleanOpOnceForRecovery(shapes, kind, kernelOptionsForRecovery(options, fuzzyValue))
}

/**
 * cut/intersect 的刀具必须是实体（FreeCAD BOP 语义）：线框/面/壳/边/顶点不是
 * 合法布尔刀具。显式报 `E_BREP_UNSUPPORTED`，不得静默当零体积 no-op 放过
 * （否则 `subtract(solid, wire)` 会伪装成功，掩盖非法操作数）。
 *
 * 在出口 driver **之前**校验：恢复阶梯会把错误 details 重写成 attempts，
 * 这里直接抛出并携带 `details.boolean` 诊断（操作数摘要 + 接触对）。
 */
function assertSolidBooleanTools(rawInputs: Shape[], operation: BooleanOperation): void {
  if (operation !== 'subtract' && operation !== 'intersect') return
  // `cad.subtract(a, [b, c])` / `{ base, tools }` 等输入形态在 primary 才展平，
  // 这里先按同一规则归一化，避免把数组/选项对象当成刀具误判。
  const inputs = normalizeBooleanOperands(rawInputs, operation)
  const kernel = getBrepApi()
  const offenders = inputs
    .map((_, i) => i)
    .slice(1)
    .filter((i) => {
      const h = brepOf(inputs[i]!) as BrepHandle | undefined
      return h === undefined || !isZeroVolumeCutTool(kernel, h)
    })
    .map((i) => nameOf(inputs[i]!) ?? `input[${i}]`)
  if (offenders.length > 0) {
    throw new OpError(
      `boolean/${operation}`,
      'E_BREP_UNSUPPORTED',
      `[api/boolean] ${operation}: tool is not a solid (wire/face/shell/edge/vertex cannot take part in a boolean) — offenders: ${offenders.join(', ')}`,
      { hint: '当前 BREP 引擎不支持该 op 或当前引擎未初始化：按错误信息切换/注册引擎，或改用引擎支持的等价 op。', details: { boolean: collectBooleanDetails(operation, inputs, true) } },
    )
  }
}

/**
 * 布尔出口 driver：主实现 → 体检 → （抛错或未过）固定恢复阶梯 → 复检 → 显式报错。
 *
 * 为什么放在这一层而不在 primary 内部：primary 的提前返回路径里有**有意为空**的
 * 合法分支（OpenSCAD 丢弃语义的 emptySolid、cut 无刀时返回基体），那些不该被体检
 * 拦；由 driver 判定「正常算完的结果」最干净。
 */
function booleanBrepImpl(inputs: Shape[], operation: BooleanOperation, options?: BooleanOptions): Shape {
  let operands = expandBooleanToolContainers(
    normalizeBooleanOperands(inputs, operation),
    operation,
  )
  if ((globalThis as any).__FAIJS_SKIP_BOOL_JOURNAL && operands.length > 2 && operation !== 'intersect') {
    // 重复操作数（例如 14 把完全相同的 CUT 刀）在布尔里是幂等的；按构造参数键
    // 去重可把重复刀体从 OCCT BOP 中去掉，几何/体检结果不变。
    const seen = new Set<string>()
    const kept: Shape[] = [operands[0]!]
    for (let i = 1; i < operands.length; i++) {
      const key = shapeOpKeyOf(operands[i])
      if (key !== undefined) {
        if (seen.has(key)) continue
        seen.add(key)
      }
      kept.push(operands[i]!)
    }
    if (kept.length !== operands.length) operands = kept
  }
  assertSolidBooleanTools(operands, operation)
  // 带 glue/fuzzy/simplify 的委托路径：boolean-op 的 callBooleanOp 出口已体检+恢复阶梯。
  if (delegatesToBooleanOp(options)) return booleanBrepPrimary(operands, operation, options)

  const kind = operation === 'union' ? 'fuse' : operation === 'subtract' ? 'cut' : 'common'
  const outcome = runGuardedBoolean({
    op: `boolean/${operation}`,
    kind,
    inputs: operands,
    rerun: (shapes) => booleanBrepPrimary(shapes, operation, options),
    grouped: (shapes, k, fuzzyValue) => groupedRecovery(shapes, k, options, fuzzyValue),
    autoFuzzy: options?.fuzzyValue === undefined && options?.glue === undefined,
  })
  finalizeBooleanHealth(outcome.result, options, `boolean/${operation}`, outcome.recovered, outcome.report)
  return outcome.result
}

function booleanBrep(inputs: Shape[], operation: BooleanOperation, options?: BooleanOptions): Shape {
  try {
    const result = booleanBrepImpl(inputs, operation, options)
    const kernel = getBrepApi()
    // R1.3: unifySameDomain has no authoritative ordinal map; keep the explicit
    // noTracking journal attached by unifyBooleanResult.
    if (kernel && options?.unify !== true) {
      attachBooleanJournalSafely(kernel, inputs, result, operation, booleanJournalHistories.get(result))
    }
    emitBooleanDiagnoseNotice(operation, inputs, options, result)
    return result
  } catch (err) {
    const baseDetails = err instanceof OpError && err.details
      ? err.details
      : { boolean: collectBooleanDetails(operation, inputs, true) }
    const errAttempts = (err as { attempts?: unknown }).attempts
    const details = errAttempts !== undefined && baseDetails.attempts === undefined
      ? { ...baseDetails, attempts: errAttempts }
      : baseDetails
    if (err instanceof OpError) {
      throw new OpError(err.op, err.code, err.message, {
        cause: (err as { cause?: unknown }).cause ?? err,
        ...(err.hint !== undefined ? { hint: err.hint } : {}),
        ...(err.docsRef !== undefined ? { docsRef: err.docsRef } : {}),
        details,
      })
    }
    if (err instanceof Error) {
      const rawCode = (err as { code?: unknown }).code
      const cls = classifyBooleanError(err.message, operation)
      const code = typeof rawCode === 'string' && rawCode.length > 0 && rawCode !== 'E_OP_FAILED' ? rawCode : cls.code
      throw new OpError(
        `boolean/${operation}`,
        code,
        `[api/boolean] ${operation}: ${err.message}`,
        {
          cause: err,
          hint: cls.hint,
          docsRef: 'docs/ops-api-inventory.md#boolean',
          details,
        },
      )
    }
    throw err
  }
}

// ── 三个薄导出（多输入 variadic，defineOp 声明单实现；面演化进路由引擎事实 ──
// 布尔 op **消费其输入**（无函数体 keep 声明）：结果取代输入成为活终端，
// 输入变量从 terminals 中消失。要留下某个输入，脚本里显式声明 `a.keep()`。

/**
 * 布尔并集：合并所有输入几何（≥2 个输入）。
 * @group 特征
 * @inputs 2
 * @async true
 * @qual ok
 * @name union
 * @param shapes - 参与运算的几何（变量引用，≥2 个）。type:Shape[] required:true
 * @returns Shape 所有输入的并集。函数名即操作，输入全是变量引用，可用 `cad.union(a, b, c)` 多输入。
 * @param options.unify - 末尾可选选项对象中的 `unify`：true 时布尔后追加 `unifySameDomain` 合并共面冗余面（默认 false，会丢失面演化/roleTable）。type:boolean required:false
 * @example
 * const joined = part0.join(part1)
   */
export const union = defineOp({
  brep: (...shapes: Shape[]) => {
    const { shapes: s, options } = extractOptions(shapes)
    return booleanBrep(s, 'union', options)
  },
  schema: { shapes: 'Shape*' },
  naming: { kind: 'kernel', newFaces: { via: 'byAdjacency' } } as Provenance,

  paramDims: { shapes: 'plain' },
})

/**
 * 布尔差集：第一个为主体，减去其余输入。
 * @group 特征
 * @inputs 2
 * @async true
 * @qual ok
 * @name subtract
 * @param shapes - 参与运算的几何（变量引用，第一个为主体）。type:Shape[] required:true
 * @returns Shape part0 减 part1 的差集（第一个为主体）。
 * @note 默认鲁棒：出口体检失败/抛错时自动走固定恢复阶梯（explode-solids → unify-inputs → grouped-boolean → fuzzy-*，自动 fuzzy 仅在未显式给 fuzzyValue/glue 时），成功后发 `W_BOOLEAN_AUTO_RECOVERED`；全败仍抛既有错误码，`details.attempts` 记录每一级结果。
 * @param options.unify - 末尾可选选项对象中的 `unify`：true 时布尔后追加 `unifySameDomain` 合并共面冗余面（默认 false，会丢失面演化/roleTable）。type:boolean required:false
 * @example
 * const hollow = part0.cut(part1)
   */
export const subtract = defineOp({
  brep: (...shapes: Shape[]) => {
    const { shapes: s, options } = extractOptions(shapes)
    return booleanBrep(s, 'subtract', options)
  },
  naming: { kind: 'kernel', newFaces: { via: 'byAdjacency' } } as Provenance,

  paramDims: { shapes: 'plain' },
})

/**
 * 布尔交集：所有输入的重叠部分。
 * @group 特征
 * @inputs 2
 * @async true
 * @qual ok
 * @name intersect
 * @param shapes - 参与运算的几何（变量引用）。type:Shape[] required:true
 * @returns Shape 所有输入的交集。
 * @note 默认鲁棒：出口体检失败/抛错时自动走固定恢复阶梯（explode-solids → unify-inputs → grouped-boolean → fuzzy-*，自动 fuzzy 仅在未显式给 fuzzyValue/glue 时），成功后发 `W_BOOLEAN_AUTO_RECOVERED`；全败仍抛既有错误码，`details.attempts` 记录每一级结果。
 * @note 多输入是**链式**：`intersect(a, b, c)` ≡ `(a ∩ b) ∩ c`。这与
 *       `cad.boolean([a], [b, c], 'common')` 的「tools 成组」语义不同
 *       （后者 = `a ∩ (b ∪ c)`，实测 2026-12-14：a=10³ 居中 + 两根不连通穿体圆柱，
 *       成组给 62.83、链式给 0）。两个入口都合法；成组那条运行时会报一条 notice。
 * @param options.unify - 末尾可选选项对象中的 `unify`：true 时布尔后追加 `unifySameDomain` 合并共面冗余面（默认 false，会丢失面演化/roleTable）。type:boolean required:false
 * @example
 * const overlap = part0.intersect(part1)
   */
export const intersect = defineOp({
  brep: (...shapes: Shape[]) => {
    const { shapes: s, options } = extractOptions(shapes)
    return booleanBrep(s, 'intersect', options)
  },
  // intersect 不声明任何能力：brepkit 只有裸 `intersect`（无 `intersectWithHistory`），
  // 由 booleanBrep 按引擎事实静态分派——occt 走历史路径保留面演化/naming；
  // brepkit 走 L1 裸 `kernel.intersect`，几何正确但无面演化（如实降级，不伪造恒等映射）。
  naming: { kind: 'kernel', newFaces: { via: 'byAdjacency' } } as Provenance,

  paramDims: { shapes: 'plain' },
})

// ── 兼容别名（同一函数对象，不是第二份实现） ──
// brepjs 生态用 `cut(base, tool)` / `fuse(a, b)` 这两个名字；faijs 自己的名字是
// `subtract(...shapes)` / `union(...shapes)`。两者几何完全同一（都经 `operation`
// 映射到内核 `cut` / `fuse`），差别只在名字。别名把"一个概念一个实现"落实到位：
// 改 subtract 就等于改 cut，不存在实现漂移。多输入、keep 语义、面演化、naming
// 全部一致。
//
// 唯一的签名差异是**参数表**：别名继承变参形态，所以 `cut(a, b, c)` 现在真的减两次
// （旧手写 cut 只解构 base/tool，第三参被静默吞掉）；`fuse(a, b, c)` 同理合流三次。

/**
 * Boolean cut (subtract): remove `tool` from `base` — {@link subtract} 的别名。
 *
 * brepjs 兼容名。与 `subtract` 是同一个函数对象（同一实现、同一 schema、同一
 * 消费语义），`cut(a, b)` ≡ `subtract(a, b)`；变参形态同样适用（`cut(a, b, c)`
 * 从 a 中依次减去 b、c）。
 *
 * @group 特征
 * @inputs 2
 * @async true
 * @qual ok
 * @name cut
 * @param shapes - 参与运算的几何（第一个为主体）。type:Shape[] required:true
 * @returns Shape base 依次减去其余输入。
 * @param options.unify - 末尾可选选项对象中的 `unify`：true 时布尔后追加 `unifySameDomain` 合并共面冗余面（默认 false）。type:boolean required:false
 * @example
 * const hollow = part0.cut(part1)
 */
export const cut = subtract

/**
 * Boolean fuse (union) — {@link union} 的别名。
 *
 * brepjs 兼容名。与 `union` 是同一个函数对象（同一实现、同一 schema、同一
 * 消费语义），`fuse(a, b)` ≡ `union(a, b)`；变参形态同样适用。
 *
 * @group 特征
 * @inputs 2
 * @async true
 * @qual ok
 * @name fuse
 * @param shapes - 参与运算的几何（变量引用，≥2 个）。type:Shape[] required:true
 * @returns Shape 所有输入的并集。
 * @note 默认鲁棒：出口体检失败/抛错时自动走固定恢复阶梯（explode-solids → unify-inputs → grouped-boolean → fuzzy-*，自动 fuzzy 仅在未显式给 fuzzyValue/glue 时），成功后发 `W_BOOLEAN_AUTO_RECOVERED`；全败仍抛既有错误码，`details.attempts` 记录每一级结果。
 * @param options.unify - 末尾可选选项对象中的 `unify`：true 时布尔后追加 `unifySameDomain` 合并共面冗余面（默认 false）。type:boolean required:false
 * @example
 * const joined = part0.join(part1)
 */
export const fuse = union
