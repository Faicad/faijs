/**
 * Test support: deterministic handle lifecycle counter (P1-6).
 *
 * Wraps the HostPorts `handleCounter` injection port so tests can assert live
 * handle sets without depending on GC timing.
 */
import type { HandleCounterPort } from '../../src/cad-runtime/ports'

/** Deterministic count probe backed by the injected handle counter port. */
export interface HandleCounterProbe {
  readonly port: HandleCounterPort
  /** Handles currently considered live (allocated and not yet released). */
  readonly live: Set<unknown>
  allocations: number
  releaseEvents: Array<{ handle: unknown; reason: 'explicit' | 'collected' }>
}

/**
 * Creates a handle counter probe usable as `ports.handleCounter`.
 * @returns the probe (contains the port plus live-set assertions helpers).
 */
export function createHandleCounter(): HandleCounterProbe {
  const live = new Set<unknown>()
  const probe: HandleCounterProbe = {
    live,
    allocations: 0,
    releaseEvents: [],
    port: {
      onAllocate(handle: unknown): void {
        probe.allocations++
        live.add(handle)
      },
      onRelease(handle: unknown, reason: 'explicit' | 'collected'): void {
        probe.releaseEvents.push({ handle, reason })
        live.delete(handle)
      },
    },
  }
  return probe
}