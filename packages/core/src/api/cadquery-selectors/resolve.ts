/**
 * cadquery-selectors/resolve — evaluate a parsed `SelectorExpr` against a set
 * of candidate entities (plan §4.5). Clean-room re-encoding of
 * `cadquery/selectors.py`:
 *
 *   · `_SimpleStringSyntaxSelector._chooseSelector` — atom → selector object
 *   · `_NthSelector.cluster`/`filter` — center-projection sort + cluster
 *   · `BaseDirSelector.filter` — linear edges / planar faces only, else drop
 *   · `BinarySelector` set algebra (`AndSelector`/`SumSelector`/
 *     `SubtractSelector`/`InverseSelector`) from the expression grammar.
 *
 * Every child of a set operation is applied to the SAME full input list and its
 * results combined (upstream `BinarySelector.filter`), so operands do not chain
 * into each other.
 *
 * Validated against the LOCKED cadquery 2.8.0 probe (C:\cqenv\sel_probe.py)
 * — cube_off ground truth recorded in plan §5.2.
 *
 * @platform neutral — 2026-10-12 内核无关化：identity 去重经 `getBrepApi()`
 * （BrepEngineApi）访问当前装配引擎；occt / brepkit 均可求值（双内核等价测试
 * `test/api/cadquery-selectors/selectors-brepkit.test.ts` 钉住）。
 */
import { getBrepApi } from '../../brep/handle-bridge'
import type { AtomDesc, EntityKind, SelectorExpr, SelStep, Vec3 } from './types'
import type { EntityGeom, P3 } from './entity'
import type { BrepHandle } from '../../brep/engine/types'
import { faceGeom, edgeGeom, vertexGeom, subShapeHandles } from './entity'
import { NAMED_VIEW, parseSelector } from './grammar'
import {
  NTH_TOLERANCE,
  isAligned,
  isDirectionCandidate,
  isParallel,
  isPerpendicular,
  typeMatches,
  entityDirection,
} from './predicates'

/** A set of candidate entities with their owning shape (for normal orientation). */
export interface SelectorCandidateSet {
  owner: BrepHandle | null
  items: EntityGeom[]
}

/** A fully-resolved narrowing chain: the surviving kind and engine handles. */
export interface ChainResult {
  kind: EntityKind
  handles: BrepHandle[]
}

/** Diagnostic trace of one N-th clustering step (same math as CadQuery). */
export interface NthTrace {
  axis: Vec3
  max: boolean
  requestedIndex: number
  ordering: 'ascending' | 'descending'
  tolerance: number
  /** Candidates left after the selector's pre-filter (parallel for `>A[k]`; none otherwise). */
  afterPrefilter: number
  /** Clusters in ascending projected-key order, each key being the cluster's first sorted key. */
  clusters: Array<{ index: number; key: number; count: number }>
  /** Index into output-order clusters (after descending reversal for `<`/`<<`). */
  outputIndex: number
  /** Index into the ascending cluster list. */
  ascendingIndex: number
  selectedCount: number
}

/** Trace of one atom against the full candidate list. */
export interface AtomTrace {
  op: 'atom'
  atom: string
  kind: AtomDesc['kind']
  inputCount: number
  afterPrefilter: number
  matchedCount: number
  detail?: NthTrace
}

/** Trace of a compound selector expression (each operand applies to the full input list). */
export interface SetTrace {
  op: 'and' | 'or' | 'exc' | 'not'
  inputCount: number
  matchedCount: number
  terms: ExprTrace[]
}

/** Trace union for an atom or compound selector expression. */
export type ExprTrace = AtomTrace | SetTrace

/** Result of resolve + trace for one narrowing step. */
export interface StepTrace {
  kind: EntityKind
  selector: string
  candidateCount: number
  handles: BrepHandle[]
  trace: ExprTrace | null
}

/** Project an engine handle of the given kind into its `EntityGeom`. */
function project(handle: BrepHandle, kind: EntityKind): EntityGeom {
  if (kind === 'face') return faceGeom(handle)
  if (kind === 'edge') return edgeGeom(handle)
  return vertexGeom(handle)
}

