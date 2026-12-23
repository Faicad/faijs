/**
 * @vitest-environment node
 *
 * P21 文本解析验收（2026-12-13，设计 §9.1）：
 * 实体/参数/头的解析、字符串转义与注释、跨行实体、严格与非严格恢复、
 * 字节上限、非 UTF-8 容错、单位、SEAM_CURVE 解引用、断链与环、菱形引用、
 * 几何索引与 AI 摘要。
 */

import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { parseStepText, parseStepBuffer, describeStepForAi, readStepUnits } from '../../src/step/parse-step-text'
import { extractStepGeometry } from '../../src/step/extract-step-geometry'
import { decodeStepString, StepParseError, type StepDiagnostic } from '../../src/step/p21-parser'

/** Wrap a DATA body in a minimal but valid STEP skeleton. */
function step(body: string): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    "FILE_DESCRIPTION(('test'),'2;1');",
    "FILE_NAME('part.step','2026-12-13T00:00:00',(''),(''),'faijs','faijs','');",
    "FILE_SCHEMA(('AP214'));",
    'ENDSEC;',
    'DATA;',
    body,
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n')
}

const BOX_BODY = [
  "#1 = CARTESIAN_POINT('',(0.,0.,0.));",
  "#2 = CARTESIAN_POINT('',(10.,0.,0.));",
  "#3 = CARTESIAN_POINT('',(10.,0.,10.));",
  "#10 = DIRECTION('',(0.,0.,1.));",
  "#11 = AXIS2_PLACEMENT_3D('',#1,#10,#10);",
  "#20 = LINE('',#1,#2);",
  "#30 = CIRCLE('',#11,5.);",
  "#40 = EDGE_CURVE('',#1,#2,#20,.T.);",
  "#41 = ORIENTED_EDGE('',*,*,#40,.T.);",
  "#42 = EDGE_LOOP('',(#41));",
  "#43 = FACE_OUTER_BOUND('',#42,.T.);",
  "#44 = CYLINDRICAL_SURFACE('',#11,5.);",
  "#45 = ADVANCED_FACE('',(#43),#44,.T.);",
  "#46 = CLOSED_SHELL('',(#45));",
  "#47 = MANIFOLD_SOLID_BREP('',#46);",
  "#60 = SI_UNIT(.MILLI.,.METRE.);",
].join('\n')

const codes = (diagnostics: StepDiagnostic[]): string[] => diagnostics.map((d) => d.code)

