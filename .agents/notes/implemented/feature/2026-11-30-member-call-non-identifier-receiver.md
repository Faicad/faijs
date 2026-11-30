# Agent Note: Accept member calls on non-Identifier receivers (emitCall relaxation + check alignment)

Status: implemented

English | [中文](2026-11-30-member-call-non-identifier-receiver.zh.md)

## Problem

A member call whose receiver is not a plain identifier — `Array.from(x).concat(y)`,
`[a, b].concat(c)`, `getCache().clear()` — passed `check()` (extractMetadata) in
value positions but was rejected by the vm transform pipeline in `emitCall` with
`E_STATEMENT: expected <ns>.<op>(...) or local function call`. The interpreter
backend's `evalCall` already evaluates arbitrary receivers, so the vm transform
was the single rejection point. The result was a check/execute acceptance
divergence: a script could pass dry-run validation and die at execute time.
Downstream transpilers (faijs-sand3d) had to work around it in their emitter by
hoisting multi-segment list concatenations into name-receiver statements
(`let __parts = a.concat(b)`), purely to satisfy this transform restriction.

## Decision

Three aligned changes, so that check and both execution backends accept the same
surface:

1. `emitCall` (direct-executor) gains a branch for `MemberExpression` callees
   with non-computed `Identifier` property and non-`Identifier` object: the
   receiver expression is emitted recursively via `transformArg` (which resolves
   nested ns calls and ctx refs), and the method is invoked on the result as
   `await (<receiver>).<method>(<args>)`. This brings the vm transform to parity
   with the interpreter's existing semantics.
2. `classifyExpression` (metadata-extractor) accepts bare member-call statements
   with non-Identifier receivers as side-effect statements (a method may mutate
   the receiver's internals, same category as `part0.addNote(...)` on a declared
   receiver). No `StatementSummary` is produced (the receiver is not a symbol;
   same precedent as keep declarations). Receiver and arguments are
   reference-checked via `collectExprIdentifiers` (unknown identifiers still
   throw `E_REFERENCE`).
3. The destructuring path in `transformVariable` keeps its `<ns>.<op>`/local-fn
   gate: `const { a } = Array.from(x).concat(...)` stays rejected on both sides
   ("destructuring is only allowed for `<ns>.<op>(...)` or local function
   calls"), preventing the relaxed `emitCall` from opening an execute-loose/
   check-strict hole for an exotic form no producer emits.

Writeback is unaffected: `writebackTarget` returns `undefined` for
non-Identifier receivers (no candidate), and the interpreter mirrors it through
the shared `unit.writes`, so both backends stay observably identical.
`test/cad-runtime/member-call-receiver.test.ts` pins vm/interpreter parity for
let-RHS, op-argument, re-assignment and bare-statement positions, plus
`check()` agreement; the destructuring gate is pinned by existing tests.

## Alternatives considered

- **Keep the restriction and let downstream transpilers hoist forever.**
  Rejected: the hoist exists only to satisfy this transform; it complicates every
  emitter that wants to compose list segments, and the interpreter never needed
  it. The restriction has no security or lineage purpose — the security scanner
  already vets the receiver expression, and no lineage is at stake for a
  discarded or explicitly assigned result.
- **Relax only the executor, leave check rejecting.** Rejected: that inverts the
  divergence (execute-loose / check-strict) and reintroduces the trap in the
  opposite direction for hosts that run `execute` without `check`
  (module-registry executes imported modules directly).
- **Unify check and execute by running the full executor transform inside
  `check()`.** Rejected for this change: it is the broader fix for the whole
  acceptance-mismatch class (multi-declarator `let`, `var`, etc.) but changes
  `check()` latency and error surface for every host; it deserves its own
  proposal rather than riding along on a targeted relaxation.

## Consequences

- `let ys = Array.from(xs).concat([3])`, `let zs = [1].concat(ys)`, op-argument
  and re-assignment positions, and bare side-effect statements with call or
  array-literal receivers now execute on both backends and pass `check()` with
  the same acceptance.
- Computed member calls (`x[k](...)`) and `new`/function-expression callees
  remain rejected, unchanged.
- faijs-sand3d can delete its emitter-side `hoistFlatConcat` workaround once it
  consumes a faijs release carrying this change; until then its emitted
  name-receiver form remains valid (strictly within the already-accepted
  surface).
- The wider check/execute unification (transform-in-check) stays open as a
  separate work item; this note removes only the receiver-shape class of the
  mismatch.
