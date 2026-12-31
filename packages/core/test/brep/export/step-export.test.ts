/**
 * @vitest-environment node
 *
 * exportStepFromSolids — 多实体 STEP 导出（零 fuse）单元测试。
 *
 * 验证：
 * - 多实体各自成为 STEP 中独立实体（MANIFOLD_SOLID_BREP ≥ 2），互不 fuse
 * - 导出 → importAssemblyFromStep 回读：part 数与名称一一对应（身份闭环）
 * - Compound 展平命名（`name [n]`）与导入侧拆分一致
 * - mesh 零件经 reconstructSolidFromMesh 重建后导出（ADVANCED_FACE）
 * - 颜色保留、空 entries 抛错、导出后原 solid 句柄仍有效
 *
 * Run: npx vitest run src/brep/export/step-export.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { initOcctWasm, getKernel, disposeOcctWasm } from '../../../src/occt-kernel/occtKernel'
import { importAssemblyFromStep, releaseAssemblyTree } from '../../../src/occt-kernel/occtKernel'
import type { AssemblyPartNode } from '../../../src/occt-kernel/occtKernel'
import type { OcctKernel } from 'occt-wasm'
import type { BrepHandle } from '../../../src/brep/engine/types'
import type { BrepEngineApi } from '../../../src/brep/engine/primitives'
import { exportStepFromSolids } from '../../../src/brep/export/step'
import { rewriteFileMetaHeader } from '../../../src/brep/export/export-model'
import { parseStepHeaderMeta } from '../../../src/step/stepMetaParser'
import { parseP21 } from '../../../src/step/p21-parser'

let kernel: BrepEngineApi

beforeAll(async () => {
  await initOcctWasm()
  kernel = getKernel() as unknown as BrepEngineApi
}, 120000)

afterAll(() => {
  disposeOcctWasm()
})

// ─── helpers ───

function makeBox(x: number, y: number, z: number, w = 10, h = 10, d = 10): BrepHandle {
  return kernel.makeBoxFromCorners(
    { x, y, z },
    { x: x + w, y: y + h, z: z + d },
  )
}

/** 收集装配树所有叶节点的 (name, color)。 */
function collectLeaves(nodes: AssemblyPartNode[]): { name: string; color: [number, number, number] | null }[] {
  const out: { name: string; color: [number, number, number] | null }[] = []
  for (const node of nodes) {
    if (node.isAssembly) {
      out.push(...collectLeaves(node.children))
    } else {
      out.push({ name: node.name, color: node.color })
    }
  }
  return out
}

/** 简易立方体三角网格（8 顶点 12 三角形，闭合流形）。 */
function unitCubeMesh(): { positions: Float32Array; indices: Uint32Array } {
  const v = [
    -5, -5, -5,   5, -5, -5,   5, 5, -5,  -5, 5, -5,
    -5, -5,  5,   5, -5,  5,   5, 5,  5,  -5, 5,  5,
  ]
  const f = [
    0, 2, 1,  0, 3, 2,
    4, 5, 6,  4, 6, 7,
    0, 1, 5,  0, 5, 4,
    2, 3, 7,  2, 7, 6,
    1, 2, 6,  1, 6, 5,
    3, 0, 4,  3, 4, 7,
  ]
  return {
    positions: new Float32Array(v),
    indices: new Uint32Array(f),
  }
}

function decodeStep(buffer: ArrayBuffer): string {
  return new TextDecoder().decode(new Uint8Array(buffer))
}

// ─── tests ───

