# Agent Note: Chain-statement expansion service (expandChains) and check() chain warning

Status: implemented

English | [中文](2026-12-06-chain-expansion-service.zh.md)

## Problem

AI-authored faijs models naturally use chained statements (`let box = cad.box(10).fillet(1)`). Both execution backends and `check()` accept them, but a chained statement collapses N modeling steps into one statement: statement-level metadata records a single entry, the intermediate links are invisible, and hosts that address features per statement and refill parameters per (statement, argument path) cannot show or edit the intermediate steps. Hosts therefore need a deterministic, language-level way to expand chains into per-link statements — without changing what the language accepts or what executes.

## Decision

Chained statements stay fully accepted: execution and check acceptance are unchanged, and `check()` only gains a warning (`chained statement (line N): metadata invisible; UI hosts should expandChains`) so hosts learn expansion is available. The expansion itself is a new pure text service in `packages/core/src/lang/expand-chains.ts`, exported from the env-agnostic face: `expandChains(code, opts?)` returning `{ code, expanded, steps }`, plus `findStatementChains(code)` returning the 1-based line numbers that hold statement-position chains.

Expansion rules: parse with acorn (`sourceType: 'module'`, locations); split statement-position chains link by link — intermediate links bind to fresh temps `__c<N>` (conflict-escaping increment), and the final result binds back to the original variable name, which is semantically identical because under chain evaluation order the original variable's value is the chain-tail result; bare chain tails keep discard semantics; semicolons are preserved. A source line holding multiple statements is split one statement per line; gaps that carry comments or blank lines are preserved, pure-whitespace gaps are dropped. The expander's output discipline is one call per line and at most one `;` per line — an internal discipline of the expander, not a language rule. Expansion is idempotent: re-running it on its own output returns `expanded: false` with byte-identical code. Pass-through boundaries return the input unchanged: syntax errors, expression-position chains, computed member calls, multi-declarator declarations, and chains inside function bodies. `packages/core/test/lang/expand-chains.test.ts` pins the transform rules, the output discipline, idempotence, the pass-through boundaries, and expansion equivalence across the vm and interpreter backends (class mocks so structural equality compares own fields).

## Alternatives considered

- **Auto-expansion inside `check()`/execute.** Rejected: silently rewriting author input breaks the check/execute fidelity contract; expansion is a host-side action the host calls explicitly.
- **Per-link metadata registration (sub-statement-granularity naming).** Rejected: deep-water naming-layer changes; the expansion reaches the same host outcome as a pure text transform with zero runtime changes.
- **Same-name rebinding form (`box = box.fillet(1)`).** Rejected: top-level reassignment executes but adds rebinding complexity for hosts and tools; temp plus bind-back is simpler and evaluation-order-identical.
- **Enforcing one-statement-per-line at the language level.** Rejected: the language does not constrain statement layout; only the expander's output follows the discipline, and AI-facing surfaces never mention it.

## Consequences

- Hosts can call `expandChains` on AI-authored code before building feature trees; every expanded link becomes its own statement with an independent statement identity, so per-statement addressing and (statement, path) parameter refill cover the intermediate steps.
- `check()` output gains a warnings entry for statement-position chains; previously accepted code keeps executing identically — no acceptance or execution change ships with this note.
- `ExpandChainsOptions` is a reserved placeholder (an empty interface) so the public signature stays stable for future options.
- A Shape geometric-method face and chain-first AI-facing documentation remain future work; they will carry their own notes when implemented.