/**
 * Multi-step `{kind, sel}` narrowing (plan §4.5). Each step collects the `kind`
 * sub-entities of every currently-held object, dedups by kernel identity, then
 * filters by the parsed selector. An empty `sel` collects without filtering
 * (CadQuery `.vertices()` / `.edges()`, whose `_filter` is a no-op).
 *
 *   resolveSelection(shape, [{face,'+Z'},{vertex,'<XY'}])
 *     → the +Z face's vertices with the smallest x+y, in the order they appear.
 *
 * @param owner - The owning shape handle to start from (or `null` for empty).
 * @param chain - The ordered per-kind narrowing steps to apply.
 * @returns The final kind and the surviving kernel handles at that kind.
 */
export function resolveSelection(owner: BrepHandle | null, chain: SelStep[]): ChainResult {
  // ⚠️ 内核无关化 GOTCHA（2026-10-12 实测修复）：owner 是内核句柄（BrepHandle =
  // number & brand），**brepkit 的合法句柄可以是 0**（occt-wasm 从 1 开始）。
  // 必须用 `!== null` 判断，绝不能用 truthy（`owner ? [owner] : []` 会把 0 号
  // solid 丢弃成空候选）。
  if (chain.length === 0) {
    return { kind: 'face', handles: owner !== null ? subShapeHandles(owner, 'face') : [] }
  }
  let candidates: BrepHandle[] = owner !== null ? [owner] : []
  let kind: EntityKind = chain[0].kind
  for (const step of chain) {
    // ① collect: sub-entities of each candidate, union/ordered, dedup by identity.
    const gathered: BrepHandle[] = dedupByIsSame(
      candidates.flatMap((o) => subShapeHandles(o, step.kind)),
    )
    // ② filter: resolve the selector over the gathered views.
    const items = gathered.map((h) => project(h, step.kind))
    candidates =
      step.sel.trim() === ''
        ? gathered
        : evalExpr({ owner, items }, parseSelector(step.sel)).map((g) => g._handle)
    kind = step.kind
  }
  return { kind, handles: candidates }
}

/** Deduplicate kernel handles by KERNEL identity (isSame), preserving order. */
function dedupByIsSame(handles: BrepHandle[]): BrepHandle[] {
  const out: BrepHandle[] = []
  const k = getBrepApi()
  for (const h of handles) {
    if (!out.some((o) => k.isSame(o, h))) out.push(h)
  }
  return out
}

// ─── single-kind conveniences (plan §4.6) ────────────────────────────────

/**
 * Narrow a single step and return the surviving kernel handles. Backs the
 * `resolveEdgeSelection` / `resolveVertexSelector` / `resolveFaceEdgeSelection`
 * projections.
 *
 * @param owner - The owning shape handle to start from (or `null` for empty).
 * @param kind - The topological kind of the step.
 * @param sel - The CadQuery selector string for the step (may be empty).
 * @returns The surviving kernel handles after the single-step narrowing.
 */
export function resolveStepHandles(
  owner: BrepHandle | null,
  kind: EntityKind,
  sel: string,
): BrepHandle[] {
  return resolveSelection(owner, [{ kind, sel }]).handles
}

/** Center dot direction — the ordering key for the N-th selectors. */
function projKey(g: EntityGeom, axis: Vec3): number {
  const c = g.center()
  return c.x * axis.x + c.y * axis.y + c.z * axis.z
}

/**
 * `_NthSelector.cluster` + `filter`: sort by key, cluster consecutive items
 * within `NTH_TOLERANCE`, then return the cluster at index `n` of the list
 * reversed when `max` is false. An empty input raises (upstream
 * `_NthSelector.filter` ValueError); an out-of-range `n` raises IndexError.
 *
 * @param items - candidate geometry list to cluster and index into.
 * @param axis - direction vector used to compute the projection key.
 * @param max - when true, order clusters from largest projection to smallest.
 * @param n - 0-based cluster index in that ordering.
 * @param detailOut - optional callback receiving clustering trace details.
 * @returns the geometry items belonging to the selected cluster.
 */
