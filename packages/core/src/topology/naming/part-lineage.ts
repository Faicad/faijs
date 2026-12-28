/**
 * part-lineage.ts — statement provenance registry (plan §4.3).
 *
 * Keeps the single statement-level graph needed by PMI:
 * - `LineageNode`: which `StmtId` ran which op, on which part names, with which
 *   provenance category.
 * - `partOwner`: `PartName -> StmtId` reverse index (last writer wins, because
 *   rebinding `part0 = cad.translate(part0, ...)` is a legal idiom).
 *
 * Legacy topology carriers (`roleTable` side tables, `outputTables`,
 * `nodeConsuming`, hash-evolution attachments) were removed in R5 — topology
 * identity lives exclusively in the per-shape `TopoJournal`.
 */

import type { PartName, StmtId } from '../../identity'
import { getActiveExecutionContext, getGlobalRuntimeState, getLastExecutionContext, getRuntimeState } from '../../runtime-state'
import { type RoleName } from './role-name'

// ── provenance 类别（封闭，计划 §4.4）──

/**
 * 新造面的获取方式（只有 `kernel` / `construct` 需要）。
 *
 * - `byAdjacency`：靠结果形状与输入的**邻接关系**推出哪个面是新造的
 * - `explicit`：op 直接给出词汇表（构造类）
 *
 * ⚠️ **不能靠内核的 `generated` 桶**（Phase 0.4 实测）：它是各输入面派生的
 * 中间形，实测 0 存活；故 `byAdjacency` / `explicit` 是**必填**。
 */
export type NewFaceRule =
  | { readonly via: 'byAdjacency' }
  | { readonly via: 'explicit'; readonly vocab: readonly RoleName[] }

/**
 * 六个 provenance 类别（计划 §4.4，封闭集）。
 */
export type Provenance =
  /** 内核给历史：boolean / fillet / chamfer / shell / offset / 刚体变换 */
  | { readonly kind: 'kernel'; readonly newFaces: NewFaceRule }
  /** 输出面 ↔ 输入的构造规则：extrude / revolve / primitives（`via: 'explicit'` 词汇表给出） */
  | { readonly kind: 'construct'; readonly newFaces: Extract<NewFaceRule, { via: 'explicit' }> }
  /** 1:1，第 i 面 → 第 i 面：copy / place / clone / locate / applyMatrix */
  | { readonly kind: 'identity' }
  /** 每输入面 → 若干片：split / section */
  | { readonly kind: 'subdivide' }
  /** 第 k 份第 i 面 ← 第 i 面：pattern / mirrorJoin */
  | { readonly kind: 'replicate'; readonly k: number }
  /** 显式记账：算不出来。应趋近于 0；审计测试必须列出全部并给出理由 */
  | { readonly kind: 'unmodeled'; readonly reason: string }

/** `Provenance` 的类别标签（封闭六值）。 */
export type ProvenanceKind = Provenance['kind']

/** 六个类别标签，供审计测试枚举（新增类别必须同步此处）。 */
export const PROVENANCE_KINDS = [
  'kernel',
  'construct',
  'identity',
  'subdivide',
  'replicate',
  'unmodeled',
] as const

/**
 * 血缘图的一个节点 = 一条语句的登记记录。
 */
export interface LineageNode {
  /** 该语句的 id（`ExecutionAnchor.id`），全局唯一。 */
  readonly stmt: StmtId
  /** op 名（如 `cad.fillet`）——用于报错信息与审计。 */
  readonly op: string
  /** 输入 part 名（`inputs.map(nameOf)` 的结果，已保证全部有名字）。 */
  readonly inputs: readonly PartName[]
  /** 产出 part 名（至少一个）。 */
  readonly outputs: readonly PartName[]
  /** provenance 类别 + 该类别的载荷。 */
  readonly provenance: Provenance
}

/**
 * 登记入参（尚未解析成 `PartName` 的形态）。
 */
export interface LineageDraft {
  /** 声明本条语句的 id（N2 会与当前锚点核对）。 */
  readonly stmt: StmtId
  /** op 名。 */
  readonly op: string
  /** 输入 Shape 句柄（N1 在 register 内解析）。 */
  readonly inputs: readonly object[]
  /** 产出 part 名（非空；调用方从锚点/nameOf 拿到）。 */
  readonly outputs: readonly [PartName, ...PartName[]]
  /** provenance 类别 + 载荷。 */
  readonly provenance: Provenance
}

/** 登记所需的外部读口（由调用点注入，见文件头「依赖注入」）。 */
export interface LineageDeps {
  /** Shape → PartName（`runtime-state` 的 `nameOf`）。 */
  readonly nameOf: (shape: object) => PartName | undefined
  /** 当前执行语句锚点（`runtime-state` 的 `getCurrentStmt`）。 */
  readonly currentStmt: () => { readonly id: string } | undefined
}

// ── 错误 ──

