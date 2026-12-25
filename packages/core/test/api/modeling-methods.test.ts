/**
 * P2 pin tests（2026-12-06，链式建模默认化方案 §4）：Shape 几何方法面
 * （`attachModelingMethods`，`src/api/modeling-methods.ts`）。
 *
 * 覆盖四个契约面：
 * 1. 单元面：幂等挂载、方法不序列化（JSON 丢弃）、8 个方法全挂载；
 * 2. 真实引擎面：首批 8 个方法（fillet/chamfer/cut/join/intersect/hole/
 *    pocket/shell）链式调用在 occt 引擎上执行成功，体积落在解析预期内；
 * 3. naming 同构（方案 §3.2）：链式 vs 手写嵌套——体积/包围盒/part 键
 *    roleTable 的几何键/血缘节点（op/inputs/outputs/provenance）/演化
 *    有无/stmt 数/faceNaming 逐项相等。⚠️ occt 内核 hash 是指针值，跨执行
 *    不定值，一律比 geomKeys 不比 hashes；
 * 4. 三面一致 + 混合链：check（ok + 链式信息 warning，P1 行为）/ vm /
 *    interpreter 快照一致；`.fillet(...).setColor(...)`（几何方法 + 外观
 *    方法）混合链双后端执行。
 */

import { describe, expect, it, beforeAll } from 'vitest'
import { createRuntime } from '../../src/index'
import { createNodePorts } from '../../src/node'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { runtimeLineage } from '../../src/topology/naming/lineage'
import { geomKeysOf } from '../../src/topology/naming/types'
import { asPartName } from '../../src/identity'
import { attachModelingMethods } from '../../src/api/modeling-methods'
import { expandChains } from '../../src/lang/expand-chains'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { Shape } from '../../src/shape/types'

beforeAll(async () => {
  await initOcctWasm()
}, 120000)

function fakeShape(): Shape {
  return {
    positions: new Float32Array(9),
    indices: new Uint32Array(3),
  }
}

describe('attachModelingMethods（单元面，不依赖引擎）', () => {
  it('幂等：重复挂载返回同一实例，不覆盖已挂方法', () => {
    const s = attachModelingMethods(fakeShape())
    expect(attachModelingMethods(s)).toBe(s)
  })

  it('8 个方法全挂载', () => {
    const s = attachModelingMethods(fakeShape())
    for (const m of ['fillet', 'chamfer', 'cut', 'join', 'intersect', 'hole', 'pocket', 'shell'] as const) {
      expect(typeof s[m], `方法 ${m} 未挂载`).toBe('function')
    }
  })

  it('方法不序列化：JSON 往返后方法面消失（数据面保留）', () => {
    const s = attachModelingMethods(fakeShape())
    const round = JSON.parse(JSON.stringify(s)) as Record<string, unknown>
    expect(typeof round.fillet).toBe('undefined')
    expect(typeof round.hole).toBe('undefined')
  })
})

/** 链式执行的可观测快照（naming 同构比较的最小充分集）。 */
interface Snapshot {
  volume: number
  bbox: [number, number, number, number, number, number]
  /** part 键 roleTable → 只比几何键（occt hash 是指针值，跨执行不定值）。 */
  geomKeys: Record<string, Record<string, string[]>>
  node: { op: string; inputs: string[]; outputs: string[]; provenance: unknown } | undefined
  hasEvolution: boolean
  stmtCount: number
  faceNaming: unknown
}

function snapshotOf(r: ExecutionResult, part: string): Snapshot {
  const name = asPartName(part)
  expect(r.failedAt, `执行失败：${String(r.failedAt?.message ?? '')}`).toBeUndefined()
  const brep = r.brepSolids?.get(name)
  expect(brep, `part ${part} 无 brep solid`).toBeDefined()
  const volume = brep!.kernel.getVolume(brep!.solid)
  const bb = brep!.kernel.getBoundingBox(brep!.solid, false)
  const bbox: Snapshot['bbox'] = [bb.xmin, bb.ymin, bb.zmin, bb.xmax, bb.ymax, bb.zmax]
  const table = runtimeLineage.tableOfPart(name)
  const geomKeys: Record<string, Record<string, string[]>> = {}
  if (table !== undefined) {
    for (const [origin, roles] of table) {
      const byRole: Record<string, string[]> = {}
      for (const [role, value] of roles) byRole[role] = [...geomKeysOf(value)]
      geomKeys[origin] = byRole
    }
  }
  const n = runtimeLineage.nodeOfPart(name)
  const node = n === undefined ? undefined : {
    op: n.op,
    inputs: [...n.inputs],
    outputs: [...n.outputs],
    provenance: JSON.parse(JSON.stringify(n.provenance)),
  }
  const naming = r.naming?.get(name)
  return {
    volume,
    bbox,
    geomKeys,
    node,
    hasEvolution: n?.evolution !== undefined,
    stmtCount: runtimeLineage.stmtIds().length,
    faceNaming: naming === undefined ? null : JSON.parse(JSON.stringify(naming.faceNaming)),
  }
}