export function nthCluster(
  items: EntityGeom[],
  axis: Vec3,
  max: boolean,
  n: number,
  detailOut?: (d: NthTrace) => void,
): EntityGeom[] {
  if (items.length === 0) {
    throw new EmptyNthError('Can not return the Nth element of an empty list')
  }

  const keyed = items
    .map((g) => ({ g, key: projKey(g, axis) }))
    .sort((a, b) => a.key - b.key)

  const clusters: EntityGeom[][] = []
  const clusterKeys: number[] = []
  let cur = [keyed[0].g]
  let start = keyed[0].key
  for (let i = 1; i < keyed.length; i++) {
    const { g, key } = keyed[i]
    if (Math.abs(key - start) <= NTH_TOLERANCE) {
      cur.push(g)
    } else {
      clusters.push(cur)
      clusterKeys.push(start)
      cur = [g]
      start = key
    }
  }
  clusters.push(cur)
  clusterKeys.push(start)

  // `_NthSelector.filter`: descending requires reversing the cluster list first.
  if (!max) clusters.reverse()

  // Python-style negative index (e.g. `>Z[-2]` ⇔ `clusters[-2]`).
  const idx = n < 0 ? clusters.length + n : n
  const out = clusters[idx]
  if (out === undefined) {
    throw new RangeError(
      `Attempted to access index ${n} of a list with length ${clusters.length}`,
    )
  }
  if (detailOut) {
    detailOut({
      axis,
      max,
      requestedIndex: n,
      ordering: max ? 'ascending' : 'descending',
      tolerance: NTH_TOLERANCE,
      afterPrefilter: items.length,
      clusters: clusterKeys.map((key, i) => ({
        index: i,
        key,
        count: clusters[max ? i : clusters.length - 1 - i].length,
      })),
      outputIndex: idx,
      ascendingIndex: max ? idx : clusters.length - 1 - idx,
      selectedCount: out.length,
    })
  }
  return out
}

/** ValueError-equivalent for an empty input to a N-th selector. */
export class EmptyNthError extends Error {}

// ── set operations (BinarySelector) ────────────────────────────────────────

// Set algebra compares by kernel `isSame` topological identity (hash buckets only as
// an accelerator, never hash equality alone).

function hashBuckets(list: EntityGeom[]): Map<number, EntityGeom[]> {
  const m = new Map<number, EntityGeom[]>()
  for (const g of list) {
    const h = g.hash()
    const bucket = m.get(h)
    if (bucket) bucket.push(g)
    else m.set(h, [g])
  }
  return m
}

function containsSame(buckets: Map<number, EntityGeom[]>, target: EntityGeom): boolean {
  const bucket = buckets.get(target.hash())
  return bucket !== undefined && bucket.some((other) => other.same(target))
}

/** `AndSelector`: intersection by kernel identity. */
function intersect(a: EntityGeom[], b: EntityGeom[]): EntityGeom[] {
  const buckets = hashBuckets(b)
  return a.filter((g) => containsSame(buckets, g))
}

/** `SumSelector`: union (no duplicates) by kernel identity. */
function union(a: EntityGeom[], b: EntityGeom[]): EntityGeom[] {
  const seen = hashBuckets([])
  const out: EntityGeom[] = []
  for (const g of a.concat(b)) {
    if (containsSame(seen, g)) continue
    const h = g.hash()
    const bucket = seen.get(h)
    if (bucket) bucket.push(g)
    else seen.set(h, [g])
    out.push(g)
  }
  return out
}

/** `SubtractSelector`: set difference by kernel identity. */
function subtract(a: EntityGeom[], b: EntityGeom[]): EntityGeom[] {
  const buckets = hashBuckets(b)
  return a.filter((g) => !containsSame(buckets, g))
}

// ── atom application ──────────────────────────────────────────────────────

/** BaseDirSelector filter: the direction test over allowed entity kinds. */
function filterByTest(
  items: EntityGeom[],
  owner: BrepHandle | null,
  test: (d: P3) => boolean,
): EntityGeom[] {
  const out: EntityGeom[] = []
  for (const g of items) {
    if (!isDirectionCandidate(g)) continue
    const d = entityDirection(g, owner ?? undefined)
    if (d !== null && test(d)) out.push(g)
  }
  return out
}