/** 血缘登记错误码（三条规则 N1/N2/N3）。 */
export type LineageErrorCode = 'E_TOPO_UNTRACKED_INPUT' | 'E_TOPO_NO_ANCHOR' | 'E_TOPO_DUPLICATE_STMT'

/** 血缘登记失败。带稳定错误码，禁止静默兜底。 */
export class LineageError extends Error {
  /** 稳定错误码（宿主/args 校验按码识别）。 */
  readonly code: LineageErrorCode
  /** 出错的语句 id（若能确定）。 */
  readonly stmt?: string

  /**
   * @param code - the stable error code.
   * @param message - what went wrong, with the offending statement named.
   * @param stmt - the statement id, when known.
   */
  constructor(code: LineageErrorCode, message: string, stmt?: string) {
    super(message)
    this.name = 'LineageError'
    this.code = code
    this.stmt = stmt
  }
}

// ── 结构化比较（不引 node:util——topology/ 要能进浏览器构建）──

/**
 * 两个 `RoleName` 是否相等（按值、递归）。
 *
 * @param a - one role name.
 * @param b - the other role name.
 * @returns true when the two roles are structurally identical.
 */
export function roleNameEquals(a: RoleName, b: RoleName): boolean {
  switch (a.kind) {
    case 'semantic':
      return b.kind === 'semantic' && a.name === b.name
    case 'wall':
      return b.kind === 'wall' && a.index === b.index
    case 'imported':
      return b.kind === 'imported' && a.index === b.index
    case 'generated':
      return b.kind === 'generated' && a.op === b.op && a.index === b.index
    case 'hole':
      return b.kind === 'hole' && a.index === b.index && roleNameEquals(a.inner, b.inner)
    case 'replica':
      return b.kind === 'replica' && a.k === b.k && roleNameEquals(a.inner, b.inner)
    case 'splinter':
      return b.kind === 'splinter' && a.index === b.index && roleNameEquals(a.inner, b.inner)
  }
}

/**
 * 两条新造面规则是否相等（词汇表**逐项按序**比较）。
 *
 * @param a - one rule.
 * @param b - the other rule.
 * @returns true when the two rules are structurally identical.
 */
export function newFaceRuleEquals(a: NewFaceRule, b: NewFaceRule): boolean {
  if (a.via === 'byAdjacency') return b.via === 'byAdjacency'
  if (b.via !== 'explicit') return false
  if (a.vocab.length !== b.vocab.length) return false
  for (let i = 0; i < a.vocab.length; i++) {
    if (!roleNameEquals(a.vocab[i]!, b.vocab[i]!)) return false
  }
  return true
}

/**
 * 两个 `Provenance` 是否相等（按值）。
 *
 * @param a - one provenance.
 * @param b - the other provenance.
 * @returns true when they are structurally identical.
 */
export function provenanceEquals(a: Provenance, b: Provenance): boolean {
  switch (a.kind) {
    case 'identity':
      return b.kind === 'identity'
    case 'subdivide':
      return b.kind === 'subdivide'
    case 'replicate':
      return b.kind === 'replicate' && a.k === b.k
    case 'unmodeled':
      return b.kind === 'unmodeled' && a.reason === b.reason
    case 'kernel':
      return b.kind === 'kernel' && newFaceRuleEquals(a.newFaces, b.newFaces)
    case 'construct':
      return b.kind === 'construct' && newFaceRuleEquals(a.newFaces, b.newFaces)
  }
}

