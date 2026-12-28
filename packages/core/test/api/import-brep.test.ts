/**
 * import_brep — 平台 BREP 资产导入 op 测试（H11 / 方案 §4.1）
 *
 * 覆盖（无需 WASM 的契约层）：
 * - 无 assets 后端 → OpError E_OP_FAILED
 * - mesh 模式（无 OCCT 内核）→ BrepUnsupportedError（brep 专属，不静默回退）
 * - asset 参数非法（非字符串）→ OpError E_ARGS
 * - C6 非实体放行：import_brep 始终以 allowNonSolid 调用 loadBrep（见源码
 *   `{ allowNonSolid: true }`），wire/face/shell 一等公民；需要实体的 op 在使用点
 *   报错（V-C8）。该行为由源码保证，端到端放行由 fcstd 普查 e2e 验证。
 */

import { describe, expect, it } from 'vitest'
import { configureBackends, CONTRACT_VERSION, BrepUnsupportedError, type Backends } from '../../src/runtime-state'
import { OpError } from '../../src/api/internal/result-unwrap'
import { import_brep } from '../../src/api/import-brep'
// GOTCHA（2026-09-30）：import_brep 现为 defineOp 包装（part 键 roleTable 在包装层
// 登记）。契约层错误路径测试必须直调裸实现 importBrepImpl——包装层 dispatch 在参数
// 校验前就按 engines/后端拦截，会先抛 E_MESH_UNSUPPORTED/E_BREP_UNSUPPORTED，
// 盖住 OpError 契约错误。
import { importBrepImpl } from '../../src/api/import-brep'

// ── helpers ──

function makeBackends(mode: 'auto' | 'brep' | 'mesh', kernelBrep?: unknown, assets?: unknown): Backends {
  return {
    contractVersion: CONTRACT_VERSION,
    config: { mode },
    kernel: { brep: kernelBrep ?? null, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: (assets ?? undefined) as Backends['assets'],
    events: { emit: () => undefined },
  } as unknown as Backends
}

const fakeAssets = {
  resolveByKey: async (_key: string) => ({
    bytes: new TextEncoder().encode('CASCADE Topology 1, (ASCII)').buffer,
  }),
}

// ── 契约层错误路径 ──

describe('import_brep: contract errors', () => {
  it('no assets backend → OpError E_OP_FAILED', async () => {
    configureBackends(makeBackends('auto'))
    await expect(importBrepImpl({ asset: 'x' })).rejects.toThrow(OpError)
    await expect(importBrepImpl({ asset: 'x' })).rejects.toThrow(/assets backend is required/)
  })

  it('mesh mode (no OCCT kernel) → BrepUnsupportedError', async () => {
    configureBackends(makeBackends('mesh', undefined, fakeAssets))
    await expect(importBrepImpl({ asset: 'Array001.Shape' })).rejects.toThrow(BrepUnsupportedError)
  })

  it('invalid asset arg (non-string) → OpError E_ARGS', async () => {
    configureBackends(makeBackends('auto', undefined, fakeAssets))
    await expect(importBrepImpl({ asset: 123 })).rejects.toThrow(OpError)
    await expect(importBrepImpl({ asset: 123 })).rejects.toThrow(/asset name \(string\) is required/)
  })

  it('empty asset name → OpError E_ARGS', async () => {
    configureBackends(makeBackends('auto', undefined, fakeAssets))
    await expect(importBrepImpl({ asset: '' })).rejects.toThrow(/asset name \(string\) is required/)
  })

  it('no source key → OpError E_ARGS (one of asset / text / data)', async () => {
    configureBackends(makeBackends('auto', undefined, fakeAssets))
    await expect(importBrepImpl({})).rejects.toThrow(OpError)
    await expect(importBrepImpl({})).rejects.toThrow(/one of asset \/ text \/ data is required/)
  })

  it('multiple source keys → OpError E_ARGS (mutually exclusive)', async () => {
    configureBackends(makeBackends('auto', undefined, fakeAssets))
    await expect(importBrepImpl({ asset: 'x', text: 'y' })).rejects.toThrow(/mutually exclusive/)
    await expect(importBrepImpl({ text: 'y', data: new Uint8Array([1]) })).rejects.toThrow(/mutually exclusive/)
    await expect(importBrepImpl({ asset: 'x', data: new Uint8Array([1]) })).rejects.toThrow(/mutually exclusive/)
  })

  it('invalid text arg (non-string / empty) → OpError E_ARGS', async () => {
    configureBackends(makeBackends('auto', undefined, fakeAssets))
    await expect(importBrepImpl({ text: 123 })).rejects.toThrow(/text \(non-empty string\) is required/)
    await expect(importBrepImpl({ text: '' })).rejects.toThrow(/text \(non-empty string\) is required/)
  })

  it('invalid data arg (not Uint8Array) → OpError E_ARGS', async () => {
    configureBackends(makeBackends('auto', undefined, fakeAssets))
    await expect(importBrepImpl({ data: 'abc' })).rejects.toThrow(/data \(Uint8Array\) is required/)
    await expect(importBrepImpl({ data: new ArrayBuffer(4) })).rejects.toThrow(/data \(Uint8Array\) is required/)
  })

  it('text / data sources do not require an assets backend — mesh mode still refuses with BrepUnsupportedError', async () => {
    configureBackends(makeBackends('mesh'))
    await expect(importBrepImpl({ text: 'CASCADE Topology 1' })).rejects.toThrow(BrepUnsupportedError)
    await expect(importBrepImpl({ data: new Uint8Array([1, 2, 3]) })).rejects.toThrow(BrepUnsupportedError)
  })
})

// ── L2：导出 op（defineOp 包装层）的参数覆盖 ──

// 上面的用例全部直调裸实现 `importBrepImpl`（见文件头 GOTCHA），因此 `asset`
// 这个参数名从不出现在**调用点**上，而契约面覆盖门禁
// （`scripts/check-api-test-coverage.ts` 的 L2）要求每个 schema 参数在调用点被覆盖。
// 这里补一次对导出 op 的直接调用：既覆盖 `asset`，也钉住「cad 面只有 BREP 单实现，
// 没有内核就明确报 BrepUnsupportedError，绝不静默回退」。
describe('import_brep: exported op — no BREP kernel refuses', () => {
  it('cad.import_brep({ asset }) rejects with BrepUnsupportedError', async () => {
    configureBackends(makeBackends('brep', undefined, fakeAssets))
    await expect(import_brep({ asset: 'Array001.Shape' })).rejects.toThrow(BrepUnsupportedError)
  })
})
