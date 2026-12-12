# Agent Note: GC-driven native handle lifetime behind the `nativeLifetime` flag

Status: implemented

English | [中文](2026-12-12-native-handle-lifetime-gc-driven.zh.md)

## Problem

The CAD runtime frees a kernel (native) shape handle when the variable holding it is overwritten, using the name registries (`solidCache`, `meshSolidRegistry`) as a proxy for "is any JS wrapper still reachable". That proxy is incomplete. A shape that escapes into a structure the registries do not index — an array element whose `push` result is assigned, a nested object, a closure — is really freed while a wrapper still points at it, and the next op reads a dangling handle (`INVALID_SHAPE_ID` on the occt engine, `not a live solid id` on the smlib engine). Whether a script is correct depends on how a line happens to be written: `xs.push(a)` survives only because a bare member call triggers a receiver write-back that pins the element; `let n = xs.push(a)` does not. On the smlib engine the same class of bug exists in three places (statement-scope release, drain, end-of-round sweep), each deciding "escaped or not" from a registry view.

## Decision

Keep the release orchestration in the CAD runtime, but change what triggers a release: from "a variable slot was overwritten" to "the last JS wrapper became unreachable". This ships behind a per-runtime option, `nativeLifetime: 'eager' | 'gc'`, defaulting to `'eager'`.

1. **One RefBox per native object.** A shape's identity slot claims a small `NativeRef { handle, disposed, holds? }` when the handle is attached (`attachBrep`, the single write site). Every wrapper of the same handle shares it, so the JS collector performs "last reference releases" with no hand-written count table. `slot.solid` stays a plain mirror; read paths are unchanged.
2. **Release from a `FinalizationRegistry` keyed by id.** The registry is instantiated per runtime. Each finalizer first checks that the index entry still carries its own id, so a late callback for a dead RefBox cannot free a live object that reused the handle number. The index from handle to RefBox is weak (`Map<number, WeakRef>` for numeric handles, `WeakMap` for object handles): a strong index would keep every RefBox reachable and silently turn the mode into "never release".
3. **Overwrite no longer frees.** In `'gc'` mode `setSolidAndTess` and `releasePartCaches` update the name registries without releasing handles; entries in `hydratedShapes` that no longer match the current handle are dropped, because that cache is a strong reference root. `runtime.dispose()` still releases everything deterministically, then closes the registry so no queued callback can touch the kernel of a newer runtime.
4. **Ownership is explicit for objects without a wrapper.** Handles with a wrapper are owned by their RefBox. Op-internal intermediates keep using the existing scope / drain / sweep release paths, which in `'gc'` mode treat every wrapper-held handle as escaped. smlib compound and wire handles are synthetic (the kernel-side container does not own its members), so the smlib engine implements two optional kernel methods: `__ownedMembers(container)` lets a container's RefBox hold its members, and `__disposeUnwrappedMembers(container, wrapped)` frees member objects that have no wrapper once the container is collected.
5. **Degradation.** Without `FinalizationRegistry` or `WeakRef`, `'gc'` mode releases nothing until an explicit teardown.

## Alternatives considered

- **Extend the shared-handle guard (escape-aware dispose).** Rejected: JS cannot enumerate heap references. Scanning the executor context per statement is O(context) and still misses closures, host-held values and deeper nesting; it moves the boundary of the problem rather than removing it.
- **Do not free on overwrite; free everything at end of statement or end of execution.** Rejected: every loop intermediate then lives until the unified release point, "end of execution" is ambiguous in incremental sessions (append, prefix replay), and failure rollback needs new orchestration state.
- **Make `slot.solid` a getter over the RefBox.** Deferred: it touches about a hundred read sites for no behavioural gain; the mirror plus a single write site gives the same invariant.
- **Add a `runtime.trim()` hint to lower the high-water mark.** Rejected after measurement: `WeakRef.deref()` returns the object until the collector has actually reclaimed it, so no hint path can force a release. The only levers are host-triggered garbage collection and explicit teardown.
- **Flip the default to `'gc'` in this change.** Rejected: the release timing is not under faijs control (see Consequences) and no on-device memory baseline exists yet.

## Consequences

- Default behaviour is unchanged. Scripts opt in with `nativeLifetime: 'gc'`; in that mode both dangling-handle repros (assigned `push` result on either engine, and statement-scope release on smlib) execute successfully and escaped elements stay live.
- **Release timing depends on host allocation.** Measured on node/V8 with the smlib engine: a script producing five shapes per run, re-run 30 times with no other allocation pressure, released nothing — 150 unreachable handles stayed in native memory until about three seconds of allocation pressure let the collector run, after which all 150 were released. Under pressure a single unreachable wrapper is released in roughly 90–220 ms. Native memory is not visible to JS heap accounting, so the high-water mark in `'gc'` mode is "native objects that died between two JS collections".
- The default must not be flipped until the host can trigger a garbage collection itself (no standard entry point on the iOS JavaScriptCore engine) and an on-device memory baseline is within budget. Host monitoring that reads `solidCache.size` as a memory proxy must switch to live-handle counts plus host-side memory.
- The "stale previous handle × allocator address reuse" failure class is removed only for the overwrite path. Explicit teardown and the intermediate-management paths still delete eagerly.
- Verified with 14 new tests across the occt and smlib engines (dangling repros, container ownership, dispose, finalizer timing), the existing handle-reclaim and engine-switch suites, typecheck, lint and the CI script. An on-device (iOS) run of the same probes is still outstanding.