/** 两个字符串数组是否逐项相等。 */
function sameNames(a: readonly PartName[], b: readonly PartName[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

// ── 血缘图 ──

/**
 * 语句血缘图：节点表 + part 反查索引。
 */
export class LineageGraph {
  private readonly nodes = new Map<StmtId, LineageNode>()
  private readonly partOwner = new Map<PartName, StmtId>()

  /**
   * 登记一条语句（N1/N2/N3 全在这里校验）。
   *
   * @param draft - the statement's lineage facts (inputs still as Shape handles).
   * @param deps - the injected readers (`nameOf` / `currentStmt`).
   * @returns the stored node.
   * @throws LineageError on N1 (untracked input), N2 (anchor mismatch), or N3 (conflicting re-register).
   */
  register(draft: LineageDraft, deps: LineageDeps): LineageNode {
    const stmt = draft.stmt

    const anchor = deps.currentStmt()
    if (!anchor) {
      throw new LineageError(
        'E_TOPO_NO_ANCHOR',
        `${draft.op}: no current statement anchor while registering lineage (getCurrentStmt() is empty)`,
        stmt,
      )
    }
    if (anchor.id !== stmt) {
      throw new LineageError(
        'E_TOPO_NO_ANCHOR',
        `${draft.op}: statement ${stmt} declared in lineage does not match current anchor ${anchor.id}`,
        stmt,
      )
    }

    const inputs: PartName[] = []
    for (let i = 0; i < draft.inputs.length; i++) {
      const name = deps.nameOf(draft.inputs[i]!)
      if (name === undefined) {
        throw new LineageError(
          'E_TOPO_UNTRACKED_INPUT',
          `${draft.op}: input Shape #${i} has no PartName (an internal temporary shape?). ` +
            `Refusing to default to the chain root — that would produce a fake identity ` +
            `that resolves but resolves to the wrong face.`,
          stmt,
        )
      }
      inputs.push(name)
    }

    const node: LineageNode = {
      stmt,
      op: draft.op,
      inputs,
      outputs: [...draft.outputs],
      provenance: draft.provenance,
    }

    const existing = this.nodes.get(stmt)
    if (existing && !sameIdentity(existing, node)) {
      throw new LineageError(
        'E_TOPO_DUPLICATE_STMT',
        `${stmt} registered twice with different content: ` +
          `already ${existing.op}(${existing.inputs.join(',')} -> ${existing.outputs.join(',')}, ${existing.provenance.kind}), ` +
          `now ${node.op}(${node.inputs.join(',')} -> ${node.outputs.join(',')}, ${node.provenance.kind})`,
        stmt,
      )
    }

    this.nodes.set(stmt, node)
    for (const out of node.outputs) this.partOwner.set(out, stmt)
    return node
  }

  /**
   * 按语句 id 取节点。
   *
   * @param stmt - the statement id to look up.
   * @returns the statement's LineageNode, or undefined when not registered.
   */
  node(stmt: StmtId): LineageNode | undefined {
    return this.nodes.get(stmt)
  }

  /**
   * 按 part 名反查产出它的语句 id。
   *
   * @param part - the part name to look up.
   * @returns the producing statement id, or undefined when unowned.
   */
  stmtOf(part: PartName): StmtId | undefined {
    return this.partOwner.get(part)
  }

  /** 已登记的语句数。 */
  get size(): number {
    return this.nodes.size
  }

  /** 清空（每次执行开始时调用——一次执行内 `StmtId` 稳定）。 */
  clear(): void {
    this.nodes.clear()
    this.partOwner.clear()
  }
}

function sameIdentity(a: LineageNode, b: LineageNode): boolean {
  return (
    a.op === b.op &&
    sameNames(a.inputs, b.inputs) &&
    sameNames(a.outputs, b.outputs) &&
    provenanceEquals(a.provenance, b.provenance)
  )
}

/**
 * globalThis 上的血缘图共享键与版本（见 `sharedLineageGraph`）。
 */
const LINEAGE_KEY = '__FAICAD_FAIJS_LINEAGE__'
const g = globalThis as unknown as Record<string, unknown>
const LINEAGE_VERSION = 1

function sharedLineageGraph(): LineageGraph {
  const existing = g[LINEAGE_KEY] as { version: number; graph: LineageGraph; raw?: LineageGraph } | undefined
  if (existing) {
    if (existing.version !== LINEAGE_VERSION) {
      throw new Error(
        `[faijs] lineage version mismatch: loaded=${existing.version}, expected=${LINEAGE_VERSION}`,
      )
    }
    if (existing.raw) return existing.raw
    const raw = existing.graph
    existing.raw = raw
    return raw
  }
  const raw = new LineageGraph()
  g[LINEAGE_KEY] = { version: LINEAGE_VERSION, graph: runtimeLineage, raw }
  return raw
}

/** Resolve the lineage graph for the active execution context (or global fallback). */
function activeLineageGraph(): LineageGraph {
  const st = getActiveExecutionContext()?.state ?? getLastExecutionContext()?.state ?? getRuntimeState()
  let graph = st.lineage as LineageGraph | undefined
  if (!graph) {
    graph = (st.lineage = st === getGlobalRuntimeState() ? sharedLineageGraph() : new LineageGraph()) as LineageGraph
  }
  return graph
}

/**
 * Context-bound statement lineage facade: every property access routes to the
 * active execution context's own LineageGraph.
 */
export const runtimeLineage: LineageGraph = new Proxy({} as LineageGraph, {
  get(_target, prop): unknown {
    const graph = activeLineageGraph()
    const value = Reflect.get(graph, prop, graph) as unknown
    return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(graph) : value
  },
})

/** Put the shared lineage entry on globalThis with the runtimeLineage facade as its graph. */
function installSharedLineageEntry(): void {
  const existing = g[LINEAGE_KEY] as { version: number; graph: LineageGraph; raw?: LineageGraph } | undefined
  if (existing) {
    if (existing.version !== LINEAGE_VERSION) {
      throw new Error(
        `[faijs] lineage version mismatch: loaded=${existing.version}, expected=${LINEAGE_VERSION}`,
      )
    }
    if (!existing.raw) existing.raw = existing.graph
    existing.graph = runtimeLineage
    return
  }
  g[LINEAGE_KEY] = { version: LINEAGE_VERSION, graph: runtimeLineage, raw: new LineageGraph() }
}
installSharedLineageEntry()