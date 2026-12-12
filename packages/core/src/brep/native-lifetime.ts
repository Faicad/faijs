/**
 * native-lifetime — GC-driven lifetime for BREP handles (RefBox + FinalizationRegistry).
 *
 * This module takes no part in the default mode (`'eager'`): handles are released by the
 * cad-runtime from a registry view at once (variable-slot overwrite / cache eviction /
 * dispose), byte-for-byte as before this module existed.
 *
 * In `'gc'` mode the invariant becomes: **a native object is alive ⇔ at least one JS wrapper
 * is reachable (or it has not been torn down explicitly yet)**. The release timing is left to
 * the JS GC instead of the "variable slot overwritten" heuristic — references that escaped
 * into structures the registries (solidCache / meshSolidRegistry) do not index (array
 * elements, nested objects, closures) are no longer freed into dangling handles.
 *
 * Structure:
 * - One {@link NativeRef} (RefBox) per **native object** (handle). Every wrapper of one handle
 *   shares the same RefBox through {@link NativeLifetime.adopt}: wrapper reachable => identity
 *   slot reachable => RefBox reachable => the handle is not released. The RefBox is held only
 *   by identity slots, so the JS GC performs "the last reference releases" — no hand-written
 *   count table.
 * - The `FinalizationRegistry` targets the RefBox and registers once per handle; the held
 *   value only carries `{ id, handle, kernel }` and never references the target (a standard
 *   requirement).
 * - **Weak index** (handle -> `WeakRef<NativeRef>`): `adopt` uses it to find the existing
 *   RefBox of a handle. The index must be weak — a strong index would keep every RefBox
 *   reachable forever, the finalizer would never run, and the whole design would silently
 *   degenerate into "never release". Each RefBox carries a monotonically increasing `id`: a
 *   finalizer releases only while the index entry is still its own (`id` equal), so a late
 *   callback for a dead RefBox cannot free a new object that reused the same handle number.
 *
 * Environments without `FinalizationRegistry` / `WeakRef`: `'gc'` mode degrades to "no
 * release until explicit teardown" (`adopt` returns undefined and registers nothing) — the
 * same correctness, with the memory profile of releasing everything at teardown.
 */

import type { BrepEngineApi } from './engine/primitives'
import type { BrepHandle } from './engine/types'

/** Native handle lifetime mode. */
export type NativeLifetimeMode = 'eager' | 'gc'

/**
 * RefBox: a native object's liveness token on the JS side. Held by the Shape identity slot;
 * only after the last wrapper holding it is unreachable may the RefBox be collected.
 */
export interface NativeRef {
  /** The kernel handle this RefBox stands for. */
  readonly handle: BrepHandle
  /** Set by an explicit teardown (`NativeLifetime.release`); keeps the finalizer idempotent. */
  disposed: boolean
  /**
   * Holding edges: other RefBoxes that must stay alive while this handle is alive (members of
   * a synthetic container — for engines where the container itself does not own its members'
   * kernel objects; established by {@link NativeLifetime.adopt}). Undefined when there are none.
   */
  holds?: NativeRef[]
}

/** Held value of a finalizer: it must never reference the target (RefBox). */
interface FinalizerToken {
  id: number
  handle: BrepHandle
  kernel: BrepEngineApi
}

interface IndexEntry {
  id: number
  ref: WeakRef<NativeRef>
}

/** Notification after a handle has been collected by the GC (the host withdraws name-registry entries keyed by the bare handle). */
export type NativeCollectedHook = (handle: BrepHandle) => void

/**
 * Releases one kernel handle: a real delete on GC-less engines (`disposeHandle`), otherwise
 * reference semantics (`release`).
 * @param kernel - Kernel that owns the handle and performs the release.
 * @param handle - Kernel handle to release.
 */
export function releaseKernelHandle(kernel: BrepEngineApi, handle: BrepHandle): void {
  if (kernel.disposeHandle) kernel.disposeHandle(handle)
  else kernel.release(handle)
}