describe('exportStepFromSolids', () => {
  it('multi-solid export: independent entities, no fuse', async () => {
    const boxA = makeBox(0, 0, 0)
    const boxB = makeBox(20, 0, 0)
    try {
      const buffer = exportStepFromSolids(kernel, [
        { solid: boxA, name: 'part-a' },
        { solid: boxB, name: 'part-b' },
      ])
      const text = decodeStep(buffer)

      // 独立实体：≥2 个 MANIFOLD_SOLID_BREP（若 fuse 只会剩 1 个）
      const solidCount = (text.match(/MANIFOLD_SOLID_BREP/g) ?? []).length
      expect(solidCount).toBeGreaterThanOrEqual(2)

      // 精确几何（ADVANCED_FACE），非三角化（POLYGONAL_FACE）
      expect(text).toContain('ADVANCED_FACE')
      expect(text).not.toContain('POLYGONAL_FACE')

      // 回读：两个 part，名称保留（身份闭环）
      const nodes = await importAssemblyFromStep(buffer)
      try {
        const leaves = collectLeaves(nodes)
        const names = leaves.map(l => l.name).sort()
        expect(names).toEqual(['part-a', 'part-b'])
      } finally {
        releaseAssemblyTree(kernel as unknown as OcctKernel, nodes)
      }
    } finally {
      kernel.release(boxA)
      kernel.release(boxB)
    }
  })

  it('single solid: one entity, round-trips to one part', async () => {
    const box = makeBox(0, 0, 0)
    try {
      const buffer = exportStepFromSolids(kernel, [{ solid: box, name: 'solo' }])
      const text = decodeStep(buffer)
      expect(text).toContain('ADVANCED_FACE')
      expect(text).not.toContain('POLYGONAL_FACE')

      const nodes = await importAssemblyFromStep(buffer)
      try {
        const leaves = collectLeaves(nodes)
        expect(leaves).toHaveLength(1)
        expect(leaves[0].name).toBe('solo')
      } finally {
        releaseAssemblyTree(kernel as unknown as OcctKernel, nodes)
      }
    } finally {
      kernel.release(box)
    }
  })

  it('compound entry: flattened into separate parts named `name [n]`', async () => {
    const boxA = makeBox(0, 0, 0)
    const boxB = makeBox(20, 0, 0)
    const compound = kernel.makeCompound([boxA, boxB])
    try {
      const buffer = exportStepFromSolids(kernel, [{ solid: compound, name: 'assy' }])
      const text = decodeStep(buffer)
      const solidCount = (text.match(/MANIFOLD_SOLID_BREP/g) ?? []).length
      expect(solidCount).toBe(2)

      const nodes = await importAssemblyFromStep(buffer)
      try {
        const leaves = collectLeaves(nodes)
        const names = leaves.map(l => l.name).sort()
        // 与导入侧 walkLabel 拆分命名一致：`name [1]` / `name [2]`
        expect(names).toEqual(['assy [1]', 'assy [2]'])
      } finally {
        releaseAssemblyTree(kernel as unknown as OcctKernel, nodes)
      }
    } finally {
      kernel.release(compound)
      kernel.release(boxA)
      kernel.release(boxB)
    }
  })

  it('stepFastPath: opt-in direct kernel export for one anonymous solid', async () => {
    const box = makeBox(0, 0, 0)
    try {
      let directCalls = 0
      const countingKernel = new Proxy(kernel, {
        get(target, prop, receiver) {
          if (prop === 'exportStep') {
            return (...args: unknown[]) => {
              directCalls += 1
              return (target.exportStep as (...a: unknown[]) => string)(...args)
            }
          }
          const value = Reflect.get(target, prop, receiver)
          return typeof value === 'function' ? value.bind(target) : value
        },
      }) as BrepEngineApi
      const buffer = exportStepFromSolids(countingKernel, [{ solid: box }], undefined, { stepFastPath: true })
      const text = decodeStep(buffer)
      expect(directCalls).toBe(1)
      expect(text).toContain('ADVANCED_FACE')
      const nodes = await importAssemblyFromStep(buffer)
      try {
        expect(collectLeaves(nodes)).toHaveLength(1)
      } finally {
        releaseAssemblyTree(kernel as unknown as OcctKernel, nodes)
      }
    } finally {
      kernel.release(box)
    }
  })

  it('stepFastPath: named entry falls back to XCAF to preserve the name', async () => {
    const box = makeBox(0, 0, 0)
    try {
      let directCalls = 0
      const countingKernel = new Proxy(kernel, {
        get(target, prop, receiver) {
          if (prop === 'exportStep') {
            return (...args: unknown[]) => {
              directCalls += 1
              return (target.exportStep as (...a: unknown[]) => string)(...args)
            }
          }
          const value = Reflect.get(target, prop, receiver)
          return typeof value === 'function' ? value.bind(target) : value
        },
      }) as BrepEngineApi
      const buffer = exportStepFromSolids(countingKernel, [{ solid: box, name: 'solo' }], undefined, { stepFastPath: true })
      expect(directCalls).toBe(0)
      const nodes = await importAssemblyFromStep(buffer)
      try {
        expect(collectLeaves(nodes).map(l => l.name)).toEqual(['solo'])
      } finally {
        releaseAssemblyTree(kernel as unknown as OcctKernel, nodes)
      }
    } finally {
      kernel.release(box)
    }
  })

  it('stepFastPath: default (unset) stays on the XCAF path', () => {
    const box = makeBox(0, 0, 0)
    try {
      let directCalls = 0
      const countingKernel = new Proxy(kernel, {
        get(target, prop, receiver) {
          if (prop === 'exportStep') {
            return (...args: unknown[]) => {
              directCalls += 1
              return (target.exportStep as (...a: unknown[]) => string)(...args)
            }
          }
          const value = Reflect.get(target, prop, receiver)
          return typeof value === 'function' ? value.bind(target) : value
        },
      }) as BrepEngineApi
      const buffer = exportStepFromSolids(countingKernel, [{ solid: box }])
      expect(directCalls).toBe(0)
      expect(decodeStep(buffer)).toContain('ADVANCED_FACE')
    } finally {
      kernel.release(box)
    }
  })

  it('compound with a detached face: the free face is exported (no silent face loss)', async () => {
    // 复现 cq-compat test_sewing__res3：混合 compound（solid + 游离 face）
    // 在旧级联分派下只写 solid、丢掉平级的游离 face。此处用「一个 box +
    // 另一 box 的一个面」构造同构输入，断言面不再丢失。
    const box = makeBox(0, 0, 0)
    const donor = makeBox(50, 0, 0)
    const freeFace = kernel.getSubShapes(donor, 'face')[0]!
    const compound = kernel.makeCompound([box, freeFace])
    try {
      const text = decodeStep(exportStepFromSolids(kernel, [{ solid: compound, name: 'assy' }]))
      // 6（box）+ 1（游离 face）= 7；旧实现短路在 solid 层只写 box → 6。
      const faceCount = (text.match(/ADVANCED_FACE/g) ?? []).length
      expect(faceCount).toBe(7)
      expect((text.match(/MANIFOLD_SOLID_BREP/g) ?? []).length).toBe(1)
    } finally {
      kernel.release(compound)
      kernel.release(box)
      kernel.release(donor)
    }
  })

  it('pure multi-solid compound: no spurious sub-shape duplication', async () => {
    // 回归：纯 solid compound 走 solid 层后，补齐逻辑不得把已被 solid 覆盖的
    // 面/边当成游离形状重复写入（ADVANCED_FACE 应为 2×6=12，非更多）。
    const boxA = makeBox(0, 0, 0)
    const boxB = makeBox(20, 0, 0)
    const compound = kernel.makeCompound([boxA, boxB])
    try {
      const text = decodeStep(exportStepFromSolids(kernel, [{ solid: compound, name: 'assy' }]))
      expect((text.match(/MANIFOLD_SOLID_BREP/g) ?? []).length).toBe(2)
      expect((text.match(/ADVANCED_FACE/g) ?? []).length).toBe(12)
    } finally {
      kernel.release(compound)
      kernel.release(boxA)
      kernel.release(boxB)
    }
  })

  it('mesh entry: reconstructed solid exported as ADVANCED_FACE', async () => {
    const buffer = exportStepFromSolids(kernel, [
      { mesh: unitCubeMesh(), name: 'faceted-part' },
    ])
    const text = decodeStep(buffer)
    expect(text).toContain('ADVANCED_FACE')

    const nodes = await importAssemblyFromStep(buffer)
    try {
      const leaves = collectLeaves(nodes)
      expect(leaves).toHaveLength(1)
      expect(leaves[0].name).toBe('faceted-part')
    } finally {
      releaseAssemblyTree(kernel as unknown as OcctKernel, nodes)
    }
  })

  it('mixed solid + mesh entries: two independent entities, no string splicing', async () => {
    const box = makeBox(0, 0, 0)
    try {
      const buffer = exportStepFromSolids(kernel, [
        { solid: box, name: 'brep-part' },
        { mesh: unitCubeMesh(), name: 'mesh-part' },
      ])
      const text = decodeStep(buffer)

      const solidCount = (text.match(/MANIFOLD_SOLID_BREP/g) ?? []).length
      expect(solidCount).toBeGreaterThanOrEqual(2)
      // 单一合法 STEP 文件：仅一个 HEADER 段
      expect((text.match(/HEADER/g) ?? []).length).toBe(1)
      expect(text).not.toContain('POLYGONAL_FACE')

      const nodes = await importAssemblyFromStep(buffer)
      try {
        const names = collectLeaves(nodes).map(l => l.name).sort()
        expect(names).toEqual(['brep-part', 'mesh-part'])
      } finally {
        releaseAssemblyTree(kernel as unknown as OcctKernel, nodes)
      }
    } finally {
      kernel.release(box)
    }
  })

  it('color is preserved on the exported label', async () => {
    const box = makeBox(0, 0, 0)
    try {
      const buffer = exportStepFromSolids(kernel, [
        { solid: box, name: 'colored', color: [0.8, 0.2, 0.1] },
      ])
      const nodes = await importAssemblyFromStep(buffer)
      try {
        const leaves = collectLeaves(nodes)
        expect(leaves).toHaveLength(1)
        const c = leaves[0].color
        expect(c).not.toBeNull()
        expect(c![0]).toBeCloseTo(0.8, 5)
        expect(c![1]).toBeCloseTo(0.2, 5)
        expect(c![2]).toBeCloseTo(0.1, 5)
      } finally {
        releaseAssemblyTree(kernel as unknown as OcctKernel, nodes)
      }
    } finally {
      kernel.release(box)
    }
  })

  it('empty entries throws', () => {
    expect(() => exportStepFromSolids(kernel, [])).toThrow(/No exportable geometry/)
  })

  it('entry without solid or mesh throws', () => {
    const box = makeBox(0, 0, 0)
    try {
      expect(() => exportStepFromSolids(kernel, [{}])).toThrow(
        'StepExportEntry must provide either solid or mesh',
      )
    } finally {
      kernel.release(box)
    }
  })

  it('original solid handles remain usable after export (no premature release)', () => {
    const boxA = makeBox(0, 0, 0)
    const boxB = makeBox(20, 0, 0)
    try {
      exportStepFromSolids(kernel, [
        { solid: boxA, name: 'a' },
        { solid: boxB, name: 'b' },
      ])
      // 导出后原 solid 仍可继续使用（exportStep / 再导出都不抛错）
      const stepAgain = kernel.exportStep(boxA)
      expect(stepAgain).toContain('MANIFOLD_SOLID_BREP')
      exportStepFromSolids(kernel, [{ solid: boxB, name: 'b-again' }])
    } finally {
      kernel.release(boxA)
      kernel.release(boxB)
    }
  })
})