async function runChain(code: string, part: string, backend: 'vm' | 'interpreter' = 'vm'): Promise<Snapshot> {
  const runtime = createRuntime(createNodePorts(), undefined, backend === 'interpreter' ? { execBackend: 'interpreter' } : undefined, )
  try {
    const r: ExecutionResult = await runtime.execute(code, { topology: 'auto' })
    return snapshotOf(r, part)
  } finally {
    runtime.dispose()
  }
}

describe('8 个几何方法链式执行（真实 occt 引擎，vm）', () => {
  const METHOD_CASES: Array<{ label: string; code: string; min: number; max: number }> = [
    {
      label: 'fillet(|Z, r=2)：4 竖边圆角',
      code: "let result = cad.box(30, 30, 30, { pnt: [0, 0, 0] }).fillet({ edges: '|Z', type: 'equal', radius: 2 })",
      min: 26890,
      max: 26905,
    },
    {
      label: 'chamfer(|Z, equal w=1)：4 竖边 45° 倒角',
      code: "let result = cad.box(30, 30, 30, { pnt: [0, 0, 0] }).chamfer({ edges: '|Z', type: 'equal', width: 1 })",
      min: 26937,
      max: 26943,
    },
    {
      label: 'cut(box)：20³ − 2×2×20 = 7920（centered 切除盒仅一个象限相交）',
      code: 'let result = cad.box(20, 20, 20, { pnt: [0, 0, 0] }).cut(cad.box(4, 4, 40, { pnt: [-2, -2, -20] }))',
      min: 7918,
      max: 7922,
    },
    {
      label: 'join(sphere r=12)：并集体积 > 方块单独',
      code: 'let result = cad.box(20, 20, 20, { pnt: [-10, -10, -10] }).join(cad.sphere({ radius: 12 }))',
      min: 8100,
      max: 12000,
    },
    {
      label: 'intersect(box)：10×10×20 = 2000',
      code: 'let result = cad.box(20, 20, 20, { pnt: [-10, -10, -10] }).intersect(cad.box(10, 10, 40, { pnt: [-5, -5, -20] }))',
      min: 1998,
      max: 2002,
    },
    {
      label: 'hole({at:[0,0], radius:3})：27000 − π·9·30',
      code: 'let result = cad.box(30, 30, 30, { pnt: [-15, -15, -15] }).hole({ at: [0, 0], radius: 3 })',
      min: 26149,
      max: 26154,
    },
    {
      label: 'pocket({profile, depth:3})：挖去 4×4×3',
      code:
        'let result = cad.box(20, 20, 10, { pnt: [-10, -10, -5] })' +
        ".pocket({ profile: cad.wire([[-2, -2, 0], [2, -2, 0], [2, 2, 0], [-2, 2, 0]], { closed: true }), depth: 3 })",
      min: 3940,
      max: 3965,
    },
    {
      label: 'shell(>Z, t=2)：8000 − 16×16×18 = 3392',
      code: "let result = cad.box(20, 20, 20, { pnt: [0, 0, 0] }).shell({ openFaces: '>Z', thickness: 2 })",
      min: 3385,
      max: 3400,
    },
  ]

  for (const c of METHOD_CASES) {
    it(`${c.label}`, async () => {
      const s = await runChain(c.code, 'result', 'vm')
      expect(s.volume, `体积 ${s.volume} 超出 [${c.min}, ${c.max}]`).toBeGreaterThan(c.min)
      expect(s.volume).toBeLessThan(c.max)
    })
  }
})

