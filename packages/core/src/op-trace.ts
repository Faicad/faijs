/**
 * op-trace — read-only op-level call trace (M1 of the faijs → third-party CAD
 * macro export plan in the `faijs-fusion` repo,
 * `2026-12-19-faijs-to-cad-python-macro-export-plan.md`).
 *
 * Why: target macros (Fusion Python, SolidWorks COM, …) are linear call
 * sequences. That sequence already exists at runtime — op boundaries receive
 * evaluated arguments and produce result handles. Tracing records exactly that
 * and nothing else:
 *
 *   - only the **outermost** op call of a JS call stack is recorded (an op
 *     implementation calling another op internally is an implementation
 *     detail, not a script-level operation);
 *   - geometry objects (Shape / sketch builder) are serialized as handle refs
 *     `{ $h: 'hN', kind }`; plain JSON data (numbers / strings / arrays / plain
 *     records) passes through; anything that cannot be represented raises
 *     `E_TRACE_UNSERIALIZABLE` — never silently dropped;
 *   - zero overhead when no trace is active (one property read per op call);
 *   - never writes console / stderr (CI zero-stderr gate).
 *
 * The session lives on the shared runtime state (`FaijsRuntimeState.opTrace`)
 * so core, `defineOp` and hosts all observe the same active session.
 */

import { getActiveExecutionContext, getCurrentStmt, getRuntimeState, withExecutionContext } from './runtime-state'
import { getShapeKind } from './shape-kind'
import { isSketchBuilder } from './sketch/builder-registry'
import { isMeshShape } from './shape/types'

/** Handle reference inside a trace event / PortIR (`{ "$h": "h1", "kind": "solid" }`). */
export interface OpTraceRef {
  $h: string
  kind?: string
}

/** Trace event category. Missing on legacy (M1) op events, read as `'op'`. */
export type OpTraceKind = 'op' | 'method' | 'query' | 'keep'

/** One traced op call (outermost call of a statement / TS call). */
export interface OpTraceEvent {
  /** 1-based monotonic sequence within the trace session. */
  seq: number
  /** Event category: op call / receiver method / query function / keep directive. */
  kind?: OpTraceKind
  /** Op metadata name (e.g. `box`, `extrude`, `createSketch`). */
  op: string
  /** Receiver ref for `kind: 'method'` / `kind: 'keep'` events. */
  receiver?: OpTraceRef
  /** Source callee name as written in the script (`cut` vs `subtract`); when known. */
  callee?: string
  /** 1-based source line of the current statement; when known. */
  line?: number
  /** Current statement id (`s<lineNo>`); when known. */
  stmtId?: string
  /** Variable names written by the current statement (script level); when known. */
  outputs?: string[]
  /** Serialized evaluated arguments (handle refs for geometry). */
  args: unknown[]
  /** Serialized product: handle refs / plain data. Absent on error. */
  out?: unknown
  /** Serialized query result for `kind: 'query'` events. */
  value?: unknown
  /** Error message when the op/method/query threw. */
  error?: string
}

/**
 * Public namespace names of op functions (registered by `createApiNamespace`).
 * Ops without a metadata `name` (profile / union / subtract / intersect /
 * compound …) still get a stable, nesting-safe op name from here — the
 * statement's outer callee cannot identify nested calls on the same line.
 */
const OP_PUBLIC_NAMES: WeakMap<object, string> = new WeakMap()

/**
 * Register the public namespace name for an op function (first name wins, so
 * canonical names precede aliases in the namespace literal).
 * @param fn - op function (defineOp wrapper).
 * @param name - public property name in the namespace.
 */
export function registerOpPublicName(fn: object, name: string): void {
  if (!OP_PUBLIC_NAMES.has(fn)) OP_PUBLIC_NAMES.set(fn, name)
}

/**
 * Look up the registered public name of an op function.
 * @param fn - op function.
 * @returns the public name, or undefined when not registered.
 */
export function opPublicNameOf(fn: object): string | undefined {
  return OP_PUBLIC_NAMES.get(fn)
}

/** Context passed to the trace sink while the session is still live. */
export interface OpTraceContext {
  /** `handleId → runtime object` table (only when object capture is enabled). */
  objects?: ReadonlyMap<string, object>
}