// ─── FileMeta → STEP P21 header（FILE_NAME / FILE_DESCRIPTION）往返（设计文档 §6.2 P3） ───

/** 带完整 P21 header 的最小 STEP 文本（FILE_NAME / FILE_DESCRIPTION 形态与内核输出一致）。 */
const STEP_HEADER = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Open CASCADE Model'),'2;1');
FILE_NAME('Open CASCADE Shape Model','2026-09-08T11:24:32',('Author'),(''),'','','');
FILE_SCHEMA(('AP214'));
ENDSEC;
DATA;
#1=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));
ENDSEC;
END-ISO-10303-21;
`

describe('rewriteFileMetaHeader (STEP P21 FILE_NAME/FILE_DESCRIPTION)', () => {
  it('maps title/designer/organization/application/description to the spec header slots', () => {
    const out = rewriteFileMetaHeader(STEP_HEADER, {
      title: 'Gearbox v1',
      designer: 'Faicad',
      organization: 'Engineering',
      application: 'faijs',
      description: 'Reduction gear assembly',
    })
    const read = parseStepHeaderMeta(out)
    expect(read.title).toBe('Gearbox v1')
    expect(read.description).toBe('Reduction gear assembly')
    expect(read.organization).toBe('Engineering')
    expect(read.application).toBe('faijs')
    expect(read.designer).toBe('Faicad')
    // 只改 header 声明行，DATA 段几何实体不动（红线）。
    expect(out).toContain("SI_UNIT(.MILLI.,.METRE.)")
  })

  it('leaves the header byte-for-byte unchanged when fileMeta are present', () => {
    expect(rewriteFileMetaHeader(STEP_HEADER, {})).toBe(STEP_HEADER)
  })

  it('escapes embedded single quotes per ISO10303-21 (doubling)', () => {
    const out = rewriteFileMetaHeader(STEP_HEADER, {
      title: "It's a box",
      description: "don't look",
    })
    expect(out).toContain("FILE_NAME('It''s a box',")
    expect(out).toContain("FILE_DESCRIPTION(('don''t look'),")
  })

  it('产出合法 P21：闭合括号只出现一次，严格解析器可读回', () => {
    // 历史 bug：matchEntity 的 end 多算一位，产出 `FILE_DESCRIPTION((...),'2;1'));`，
    // 我们自己的宽松读取器能容忍，任何严格 P21 解析器（含本仓新解析器）读不了。
    const out = rewriteFileMetaHeader(STEP_HEADER, {
      title: 'Gearbox v1',
      description: 'Reduction gear assembly',
    })
    expect(out).toContain("FILE_DESCRIPTION(('Reduction gear assembly'),'2;1');")
    expect(out).not.toMatch(/FILE_(?:DESCRIPTION|NAME)\([^\n]*\)\);/)
    expect(() => parseP21(out, { strict: true })).not.toThrow()
  })
})

// ─── exportStepFromSolids(kernel, entries, fileMeta) 集成：FileMeta → P21 header ───

describe('exportStepFromSolids with fileMeta header write (P3)', () => {
  it('writes title/description/designer/organization/application into the exported STEP header', () => {
    const box = makeBox(0, 0, 0)
    try {
      const buffer = exportStepFromSolids(kernel, [{ solid: box, name: 'part' }], {
        title: 'Gearbox v2',
        designer: 'Faicad',
        organization: 'Engineering',
        application: 'faijs',
        description: 'Round trip header via exportStepFromSolids',
      })
      const read = parseStepHeaderMeta(new TextDecoder().decode(buffer))
      expect(read.title).toBe('Gearbox v2')
      expect(read.description).toBe('Round trip header via exportStepFromSolids')
      expect(read.organization).toBe('Engineering')
      expect(read.application).toBe('faijs')
      expect(read.designer).toBe('Faicad')
    } finally {
      kernel.release(box)
    }
  })

  it('declares the requested export unit in the STEP unit context', () => {
    const box = makeBox(0, 0, 0)
    try {
      const text = new TextDecoder().decode(exportStepFromSolids(kernel, [{ solid: box, name: 'part' }], undefined, { unit: 'inch' }))
      expect(text).toContain('CONVERSION_BASED_UNIT')
      expect(text).toContain('INCH')
    } finally {
      kernel.release(box)
    }
  })

  it('leaves the header intact when fileMeta has no header-mappable fields', () => {
    const box = makeBox(0, 0, 0)
    try {
      const buffer = exportStepFromSolids(kernel, [{ solid: box, name: 'part' }], { metadata: { x: '1' } })
      expect(new TextDecoder().decode(buffer)).toContain("FILE_NAME('Open CASCADE")
    } finally {
      kernel.release(box)
    }
  })
})
// ─── 装配层级（方案 2026-10-08 步骤 7 / P3）───
//
// P3 验收：带 children 的条目写**真装配树**（NEXT_ASSEMBLY_USAGE_OCCURRENCE +
// component location），不再是平级 PRODUCT。
//
// 注：此前怀疑的两个 occt-wasm 限制（location 旋转不生效 / 组件 setName 不过
// STEP）经 occt-wasm 仓 `xcaf-step-assembly-fidelity.test.ts` 证实**不存在**——
// 都是本仓侧误诊：① 实现当时把旋转烘进几何、根本没发旋转分量；② setName 在
// 晋升前调用（getChildren 为空，空操作）。现实现已改为完整位姿走 location +
// 晋升后补写首叶名，以下断言钉住正确行为。

/** 十进制近似断言：逐元素比较 12 元组（wasm 文本层有精度损失，1e-4 足够）。 */
function expectMatrix12Close(actual: number[], expected: number[]): void {
  expect(actual).toHaveLength(12)
  for (let i = 0; i < 12; i++) expect(actual[i]!).toBeCloseTo(expected[i]!, 4)
}

/** 收集装配树所有叶节点的 shapeHandle（DFS 序，调用方不拥有、随树释放）。 */
function collectLeafHandles(nodes: AssemblyPartNode[]): unknown[] {
  const out: unknown[] = []
  for (const node of nodes) {
    if (node.isAssembly) out.push(...collectLeafHandles(node.children))
    else if (node.shapeHandle) out.push(node.shapeHandle)
  }
  return out
}

describe('exportStepFromSolids — 装配层级（步骤 7 / P3）', () => {
  it('单层装配：NAUO 数 == 叶数，容器与组件名落位，平移位姿经 location 往返', () => {
    const a = makeBox(0, 0, 0)
    const b = makeBox(0, 0, 0)
    try {
      const text = new TextDecoder().decode(new Uint8Array(exportStepFromSolids(kernel, [
        {
          name: 'asm-root',
          children: [
            { solid: a, name: 'leg-left' },
            { solid: b, name: 'leg-right', transform: { translate: [20, 0, 5] } },
          ],
        },
      ])))
      // 真装配结构：每个组件一条装配引用（P3 当前缺陷是 0 条）。
      const nauo = text.match(/NEXT_ASSEMBLY_USAGE_OCCURRENCE/g)?.length ?? 0
      expect(nauo).toBe(2)

      // 往返：XCAF 回读，根 label 是装配、含两个组件；组件位姿 == 写入 transform。
      const doc2 = (getKernel() as OcctKernel).importXCAFFromSTEP(text)
      try {
        const roots = doc2.getRoots()
        expect(roots).toHaveLength(1)
        const comps = doc2.getChildren(roots[0]!)
        expect(comps).toHaveLength(2)
        // 首组件 identity（几何升起，无位姿），次组件携带平移 (20, 0, 5)。
        expectMatrix12Close(doc2.getLocation(comps[0]!), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])
        expectMatrix12Close(doc2.getLocation(comps[1]!), [1, 0, 0, 20, 0, 1, 0, 0, 0, 0, 1, 5])
        // 组件名：首叶名经晋升后补写（组件 + 原型都过 STEP 往返）；次组件名 = 叶名。
        expect(doc2.getLabelInfo(comps[0]!).name).toBe('leg-left')
        expect(doc2.getLabelInfo(doc2.getReferredLabel(comps[0]!)!).name).toBe('leg-left')
        expect(doc2.getLabelInfo(comps[1]!).name).toBe('leg-right')
      } finally {
        doc2.close()
      }
    } finally {
      kernel.release(a)
      kernel.release(b)
    }
  })

  it('旋转位姿：完整位姿走 location（旋转 + 平移往返保真），世界几何一致', async () => {
    const a = makeBox(0, 0, 0)
    const b = makeBox(0, 0, 0)
    try {
      const buffer = exportStepFromSolids(kernel, [
        {
          children: [
            { solid: a },
            // 绕 X 转 90°（度）再平移 (10, 0, 0)：(y,z)→(-z,y) → y∈[-10,0]。
            // 期望世界包围盒 x∈[10,20], y∈[-10,0], z∈[0,10]——纯平移（y∈[0,10]）
            // 与无旋转（同纯平移）落不出这个足迹，判别力唯一。
            { solid: b, transform: { translate: [10, 0, 0], rotate: { angleDeg: 90, axis: [1, 0, 0] } } },
          ],
        },
      ])
      // 世界几何：location 位姿经 OCCT GetShape 烘焙到叶句柄上。
      const nodes = await importAssemblyFromStep(buffer)
      try {
        const leaves = collectLeaves(nodes)
        expect(leaves).toHaveLength(2)
        const rotated = collectLeafHandles(nodes)[1]!
        const bb = kernel.getBoundingBox(rotated as unknown as BrepHandle)
        expect(bb.xmin).toBeCloseTo(10, 3)
        expect(bb.xmax).toBeCloseTo(20, 3)
        expect(bb.ymin).toBeCloseTo(-10, 3)
        expect(bb.ymax).toBeCloseTo(0, 3)
        expect(bb.zmin).toBeCloseTo(0, 3)
        expect(bb.zmax).toBeCloseTo(10, 3)
      } finally {
        releaseAssemblyTree(kernel as unknown as OcctKernel, nodes)
      }
      // location 往返：旋转分量保真（Rx(90°) + 平移，行主序 3×4）。
      // 旋转经 rotationToEuler 按 wasm 的 Rz·Ry·Rx 约定分解；约定改变时本断言先红。
      const doc2 = (getKernel() as OcctKernel).importXCAFFromSTEP(new TextDecoder().decode(new Uint8Array(buffer)))
      try {
        const comps = doc2.getChildren(doc2.getRoots()[0]!)
        const loc = doc2.getLocation(comps[1]!)
        expectMatrix12Close(loc, [1, 0, 0, 10, 0, 0, -1, 0, 0, 1, 0, 0])
      } finally {
        doc2.close()
      }
    } finally {
      kernel.release(a)
      kernel.release(b)
    }
  })

  it('组件颜色经 sRGB 原值写入并往返保真（5.24.1 起 XCAF 不再做 linear↔sRGB 转换）', async () => {
    const a = makeBox(0, 0, 0)
    const b = makeBox(0, 0, 0)
    try {
      const buffer = exportStepFromSolids(kernel, [
        {
          children: [
            { solid: a, color: [1, 0, 0] },
            { solid: b, color: [0, 0.5, 1], transform: { translate: [10, 0, 0] } },
          ],
        },
      ])
      const nodes = await importAssemblyFromStep(buffer)
      try {
        const leaves = collectLeaves(nodes)
        expect(leaves).toHaveLength(2)
        const c0 = leaves[0]!.color
        expect(c0).not.toBeNull()
        expect(c0![0]).toBeCloseTo(1, 5)
        expect(c0![1]).toBeCloseTo(0, 5)
        expect(c0![2]).toBeCloseTo(0, 5)
        const c1 = leaves[1]!.color
        expect(c1).not.toBeNull()
        expect(c1![1]).toBeCloseTo(0.5, 5)
        expect(c1![2]).toBeCloseTo(1, 5)
      } finally {
        releaseAssemblyTree(kernel as unknown as OcctKernel, nodes)
      }
    } finally {
      kernel.release(a)
      kernel.release(b)
    }
  })

  it('嵌套容器：叶几何与名色保真，位姿复合烘进几何（子装配分组待 wasm 原语）', async () => {
    const a = makeBox(0, 0, 0)
    const b = makeBox(0, 0, 0)
    const c = makeBox(0, 0, 0)
    try {
      const buffer = exportStepFromSolids(kernel, [
        {
          name: 'root',
          children: [
            { solid: a, name: 'base' },
            {
              name: 'sub',
              transform: { translate: [100, 0, 0] },
              children: [
                { solid: b, name: 'pin1' },
                { solid: c, name: 'pin2', transform: { translate: [0, 0, 7] } },
              ],
            },
          ],
        },
      ])
      const nodes = await importAssemblyFromStep(buffer)
      try {
        // 结构：root 装配 + 3 个组件（sub 的叶子升起，sub 分组不落树）。
        const leaves = collectLeaves(nodes)
        expect(leaves).toHaveLength(3)
        // 名字保真：首叶 'base' 经晋升后补写回首组件，不被容器名 'root' 顶掉。
        const names = leaves.map((l) => l.name)
        expect(names).toEqual(['base', 'pin1', 'pin2'])
      } finally {
        releaseAssemblyTree(kernel as unknown as OcctKernel, nodes)
      }
    } finally {
      kernel.release(a)
      kernel.release(b)
      kernel.release(c)
    }
  })
})
