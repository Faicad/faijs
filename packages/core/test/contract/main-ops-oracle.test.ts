/**
 * P2-1 / C1：50 主力 op 的解析 oracle + ≥3 变形关系（MR）覆盖测试。
 *
 * 清单单一事实源：`main-ops.manifest.ts`。本文件逐 op 真实执行 cad 脚本，
 * 用解析闭式真值核验体积/面积/质心，再对产物句柄执行清单声明的 MR：
 * MR1 刚体不变性、MR2 等比缩放幂律、MR7 镜像对合（至少 3 项）。
 */

import { describe, it, expect } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { asPartName } from '../../src/identity'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { BrepHandle } from '../../src/brep/engine/types'
import type { Shape } from '../../src/shape/types'
import { CAD_KERNEL_MAP } from '../../src/api/cad-kernel-map'
import { assertAnalyticSolid, v3 } from '../support/geometry-oracle'
import {
  assertBooleanIdempotentCommutative,
  assertMirrorInvolution,
  assertRigidBodyInvariance,
  assertUniformScalePowerLaw,
} from '../support/metamorphic'
import { MAIN_OPS, MAIN_OP_MR_IDS } from './main-ops.manifest'

function hostPorts(): HostPorts {
  return { events: { emit: () => undefined }, hostEnv: 'node' } as HostPorts
}

describe('P2-1 / C1：50 主力 op 清单固化与解析 oracle / MR 覆盖', () => {
  it('清单完整性：恰好 50 个唯一 cad op，全部登记 CAD_KERNEL_MAP，每项 ≥1 oracle + ≥3 MR', () => {
    expect(MAIN_OPS).toHaveLength(50)
    const ops = MAIN_OPS.map((e) => e.op)
    expect(new Set(ops).size, 'op 不得重复').toBe(50)
    const allowedMr = new Set<string>(MAIN_OP_MR_IDS)
    for (const entry of MAIN_OPS) {
      expect(CAD_KERNEL_MAP[entry.op], `${entry.op} 必须在 CAD_KERNEL_MAP 中登记`).toBeDefined()
      expect(entry.script.trim().length, `${entry.op}.script 不能为空`).toBeGreaterThan(0)
      expect(entry.oracle.trim().length, `${entry.op}.oracle 不能为空`).toBeGreaterThan(0)
      expect(entry.mr.length, `${entry.op} 至少 3 项适用 MR`).toBeGreaterThanOrEqual(3)
      expect(new Set(entry.mr).size, `${entry.op}.mr 不得重复`).toBe(entry.mr.length)
      for (const mr of entry.mr) expect(allowedMr.has(mr), `${entry.op} 未登记 MR ${mr}`).toBe(true)
      expect(Number.isFinite(entry.truth.volume), `${entry.op}.truth.volume 必须有限`).toBe(true)
      if (entry.truth.area !== undefined) {
        expect(Number.isFinite(entry.truth.area), `${entry.op}.truth.area 必须有限`).toBe(true)
      }
    }
  })

  for (const entry of MAIN_OPS) {
    it(`${entry.op}：解析 oracle + ${entry.mr.join(' / ')}`, async () => {
      __resetEngineRegistriesForTests()
      await registerOcctBrepEngine()
      const runtime = new CadRuntime(hostPorts(), { cad: createApiNamespaceWithEditorOps() })
      try {
        const result = await runtime.execute(`${entry.script}\npart.keep()`)
        expect(
          result.failedAt,
          `${entry.op} 执行失败：${result.failedAt?.callee}: ${result.failedAt?.message}`,
        ).toBeUndefined()
        const shape = result.outputs.get(asPartName('part')) as unknown as Shape | undefined
        expect(shape, `${entry.op} 未产出 part`).toBeDefined()
        const kernel = getBrepApi()
        const handle = brepOf(shape!) as BrepHandle | undefined
        expect(handle, `${entry.op} 产物无 BREP 句柄`).toBeDefined()

        const actual = {
          volume: kernel.getVolume(handle!),
          area: kernel.getSurfaceArea(handle!),
          centroid: kernel.getCenterOfMass(handle!),
        }
        assertAnalyticSolid(actual, entry.truth, {
          characteristicSize: entry.characteristicSize,
          surfaceKind: entry.surfaceKind,
          label: `${entry.op} (${entry.oracle})`,
        })

        const mrOpts = {
          characteristicSize: entry.characteristicSize,
          surfaceKind: entry.surfaceKind,
        }
        for (const mr of entry.mr) {
          if (mr === 'rigid-body') {
            assertRigidBodyInvariance(
              kernel,
              handle!,
              {
                angleRad: 0.7,
                axisDirection: v3(1, 2, 3),
                axisPoint: v3(4, -2, 3),
                translation: v3(7, -5, 9),
              },
              mrOpts,
            )
          } else if (mr === 'scale-power-law') {
            assertUniformScalePowerLaw(kernel, handle!, 1.25, v3(2, -1, 3), mrOpts)
          } else if (mr === 'boolean-idempotence') {
            assertBooleanIdempotentCommutative(kernel, handle!, handle!, mrOpts)
          } else if (mr === 'mirror-involution') {
            assertMirrorInvolution(
              kernel,
              handle!,
              { point: v3(3, -2, 1), normal: v3(1, 0.5, 2) },
              mrOpts,
            )
          }
        }
      } finally {
        runtime.dispose()
      }
    }, 120_000)
  }
})