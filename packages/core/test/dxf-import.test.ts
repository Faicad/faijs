/**
 * DXF 导入测试（移植自 brepjs dxfImportFns，2026-10-17）。
 *
 * GOTCHA（faijs-openscad example013 根因留档）：DXF 组码流必须**严格两行一组
 * 配对遍历**（组码一行、值一行，游标 i += 2）。逐行扫描 + 特判的写法在遇到
 * `999` 注释头、HEADER 变量段时会游标错位，实体整段漏读 → "no wires"。
 */
import { describe, expect, it } from 'vitest'
import { parseDxfEntities, dxfEntitiesToWires, importDxf, importDxfLayers, importDxfProfiles } from '../src/brep/dxf/dxf-import'
import { dxfToSolid } from '../src/brep/dxf/dxf-to-solid'
import type { BrepEngineApi, BrepHandle } from '../src/brep/engine/primitives'

/** 最小 mock 内核：记录调用，makeWire 返回递增句柄。 */
function mockKernel() {
  let handle = 1
  const calls: string[] = []
  const edgesMade: Array<{ kind: string; a?: unknown; b?: unknown; center?: unknown; r?: number }> = []
  const kernel = {
    makeLineEdge(a: unknown, b: unknown) {
      calls.push('makeLineEdge')
      edgesMade.push({ kind: 'line', a, b })
      return handle++ as unknown as BrepHandle
    },
    makeCircleEdge(center: unknown, _normal: unknown, r: number) {
      calls.push('makeCircleEdge')
      edgesMade.push({ kind: 'circle', center, r })
      return handle++ as unknown as BrepHandle
    },
    makeCircleArc(center: unknown, _normal: unknown, r: number) {
      calls.push('makeCircleArc')
      edgesMade.push({ kind: 'arc', center, r })
      return handle++ as unknown as BrepHandle
    },
    makeArcEdge(start: unknown, mid: unknown, end: unknown) {
      calls.push('makeArcEdge')
      edgesMade.push({ kind: 'arc3pt', a: start, b: mid, center: end })
      return handle++ as unknown as BrepHandle
    },
    makeWire(edges: BrepHandle[]) {
      calls.push(`makeWire(${edges.length})`)
      return handle++ as unknown as BrepHandle
    },
    getSubShapes(shape: BrepHandle, _type: string) {
      calls.push(`getSubShapes`)
      return [shape] // 简化：把 wire 自身当唯一「边」返回
    },
    curveParameters(_edge: BrepHandle) {
      calls.push('curveParameters')
      return { first: 0, last: 1 }
    },
    curvePointAtParam(edge: BrepHandle, param: number) {
      // 简化采样：返回与句柄相关的固定点（分类只需非空点集）
      const h = Number(edge)
      return { x: h * 10 + param, y: h, z: 0 }
    },
  } as unknown as BrepEngineApi
  return { kernel, calls, edgesMade }
}

/** 一个带 999 注释头 + HEADER 段的最小 DXF（example013 同构形态）。 */
const SAMPLE_DXF = `999
dxflib 2.0.4.8
  0
SECTION
  2
HEADER
  9
$ACADVER
  1
AC1015
  0
ENDSEC
  0
SECTION
  2
ENTITIES
  0
LINE
  8
OUTLINE
 10
0.0
 20
0.0
 11
10.0
 21
0.0
  0
LINE
  8
OUTLINE
 10
10.0
 20
0.0
 11
10.0
 21
10.0
  0
LINE
  8
OUTLINE
 10
10.0
 20
10.0
 11
0.0
 21
10.0
  0
LINE
  8
OUTLINE
 10
0.0
 20
10.0
 11
0.0
 21
0.0
  0
CIRCLE
  8
HOLES
 10
5.0
 20
5.0
 40
1.0
  0
ENDSEC
  0
EOF
`

