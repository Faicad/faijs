/**
 * op-trace — read-only op-level call trace (M1 of the faijs → third-party CAD
 * macro export plan, `faijs-fusion/docs/2026-12-19-faijs-to-cad-python-macro-export-plan.md`).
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

import { getCurrentStmt, getRuntimeState } from './runtime-state'
import { isShape } from './shape'
import { getShapeKind } from './shape-kind'
import { isSketchBuilder } from './sketch/builder'
import { isMeshShape } from './shape/types'

/** Handle reference inside a trace event / PortIR (`{ "$h": "h1", "kind": "solid" }`). */
export interface OpTraceRef {
  $h: string
  kind?: string
}

/** One traced op call (outermost call of a statement / TS call). */
export interface OpTraceEvent {
  /** 1-based monotonic sequence within the trace session. */
  seq: number
  /** Op metadata name (e.g. `box`, `extrude`, `createSketch`). */
  op: string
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
  /** Error message when the op threw. */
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

/** Active trace session (one per execution; stored on runtime state). */
export interface OpTraceSession {
  sink: (ev: OpTraceEvent) => void
  seq: number
  depth: number
  handles: WeakMap<object, string>
  kinds: WeakMap<object, string>
  nextHandle: number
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
 * @returns a disposer to call in `finally`.
 */
export function startOpTrace(sink: (ev: OpTraceEvent) => void): () => void {
  const st = getRuntimeState()
  const prev = st.opTrace
  const session: OpTraceSession = {
    sink,
    seq: 0,
    depth: 0,
    handles: new WeakMap(),
    kinds: new WeakMap(),
    nextHandle: 1,
  }
  st.opTrace = session
  return () => {
    if (st.opTrace === session) st.opTrace = prev
  }
}

/** Structural guard for mesh-shaped records (positions + indices). */
function isShapeLike(v: object): boolean {
  return isShape(v) || isMeshShape(v)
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
  frame.session.sink(frame.event)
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