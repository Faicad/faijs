/**
 * editor-runtime — create a runtime for the integration suite.
 *
 * After the 2026-10-13 merge, `createRuntime(ports)` provides the full cad
 * namespace (platform + sketch + extra) directly. Integration tests no
 * longer need to assemble the cad namespace — they just call
 * `createRuntime`.
 *
 * 2026-12-15 分面（2026-12-15-api-split-brep-mesh）：`createRuntime` 不再接受
 * 执行模式串（auto / brep / mesh）——cad 只有 BREP 一条链，网格面是独立的
 * `cad_mesh` 命名空间（经 `ports.meshNamespace` 注入）。旧的 mode 形参已删除。
 */
import { createRuntime, type CadRuntime } from '@faicad/faijs/cad-runtime/runtime'
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports'
import { createApiNamespace } from '@faicad/faijs/api/api-namespace'
import type { LibNamespace } from '@faicad/faijs/runtime-state'

/**
 * Create a runtime with the full cad namespace (platform + sketch + extra).
 * @param ports - host ports.
 * @returns a runtime carrying the complete cad namespace.
 */
export function createEditorRuntime(ports: HostPorts): CadRuntime {
  return createRuntime(ports)
}

/**
 * Returns the full cad namespace (platform + sketch + extra).
 *
 * Compatibility wrapper: after the merge, `createApiNamespace()` already
 * contains all ops. Tests that used to pass this to `new CadRuntime(…, { cad: … })`
 * can continue using it.
 */
export function createApiNamespaceWithEditorOps(): LibNamespace {
  return createApiNamespace()
}