/** Active trace session (one per execution; stored on runtime state). */
export interface OpTraceSession {
  sink: (ev: OpTraceEvent, ctx?: OpTraceContext) => void
  seq: number
  depth: number
  handles: WeakMap<object, string>
  kinds: WeakMap<object, string>
  nextHandle: number
  /**
   * Optional reverse table `handleId → runtime object`, populated only when the
   * host asks for trace-object capture (e.g. the faijs-port recorder resolving
   * selector signatures against intermediate shapes). Absent by default so the
   * zero-overhead / zero-retention contract is unchanged.
   */
  objects?: Map<string, object>
}

/** Disposer returned by {@link startOpTrace}; exposes captured objects when requested. */
export type OpTraceDisposer = (() => void) & {
  /** handleId → runtime object table (present only when capture was requested). */
  objects?: ReadonlyMap<string, object>
}

/** Opaque frame returned by {@link traceEnterOp} and consumed by {@link traceSettleOp}. */
export interface OpTraceFrame {
  session: OpTraceSession
  nested: boolean
  event?: OpTraceEvent
  settled: boolean
}

/**
 * Activate an op trace session. The returned disposer restores the previous
 * session (undefined when none was active).
 *
 * @param sink - receiver for each recorded op event.
 * @param captureObjects - when true, keep a `handleId → runtime object` table
 *   on the returned disposer (`.objects`) for hosts that need the live values
 *   behind trace handles after execution.
 * @returns a disposer to call in `finally`.
 */
export function startOpTrace(sink: (ev: OpTraceEvent, ctx?: OpTraceContext) => void, captureObjects = false): OpTraceDisposer {
  const st = getRuntimeState()
  const prev = st.opTrace
  const session: OpTraceSession = {
    sink,
    seq: 0,
    depth: 0,
    handles: new WeakMap(),
    kinds: new WeakMap(),
    nextHandle: 1,
    ...(captureObjects ? { objects: new Map<string, object>() } : {}),
  }
  st.opTrace = session
  const stop: OpTraceDisposer = () => {
    if (st.opTrace === session) st.opTrace = prev
  }
  if (session.objects) stop.objects = session.objects
  return stop
}

/** Shape identity guard (same `created` WeakSet as `shape.ts#isShape`, inlined to keep op-trace a leaf). */
function isShapeLike(v: object): boolean {
  return getRuntimeState().created.has(v) || isMeshShape(v)
}

function handleKindOf(obj: object): string {
  try {
    if (isSketchBuilder(obj)) return 'builder'
    if (isShapeLike(obj)) return getShapeKind(obj)
  } catch {
    // Kind is diagnostic only — a probe failure must not break tracing.
  }
  return 'object'
}

function refOf(session: OpTraceSession, obj: object): OpTraceRef {
  let id = session.handles.get(obj)
  if (id === undefined) {
    id = `h${session.nextHandle++}`
    session.handles.set(obj, id)
    session.kinds.set(obj, handleKindOf(obj))
    session.objects?.set(id, obj)
  }
  return { $h: id, kind: session.kinds.get(obj) ?? 'object' }
}

function ctorName(v: object): string {
  const p = Object.getPrototypeOf(v) as { constructor?: { name?: unknown } } | null
  const n = p?.constructor?.name
  return typeof n === 'string' && n.length > 0 ? n : 'object'
}

/**
 * Convert a runtime value into a JSON-safe trace value.
 *
 * Geometry objects become handle refs; arrays / plain records recurse; values
 * that cannot be represented throw `E_TRACE_UNSERIALIZABLE`.
 *
 * @param session - active trace session (handle table).
 * @param value - value to serialize.
 * @param path - diagnostic path (op + arg location) for error messages.
 * @param seen - cycle guard set.
 * @returns the serialized value.
 */