describe('parseDxfEntities（严格配对遍历）', () => {
  it('999 注释头 + HEADER 段不干扰 ENTITIES 段提取', () => {
    const parsed = parseDxfEntities(SAMPLE_DXF)
    expect(parsed.lines).toHaveLength(4)
    expect(parsed.circles).toHaveLength(1)
  })

  it('LINE 实体读出正确的组码坐标', () => {
    const parsed = parseDxfEntities(SAMPLE_DXF)
    const first = parsed.lines[0]
    expect(first.layer).toBe('OUTLINE')
    expect(parseFloat(first.data.get(10)!)).toBeCloseTo(0)
    expect(parseFloat(first.data.get(21)!)).toBeCloseTo(0)
  })

  it('没有 ENTITIES 段时返回空（不抛错）', () => {
    const parsed = parseDxfEntities('0\nSECTION\n  2\nHEADER\n  0\nENDSEC\n')
    expect(parsed.lines).toHaveLength(0)
    expect(parsed.circles).toHaveLength(0)
  })

  it('GOTCHA: 几何在 BLOCKS 段（dxflib 导出形态）也要能提取——ENTITIES 只留 INSERT', () => {
    const dxf = [
      '999', 'dxflib 2.0.4.8',
      '0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '2', 'SOME_BLOCK', '10', '0', '20', '0', '30', '0',
      '0', 'LINE', '8', 'OUTLINE', '10', '0', '20', '0', '11', '10', '21', '0',
      '0', 'LINE', '8', 'OUTLINE', '10', '10', '20', '0', '11', '10', '21', '10',
      '0', 'LINE', '8', 'OUTLINE', '10', '10', '20', '10', '11', '0', '21', '10',
      '0', 'LINE', '8', 'OUTLINE', '10', '0', '20', '10', '11', '0', '21', '0',
      '0', 'ENDBLK',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '8', 'OUTLINE', '2', 'SOME_BLOCK',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n')
    const parsed = parseDxfEntities(dxf)
    expect(parsed.lines).toHaveLength(4)
    const result = dxfEntitiesToWires(mockKernel().kernel, parsed)
    expect(result.ok).toBe(true)
  })

  it('LWPOLYLINE 顶点序列（10/20 重复组码）不被 Map 覆盖', () => {
    const dxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LWPOLYLINE', '8', 'P',
      '10', '0', '20', '0',
      '10', '4', '20', '0',
      '10', '4', '20', '4',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n')
    const parsed = parseDxfEntities(dxf)
    expect(parsed.polylines).toHaveLength(1)
    expect(parsed.polylines[0]).toHaveLength(3)
  })

  it('bulge≠0 的段走 geometry2d 三点圆弧（makeArcEdge），不再退化为弦线', () => {
    // 正方形 + 一条 bulge=0.5 的弧边（0,0)→(4,0)，拱点在 (2,1)
    const dxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LWPOLYLINE', '8', 'P', '90', '0',
      '10', '0', '20', '0', '42', '0.5',
      '10', '4', '20', '0',
      '10', '4', '20', '4',
      '10', '0', '20', '4',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n')
    const parsed = parseDxfEntities(dxf)
    expect(parsed.polylines).toHaveLength(1)
    const { kernel, calls, edgesMade } = mockKernel()
    const result = dxfEntitiesToWires(kernel, parsed)
    expect(result.ok).toBe(true)
    expect(calls.filter((c) => c === 'makeArcEdge')).toHaveLength(1)
    // 4 个顶点 = 4 段：1 段 bulge 弧 + 3 段直线（含 0,4→0,0 的**收尾边**）。
    // 2026-10-28 之前这里是 2 —— 那时收尾边压根没生成，靠 assembleWire 自行闭合，
    // 方框体积是 77.78 而非 100（静默错形状，见 dxf-import.ts 闭合边注释）。
    expect(calls.filter((c) => c === 'makeLineEdge')).toHaveLength(3)
    // 三点弧的中点必须是拱点 (2,1)：从弦 (0,0)→(4,0) + bulge=0.5 → sagitta=1
    // GOTCHA：新 dxf 语义下 bulge>0 为逆时针（起点→终点，弧在弦的右侧），
    // 旧解析器把拱点画到左侧 (2,+1)，现统一按 ezdxf 规范落在 (2,-1)。
    const arc = edgesMade.find((e) => e.kind === 'arc3pt') as { a: { x: number; y: number }; b: { x: number; y: number }; center: { x: number; y: number } }
    expect(arc.b.x).toBeCloseTo(2)
    expect(arc.b.y).toBeCloseTo(-1)
  })

  it('收尾段的 bulge 在**最后一个顶点**上（闭合边也要走圆弧，不能拉成弦）', () => {
    // DXF 里组码 42 紧跟顶点 i 的 10/20，描述的是「i → i+1」这一段。
    // 所以闭合段（最后一个顶点 → 第一个）的拱度挂在**最后一个**顶点上。
    // 方框 4 点，只有 (0,4) 带 bulge=0.5 → 闭合段 (0,4)→(0,0) 是弧：
    // chord=4 沿 -Y，sagitta = 0.5·4/2 = 1，拱点 = 中点 (0,2) + 左法向 (1,0)·1 = (1,2)。
    const dxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LWPOLYLINE', '8', 'P', '90', '0',
      '10', '0', '20', '0',
      '10', '4', '20', '0',
      '10', '4', '20', '4',
      '10', '0', '20', '4', '42', '0.5',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\n')
    const { kernel, calls, edgesMade } = mockKernel()
    const result = dxfEntitiesToWires(kernel, parseDxfEntities(dxf))
    expect(result.ok).toBe(true)
    // 3 段相邻直线 + 1 段收尾弧（不是 4 条直线）
    expect(calls.filter((c) => c === 'makeLineEdge')).toHaveLength(3)
    expect(calls.filter((c) => c === 'makeArcEdge')).toHaveLength(1)
    // GOTCHA：新 dxf 语义下 bulge>0 为逆时针；(0,4)→(0,0) 的拱点由旧 (+1,2)
    // 修正为 ezdxf 规范的 (-1,2)。
    const arc = edgesMade.find((e) => e.kind === 'arc3pt') as { a: { x: number; y: number }; b: { x: number; y: number } }
    expect(arc.a.x).toBeCloseTo(0)
    expect(arc.a.y).toBeCloseTo(4)
    expect(arc.b.x).toBeCloseTo(-1)
    expect(arc.b.y).toBeCloseTo(2)
  })
})

describe('dxfEntitiesToWires（内核组线）', () => {
  it('LINE 环 + CIRCLE → 内核收到 5 条边并 makeWire', () => {
    const { kernel, calls, edgesMade } = mockKernel()
    const result = dxfEntitiesToWires(kernel, parseDxfEntities(SAMPLE_DXF))
    expect(result.ok).toBe(true)
    expect(calls.filter((c) => c === 'makeLineEdge')).toHaveLength(4)
    expect(calls.filter((c) => c === 'makeCircleEdge')).toHaveLength(1)
    expect(calls.some((c) => c.startsWith('makeWire'))).toBe(true)
    // 圆心/半径正确落到内核调用
    const circle = edgesMade.find((e) => e.kind === 'circle') as { center: { x: number; y: number }; r: number }
    expect(circle.center.x).toBeCloseTo(5)
    expect(circle.r).toBeCloseTo(1)
  })

  it('全空实体 → err(DXF_IMPORT_FAILED) 而非抛异常', () => {
    const { kernel } = mockKernel()
    const result = dxfEntitiesToWires(kernel, { lines: [], circles: [], arcs: [], polylines: [] })
    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.error.code).toBe('DXF_IMPORT_FAILED')
  })

  it('layer 过滤只保留指定图层', () => {
    const { kernel, calls } = mockKernel()
    const result = importDxf(kernel, SAMPLE_DXF, 'OUTLINE')
    expect(result.ok).toBe(true)
    expect(calls.filter((c) => c === 'makeLineEdge')).toHaveLength(4)
    expect(calls.filter((c) => c === 'makeCircleEdge')).toHaveLength(0)
  })

  it('GOTCHA(insert): BLOCK 定义 + INSERT 引用 → 成员按插入点变换展开（example013 根因）', async () => {
    // 块 sub1: LINE (-10,0)->(-10,10)；INSERT at (0,10) 无旋转缩放
    // → 展开后 LINE 应为 (-10,10)->(-10,20)。早期实现把块头过滤掉导致
    // blockDefs 恒空、INSERT 展开全部落空（输出未变换的块定义坐标）。
    const dxf = [
      '0', 'SECTION', '2', 'HEADER', '0', 'ENDSEC',
      '0', 'SECTION', '2', 'BLOCKS',
      '0', 'BLOCK', '2', 'sub1', '10', '0.0', '20', '0.0', '30', '0.0',
      '0', 'LINE', '8', '0', '10', '-10.0', '20', '0.0', '30', '0.0', '11', '-10.0', '21', '10.0', '31', '0.0',
      '0', 'ENDBLK',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'INSERT', '2', 'sub1', '10', '0.0', '20', '10.0', '30', '0.0',
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\r\n')
    const parsed = parseDxfEntities(dxf)
    expect(parsed.lines).toHaveLength(1)
    expect(parsed.lines[0].data.get(10)).toBe('-10')
    expect(parsed.lines[0].data.get(20)).toBe('10')
    expect(parsed.lines[0].data.get(21)).toBe('20')
  })

  it('GOTCHA(chain): 方向混杂的散边 LINE 按端点链式组环（一次 makeWire 会产出错误形状）', async () => {
    // 三角形 3 条 LINE，其中 1 条方向与链走向相反——链式组环必须容错反向
    const dxf = [
      '0', 'SECTION', '2', 'ENTITIES',
      '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '10', '21', '0',
      '0', 'LINE', '8', '0', '10', '10', '20', '0', '11', '10', '21', '10',
      '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '10', '21', '10', // 反向（(0,0)->(10,10)）
      '0', 'ENDSEC', '0', 'EOF',
    ].join('\r\n')
    const { initOcctWasm, getKernel } = await import('../src/occt-kernel/occtKernel')
    await initOcctWasm()
    const kernel = getKernel() as unknown as BrepEngineApi
    const result = importDxf(kernel, dxf)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.value).toHaveLength(1)
  }, 120_000)
})