/**
 * The handle liveness registry of one cad-runtime instance.
 *
 * Instance-scoped (one per runtime, never shared across runtimes): after `close()` no
 * finalizer touches a kernel any more — when a host disposes the old project's runtime and
 * creates a new one, a late callback of the old runtime can never release a live object of
 * the new project that happens to reuse the same handle number.
 */
export class NativeLifetime {
  /** Lifetime mode this registry was created for (`'eager'` or `'gc'`). */
  readonly mode: NativeLifetimeMode
  private registry: FinalizationRegistry<FinalizerToken> | null = null
  private readonly byNumber = new Map<number, IndexEntry>()
  private readonly byObject = new WeakMap<object, IndexEntry>()
  private nextId = 1
  private closed = false
  /**
   * Numeric handles that are "held by a wrapper" (the statement-scope release / end-of-round
   * sweep of GC-less engines use it to exclude wrapped handles from "release because it did
   * not escape"). Numbers only; it holds no object.
   */
  private readonly wrapped = new Set<number>()

  constructor(mode: NativeLifetimeMode) {
    this.mode = mode
  }

  /** Whether the environment has the prerequisites for GC-driven lifetime (FinalizationRegistry + WeakRef). */
  static get supported(): boolean {
    return typeof FinalizationRegistry !== 'undefined' && typeof WeakRef !== 'undefined'
  }

  /** Whether this registry is actually working (`'gc'` mode on a supporting environment). */
  get active(): boolean {
    return this.mode === 'gc' && !this.closed && NativeLifetime.supported
  }

  /**
   * Looks up (or creates) the RefBox of a handle. Called the first time a handle is held by a
   * Shape wrapper; later wrappers of the same handle reuse the existing RefBox. Returns
   * undefined outside the `'gc'` mode or on an unsupported environment.
   * @param handle - Kernel handle just attached to the identity slot.
   * @param kernel - Kernel that produced the handle (the finalizer releases against the right kernel instance).
   * @returns The handle's RefBox, or undefined when it is not registered.
   */
  adopt(handle: BrepHandle | undefined, kernel: BrepEngineApi | null): NativeRef | undefined {
    if (!this.active || !this.registry) return undefined
    if (handle === undefined || handle === null || kernel === null) return undefined
    let entry = this.lookup(handle)
    let ref = entry?.ref.deref()
    if (!ref || ref.disposed) {
      // No entry, or the entry points at a RefBox that is dead but whose finalizer has not run
      // yet: use a fresh RefBox. The old entry is left for the old finalizer to discard after
      // the id comparison; it is simply overwritten here.
      ref = { handle, disposed: false }
      entry = { id: this.nextId++, ref: new WeakRef(ref) }
      this.store(handle, entry)
      this.registry.register(ref, { id: entry.id, handle, kernel })
      if (typeof handle === 'number') this.wrapped.add(handle)
      // Synthetic container (an engine where the container does not own its members' kernel
      // objects): members that already have a RefBox are held by this container — container
      // wrapper alive => member RefBox alive => member not released. Members without a RefBox
      // (op-internal intermediates) get no holding edge here; they are kept alive by the
      // statement-scope / end-of-round sweep closure and released through
      // `__disposeUnwrappedMembers` once the container is collected.
      const members = kernel.__ownedMembers?.(handle)
      if (members) {
        for (const member of members) {
          const memberRef = this.lookup(member)?.ref.deref()
          if (memberRef && !memberRef.disposed) (ref.holds ??= []).push(memberRef)
        }
      }
    }
    return ref
  }

  /**
   * Explicit teardown: marks the RefBox as released, unregisters its finalizer, then releases
   * the kernel object.
   * @param handle - Kernel handle to release.
   * @param kernel - Kernel that performs the release.
   */
  release(handle: BrepHandle, kernel: BrepEngineApi): void {
    const entry = this.lookup(handle)
    if (entry) {
      const ref = entry.ref.deref()
      if (ref) {
        ref.disposed = true
        this.registry?.unregister(ref)
      }
      this.drop(handle, entry)
    }
    releaseKernelHandle(kernel, handle)
  }