export function serializeTraceValue(
  session: OpTraceSession,
  value: unknown,
  path: string,
  seen: Set<object> = new Set(),
): unknown {
  if (value === null) return null
  const t = typeof value
  if (t === 'string' || t === 'boolean') return value
  if (t === 'number') return Number.isFinite(value) ? value : String(value)
  if (t === 'undefined') return undefined
  if (t === 'function' || t === 'symbol' || t === 'bigint') {
    throw new Error(`E_TRACE_UNSERIALIZABLE: ${t} value at ${path}`)
  }
  if (t !== 'object') {
    throw new Error(`E_TRACE_UNSERIALIZABLE: unsupported value at ${path}`)
  }
  const obj = value as object
  if (isShapeLike(obj) || isSketchBuilder(obj)) return refOf(session, obj)
  if (seen.has(obj)) throw new Error(`E_TRACE_UNSERIALIZABLE: circular reference at ${path}`)
  seen.add(obj)
  try {
    if (Array.isArray(obj)) {
      return obj.map((el, i) => {
        const s = serializeTraceValue(session, el, `${path}[${i}]`, seen)
        return s === undefined ? null : s
      })
    }
    const proto = Object.getPrototypeOf(obj) as object | null
    if (proto === Object.prototype || proto === null) {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        const s = serializeTraceValue(session, v, `${path}.${k}`, seen)
        if (s !== undefined) out[k] = s
      }
      return out
    }
    const toJSON = (obj as { toJSON?: unknown }).toJSON
    if (typeof toJSON === 'function') {
      return serializeTraceValue(session, (toJSON as () => unknown).call(obj), path, seen)
    }
    throw new Error(`E_TRACE_UNSERIALIZABLE: cannot serialize ${ctorName(obj)} instance at ${path}`)
  } finally {
    seen.delete(obj)
  }
}

/**
 * Enter an op call for tracing. Returns `undefined` when no trace session is
 * active (zero-overhead path) or a frame otherwise (nested frames carry
 * `nested: true` and emit nothing).
 *
 * @param op - op name (metadata name).
 * @param args - normalized evaluated arguments (post slot-map boxing).
 * @returns the frame to pass to {@link traceSettleOp}, or undefined.
 */