describe('importDxfProfiles（嵌套分组挖孔，真内核）', () => {
  /** 「回」字形：外圈 10×10 + 内孔 4×4（两段 LWPOLYLINE）。 */
  const DONUT_DXF = [
    '0', 'SECTION', '2', 'ENTITIES',
    // 外圈（逆时针）
    '0', 'LWPOLYLINE', '8', 'P', '90', '0',
    '10', '0', '20', '0',
    '10', '10', '20', '0',
    '10', '10', '20', '10',
    '10', '0', '20', '10',
    // 内孔（顺时针）
    '0', 'LWPOLYLINE', '8', 'P', '90', '0',
    '10', '3', '20', '3',
    '10', '3', '20', '7',
    '10', '7', '20', '7',
    '10', '7', '20', '3',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n')

  /** 两个不相交的圈：10×10 与 4×4（平移到 (30,0) 起）。 */
  const TWO_SQUARES_DXF = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', 'P', '90', '0',
    '10', '0', '20', '0',
    '10', '10', '20', '0',
    '10', '10', '20', '10',
    '10', '0', '20', '10',
    '0', 'LWPOLYLINE', '8', 'P', '90', '0',
    '10', '30', '20', '0',
    '10', '34', '20', '0',
    '10', '34', '20', '4',
    '10', '30', '20', '4',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n')

  it('外圈 + 内孔 → 1 组 {outer, holes:[hole]}（evenodd 分组经 geometry2d/nesting）', async () => {
    const { initOcctWasm } = await import('../src/occt-kernel/occtKernel')
    const { getKernel } = await import('../src/occt-kernel/occtKernel')
    await initOcctWasm()
    const kernel = getKernel() as unknown as BrepEngineApi
    const result = importDxfProfiles(kernel, DONUT_DXF)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).toHaveLength(1)
      expect(result.value[0].holes).toHaveLength(1)
    }
  }, 120_000)

  it('两个不相交的圈 → 2 组、各组无孔', async () => {
    const { initOcctWasm, getKernel } = await import('../src/occt-kernel/occtKernel')
    await initOcctWasm()
    const kernel = getKernel() as unknown as BrepEngineApi
    const result = importDxfProfiles(kernel, TWO_SQUARES_DXF)
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).toHaveLength(2)
      for (const profile of result.value) expect(profile.holes).toHaveLength(0)
    }
  }, 120_000)
})

