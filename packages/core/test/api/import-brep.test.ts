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
import type { RoleTable } from '../../src/topology/naming/types'
import type { StmtId } from '../../src/identity'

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

// ── E3: chain-root roleTable ──

// GOTCHA（E3 / nameless-shape，2026-09-21）：冻结资产导入后必须带链根
// roleTable，否则下游 edgeRef/faceRef 报 "input shape has no role table
// (nameless shape)"（56 样本普查的 nameless-shape 缺陷 ×2）。表 origin 用
// 资产名，opType 用 'import_brep'（位置名兜底，与 primitives 链根建表同源）。
// WASM 端到端（真内核 assignRoles + edgeRef 解析）由 fcstd-port 语料普查钉。
describe('import_brep: chain-root roleTable (E3)', () => {
  it('registers a roleTable keyed by the asset name', async () => {
    const faceHandles = [{}] as unknown[]
    const fakeKernel = {
      // loadBrep: CASCADE head + one solid sub-shape
      fromBREP: () => ({ h: 1 }),
      importStep: () => { throw new Error('not a STEP') },
      getSubShapes: (_shape: unknown, kind: string) => (kind === 'solid' ? [{}] : kind === 'face' ? faceHandles : []),
      release: () => undefined,
      subShapeHashes: (_s: unknown, kind: string) => (kind === 'face' ? [101, 102] : []),
      meshShape: () => ({ positions: [0, 0, 0], indices: [] }),
      // captureFaceHint（assignRoles → 语义命名）需要的几何量 stub
      surfaceType: () => 'plane',
      surfaceNormal: () => [0, 0, 1],
      surfaceCenterOfMass: () => ({ x: 0, y: 0, z: 0 }),
      uvBounds: () => ({ uMin: 0, uMax: 0, vMin: 0, vMax: 0 }),
      area: () => 1,
      centerOfMass: () => ({ x: 0, y: 0, z: 0 }),
    }
    configureBackends(makeBackends('brep', { ...fakeKernel }, fakeAssets))

    await importBrepImpl({ asset: 'Sketch001.Shape' })
    // 1.10 前置③：roleTable 权威落点 = 血缘图旁挂（语句键 + part 键），slot 缓存字段已删。
    // 本单测无语句锚点 ⇒ 注入空串锚点（与表的 origin='' 占位一致），读语句键表。
    const { setCurrentStmt } = await import('../../src/runtime-state')
    const { runtimeLineage } = await import('../../src/topology/naming/lineage')
    setCurrentStmt({ id: '' as never, outputs: [] as never })
    try {
      // 重跑一次让 fromBrep 在锚点内记录（首次调用发生在注入前）
      await importBrepImpl({ asset: 'Sketch001.Shape' })
    } finally {
      setCurrentStmt(undefined)
    }
    const table = runtimeLineage.outputTableOf('' as never) as RoleTable | undefined
    expect(table, 'roleTable registered on the imported shape').toBeDefined()
    const origins = [...(table?.keys() ?? [])]
    // Phase 1.6：origin = 导入语句的 StmtId（不再用资产名——同一资产导入两次
    // 是两条语句，天然分属不同 origin）。本单测无语句锚点 ⇒ 空串占位。
    expect(origins).toEqual([''])
    // 2026-09-30 GOTCHA（nameless-shape 修复）：part 键 roleTable（outputTablesByPart）
    // 必须由 defineOp 包装层登记——`LineageGraph.tableOfPart` 是 place 等下游 op 的
    // inputRoleTable 唯一读口。裸 async 函数只落语句键表（上面 `outputTableOf` 读得到），
    // 下游 place 产物断流，edgeRef 报 "no role table (nameless shape)"（fcstd 语料 43 例）。
    // 本单测直调裸实现且没有 executor，part 名根本不存在，故此处无法断言 part 键表本身
    // （LineageGraph 也没有暴露全表快照的读口）——改为断言包装层在位，端到端的部分由
    // fcstd-port 语料 e2e 覆盖。
    // 包装层断言：import_brep 必须是 defineOp 包装（有 DUAL_OP_META），否则 part 键登记链路断裂
    const { DUAL_OP_META } = await import('../../src/define-op')
    expect((import_brep as unknown as Record<symbol, unknown>)[DUAL_OP_META as unknown as symbol], 'import_brep must be defineOp-wrapped (part-key roleTable registration)').toBeDefined()
    // Phase 3.8：imported:<i> 命名落地 — 每个面按枚举序命名（imported:0, imported:1, ...）
    const roles = table?.get('' as StmtId)
    expect(roles?.size).toBe(2)
    expect(roles?.get('imported:0')).toEqual([101])
    expect(roles?.get('imported:1')).toEqual([102])
  })
})
