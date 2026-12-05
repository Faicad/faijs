# Agent Note: Await local-function calls inside top-level block statements (hoistBlockText)

Status: implemented

English | [中文](2026-12-05-block-local-fn-await.zh.md)

## Problem

`hoistBlockText`'s free-identifier substitution hoisted local function names
inside top-level block text (`add(` → `__ctx.add(`) without injecting
`await`, so every block-level call to a top-level function resolved to a
pending Promise: assignments leaked the Promise into ctx (poisoning downstream
arithmetic into strings/NaN), bare statement calls silently discarded it, and
nested calls compounded the corruption. The interpreter backend awaits every
call natively (`interp/eval-expr.ts` `evalCall` → `await fn.apply`), so vm was
the only deficient backend. `check()` records top-level blocks read-only
(metadata-extractor `CONTROL_FLOW_TYPES`), so the acceptance face was already
open on both sides — this is a pure vm execution-semantics fix, not an
acceptance change.

## Decision

Add a call-position substitution to `hoistBlockText` between the
declaration-LHS rewrite (①) and the free-reference hoist (②): for local
function names declared before the block — `this.fnParams` keys at transform
time, since the map fills in source order during the transform loop — minus
block-declared shadows (a fresh `blockDeclared` set collected by the existing
acorn walk) and namespace names, rewrite `add(` → `await __ctx.add(`.
Double-prefix and double-await fixups mirror the existing ns-call treatment
(③): `__ctx.__ctx.` normalization plus `await await __ctx.` → `await __ctx.`
for explicitly awaited calls. The shadow exclusion keeps a block-local
`const add = ...` calling the block's own value, not the top-level function.

Block units execute inside `return (async () => { ... })()`
(`exec-backends/vm-backend.ts`), so the injected top-level await is legal.
Nested function bodies inside the block text get the same injection
(consistent with ③): a nested sync arrow calling a local function now fails
loudly at unit compile (SyntaxError → `failedAt`) instead of silently
capturing a Promise — the silent form is exactly the defect this change
removes. `test/cad-runtime/block-local-fn-await.test.ts` pins: value
semantics, vm/interpreter parity, explicit-await dedup, nested calls, bare
statement calls, F1-protected string regions, shadow exclusion, the
nested-arrow loud-failure limit, and `check()` agreement.

## Alternatives considered

- **AST-aware injection that skips nested function bodies
  (`collectFnAwaitEdits` style).** Rejected for this change: it would preserve
  the silent-Promise behavior inside nested arrows (silently wrong), while the
  text-level substitution matches the established block-text mechanism (③ ns
  calls) and fails loudly. A scope-precise block transform remains the v2 path
  for `hoistBlockText` as a whole, not a precondition for closing this defect.
- **Promise-tolerant consumers (teach assignments/callers to unwrap).**
  Rejected: awaiting at the call site is the contract every other call
  position already has (`emitCall`, `collectFnAwaitEdits`); tolerating
  Promises downstream moves the defect around instead of removing it.
- **Align interp to leak Promises too (symmetric breakage).** Rejected:
  interp's native await is the correct baseline; vm aligns to it, not vice
  versa.

## Consequences

- `for (const x of xs) { total = add(total, x) }`, bare statement calls,
  explicitly awaited calls, and nested argument-position calls to top-level
  functions now produce values on the vm backend, identical to the
  interpreter.
- Block-level local-function calls pass arguments raw (positional JS
  semantics) on both backends — the trailing-object named-arg unpacking
  (`emitLocalCallArgs`) applies to top-level statement calls only, unchanged
  by this note.
- A nested sync function body inside a top-level block that calls a top-level
  function now fails at that block unit (loud) instead of capturing Promises
  (silent). This matches the pre-existing block-level ns-call behavior (③);
  the check side still accepts such blocks read-only, so the check/execute
  acceptance for that exotic shape remains divergent in the check-loose
  direction, as it already was for ns calls.
- Downstream emitters that pre-hoisted block-level helper calls into
  top-level temp bindings purely to dodge the Promise leak can drop that
  workaround once they consume a faijs release carrying this change; until
  then their hoisted form remains valid (strictly within the accepted
  surface).