describe('naming 同构：链式 vs 手写嵌套（方案 §3.2）', () => {
  const ISOMORPHISM_CASES: Array<{ label: string; chained: string; nested: string }> = [
    {
      label: 'fillet',
      chained: "let result = cad.box(30, 30, 30, { pnt: [0, 0, 0] }).fillet({ edges: '|Z', type: 'equal', radius: 2 })",
      nested: "let result = cad.fillet(cad.box(30, 30, 30, { pnt: [0, 0, 0] }), { edges: '|Z', type: 'equal', radius: 2 })",
    },
    {
      label: 'cut→subtract',
      chained: 'let result = cad.box(20, 20, 20, { pnt: [0, 0, 0] }).cut(cad.box(4, 4, 40, { pnt: [-2, -2, -20] }))',
      nested: 'let result = cad.subtract(cad.box(20, 20, 20, { pnt: [0, 0, 0] }), cad.box(4, 4, 40, { pnt: [-2, -2, -20] }))',
    },
    {
      label: 'hole→drill',
      chained: 'let result = cad.box(30, 30, 30, { pnt: [-15, -15, -15] }).hole({ at: [0, 0], radius: 3 })',
      nested: 'let result = cad.drill(cad.box(30, 30, 30, { pnt: [-15, -15, -15] }), { at: [0, 0], radius: 3 })',
    },
    {
      label: 'shell',
      chained: "let result = cad.box(20, 20, 20, { pnt: [0, 0, 0] }).shell({ openFaces: '>Z', thickness: 2 })",
      nested: "let result = cad.shell(cad.box(20, 20, 20, { pnt: [0, 0, 0] }), { openFaces: '>Z', thickness: 2 })",
    },
  ]

  for (const c of ISOMORPHISM_CASES) {
    it(`${c.label}：体积/bbox/roleTable 几何键/血缘节点/faceNaming 全等`, async () => {
      const chained = await runChain(c.chained, 'result', 'vm')
      const nested = await runChain(c.nested, 'result', 'vm')
      // 反退化守卫：不是"两边都空"的假相等。
      expect(chained.node, '链式：血缘节点未登记').toBeDefined()
      expect(nested.node, '嵌套：血缘节点未登记').toBeDefined()
      expect(Object.keys(chained.geomKeys).length, '链式：roleTable 为空（退化相等）').toBeGreaterThan(0)
      expect(chained.stmtCount, '链式：stmt 数').toBe(nested.stmtCount)
      expect(chained.node, '血缘节点').toEqual(nested.node)
      expect(chained.hasEvolution, 'hash 演化有无').toBe(nested.hasEvolution)
      expect(chained.geomKeys, 'part 键 roleTable 几何键').toEqual(nested.geomKeys)
      expect(chained.faceNaming, 'faceNaming').toEqual(nested.faceNaming)
      expect(chained.volume, '体积').toBeCloseTo(nested.volume, 6)
      for (let i = 0; i < 6; i++) {
        expect(chained.bbox[i], `bbox[${i}]`).toBeCloseTo(nested.bbox[i], 6)
      }
    })
  }
})

describe('三面一致：check / vm / interpreter', () => {
  const CODE = "let result = cad.box(30, 30, 30, { pnt: [0, 0, 0] }).fillet({ edges: '|Z', type: 'equal', radius: 2 })"

  it('check：ok、无 error、无链式 warning（链式是默认惯用法）', () => {
    const runtime = createRuntime(createNodePorts())
    try {
      const chk = runtime.check(CODE)
      expect(chk.ok, `check errors: ${JSON.stringify(chk.errors)}`).toBe(true)
      expect(chk.errors).toEqual([])
      expect(chk.warnings.join('\n')).not.toContain('chained statement')
      expect((chk.warningEntries ?? []).some((e) => e.code === 'W_CHAIN_STATEMENT')).toBe(false)
    } finally {
      runtime.dispose()
    }
  })

  it('vm vs interpreter：快照一致', async () => {
    const vm = await runChain(CODE, 'result', 'vm')
    const interp = await runChain(CODE, 'result', 'interpreter')
    expect(interp.node, 'interp：血缘节点未登记').toBeDefined()
    expect(interp.stmtCount).toBe(vm.stmtCount)
    expect(interp.node).toEqual(vm.node)
    expect(interp.geomKeys, 'part 键 roleTable 几何键').toEqual(vm.geomKeys)
    expect(interp.faceNaming, 'faceNaming').toEqual(vm.faceNaming)
    expect(interp.volume, '体积').toBeCloseTo(vm.volume, 6)
    for (let i = 0; i < 6; i++) {
      expect(interp.bbox[i], `bbox[${i}]`).toBeCloseTo(vm.bbox[i], 6)
    }
  })
})

describe('混合链：几何方法 + 外观方法', () => {
  const CODE =
    "let result = cad.box(20, 20, 20, { pnt: [0, 0, 0] }).fillet({ edges: '|Z', type: 'equal', radius: 2 }).setColor('#2e8b57')"

  for (const backend of ['vm', 'interpreter'] as const) {
    it(`${backend}：.fillet(...).setColor(...) 执行成功，外观落盘`, async () => {
      const runtime = createRuntime(createNodePorts(), undefined, backend === 'interpreter' ? { execBackend: 'interpreter' } : undefined, )
      try {
        const r: ExecutionResult = await runtime.execute(CODE, { topology: 'auto' })
        expect(r.failedAt, `${backend} 执行失败：${String(r.failedAt?.message ?? '')}`).toBeUndefined()
        const out = r.outputs.get(asPartName('result')) as (Shape & { appearance?: { color?: number[] } }) | undefined
        expect(out, `${backend}：无 result 产物`).toBeDefined()
        expect(out!.appearance?.color, `${backend}：外观未落盘`).toEqual([0x2e / 255, 0x8b / 255, 0x57 / 255])
        const brep = r.brepSolids?.get(asPartName('result'))
        expect(brep, `${backend}：无 brep solid`).toBeDefined()
        const v = brep!.kernel.getVolume(brep!.solid)
        expect(v, `${backend}：体积`).toBeGreaterThan(7920)
        expect(v, `${backend}：体积`).toBeLessThan(7945)
      } finally {
        runtime.dispose()
      }
    })
  }
})

