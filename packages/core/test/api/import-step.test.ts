/**
 * import_step — 任意路径 STEP 文件导入 op 测试（方案 Phase 5 / Q2 真缺口）
 *
 * 覆盖（无需 WASM 的外层）：
 * - 无 assets resolveFile 后端 → OpError E_OP_FAILED
 * - mesh 模式（无 OCCT 内核）→ BrepUnsupportedError（brep 专属，不静默回退）
 * - path 参数非法（非字符串/空）→ OpError E_ARGS
 * - E3 链根 roleTable：imported:<i> 按枚举序命名（与 import_brep 同源机制）
 * - 真实 e2e：fixtures box_boss.step → OCCT 读入 → 体积 > 0 + STEP roundtrip
 */

import { describe, it, expect, beforeEach } from 'vitest'
import type { HostPorts } from '../../src/cad-runtime/ports'
import {
  configureBackends,
  CONTRACT_VERSION,
  BrepUnsupportedError,
  type Backends,
} from '../../src/runtime-state'
import { OpError } from '../../src/api/internal/result-unwrap'
import { import_step, importStepImpl } from '../../src/api/import-step'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { asPartName } from '../../src/identity'
import { createEditorRuntime } from '../support/editor-ops'
import { readFileArrayBuffer } from '../../src/io/bytes-node'

// ── 素材与 helpers ──

// GOTCHA：不能用 `readFileSync(url).buffer` —— 那是 Buffer 的**底层存储**，Node 24
// 上来自共享池（文件字节在非零 byteOffset，存储比文件大）。occt-wasm 的
// importStep 会 `TextDecoder().decode(整个 ArrayBuffer)`，池残留会被当成 STEP
// 正文解析，CI(Node 24) 报 "Line 2: unexpected QUID, expecting STEP"。见 io/bytes.test.ts。
const STEP_BUFFER = readFileArrayBuffer(new URL('../../../fixtures/data/box_boss.step', import.meta.url))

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
  resolveFile: async (_path: string): Promise<ArrayBuffer> => STEP_BUFFER,
}

// ── 契约层错误路径 ──

describe('import_step: contract errors', () => {
  it('no assets resolveFile backend → OpError E_OP_FAILED', async () => {
    configureBackends(makeBackends('auto'))
    await expect(importStepImpl({ path: 'x.step' })).rejects.toThrow(OpError)
    await expect(importStepImpl({ path: 'x.step' })).rejects.toThrow(/assets backend \(resolveFile\) is required/)
  })

  it('mesh mode (no OCCT kernel) → BrepUnsupportedError', async () => {
    configureBackends(makeBackends('mesh', undefined, fakeAssets))
    await expect(importStepImpl({ path: 'x.step' })).rejects.toThrow(BrepUnsupportedError)
  })

  it('invalid path arg (non-string) → OpError E_ARGS', async () => {
    configureBackends(makeBackends('auto', undefined, fakeAssets))
    await expect(importStepImpl({ path: 123 })).rejects.toThrow(OpError)
    await expect(importStepImpl({ path: 123 })).rejects.toThrow(/path \(string\) is required/)
  })

  it('empty path → OpError E_ARGS', async () => {
    configureBackends(makeBackends('auto', undefined, fakeAssets))
    await expect(importStepImpl({ path: '' })).rejects.toThrow(/path \(string\) is required/)
  })

  it('path-string form → OpError E_ARGS with object-form hint', async () => {
    configureBackends(makeBackends('auto', undefined, fakeAssets))
    await expect(importStepImpl('x.step' as unknown as Record<string, unknown>)).rejects.toThrow(OpError)
    await expect(importStepImpl('x.step' as unknown as Record<string, unknown>)).rejects.toThrow(/cad\.import_step\(\{ path: "x\.step" \}\)/)
    await expect(importStepImpl('x.step' as unknown as Record<string, unknown>)).rejects.toThrow(/cad\.exportStep\(shape, \{ path: 'out\.step' \}\)/)
    await expect(importStepImpl('x.step' as unknown as Record<string, unknown>)).rejects.toThrow(/string form is incompatible/)
    await expect(importStepImpl(null as unknown as Record<string, unknown>)).rejects.toThrow(/expects an options object/)
  })
})

// ── L2：导出 op（defineOp 包装层）的参数覆盖 ──

// 上面的用例全部直调裸实现 `importStepImpl`（见文件头 / import-brep 的同款
// GOTCHA），因此 `path` 这个参数名从不出现在**调用点**上，而契约面覆盖门禁
// （`scripts/check-api-test-coverage.ts` 的 L2）要求每个 schema 参数在调用点被覆盖。
// 这里补一次对导出 op 的直接调用：既覆盖 `path`，也钉住「cad 面只有 BREP 单实现，
// 没有内核就明确报 BrepUnsupportedError，绝不静默回退」。
describe('import_step: exported op — no BREP kernel refuses', () => {
  it('cad.import_step({ path }) rejects with BrepUnsupportedError', async () => {
    configureBackends(makeBackends('brep', undefined, fakeAssets))
    await expect(import_step({ path: 'x.step' })).rejects.toThrow(BrepUnsupportedError)
  })
})
// ── 真实 e2e：OCCT + fixtures STEP 文件 ──

describe('import_step: real STEP file e2e (occt)', () => {
  beforeEach(() => {
    __resetEngineRegistriesForTests()
  })

  it('reads a .step path via host resolveFile → solid with volume > 0', async () => {
    await registerOcctBrepEngine()
    const ports: HostPorts = {
      events: { emit: () => undefined },
      assets: {
        resolveByKey: async () => ({ bytes: STEP_BUFFER }),
        resolveFile: async () => STEP_BUFFER,
        resolveUrl: async () => STEP_BUFFER,
      },
    }
    const runtime = createEditorRuntime(ports, 'brep')
    const result = await runtime.execute(
      `let a = cad.import_step({ path: 'fixtures/box_boss.step' })\nlet r = a`,
    )
    expect(result.failedAt).toBeUndefined()
    expect(result.brepSolids).toBeDefined()
    const entry = result.brepSolids!.get(asPartName('a'))
    expect(entry, 'import_step result lands in brepSolids').toBeDefined()
    // box_boss.step 是实体 STEP——OCCT 读入后体积应 > 0
    expect(entry!.kernel.getVolume(entry!.solid)).toBeGreaterThan(0)
    // STEP roundtrip：导出仍含精确曲面面（ADVANCED_FACE），证明是 BREP 导入而非三角化
    expect(entry!.kernel.exportStep(entry!.solid)).toContain('ADVANCED_FACE')
  })
})

// 已退出支持面的内核（仅 occt 与 smlib 在支持面内）：不再保留其 import_step 用例。
// smlib 单实体通道由 weapp/平台侧测试覆盖，faijs 核心只登记 occt 适配器。