describe('parseStepText: 词法与实体', () => {
  it('解析头、引用、数字、枚举与字符串', () => {
    const model = parseStepText(step(BOX_BODY))
    expect(model.header.schema).toBe('AP214')
    expect(model.header.fileName?.name).toBe('part.step')
    const edge = model.entities.get(40)
    expect(edge?.type).toBe('EDGE_CURVE')
    expect(edge?.params[1]).toEqual({ kind: 'ref', id: 1 })
    expect(edge?.params[4]).toEqual({ kind: 'enum', value: 'T' })
    const point = model.entities.get(3)
    const coords = point?.params[1]
    expect(coords?.kind).toBe('list')
    expect(model.byType.get('CARTESIAN_POINT')?.length).toBe(3)
    expect(model.diagnostics).toEqual([])
  })

  it('处理撇号转义、\\X2\\ 序列、/* */ 注释与跨行实体', () => {
    const body = [
      "/* a comment ; with punctuation ( ) */",
      "#1 = CARTESIAN_POINT('it''s a point',",
      '  (0.,1.,2.));',
      "#2 = PRODUCT('\\X2\\6D4B8BD5\\X0\\', 'name', '', ());",
    ].join('\n')
    const model = parseStepText(step(body), { includeRaw: true })
    expect(model.diagnostics).toEqual([])
    expect(model.entities.get(1)?.params[0]).toEqual({ kind: 'string', value: "it's a point" })
    expect(model.entities.get(2)?.params[0]).toEqual({ kind: 'string', value: '测试' })
    expect(model.entities.get(1)?.raw).toContain("'it''s a point'")
    expect(model.entities.get(1)?.span?.end).toBeGreaterThan(model.entities.get(1)?.span?.start ?? 0)
  })

  it('重复 id 记 E_STEP_SYNTAX 且保留首个定义', () => {
    const model = parseStepText(step("#1 = CARTESIAN_POINT('',(0.,0.,0.));\n#1 = CARTESIAN_POINT('',(1.,1.,1.));"))
    expect(codes(model.diagnostics)).toContain('E_STEP_SYNTAX')
    expect(model.entities.size).toBe(1)
  })

  it('非严格模式：畸形实体跳到下一个分号继续，带字符偏移', () => {
    const body = ['#1 = CARTESIAN_POINT(\'\',(0.,0.,0.);', "#2 = CARTESIAN_POINT('',(1.,2.,3.));"].join('\n')
    const model = parseStepText(step(body))
    const syntax = model.diagnostics.filter((d) => d.code === 'E_STEP_SYNTAX')
    expect(syntax.length).toBeGreaterThan(0)
    expect(typeof syntax[0].offset).toBe('number')
    // 后续实体仍被解析：错误恢复不能吞掉余下文件
    expect(model.entities.get(2)?.type).toBe('CARTESIAN_POINT')
  })

  it('严格模式：首个语法错误抛 StepParseError（code + offset）', () => {
    const body = ['#1 = CARTESIAN_POINT(\'\',(0.,0.,0.);'].join('\n')
    let caught: unknown
    try {
      parseStepText(step(body), { strict: true })
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(StepParseError)
    expect((caught as StepParseError).code).toBe('E_STEP_SYNTAX')
    expect((caught as StepParseError).offset).toBeGreaterThan(0)
  })

  it('超过 maxTextBytes 抛 E_STEP_TOO_LARGE，不返回部分结果', () => {
    const text = step(BOX_BODY)
    expect(() => parseStepText(text, { maxTextBytes: 32 })).toThrowError(/E_STEP_TOO_LARGE/)
    expect(() => parseStepText(text, { maxTextBytes: 1 })).toThrow(StepParseError)
  })

  it('buildTypeIndex=false 时不建类型索引', () => {
    const model = parseStepText(step(BOX_BODY), { buildTypeIndex: false })
    expect(model.byType.size).toBe(0)
    expect(model.entities.size).toBeGreaterThan(0)
  })
})

describe('parseStepBuffer: 字节解码', () => {
  it('非 UTF-8 字节解码为替换字符而不抛错', () => {
    // GBK 编码的“测” = 0xB2 0xE2，在 UTF-8 里是非法序列。
    const text = step("#1 = PRODUCT('\u{FFFD}\u{FFFD}', 'x', '', ());")
    const bytes = new TextEncoder().encode(text)
    const _gbk = new Uint8Array([...bytes])
    // 把两个替换字符换成原始 GBK 字节
    const idx = new TextDecoder().decode(bytes).indexOf('\u{FFFD}')
    const raw = new Uint8Array(bytes.length)
    raw.set(bytes.subarray(0, idx))
    raw[idx] = 0xb2
    raw[idx + 1] = 0xe2
    raw.set(bytes.subarray(idx + 6), idx + 2)
    const model = parseStepBuffer(raw, { strict: false, maxTextBytes: 1_000_000, includeRaw: false, buildTypeIndex: true })
    expect(model.entities.get(1)?.type).toBe('PRODUCT')
    const name = model.entities.get(1)?.params[0]
    expect(name?.kind).toBe('string')
    expect(String((name as { value: string }).value)).toContain('\u{FFFD}')
    expect(codes(model.diagnostics)).not.toContain('E_STEP_SYNTAX')
  })
})

describe('extractStepGeometry', () => {
  it('单位显式呈现（SI 前缀不进数值）', () => {
    const index = extractStepGeometry(parseStepText(step(BOX_BODY)))
    expect(index.units).toEqual([{ name: 'METRE', prefix: 'MILLI' }])
    const described = describeStepForAi(step(BOX_BODY))
    expect(described.units).toEqual([{ name: 'METRE', prefix: 'MILLI' }])
  })

  it('SEAM_CURVE 解到裸曲线并保留 surfaceCurveRef', () => {
    const body = [BOX_BODY, "#50 = SEAM_CURVE('',#30,(#51),.PCURVE_S1.);"].join('\n')
    const index = extractStepGeometry(parseStepText(step(body)))
    const seam = index.curves.get(50)
    expect(seam?.kind).toBe('circle')
    expect(seam?.surfaceCurveRef).toBe(50)
    expect(seam?.radius).toBe(5)
    // 裸曲线本身也可查
    expect(index.curves.get(30)?.kind).toBe('circle')
  })

  it('面 → 边环 → 边解析，曲面类型映射为 cylinder', () => {
    const index = extractStepGeometry(parseStepText(step(BOX_BODY)))
    const face = index.faces.get(45)
    expect(face?.kind).toBe('cylinder')
    expect(face?.surfaceRef).toBe(44)
    expect(face?.edgeRefs).toEqual([40])
    expect(index.solids).toEqual([47])
    expect(index.radii).toEqual([5])
  })

  it('断链写 E_STEP_MISSING_REF，不静默跳过', () => {
    const body = [
      "#43 = FACE_OUTER_BOUND('',#42,.T.);",
      "#45 = ADVANCED_FACE('',(#43),#44,.T.);",
    ].join('\n')
    const index = extractStepGeometry(parseStepText(step(body)))
    expect(codes(index.diagnostics)).toContain('E_STEP_MISSING_REF')
  })

  it('环引用判环并记诊断，不无限递归', () => {
    const body = "#70 = SURFACE_CURVE('',#70,(),.PCURVE_S1.);"
    const index = extractStepGeometry(parseStepText(step(body)))
    expect(codes(index.diagnostics)).toContain('E_STEP_SYNTAX')
  })

  it('菱形引用（同一点被多条边引用）不误判为环', () => {
    const body = [
      "#1 = CARTESIAN_POINT('',(0.,0.,0.));",
      "#2 = CARTESIAN_POINT('',(1.,0.,0.));",
      "#20 = LINE('',#1,#2);",
      "#40 = EDGE_CURVE('',#1,#2,#20,.T.);",
      "#41 = EDGE_CURVE('',#2,#1,#20,.T.);",
    ].join('\n')
    const model = parseStepText(step(body))
    const index = extractStepGeometry(model)
    expect(index.diagnostics).toEqual([])
    // 同一条 LINE、同一对点被两条边共享：这是菱形引用，不是环。
    expect(index.curves.get(20)?.pointRefs).toEqual([1, 2])
    expect(model.entities.has(40)).toBe(true)
    expect(model.entities.has(41)).toBe(true)
  })
})

describe('describeStepForAi', () => {
  it('给出计数、半径词汇表与显式点包围盒', () => {
    const d = describeStepForAi(step(BOX_BODY), {
      strict: false,
      maxTextBytes: 1_000_000,
      includeRaw: false,
      buildTypeIndex: true,
      maxDiagnostics: 5,
    })
    expect(d.schema).toBe('AP214')
    expect(d.entityCount).toBe(16)
    expect(d.solids).toBe(1)
    expect(d.faces).toBe(1)
    expect(d.edges).toBe(1)
    expect(d.radii).toEqual([5])
    expect(d.approximateExplicitPointBounds).toEqual({ min: [0, 0, 0], max: [10, 0, 10] })
    expect(d.bytes).toBeGreaterThan(0)
    expect(d.diagnostics).toEqual([])
  })
})

describe('复杂实例（P21 真实导出形态）', () => {
  it('复合实例的多个 typed 部分之间没有逗号也能解析', () => {
    const body = [
      "#42 = ( GEOMETRIC_REPRESENTATION_CONTEXT(2) PARAMETRIC_REPRESENTATION_CONTEXT() REPRESENTATION_CONTEXT('2D SPACE','') );",
      '#346 = ( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) );',
      '#347 = ( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) );',
    ].join('\n')
    const model = parseStepText(step(body))
    expect(model.diagnostics).toEqual([])
    const ctx = model.entities.get(42)
    expect(ctx?.type).toBe('COMPLEX')
    expect(ctx?.params.map((p) => (p.kind === 'typed' ? p.name : p.kind))).toEqual([
      'GEOMETRIC_REPRESENTATION_CONTEXT',
      'PARAMETRIC_REPRESENTATION_CONTEXT',
      'REPRESENTATION_CONTEXT',
    ])
    // 单位写在复合实例内部，必须从 typed 部分里取出，而不是只在独立 SI_UNIT 里找。
    expect(readStepUnits(model)).toEqual([
      { name: 'METRE', prefix: 'MILLI' },
      { name: 'RADIAN' },
    ])
    expect(extractStepGeometry(model).units).toEqual(readStepUnits(model))
  })

  it('普通参数列表仍然强制逗号分隔（非严格模式记诊断而不吞并）', () => {
    const model = parseStepText(step('#50 = CARTESIAN_POINT(\'p\',(1 2 3));'), {
      strict: false,
      maxTextBytes: 1_000_000,
      includeRaw: false,
      buildTypeIndex: true,
    })
    expect(model.entities.has(50)).toBe(false)
    expect(model.diagnostics[0]?.code).toBe('E_STEP_SYNTAX')
  })

  it('真实夹具 cube5 全量解析：零诊断、单位 mm、面/体计数与文件一致', () => {
    const bytes = readFileSync(new URL('../../../fixtures/data/cube5.step', import.meta.url))
    const model = parseStepBuffer(bytes)
    expect(model.diagnostics).toEqual([])
    expect(model.header.schema).toContain('AUTOMOTIVE_DESIGN')
    const index = extractStepGeometry(model)
    expect(index.units).toContainEqual({ name: 'METRE', prefix: 'MILLI' })
    expect(index.faces.size).toBe(9)
    expect(index.solids.length).toBe(2)
    expect(index.radii).toEqual([10])
    const ai = describeStepForAi(bytes.toString('utf8'))
    expect(ai.diagnostics).toEqual([])
    expect(ai.faces).toBe(9)
    expect(ai.solids).toBe(2)
  })
})

describe('decodeStepString', () => {
  it('解码 \\X\\hh、\\S\\c 与撇号，未知转义原样保留', () => {
    expect(decodeStepString("a''b")).toBe("a'b")
    expect(decodeStepString('\\X\\41')).toBe('A')
    expect(decodeStepString('\\S\\A')).toBe(String.fromCharCode(0x41 + 128))
    const winPath = ['C', ':', '\\temp'].join('')
    expect(decodeStepString(winPath)).toBe(winPath)
  })
})
