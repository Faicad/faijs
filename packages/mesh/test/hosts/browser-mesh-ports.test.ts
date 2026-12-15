/**
 * `createBrowserMeshPorts` 测试 — 网格侧端口装配（方案 api-split-brep-mesh §6.5）。
 *
 * 断言 core 不再构造 csg/sdf，网格端口由本包提供；两者合并后 `createRuntime`
 * 才有保留绑定 `cad_mesh`。
 */

import { describe, it, expect, vi } from 'vitest'
import { createBrowserMeshPorts } from '../../src/browser'
import { createNodeMeshPorts } from '../../src/node'
import { InlineCsgBackend } from '../../src/hosts/inline-csg-backend'
import { InlineSdfBackend } from '../../src/hosts/inline-sdf-backend'
import type { CsgBackend, SdfBackend } from '@faicad/faijs/cad-runtime/ports'

describe('createBrowserMeshPorts', () => {
  it('assembles csg / sdf / meshNamespace', async () => {
    const ports = await createBrowserMeshPorts()
    expect(ports.csg).toBeDefined()
    expect(ports.sdf).toBeDefined()
    expect(ports.meshNamespace).toBeDefined()
  })

  it('defaults to the inline backends in an environment without Worker (Node)', async () => {
    const ports = await createBrowserMeshPorts()
    expect(ports.csg).toBeInstanceOf(InlineCsgBackend)
    expect(ports.sdf).toBeInstanceOf(InlineSdfBackend)
  })

  it('useWorker:false forces the inline backends', async () => {
    const ports = await createBrowserMeshPorts({ useWorker: false })
    expect(ports.csg).toBeInstanceOf(InlineCsgBackend)
    expect(ports.sdf).toBeInstanceOf(InlineSdfBackend)
  })

  it('useWorker:true without a Worker environment throws', async () => {
    await expect(createBrowserMeshPorts({ useWorker: true })).rejects.toThrow(/Web Worker/)
  })

  it('allows injecting custom csg / sdf backends', async () => {
    const customCsg: CsgBackend = {
      boolean: vi.fn(),
      splitPlane: vi.fn(),
      splitDovetail: vi.fn(),
      splitDowel: vi.fn(),
      splitStraightTenon: vi.fn(),
    }
    const customSdf: SdfBackend = { runSdf: vi.fn() }
    const ports = await createBrowserMeshPorts({ csg: customCsg, sdf: customSdf })
    expect(ports.csg).toBe(customCsg)
    expect(ports.sdf).toBe(customSdf)
  })
})

describe('createNodeMeshPorts', () => {
  it('assembles the inline backends plus meshNamespace', () => {
    const ports = createNodeMeshPorts()
    expect(ports.csg).toBeInstanceOf(InlineCsgBackend)
    expect(ports.sdf).toBeInstanceOf(InlineSdfBackend)
    expect(ports.meshNamespace).toBeDefined()
  })
})