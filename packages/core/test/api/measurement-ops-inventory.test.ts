/**
 * @vitest-environment node
 *
 * P7 测量算子清单（设计文档 `docs/plans/2026-12-05-remaining-improvements-design.md` §P7）：
 * 线上建模提示词（drawing 仓 `server/faijs_manual.py`）**不给**测量算子——模型写完脚本
 * 没有执行环境，`cad.volume(part)` 只能给出假的确定感；体积/面积/面数由程序执行后自己算
 * （CLI 名册 `V=/W=`、`ops:` 行）。
 *
 * 这份测试是**跨仓对账的锚**：drawing 侧的白名单/黑名单是手写的，faijs 这边新增一个测量
 * 算子不会有任何编译错误，只会悄悄出现在手册里、再被模型当自检手段用。所以这里把
 * `script-face-manifest` 的 `module==='measurement'` 集合钉死；新增一个就红，红的人必须
 * 去 drawing 的 `MEASUREMENT_OPS` 里补名字（或明确决定它属于建模面）。
 *
 * 实测口径（2026-12-05）：
 * - `module==='measurement'` 共 11 个：inspectMassProps / area / length / volume /
 *   centerOfMass / bounds3D / faceCount / edgeCount / vertexCount / isSolid / shapeType；
 * - `isValid` 不在这个模块里（归 `topology`），但它与其余八个同属"自检式测量"，
 *   因此 drawing 的黑名单是 8 + isValid = 9 个；
 * - `length` / `vertexCount` / `shapeType` 只出现在手册的 `## 查询` 组，该组本来就不注入，
 *   故不在 drawing 黑名单里（列在这里是为了让"为什么只有 9 个"可复核）。
 *
 * Run: npx vitest run packages/core/test/api/measurement-ops-inventory.test.ts --maxWorkers=1
 */
import { describe, it, expect } from 'vitest'
import { SCRIPT_FACE_OPS } from '../../src/api/generated/script-face-manifest'

/** `module==='measurement'` 的全部算子（新增一个就必须来改这里）。 */
const MEASUREMENT_MODULE_OPS = [
  'inspectMassProps', 'area', 'length', 'volume', 'centerOfMass', 'bounds3D',
  'faceCount', 'edgeCount', 'vertexCount', 'isSolid', 'shapeType',
] as const

/**
 * drawing `server/faijs_manual.py#MEASUREMENT_OPS` 的逐字副本（两边必须一致）。
 * 差额 = 上面 11 个 − {length, vertexCount, shapeType}（只在未注入的 `## 查询` 组）+ isValid。
 */
const DRAWING_DENYLIST = [
  'area', 'volume', 'centerOfMass', 'bounds3D', 'faceCount',
  'edgeCount', 'isSolid', 'isValid', 'inspectMassProps',
] as const

const byName = new Map(SCRIPT_FACE_OPS.map((op) => [op.name, op]))

describe('P7 测量算子清单', () => {
  it('measurement 模块的算子集合与名单逐字一致', () => {
    const actual = SCRIPT_FACE_OPS.filter((op) => op.module === 'measurement')
      .map((op) => op.name)
      .sort()
    expect(actual).toEqual([...MEASUREMENT_MODULE_OPS].sort())
  })

  it('drawing 黑名单里每个名字都还是真实算子（改名必须在这里炸）', () => {
    for (const name of DRAWING_DENYLIST) {
      expect(byName.has(name), `${name} 已不在 script-face-manifest 里，请同步 drawing 的 MEASUREMENT_OPS`).toBe(true)
    }
  })

  it('差额可复核：isValid 归 topology，length/vertexCount/shapeType 不在黑名单', () => {
    expect(byName.get('isValid')?.module).toBe('topology')
    for (const name of ['length', 'vertexCount', 'shapeType']) {
      expect(byName.get(name)?.module).toBe('measurement')
      expect(DRAWING_DENYLIST as readonly string[]).not.toContain(name)
    }
    // 黑名单之外的 measurement 算子恰好就是这三个 —— 多一个都说明集合漂了
    const outside = MEASUREMENT_MODULE_OPS.filter(
      (n) => !(DRAWING_DENYLIST as readonly string[]).includes(n))
    expect([...outside].sort()).toEqual(['length', 'shapeType', 'vertexCount'])
  })
})