export function traceEnterOp(op: string, args: readonly unknown[]): OpTraceFrame | undefined {
  const session = getRuntimeState().opTrace
  if (!session) return undefined
  session.depth += 1
  if (session.depth > 1) return { session, nested: true, settled: false }
  const anchor = getCurrentStmt()
  const m = anchor ? /^s(\d+)$/.exec(anchor.id) : null
  const line = m ? Number(m[1]) : undefined
  // Ops declared without a metadata name carry '<anon>' (and are normally
// resolved via the public-name registry before reaching here); the statement's
// source callee is only a last-resort fallback for standalone calls.
  const effOp = (op === '<anon>' || op.length === 0) && anchor?.callee ? anchor.callee : op
  const event: OpTraceEvent = {
    seq: ++session.seq,
    op: effOp,
    ...(anchor?.callee ? { callee: anchor.callee } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(anchor ? { stmtId: anchor.id } : {}),
    ...(anchor && anchor.outputs.length > 0 ? { outputs: [...anchor.outputs] } : {}),
    args: [],
  }
  const frame: OpTraceFrame = { session, nested: false, event, settled: false }
  // Serialize args only for recorded (outermost) events. A serialization
  // failure is a hard error (plan: never silently drop an unrepresentable arg).
  event.args = args.map((a, i) => {
    const s = serializeTraceValue(session, a, `${effOp}.args[${i}]`)
    return s === undefined ? null : s
  })
  return frame
}

/**
 * Settle a traced op call (success or failure) and emit its event.
 * Idempotent per frame; nested frames only decrement the depth counter.
 *
 * @param frame - frame from {@link traceEnterOp} (may be undefined).
 * @param product - the op's wrapped product on success (ignored when error given).
 * @param error - the thrown error, when the op failed.
 */
export function traceSettleOp(frame: OpTraceFrame | undefined, product?: unknown, error?: unknown): void {
  if (!frame || frame.settled) return
  frame.settled = true
  frame.session.depth = Math.max(0, frame.session.depth - 1)
  if (frame.nested || !frame.event) return
  if (error !== undefined) {
    frame.event.error = error instanceof Error ? error.message : String(error)
  } else {
    const s = serializeTraceValue(frame.session, product, `${frame.event.op}.out`)
    if (s !== undefined) frame.event.out = s
  }
  frame.session.sink(frame.event, frame.session.objects ? { objects: frame.session.objects } : undefined)
}

/**
 * Assign / look up the trace handle id of a runtime object (used by hosts that
 * need the handle table after tracing, e.g. PortIR checks).
 *
 * @param session - trace session.
 * @param obj - runtime object.
 * @returns the handle id (`hN`).
 */
export function handleIdOf(session: OpTraceSession, obj: object): string {
  return refOf(session, obj).$h
}

function isThenable(v: unknown): v is PromiseLike<unknown> {
  return (typeof v === 'object' || typeof v === 'function') && v !== null && typeof (v as { then?: unknown }).then === 'function'
}

function serializeEventArg(session: OpTraceSession, value: unknown, path: string): unknown {
  const s = serializeTraceValue(session, value, path)
  return s === undefined ? null : s
}

function traceAnchorFields(): Pick<OpTraceEvent, 'line' | 'stmtId' | 'outputs'> {
  const anchor = getCurrentStmt()
  const fields: Pick<OpTraceEvent, 'line' | 'stmtId' | 'outputs'> = {}
  const m = anchor ? /^s(\d+)$/.exec(anchor.id) : null
  if (m) fields.line = Number(m[1])
  if (anchor) {
    fields.stmtId = anchor.id
    if (anchor.outputs.length > 0) fields.outputs = [...anchor.outputs]
  }
  return fields
}

function activeExtraSession(): OpTraceSession | undefined {
  const session = getRuntimeState().opTrace
  if (!session || session.depth > 0) return undefined
  return session
}

/** Opaque frame for a traced receiver method call. */
export interface OpTraceMethodFrame {
  session: OpTraceSession
  event: OpTraceEvent
  settled: boolean
}

/**
 * Enter a receiver method call for tracing. Returns undefined when no trace is
 * active or the call happens inside a traced op implementation.
 *
 * @param receiver - receiver object (Shape / sketch builder).
 * @param method - method name.
 * @param args - evaluated call arguments.
 * @returns frame to settle with {@link traceMethodSettle}.
 */
export function traceMethodEnter(
  receiver: object,
  method: string,
  args: readonly unknown[],
): OpTraceMethodFrame | undefined {
  const session = activeExtraSession()
  if (!session) return undefined
  const recvRef = serializeEventArg(session, receiver, `${method}.receiver`)
  const event: OpTraceEvent = {
    seq: ++session.seq,
    kind: 'method',
    op: method,
    ...(recvRef !== null && typeof recvRef === 'object' ? { receiver: recvRef as OpTraceRef } : {}),
    ...traceAnchorFields(),
    args: args.map((a, i) => serializeEventArg(session, a, `${method}.args[${i}]`)),
  }
  // Keep method events lean: outputs belongs to the statement, not the method.
  delete event.outputs
  return { session, event, settled: false }
}

/**
 * Settle a traced method call and emit its event (idempotent).
 *
 * @param frame - frame from {@link traceMethodEnter}.
 * @param result - synchronous return value (ignored when thenable or error given).
 * @param error - thrown error, when the call failed.
 */
export function traceMethodSettle(frame: OpTraceMethodFrame | undefined, result?: unknown, error?: unknown): void {
  if (!frame || frame.settled) return
  frame.settled = true
  if (error !== undefined) {
    frame.event.error = error instanceof Error ? error.message : String(error)
  } else if (result !== undefined && !isThenable(result)) {
    const out = serializeTraceValue(frame.session, result, `${frame.event.op}.out`)
    if (out !== undefined) frame.event.out = out
  }
  frame.session.sink(frame.event, frame.session.objects ? { objects: frame.session.objects } : undefined)
}

/**
 * Trace a receiver method call (`shape.setColor(...)`, `sketch.rect(...)`, …).
 * No-op when no trace session is active or while inside a traced op call.
 * Thenable results are recorded without `out` (the call itself is still visible).
 *
 * @param receiver - receiver object (Shape / sketch builder).
 * @param method - method name.
 * @param args - evaluated call arguments.
 * @param result - synchronous return value (ignored when thenable or error given).
 * @param error - thrown error, when the call failed.
 */
export function traceMethod(
  receiver: object,
  method: string,
  args: readonly unknown[],
  result?: unknown,
  error?: unknown,
): void {
  const frame = traceMethodEnter(receiver, method, args)
  traceMethodSettle(frame, result, error)
}

function emitQueryEvent(
  session: OpTraceSession,
  op: string,
  args: readonly unknown[],
  value: unknown,
  error?: unknown,
): void {
  const event: OpTraceEvent = {
    seq: ++session.seq,
    kind: 'query',
    op,
    ...traceAnchorFields(),
    args: args.map((a, i) => serializeEventArg(session, a, `${op}.args[${i}]`)),
  }
  if (error !== undefined) {
    event.error = error instanceof Error ? error.message : String(error)
  } else {
    const v = serializeTraceValue(session, value, `${op}.value`)
    if (v !== undefined) event.value = v
  }
  session.sink(event, session.objects ? { objects: session.objects } : undefined)
}

/**
 * Trace a query function call (`bboxMax`, `volume`, `shapeInfo`, …).
 * Async query functions are settled when their promise resolves (recorded only
 * while the same trace session is still active). Returns nothing; callers keep
 * the original return value.
 *
 * @param op - public query name.
 * @param args - evaluated call arguments.
 * @param result - sync result or promise returned by the query.
 * @param error - thrown error, when the query failed synchronously.
 */
export function traceQuery(op: string, args: readonly unknown[], result?: unknown, error?: unknown): void {
  const session = activeExtraSession()
  if (!session) return
  if (error !== undefined) {
    emitQueryEvent(session, op, args, undefined, error)
    return
  }
  if (isThenable(result)) {
    const ctx = getActiveExecutionContext()
    Promise.resolve(result).then(
      (v) => {
        const run = (): void => { if (getRuntimeState().opTrace === session) emitQueryEvent(session, op, args, v) }
        if (ctx) withExecutionContext(ctx, run)
        else run()
      },
      (err) => {
        const run = (): void => { if (getRuntimeState().opTrace === session) emitQueryEvent(session, op, args, undefined, err) }
        if (ctx) withExecutionContext(ctx, run)
        else run()
      },
    )
    return
  }
  emitQueryEvent(session, op, args, result)
}

/**
 * Trace a script-level keep directive (`a.keep()` / `a.keepHidden()` / `a.hide()`).
 *
 * @param verb - directive name.
 * @param target - variable name written in the script.
 * @param value - runtime value of the target variable (shape ref when geometry).
 */
export function traceKeep(verb: string, target: string, value?: unknown): void {
  const session = activeExtraSession()
  if (!session) return
  const arg = value !== undefined
    ? serializeEventArg(session, value, `${verb}.args[0]`)
    : target
  const event: OpTraceEvent = {
    seq: ++session.seq,
    kind: 'keep',
    op: verb,
    ...traceAnchorFields(),
    args: [arg],
  }
  delete event.outputs
  if (value !== undefined && typeof value === 'object') {
    const recv = serializeEventArg(session, value, `${verb}.receiver`)
    if (recv !== null && typeof recv === 'object') event.receiver = recv as OpTraceRef
  }
  session.sink(event, session.objects ? { objects: session.objects } : undefined)
}

/**
 * Trace a plain-JS platform op that is not wrapped by `defineOp` (e.g.
 * `cad.compound`): emits a normal `kind: 'op'` event with serialized args /
 * product (shape args become handle refs). Skipped while another op frame is
 * active so nested calls never duplicate or reorder events.
 *
 * @param op - op name (e.g. `compound`).
 * @param args - evaluated arguments to serialize.
 * @param product - returned value on success.
 * @param error - thrown error, when the call failed.
 */
export function traceOpEvent(op: string, args: readonly unknown[], product?: unknown, error?: unknown): void {
  const session = activeExtraSession()
  if (!session) return
  const event: OpTraceEvent = {
    seq: ++session.seq,
    kind: 'op',
    op,
    ...traceAnchorFields(),
    args: args.map((a, i) => serializeEventArg(session, a, `${op}.args[${i}]`)),
  }
  if (error !== undefined) {
    event.error = error instanceof Error ? error.message : String(error)
  } else {
    const s = serializeTraceValue(session, product, `${op}.out`)
    if (s !== undefined) event.out = s
  }
  session.sink(event, session.objects ? { objects: session.objects } : undefined)
}