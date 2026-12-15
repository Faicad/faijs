/**
 * `@faicad/faijs-mesh/node` — Node 侧网格端口装配。
 *
 * 用法（方案 2026-12-15-api-split-brep-mesh §6.5）：
 * ```ts
 * import { createNodePorts } from '@faicad/faijs/node'
 * import { createNodeMeshPorts } from '@faicad/faijs-mesh/node'
 * const rt = createRuntime({ ...createNodePorts(), ...createNodeMeshPorts() })
 * ```
 * 不合并 → 纯 BREP 运行时，`cad_mesh` 绑定不存在。
 */

import type { HostPorts } from '@faicad/faijs/cad-runtime/ports'

/** 网格端口：只装网格面需要的那几项，events 等基础端口由 core 侧的宿主装配提供。 */
type MeshPorts = Omit<HostPorts, 'events'>
import { setManifoldWasmUrl, getManifoldWasmUrl, getManifoldModule } from './mesh/manifold-loader'
import { setKnurlTextureLoader } from './mesh/knurl/textureLoader'
import { InlineCsgBackend } from './hosts/inline-csg-backend'
import { InlineSdfBackend } from './hosts/inline-sdf-backend'
import { createMeshNamespace } from './mesh-ns'

/** `createNodeMeshPorts` 的注入选项：只暴露后端替换点，其余端口由 core 宿主提供。 */
export interface CreateNodeMeshPortsOptions {
  /** 注入自定义 CSG 后端（给了就不再用内联后端）。 */
  csg?: MeshPorts['csg']
  /** 注入自定义 SDF 后端（给了就不再用内联后端）。 */
  sdf?: MeshPorts['sdf']
}

/**
 * 装配 Node 侧网格端口（csg / sdf / `meshNamespace`）。
 *
 * Node 没有 Worker 边界：CSG/SDF 都在主线程内联跑（manifold-3d wasm）。
 * @param opts - 自定义后端注入。
 * @returns 可直接 spread 进 `HostPorts` 的网格端口。
 */
export function createNodeMeshPorts(opts?: CreateNodeMeshPortsOptions): MeshPorts {
  return {
    csg: opts?.csg ?? new InlineCsgBackend(),
    sdf: opts?.sdf ?? new InlineSdfBackend(),
    meshNamespace: createMeshNamespace() as unknown as MeshPorts['meshNamespace'],
  }
}

// 外部资源注入点（网格侧）
export { setManifoldWasmUrl, getManifoldWasmUrl, getManifoldModule }
export { setKnurlTextureLoader }
export { InlineCsgBackend, InlineSdfBackend }