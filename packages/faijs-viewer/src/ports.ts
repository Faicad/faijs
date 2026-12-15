/**
 * Viewer-side HostPorts assembly.
 *
 * Real-world scripts (AI-generated or STEP-reconstruction ones) routinely end
 * in a script-face export statement (`cad.exportStep(part)` / `cad.exportStl` /
 * `cad.exportBrep` / `cad.export3mf`). On the default browser ports those ops
 * throw `E_HOST_UNSUPPORTED`, which aborts the whole load and loses an
 * otherwise perfectly renderable model.
 *
 * The viewer is a pure render host: it has no filesystem channel and never
 * writes files. Declaring `scriptExportPolicy: 'noop'` lets those ops
 * short-circuit to a no-op at the host gate — no payload read, no
 * serialization, no bytes; the statement simply passes. The security property
 * the core gate protects ("who decides where to write files") is unaffected:
 * a host without a write channel cannot turn a skipped export into a write.
 * The `hostEnv` stays honestly `'browser'`. Model computation otherwise runs
 * unchanged.
 */
import type { HostPorts } from '@faicad/faijs/browser'

/**
 * Declares `scriptExportPolicy: 'noop'` on the given ports.
 *
 * Pure render hosts have no filesystem channel, so script-face export
 * statements are mere trailing statements: the core host gate short-circuits
 * them to a no-op instead of aborting the whole load. `hostEnv` is left
 * untouched (stays honestly `'browser'`).
 *
 * @param ports - HostPorts assembled by the viewer.
 * @returns A shallow copy of `ports` with `scriptExportPolicy: 'noop'`.
 */
export function withScriptExportsAsNoop(ports: HostPorts): HostPorts {
  return { ...ports, scriptExportPolicy: 'noop' }
}
