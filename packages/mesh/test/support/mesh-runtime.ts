/**
 * 网格包测试用的运行时装配：`createRuntime` + 注入 `meshNamespace`。
 *
 * 方案 api-split-brep-mesh §6.5：core 不再内置网格实现，宿主必须把
 * `createMeshNamespace()` 塞进 `HostPorts.meshNamespace`，`cad_mesh` 绑定才会存在。
 * 本文件就是网格包测试扮演的那个宿主角色。
 */

import { createRuntime } from '@faicad/faijs/cad-runtime/runtime'
import type { CadRuntime } from '@faicad/faijs/cad-runtime/runtime'
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports'
import { createMeshNamespace } from '../../src/mesh-ns'

/** 给任意端口补上 `meshNamespace`（已有则保留调用方注入的自定义实现）。 */
export function withMeshNamespace(ports: HostPorts): HostPorts {
  if (ports.meshNamespace) return ports
  return {
    ...ports,
    meshNamespace: createMeshNamespace() as unknown as HostPorts['meshNamespace'],
  }
}

/**
 * 建一个带 `cad_mesh` 绑定的运行时。
 *
 * 第二参数 `mode` 只为兼容老用例的调用形状（`('brep')` 之类）而保留，执行后端由
 * `options.execBackend` 决定——与 core 的 `createEditorRuntime` 同口径。
 * @param ports - 宿主端口（缺 `meshNamespace` 时自动补本包实现）。
 * @param _mode - 旧形状占位，不参与装配。
 * @param options - 透传 `createRuntime` 的选项。
 */
export function createMeshRuntime(
  ports: HostPorts,
  _mode?: unknown,
  options?: { determinism?: 'error' | 'warn' | 'off' },
): CadRuntime {
  return createRuntime(withMeshNamespace(ports), undefined, options)
}