describe('dxfToSolid（轮廓 → 面 → 拉伸 → 合并，真内核）', () => {
  /** 长边归一用：外 10×10 + 内孔 4×4（面积 84）。 */
  const DONUT_DXF = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', 'P', '90', '0',
    '10', '0', '20', '0',
    '10', '10', '20', '0',
    '10', '10', '20', '10',
    '10', '0', '20', '10',
    '0', 'LWPOLYLINE', '8', 'P', '90', '0',
    '10', '3', '20', '3',
    '10', '3', '20', '7',
    '10', '7', '20', '7',
    '10', '7', '20', '3',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n')

  /**
   * L 形（逆时针）：(0,0)-(10,0)-(10,4)-(4,4)-(4,10)-(0,10)。
   * 缺口在 +X+Y 象限 —— 用它判"贴到面之后有没有被镜像 / 倒置"。
   */
  const L_SHAPE_DXF = [
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', 'P', '90', '0',
    '10', '0', '20', '0',
    '10', '10', '20', '0',
    '10', '10', '20', '4',
    '10', '4', '20', '4',
    '10', '4', '20', '10',
    '10', '0', '20', '10',
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n')

  it('长边归一到 20 mm、深度不受缩放影响（体积 = 面积 × 缩放² × 深度）', async () => {
    const { initOcctWasm, getKernel } = await import('../src/occt-kernel/occtKernel')
    await initOcctWasm()
    const kernel = getKernel() as unknown as BrepEngineApi
    const solid = dxfToSolid(kernel, DONUT_DXF, { depth: 1, targetLongSide: 20 })
    // 10 的长边 → 放大 2 倍：面积 84 → 336；depth 恒 1（缩放只作用在 z=0 的面上）。
    expect(kernel.getVolume(solid)).toBeGreaterThan(336 * 0.99)
    expect(kernel.getVolume(solid)).toBeLessThan(336 * 1.01)
    const bb = kernel.getBoundingBox(solid, false)
    expect(bb.xmax - bb.xmin).toBeCloseTo(20, 1)
    expect(bb.ymax - bb.ymin).toBeCloseTo(20, 1)
    expect(bb.zmax - bb.zmin).toBeCloseTo(1, 3)
  }, 120_000)

  it('轴向：缺口仍在 +X+Y（不镜像、不倒置）', async () => {
    const { initOcctWasm, getKernel } = await import('../src/occt-kernel/occtKernel')
    await initOcctWasm()
    const kernel = getKernel() as unknown as BrepEngineApi
    // targetLongSide = 10 → 比例 1，坐标可读：居中后 bbox = [-5,5]²。
    const solid = dxfToSolid(kernel, L_SHAPE_DXF, { depth: 1, targetLongSide: 10 })
    // 缺口象限（居中后的 (3,3)）：应当**空**；镜像/倒置会让它变实心。
    expect(kernel.containsPoint(solid, { x: 3, y: 3, z: 0.5 }, 1e-6)).toBe(false)
    // 实体象限（居中后的 (-3,-3)）：应当**实**。
    expect(kernel.containsPoint(solid, { x: -3, y: -3, z: 0.5 }, 1e-6)).toBe(true)
  }, 120_000)

  it('空 DXF → 抛错（不产出一个看不见的空实体）', async () => {
    const { initOcctWasm, getKernel } = await import('../src/occt-kernel/occtKernel')
    await initOcctWasm()
    const kernel = getKernel() as unknown as BrepEngineApi
    const empty = ['0', 'SECTION', '2', 'ENTITIES', '0', 'ENDSEC', '0', 'EOF'].join('\n')
    expect(() => dxfToSolid(kernel, empty, { depth: 1 })).toThrow(/轮廓|DXF/)
  }, 120_000)

  it('depth 非正数 → 抛错（不发一条必然失败的语句）', () => {
    expect(() => dxfToSolid({} as unknown as BrepEngineApi, L_SHAPE_DXF, { depth: 0 })).toThrow(/depth/)
  })
})

describe('DXF 通用图层与实体补齐（大小写不敏感 / polyline 图层 / ELLIPSE / SPLINE / importDxfLayers）', () => {
  const entity = (type: string, layer: string, pairs: string[]): string[] => [
    '0', type, '8', layer, ...pairs,
  ];
  const dxf = (...entries: string[][]): string => [
    '0', 'SECTION', '2', 'ENTITIES',
    ...entries.flat(),
    '0', 'ENDSEC', '0', 'EOF',
  ].join('\n');

  const square = (layer: string, x = 0, size = 4): string[] =>
    entity('LWPOLYLINE', layer, [
      '90', '4', '70', '1',
      '10', String(x), '20', '0',
      '10', String(x + size), '20', '0',
      '10', String(x + size), '20', String(size),
      '10', String(x), '20', String(size),
    ]);

  async function realKernel(): Promise<BrepEngineApi> {
    const { initOcctWasm, getKernel } = await import('../src/occt-kernel/occtKernel')
    await initOcctWasm()
    return getKernel() as unknown as BrepEngineApi
  }

  it('GOTCHA: layer 过滤大小写不敏感且 polyline 按层过滤（旧版 polyline 完全不过滤）', async () => {
    const k = await realKernel()
    const text = dxf(square('OUTLINE', 0, 4), square('HOLES', 10, 2));
    const res = importDxf(k, text, 'outline')
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.value).toHaveLength(1)
    const face = k.makeFace(res.value[0]!)
    expect(k.getSurfaceArea(face)).toBeCloseTo(16, 4)
    k.release(face)
    for (const w of res.value) k.release(w)
  })

  it('显式 70=0 的开放 polyline 不组闭合 wire；70=1 闭合', async () => {
    const k = await realKernel()
    const open = dxf(entity('LWPOLYLINE', '0', [
      '90', '3', '70', '0',
      '10', '0', '20', '0',
      '10', '4', '20', '0',
      '10', '4', '20', '4',
    ]));
    expect(importDxf(k, open).ok).toBe(false)
    const closed = dxf(entity('LWPOLYLINE', '0', [
      '90', '3', '70', '1',
      '10', '0', '20', '0',
      '10', '4', '20', '0',
      '10', '4', '20', '4',
    ]));
    const res = importDxf(k, closed)
    expect(res.ok).toBe(true)
    if (res.ok) for (const w of res.value) k.release(w)
  })

  it('ELLIPSE 闭椭圆 → 精确解析 wire（面积 ≈ π·a·b）', async () => {
    const k = await realKernel()
    const text = dxf(entity('ELLIPSE', '0', [
      '10', '0', '20', '0', '30', '0',
      '11', '4', '21', '0', '31', '0',
      '40', '0.5', '41', '0', '42', String(2 * Math.PI),
    ]))
    const res = importDxf(k, text)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.value).toHaveLength(1)
    const face = k.makeFace(res.value[0]!)
    // major = 4, minor = 4 * 0.5 = 2 → π·a·b = 8π
    expect(k.getSurfaceArea(face)).toBeCloseTo(8 * Math.PI, 2)
    k.release(face)
    for (const w of res.value) k.release(w)
  })

  it('SPLINE fit points → 采样组闭合 wire', async () => {
    const k = await realKernel()
    const text = dxf(entity('SPLINE', '0', [
      '70', '1', '71', '3',
      '11', '0', '21', '0',
      '11', '6', '21', '0',
      '11', '6', '21', '4',
      '11', '0', '21', '4',
      '11', '0', '21', '0',
    ]))
    const res = importDxf(k, text)
    expect(res.ok).toBe(true)
    if (res.ok) for (const w of res.value) k.release(w)
  })

  it('importDxfLayers: include/exclude 互斥、大小写不敏感、无层报错、逐层分组', async () => {
    const k = await realKernel()
    const text = dxf(square('Outer', 0, 4), square('Inner', 10, 2))
    const both = importDxfLayers(k, text, { include: ['outer'], exclude: ['inner'] })
    expect(both.ok).toBe(false)
    if (!both.ok) expect(both.error.code).toBe('VALIDATION_FAILED')

    const missing = importDxfLayers(k, text, { include: ['nope'] })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error.code).toBe('DXF_IMPORT_FAILED')

    const strict = importDxfLayers(k, text, { include: ['OUTER'], caseInsensitive: false })
    expect(strict.ok).toBe(false)

    const included = importDxfLayers(k, text, { include: ['outer'] })
    expect(included.ok).toBe(true)
    if (included.ok) {
      expect(included.value.map((g) => g.layer)).toEqual(['Outer'])
      expect(included.value[0]!.wires).toHaveLength(1)
      for (const g of included.value) for (const w of g.wires) k.release(w)
    }

    const excluded = importDxfLayers(k, text, { exclude: ['INNER'] })
    expect(excluded.ok).toBe(true)
    if (excluded.ok) {
      expect(excluded.value.map((g) => g.layer)).toEqual(['Outer'])
      for (const g of excluded.value) for (const w of g.wires) k.release(w)
    }
  })

  it('parseDxfEntities: polylineEntities carries layer and closed flag', () => {
    const parsed = parseDxfEntities(dxf(square('WALL', 1, 3)))
    expect(parsed.polylineEntities).toHaveLength(1)
    expect(parsed.polylineEntities![0]!.layer).toBe('WALL')
    expect(parsed.polylineEntities![0]!.closed).toBe(true)
    expect(parsed.polylines).toHaveLength(1)
  })
})