/** Human-readable reconstruction of an atom (diagnostics only, not re-parsed). */
function describeAtom(desc: AtomDesc): string {
  const axis = (v: Vec3): string => {
    if (v.z === 0 && v.x !== 0 && v.y === 0) return v.x > 0 ? 'X' : '-X'
    if (v.z === 0 && v.y !== 0 && v.x === 0) return v.y > 0 ? 'Y' : '-Y'
    if (v.x === 0 && v.y === 0 && v.z !== 0) return v.z > 0 ? 'Z' : '-Z'
    return `(${v.x},${v.y},${v.z})`
  }
  const gt = (max: boolean) => (max ? '>' : '<')
  switch (desc.kind) {
    case 'dir': return axis(desc.vec)
    case 'parallel': return `|${axis(desc.vec)}`
    case 'perpendicular': return `#${axis(desc.vec)}`
    case 'signed': return `${desc.sign > 0 ? '+' : '-'}${axis(desc.vec)}`
    case 'minmax': return `${gt(desc.max)}${axis(desc.vec)}`
    case 'minmaxNth': return `${gt(desc.max)}${axis(desc.vec)}[${desc.n}]`
    case 'centerNth': return `${gt(desc.max)}${gt(desc.max)}${axis(desc.vec)}${desc.n === null ? '' : `[${desc.n}]`}`
    case 'type': return `%${desc.name}`
    case 'namedView': return desc.view
  }
}

/** Apply one atom to the full candidate list, mirroring each selector.filter. */
function applyAtom(
  items: EntityGeom[],
  owner: BrepHandle | null,
  desc: AtomDesc,
  onTrace?: (t: AtomTrace) => void,
): EntityGeom[] {
  let result: EntityGeom[]
  let afterPrefilter = items.length
  let detail: NthTrace | undefined
  switch (desc.kind) {
    case 'dir':
      // `DirectionSelector` (bare `X` or `(x,y,z)`): angle≈0, signed — same as
      // the `+` operator (upstream `only_dir` maps to DirectionSelector).
      result = filterByTest(items, owner, (d) => isAligned(d, desc.vec, 1))
      break
    case 'signed':
      result = filterByTest(items, owner, (d) => isAligned(d, desc.vec, desc.sign))
      break
    case 'parallel':
      result = filterByTest(items, owner, (d) => isParallel(d, desc.vec))
      break
    case 'perpendicular':
      result = filterByTest(items, owner, (d) => isPerpendicular(d, desc.vec))
      break
    case 'type':
      result = items.filter((g) => typeMatches(g, desc.name))
      break
    case 'minmax':
      // `DirectionMinMaxSelector` = CenterNthSelector(n=-1, max) — no pre-filter.
      // Empty candidate input yields [] so `>Z or <Z` / `not >Z` do not abort on EmptyNthError.
      result = items.length === 0 ? [] : nthCluster(items, desc.vec, desc.max, -1, (d) => { detail = d })
      break
    case 'minmaxNth': {
      // `DirectionNthSelector`: parallel pre-filter, then Nth cluster (empty parallel → []).
      const parallel = filterByTest(items, owner, (d) => isParallel(d, desc.vec))
      afterPrefilter = parallel.length
      result = parallel.length === 0 ? [] : nthCluster(parallel, desc.vec, desc.max, desc.n, (d) => { detail = d })
      break
    }
    case 'centerNth': {
      // `CenterNthSelector`: no pre-filter, arbitrary index (n=-1 when absent); empty → [].
      const n = desc.n ?? -1
      result = items.length === 0 ? [] : nthCluster(items, desc.vec, desc.max, n, (d) => { detail = d })
      break
    }
    case 'namedView': {
      // faijs Z-up current-state named view: planar outward-normal-aligned pre-filter
      // for faces, max projection cluster for all kinds; edges/vertices take full set.
      const axis = NAMED_VIEW[desc.view]
      const prefiltered =
        items.length === 0
          ? []
          : items[0]!.kind === 'face'
            ? filterByTest(items, owner, (d) => isAligned(d, axis, 1))
            : items
      afterPrefilter = prefiltered.length
      result = prefiltered.length === 0 ? [] : nthCluster(prefiltered, axis, true, -1, (d) => { detail = d })
      break
    }
  }
  onTrace?.({
    op: 'atom',
    atom: describeAtom(desc),
    kind: desc.kind,
    inputCount: items.length,
    afterPrefilter,
    matchedCount: result.length,
    ...(detail ? { detail } : {}),
  })
  return result
}