/** 真实引擎执行并返回 terminals（id 列表，按名排序便于比较）。 */
async function terminalIds(code: string): Promise<string[]> {
  const runtime = createRuntime(createNodePorts())
  try {
    const r: ExecutionResult = await runtime.execute(code, { topology: 'auto' })
    expect(r.failedAt, `执行失败：${String(r.failedAt?.message ?? '')}`).toBeUndefined()
    return r.terminals.map((t) => String(t.id)).sort()
  } finally {
    runtime.dispose()
  }
}

describe('终端语义：方法面 receiver 消费（返回值结构判定，2026-12-06 用户裁决）', () => {
  it('返回几何值：函数式 / 方法面（bare receiver）/ 链式三形态的 terminals 全等 [part1]', async () => {
    const cases: Array<[string, string]> = [
      ['functional', 'let part0 = cad.box(30, 30, 30, { pnt: [-15, -15, -15] })\nlet part1 = cad.drill(part0, { at: [0, 0], radius: 3 })'],
      ['method', 'let part0 = cad.box(30, 30, 30, { pnt: [-15, -15, -15] })\nlet part1 = part0.hole({ at: [0, 0], radius: 3 })'],
      ['chain', 'let part1 = cad.box(30, 30, 30, { pnt: [-15, -15, -15] }).hole({ at: [0, 0], radius: 3 })'],
    ]
    for (const [label, code] of cases) {
      const terminals = await terminalIds(code)
      expect(terminals, `${label}：receiver 未被消费（part0 残留终端）`).toEqual(['part1'])
    }
  })

  it('返回纯数据：成员方法（getMeta）不消费 receiver（R3 短路）', async () => {
    const terminals = await terminalIds(
      ['let part0 = cad.box(30, 30, 30, { pnt: [-15, -15, -15] })', 'let m = part0.getMeta()'].join('\n'),
    )
    expect(terminals).toEqual(['part0'])
  })

  it('变参形态：join 的 receiver 与 positional 同时被消费', async () => {
    const terminals = await terminalIds(
      ['let part3 = cad.box(20, 20, 20, { pnt: [0, 0, 0] })', 'let part5 = cad.cylinder({ radius: 5, height: 40 })', 'let part6 = part3.join(part5)'].join('\n'),
    )
    expect(terminals).toEqual(['part6'])
  })

  it('展开等价（terminals 层）：expandChains 产物与原链式 terminals 一致', async () => {
    const chained = 'let part1 = cad.box(30, 30, 30, { pnt: [-15, -15, -15] }).hole({ at: [0, 0], radius: 3 })'
    const expanded = expandChains(chained)
    expect(expanded.expanded, 'expander 未展开（形态漂移）').toBe(true)
    expect(await terminalIds(chained)).toEqual(await terminalIds(expanded.code))
  })

  it('keep 胜出（R1）：part0.keep() 后方法面消费不生效', async () => {
    const terminals = await terminalIds(
      [
        'let part0 = cad.box(30, 30, 30, { pnt: [-15, -15, -15] })',
        'let part1 = part0.hole({ at: [0, 0], radius: 3 })',
        'part0.keep()',
      ].join('\n'),
    )
    expect(terminals).toEqual(['part0', 'part1'])
  })

  it('裸成员调用不消费（R2）：无赋值语句维持现状', async () => {
    const terminals = await terminalIds(
      ['let part0 = cad.box(30, 30, 30, { pnt: [-15, -15, -15] })', 'part0.setColor("#404040")'].join('\n'),
    )
    expect(terminals).toEqual(['part0'])
  })

  it('非消耗面不受影响：草图 builder 的 rect/extrude receiver 不被消费', async () => {
    const terminals = await terminalIds(
      [
        "let sk = cad.beginSketch('XY')",
        'let r = sk.rect(60, 40)',
        'let plate = sk.circle(5, { hole: true }).extrude(10)',
      ].join('\n'),
    )
    expect(terminals).toEqual(['plate'])
  })
})
