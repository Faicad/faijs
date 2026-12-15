/**
 * @vitest-environment node
 *
 * 网格面产物不能走 `cad` 的投影/测量面（方案 2026-12-15-api-split-brep-mesh §6.2）。
 *
 * 这条覆盖原来住在 core 的 `test/node-host/cli.test.ts`（脚本里用
 * `cad_mesh.fromBrep(...)` 造一个只有三角槽的产物，再让 `cliView` 报
 * `E_BREP_ONLY_INPUT`）。分面后 core 的 cli 宿主不再注入 `cad_mesh`，那条脚本
 * 在 core 里连标识符都解析不到，所以覆盖随能力一起搬到本包：这里既有 `cad` 面
 * 又有 `cad_mesh` 面，才造得出「有三角、无 BREP」的输入。
 */

import { describe, it, expect, beforeAll } from 'vitest'
import type { HostPorts } from '@faicad/faijs/cad-runtime/ports'
import { registerOcctBrepEngine } from '@faicad/faijs/brep/engine/adapters/occt'
import { createMeshRuntime } from '../support/mesh-runtime'

function ports(): HostPorts {
  return { events: { emit: () => {} } } as unknown as HostPorts
}

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

describe('cad 面拒绝网格产物：E_BREP_ONLY_INPUT', () => {
  it('projectView(mesh-only) 抛 E_BREP_ONLY_INPUT（实体拓扑不可得）', async () => {
    const rt = createMeshRuntime(ports())
    const result = await rt.execute(`
      const m = cad_mesh.fromBrep(cad.box(10, 10, 10))
      const svg = cad.projectView(m, 'front')
    `)
    expect(result.failedAt).toBeDefined()
    expect(result.failedAt?.message).toMatch(/E_BREP_ONLY_INPUT/)
  }, 120000)

  it('projectSheet(mesh-only) 同样抛 E_BREP_ONLY_INPUT', async () => {
    const rt = createMeshRuntime(ports())
    const result = await rt.execute(`
      const m = cad_mesh.fromBrep(cad.box(10, 10, 10))
      const svg = cad.projectSheet(m, ['front', 'top'])
    `)
    expect(result.failedAt).toBeDefined()
    expect(result.failedAt?.message).toMatch(/E_BREP_ONLY_INPUT/)
  }, 120000)
})