// ── expression evaluation ─────────────────────────────────────────────────

/** Evaluate an expression over the candidate list, collecting a trace tree. */
function evalExprTraced(
  sel: SelectorCandidateSet,
  expr: SelectorExpr,
  emit?: (t: ExprTrace) => void,
): EntityGeom[] {
  const { items, owner } = sel
  const childTraces: ExprTrace[] = []
  let result: EntityGeom[]
  switch (expr.op) {
    case 'atom':
      result = applyAtom(items, owner, expr.desc, emit)
      return result
    case 'and': {
      let acc: EntityGeom[] | null = null
      for (const t of expr.terms) {
        const r = evalExprTraced({ items, owner }, t, emit ? (x) => { childTraces.push(x) } : undefined)
        acc = acc === null ? r : intersect(acc, r)
      }
      result = acc ?? []
      break
    }
    case 'or': {
      let acc: EntityGeom[] = []
      for (const t of expr.terms) {
        acc = union(acc, evalExprTraced({ items, owner }, t, emit ? (x) => { childTraces.push(x) } : undefined))
      }
      result = acc
      break
    }
    case 'exc': {
      let acc = evalExprTraced({ items, owner }, expr.terms[0], emit ? (x) => { childTraces.push(x) } : undefined)
      for (let i = 1; i < expr.terms.length; i++) {
        acc = subtract(acc, evalExprTraced({ items, owner }, expr.terms[i], emit ? (x) => { childTraces.push(x) } : undefined))
      }
      result = acc
      break
    }
    case 'not': {
      // `InverseSelector`: complement of the operand within the full list.
      const r = evalExprTraced({ items, owner }, expr.term, emit ? (x) => { childTraces.push(x) } : undefined)
      result = subtract(items, r)
      break
    }
  }
  emit?.({ op: expr.op, inputCount: items.length, matchedCount: result.length, terms: childTraces })
  return result
}

/** Evaluate an expression over the candidate list (upstream `Selector.filter`). */
function evalExpr(sel: SelectorCandidateSet, expr: SelectorExpr): EntityGeom[] {
  return evalExprTraced(sel, expr)
}

/**
 * Collect sub-entities of `kind` from a handle list and deduplicate by kernel identity.
 * @param handles - owner or object handles.
 * @param kind - sub-entity kind to gather.
 * @returns deduplicated sub-shape handles.
 */
export function gatherSubShapes(handles: BrepHandle[], kind: EntityKind): BrepHandle[] {
  return dedupByIsSame(handles.flatMap((h) => subShapeHandles(h, kind)))
}

/**
 * Resolve one narrowing step and return its full diagnostic trace.
 * @param owner - owner shape handle, or null for unowned inputs.
 * @param kind - entity kind to narrow to.
 * @param sel - CadQuery selector expression.
 * @returns selected handles plus trace.
 */
export function explainStepSelection(
  owner: BrepHandle | null,
  kind: EntityKind,
  sel: string,
): StepTrace {
  const gathered = gatherSubShapes(owner !== null ? [owner] : [], kind)
  return evaluateHandlesTrace(owner, kind, gathered, sel)
}

/**
 * Apply `sel` to an already-gathered handle set, returning handles + trace.
 * @param owner - owner shape handle, or null.
 * @param kind - entity kind.
 * @param handles - candidate handles.
 * @param sel - CadQuery selector expression.
 * @param expr - 已解析的选择器 AST（省略时内部调用 `parseSelector(sel)`，避免上层重复解析）。
 * @returns selected handles plus trace.
 */
export function evaluateHandlesTrace(
  owner: BrepHandle | null,
  kind: EntityKind,
  handles: BrepHandle[],
  sel: string,
  expr?: SelectorExpr,
): StepTrace {
  if (sel.trim() === '') {
    return { kind, selector: sel, candidateCount: handles.length, handles, trace: null }
  }
  const items = handles.map((h) => project(h, kind))
  let trace: ExprTrace | null = null
  const selected = evalExprTraced({ owner, items }, expr ?? parseSelector(sel), (t) => { trace = t })
  return {
    kind,
    selector: sel,
    candidateCount: handles.length,
    handles: selected.map((g) => g._handle),
    trace,
  }
}