  /**
   * Numeric handles currently held by a wrapper (or whose RefBox is dead with its finalizer
   * still pending).
   * @returns The set of wrapper-held numeric handles (numbers only; it holds no object).
   */
  wrappedHandles(): ReadonlySet<number> {
    return this.wrapped
  }

  /**
   * All handles that are still alive (RefBox reachable) — for enumeration at teardown.
   * @returns Every numeric handle whose RefBox is still reachable and not disposed.
   */
  liveHandles(): BrepHandle[] {
    const out: BrepHandle[] = []
    for (const [n, entry] of this.byNumber) {
      const ref = entry.ref.deref()
      if (ref && !ref.disposed) out.push(n as BrepHandle)
    }
    // Object-shaped handles cannot be enumerated (WeakMap); on the teardown path they are
    // covered by the name registries such as solidCache.
    return out
  }

  /**
   * Closes the registry: unregisters every finalizer and clears the index. No already-queued
   * callback touches a kernel afterwards.
   */
  close(): void {
    this.closed = true
    // `close()` unregisters every target and discards queued callbacks; some TS lib versions
    // do not list this member, hence the structural call. When the runtime lacks close, the
    // `closed` flag above guarantees callbacks no longer touch the kernel.
    ;(this.registry as unknown as { close?: () => void } | null)?.close?.()
    this.registry = null
    this.byNumber.clear()
    this.wrapped.clear()
  }

  private lookup(handle: BrepHandle): IndexEntry | undefined {
    return typeof handle === 'number' ? this.byNumber.get(handle) : this.byObject.get(handle as object)
  }

  private store(handle: BrepHandle, entry: IndexEntry): void {
    if (typeof handle === 'number') this.byNumber.set(handle, entry)
    else this.byObject.set(handle as object, entry)
  }

  private drop(handle: BrepHandle, entry: IndexEntry): void {
    if (typeof handle === 'number') {
      if (this.byNumber.get(handle) === entry) this.byNumber.delete(handle)
      this.wrapped.delete(handle)
    } else {
      if (this.byObject.get(handle as object) === entry) this.byObject.delete(handle as object)
    }
  }

  private ensureRegistry(onCollected: NativeCollectedHook): void {
    if (this.registry) return
    this.registry = new FinalizationRegistry<FinalizerToken>((token) => {
      // Only handle callbacks whose index entry is still their own: when the entry has been
      // overwritten by a new RefBox (handle number reuse) or withdrawn by an explicit
      // release, this callback is a late stale signal and is discarded.
      const entry = this.lookup(token.handle)
      if (!entry || entry.id !== token.id) return
      this.drop(token.handle, entry)
      // No kernel access after close(): the handle number of this old runtime may already be
      // reused by a live object of a new runtime.
      if (this.closed) return
      // An exception thrown inside a finalizer callback becomes an uncaught exception (a
      // process-level consequence), far worse than one failed release — it is not swallowed
      // here: printed to stderr as-is so the problem stays visible.
      try {
        onCollected(token.handle)
        releaseKernelHandle(token.kernel, token.handle)
        // Synthetic containers (wire / compound) of GC-less engines are not kernel objects
        // themselves: members without a wrapper are released together with the container
        // (wrapped members are the responsibility of their own RefBox).
        token.kernel.__disposeUnwrappedMembers?.(token.handle, this.wrapped)
      } catch (err) {
        console.error('[faijs] native handle finalizer failed:', err)
      }
    })
  }

  /**
   * Binds the kernel-facing finalizer channel and activates it. Called once per runtime when
   * it takes possession of a kernel.
   * @param onCollected - Notification after a handle has been collected.
   */
  bind(onCollected: NativeCollectedHook): void {
    if (!this.active) return
    this.ensureRegistry(onCollected)
  }
}
