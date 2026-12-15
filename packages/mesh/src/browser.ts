/**
 * `@faicad/faijs-mesh/browser` — 浏览器侧网格端口装配。
 *
 * 用法（方案 2026-12-15-api-split-brep-mesh §6.5）：
 * ```ts
 * import { createBrowserPorts } from '@faicad/faijs/browser'
 * import { createBrowserMeshPorts } from '@faicad/faijs-mesh/browser'
 * const rt = createRuntime({ ...await createBrowserPorts(), ...await createBrowserMeshPorts() })
 * ```
 * 不合并 → 纯 BREP 运行时，`cad_mesh` 绑定不存在。
 */

import type { HostPorts } from '@faicad/faijs/cad-runtime/ports'

/** 网格端口：只装网格面需要的那几项，events 等基础端口由 core 侧的宿主装配提供。 */
type MeshPorts = Omit<HostPorts, 'events'>
import { setManifoldWasmUrl, getManifoldWasmUrl } from './mesh/manifold-loader'
import { setKnurlTextureLoader } from './mesh/knurl/textureLoader'
import { WorkerCsgBackend } from './hosts/worker-csg-backend'
import { InlineCsgBackend } from './hosts/inline-csg-backend'
import { WorkerSdfBackend } from './hosts/worker-sdf-backend'
import { InlineSdfBackend } from './hosts/inline-sdf-backend'
import { createMeshNamespace } from './mesh-ns'

/** `createBrowserMeshPorts` 的注入选项：Worker 开关与后端替换点。 */
export interface CreateBrowserMeshPortsOptions {
  /**
   * 是否把 CSG/SDF 计算放进 Worker。缺省看运行环境有没有 `Web Worker`：
   * 有则 Worker 后端，否则内联后端。传 `true` 但环境无 Worker 直接报错。
   */
  useWorker?: boolean
  /** 注入自定义 CSG 后端（给了就不再用缺省装配）。 */
  csg?: MeshPorts['csg']
  /** 注入自定义 SDF 后端（给了就不再用缺省装配）。 */
  sdf?: MeshPorts['sdf']
}

/**
 * 装配浏览器侧网格端口（csg / sdf / `meshNamespace`）。
 * @param opts - Worker 选择与自定义后端。
 * @returns 可直接 spread 进 `HostPorts` 的网格端口。
 * @throws 当 `useWorker: true` 但当前环境没有 Web Worker。
 */
export async function createBrowserMeshPorts(opts?: CreateBrowserMeshPortsOptions): Promise<MeshPorts> {
  const useWorker = opts?.useWorker ?? typeof Worker !== 'undefined'

  let csg = opts?.csg
  if (!csg) {
    if (useWorker) {
      if (typeof Worker === 'undefined') {
        throw new Error('createBrowserMeshPorts: useWorker=true 但当前环境无 Web Worker')
      }
      csg = new WorkerCsgBackend()
    } else {
      csg = new InlineCsgBackend()
    }
  }

  let sdf = opts?.sdf
  if (!sdf) {
    if (useWorker) {
      if (typeof Worker === 'undefined') {
        throw new Error('createBrowserMeshPorts: useWorker=true 但当前环境无 Web Worker')
      }
      sdf = new WorkerSdfBackend()
    } else {
      sdf = new InlineSdfBackend()
    }
  }

  return { csg, sdf, meshNamespace: createMeshNamespace() as unknown as MeshPorts['meshNamespace'] }
}

// 外部资源注入点（网格侧：manifold wasm、knurl 贴图）
export { setManifoldWasmUrl, getManifoldWasmUrl }
export { setKnurlTextureLoader }
export { WorkerCsgBackend, InlineCsgBackend, WorkerSdfBackend, InlineSdfBackend }