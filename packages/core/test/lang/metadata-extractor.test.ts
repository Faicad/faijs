/**
 * metadata-extractor — UiMetadata 提取器单元测试
 *
 * 覆盖：op/param/import/function/block 行分类；lines 面与现状 analyzeCode
 * 语义一致（id = 's'+lineNo）；keep 表；容器/扁平行号语义。完整对拍在
 * packages/tests/faijs/no-ir/parity/（A-16，fixture 全集）。
 */

import { describe, it, expect } from 'vitest'
import { extractMetadata, throwReferenceError } from '../../src/lang/metadata-extractor'
import LINES_GOLDEN from './__fixtures__/lines-golden.json'

/**
 * `analyzeCode` 已迁至 `@faicad/scene-kernel/feature-tree`（2026-10-17，A4）。
 * 旧实现就是 `extractMetadata(code).lines`，此处 helper 与其逐字等价。
 */
const analyzeCode = (code: string) => extractMetadata(code).lines
import { asStmtId } from '../../src/identity'
import { ParseError } from '../../src/lang/parse-error'
import { S4_SAFE_GLOBALS } from '../../src/lang/security-scanner'

describe('extractMetadata: 行分类与表', () => {
  it('扁平 op 行 → lines；参数行 → params（不进 lines）', () => {
    const code = [
      'const size = 20',
      'let part0 = cad.box(size, size, size)',
      'let part1 = cad.translate(part0, { offset: [5, 0, 0] })',
    ].join('\n')
    const meta = extractMetadata(code)
    expect(meta.lines).toHaveLength(2)
    expect(meta.params).toHaveLength(1)
    expect(meta.params[0]).toMatchObject({ name: 'size', value: 20, computed: false })
    expect(meta.lines[0]).toMatchObject({
      id: asStmtId('s2'),
      callee: 'box',
      outputs: ['part0'],
      hasAssignment: true,
      hasComputedArgs: false,
      line: 2,
    })
    // refs：size 是参数，位置实参 var-ref → refs 含 size
    expect(meta.lines[0].refs).toEqual(['size'])
  })

  it('import 行 → imports 表（namespace：localName/packageName）', () => {
    const meta = extractMetadata("import * as mech from 'test-fixture-lib'\nlet p = cad.box(1, 2, 3)")
    expect(meta.imports).toHaveLength(1)
    expect(meta.imports[0]).toMatchObject({
      kind: 'namespace',
      localName: 'mech',
      specifier: 'test-fixture-lib',
      packageName: 'test-fixture-lib',
    })
  })

  it('function 行 → functions 表（名字/形参/原文）', () => {
    const code = [
      'function makeDouble(x) {',
      '  return cad.scale(x, 2)',
      '}',
      'let part0 = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })',
    ].join('\n')
    const meta = extractMetadata(code)
    expect(meta.functions).toHaveLength(1)
    expect(meta.functions[0]).toMatchObject({ name: 'makeDouble', params: ['x'], lineNo: 1 })
    expect(meta.functions[0].body).toContain('return cad.scale(x, 2)')
    expect(meta.lines).toHaveLength(1)
  })

  it('if 块 → blocks 只读节点（kind=condition，R8）', () => {
    const code = [
      'const useSphere = true',
      'let part0 = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })',
      'if (useSphere) {',
      '  let part1 = cad.sphere({ radius: 2 })',
      '}',
    ].join('\n')
    const meta = extractMetadata(code)
    expect(meta.lines).toHaveLength(1)
    expect(meta.blocks).toHaveLength(1)
    expect(meta.blocks[0]).toMatchObject({ kind: 'condition', astKind: 'IfStatement', lineNo: 3 })
    expect(meta.blocks[0].source).toContain('if (useSphere)')
  })

  it('循环语句 → E_CONTROL_FLOW（2026-12-11 控制流收窄）', () => {
    const code = [
      'let part0 = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })',
      'for (let i = 0; i < 3; i++) {',
      '  let part1 = cad.sphere({ radius: i + 1 })',
      '}',
    ].join('\n')
    expect(() => extractMetadata(code)).toThrow(/for loops are not allowed in faijs model code/)
  })

  it('keep / keepHidden / hide 独立语句 → 声明列表（kept × hidden 三个组合）', () => {
    const code = [
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'let part1 = cad.box(20, 20, 20, { pnt: [0, -10, -10] })',
      'let part2 = cad.union(part0, part1)',
      'part0.keep()',
      'part1.keepHidden()',
      'part2.hide()',
    ].join('\n')
    const meta = extractMetadata(code)
    expect(meta.keep).toEqual([
      { target: 'part0', kept: true, hidden: false, verb: 'keep', line: 4 },
      { target: 'part1', kept: true, hidden: true, verb: 'keepHidden', line: 5 },
      { target: 'part2', kept: false, hidden: true, verb: 'hide', line: 6 },
    ])
    // keep 语句不是 op 语句：不进 lines（无输出、无参数、不进 callees）
    expect(meta.lines).toHaveLength(3)
    expect(meta.lines.map((l) => l.callee)).not.toContain('keep')
  })

  it('参数位 keep / keepHidden 一律拒绝（keep 只能独立成句）', () => {
    const withKeep = [
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'let part1 = cad.union(part0, { keep: [part0] })',
    ].join('\n')
    expect(() => extractMetadata(withKeep)).toThrow(/not an op option/)
    const withKeepHidden = [
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'let part1 = cad.union(part0, { keepHidden: true })',
    ].join('\n')
    expect(() => extractMetadata(withKeepHidden)).toThrow(/not an op option/)
  })

  it('keep 语句形态校验：带实参 / 命名空间写法都报 E_STATEMENT', () => {
    const withArg = [
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'part0.keep(part0)',
    ].join('\n')
    expect(() => extractMetadata(withArg)).toThrow(/takes no arguments/)
    const nsForm = [
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'cad.keep(part0)',
    ].join('\n')
    expect(() => extractMetadata(nsForm)).toThrow(/is not supported/)
  })

  it('容器代码：行号 = 原文行号（容器不封装）', () => {
    const code = [
      'export default async (cad) => {',
      '  let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      '  return { shape: part0, name: \'demo\' }',
      '}',
    ].join('\n')
    const meta = extractMetadata(code)
    expect(meta.lines).toHaveLength(1)
    expect(meta.lines[0].line).toBe(2)
    expect(meta.meta).toEqual({ name: 'demo' })
    expect(meta.terminalShapes?.[0]).toEqual({ id: 'part0', meta: { name: 'demo' } })
  })

  it('行号与现状 analyzeCode 一致（扁平封装偏移扣减）', () => {
    const code = [
      'const size = 20',
      '',
      'let part0 = cad.box(size, size, size)',
    ].join('\n')
    const meta = extractMetadata(code)
    expect(meta.lines[0].line).toBe(3)
    expect(analyzeCode(code)[0].line).toBe(3)
  })
})

describe('extractMetadata: HostArg 引用形态与 hasComputedArgs', () => {
  it('param-ref in object（radius:radius → param-ref）', () => {
    const code = [
      'const radius = 10',
      'let part1 = cad.sphere({ radius: radius, pnt: [30, 0, 0] })',
    ].join('\n')
    const meta = extractMetadata(code)
    expect(meta.lines[0].positional[0]).toEqual({
      radius: { kind: 'param-ref', name: 'radius' },
      pnt: [30, 0, 0],
    })
    expect(meta.lines[0].hasComputedArgs).toBe(false)
  })

  it('折叠表达式引用参数 → computed=true（F1-E1）', () => {
    const code = [
      'const base = 20',
      'let part0 = cad.box(base + 20, base + 20, base + 20, { pnt: [-0.5 * (base + 20), -0.5 * (base + 20), -0.5 * (base + 20)] })',
    ].join('\n')
    const meta = extractMetadata(code)
    expect(meta.lines[0].positional[0]).toBe(40)
    expect(meta.lines[0].hasComputedArgs).toBe(true)
  })

  it('纯字面量折叠不标 computed；负字面量是字面量', () => {
    const code = 'let part0 = cad.box(20 + 4 * 3, 20 + 4 * 3, 20 + 4 * 3, { pnt: [-0.5 * (20 + 4 * 3), -0.5 * (20 + 4 * 3), -0.5 * (20 + 4 * 3)] })'
    const meta = extractMetadata(code)
    expect(meta.lines[0].positional[0]).toBe(32)
    expect(meta.lines[0].hasComputedArgs).toBe(false)

    const neg = 'let part1 = cad.fai_drill(part0, { diameter: 5, position: [0, 10, -10] })'
    const meta2 = extractMetadata('let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })\n' + neg)
    expect(meta2.lines[1].args.position).toEqual([0, 10, -10])
    expect(meta2.lines[1].hasComputedArgs).toBe(false)
  })

  it('引用语句变量的表达式 → expr-ref（文本 + refs）且 computed=true', () => {
    const code = [
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'let part1 = cad.box(part0 + 1, part0 + 1, part0 + 1, { pnt: [-0.5 * (part0 + 1), -0.5 * (part0 + 1), -0.5 * (part0 + 1)] })',
    ].join('\n')
    const meta = extractMetadata(code)
    const first = meta.lines[1].positional[0] as { kind: string; text: string; refs: string[]; params: string[] }
    expect(first.kind).toBe('expr-ref')
    expect(first.text).toBe('part0 + 1')
    expect(first.refs).toEqual(['part0'])
    expect(meta.lines[1].hasComputedArgs).toBe(true)
  })

  it('成员方法调用：receiver/refs；解构：outputKeys', () => {
    const code = [
      "let asm0 = cad.assembly({ name: 'A' })",
      'asm0.do_assemble()',
      'let part0 = cad.box(10, 10, 10)',
      'const { front: part1, back: part2 } = cad.fai_split(part0)',
    ].join('\n')
    const meta = extractMetadata(code)
    expect(meta.lines[1]).toMatchObject({
      callee: 'do_assemble',
      receiver: 'asm0',
      outputs: [],
      hasAssignment: false,
      refs: ['asm0'],
    })
    expect(meta.lines[3]).toMatchObject({
      outputs: ['part1', 'part2'],
      outputKeys: ['front', 'back'],
    })
  })

  it('命名空间 import 调用：namespace + packageName', () => {
    const code = [
      "import * as mech from 'test-fixture-lib'",
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      "let part1 = mech.makeHeadstock(part0, { axis: 'x' })",
    ].join('\n')
    const meta = extractMetadata(code)
    expect(meta.lines[1]).toMatchObject({
      namespace: 'mech',
      packageName: 'test-fixture-lib',
      outputs: ['part1'],
    })
  })
})

describe('extractMetadata: 语法自由回归（A-6/A-7/A-11）', () => {
  it('A-6 if 块：timeline 只读节点（单个 block 条目，不展开/不聚合）', () => {
    const code = [
      'const wide = true',
      'let parts = cad.array({ n: 3, step: 10 })',
      'if (wide) {',
      '  cad.box(10, 10, 10, { pnt: [15, -5, 0] })',
      '}',
    ].join('\n')
    const meta = extractMetadata(code)
    expect(meta.lines).toHaveLength(1)
    expect(meta.blocks).toHaveLength(1)
    const b = meta.blocks[0]
    expect(b.kind).toBe('condition')
    expect(b.astKind).toBe('IfStatement')
    expect(b.lineNo).toBe(3)
    expect(b.source).toContain('if (wide)')
    expect(meta.lines.every((l) => l.callee !== 'box' || l.line === 1)).toBe(true)
  })

  it('A-7 链式接收者：let w1 = w0.rect(...) → callee=rect receiver=w0', () => {
    const code = [
      'let w0 = cad.profile({ closed: true })',
      'let w1 = w0.rect(100, 100)',
    ].join('\n')
    const meta = extractMetadata(code)
    expect(meta.lines).toHaveLength(2)
    expect(meta.lines[1]).toMatchObject({
      callee: 'rect',
      receiver: 'w0',
      outputs: ['w1'],
      hasAssignment: true,
    })
    expect(meta.lines[1].refs).toContain('w0')
  })

  it('A-11 派生常量/负字面量/自由语法：MetadataExtractor 零改动全通过', () => {
    const code = [
      'const OUTX = 24',
      'const INX = OUTX - 10',
      'let part0 = cad.box(INX, -10, 30, { pnt: [-0.5 * INX, 5, -15] })',
    ].join('\n')
    const meta = extractMetadata(code)
    expect(meta.lines).toHaveLength(1)
    expect(meta.params).toHaveLength(2)
    // OUTX 纯字面量参数
    expect(meta.params[0]).toMatchObject({ name: 'OUTX', value: 24, computed: false })
    // INX 引用参数 → computed 只读参数
    expect(meta.params[1]).toMatchObject({ name: 'INX', computed: true })
    // op 行参数求值：INX 已声明（computed 参数无值）→ 引用走 expr 语义或折叠失败场景不抛错
    const line = meta.lines[0]
    expect(line.callee).toBe('box')
    expect(line.line).toBe(3)
  })

  it('A-11 条件块：只读节点不分析内部语义', () => {
    const code = [
      'let part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'if (part0 != null) {',
      '  cad.box(5, 5, 5)',
      '}',
    ].join('\n')
    const meta = extractMetadata(code)
    expect(meta.lines).toHaveLength(1)
    expect(meta.blocks).toHaveLength(1)
    expect(meta.blocks[0].kind).toBe('condition')
  })
})

describe('extractMetadata: lines 与固定 fixture 逐字相等（原 A-16 抽样）', () => {
  // `analyzeCode` 已随实现迁出本包，这条断言不再能「与另一个函数对拍」——
  // 它现在与**固化下来的期望值**对拍（`__fixtures__/lines-golden.json`，
  // A4 之前用同一份提取器生成）。形状一旦漂移，这里先红。
  it('抽样语句行：字段逐字相等、id = s + lineNo', () => {
    const golden = LINES_GOLDEN as { code: string; lines: unknown[] }[]
    for (const { code, lines: expected } of golden) {
      const actual = extractMetadata(code).lines
      expect(actual.length, code).toBe(expected.length)
      for (let i = 0; i < actual.length; i++) {
        expect(actual[i], `${code} #${i}`).toEqual(expected[i])
        expect(String(actual[i].id)).toBe(`s${actual[i].line}`)
      }
    }
  })
})

describe('extractMetadata: 装配语句识别（P2-f4）', () => {
  it('cad.assembly + asmN.do_assemble：摘要 {name, memberCount, constraintTypes}，普通行不标记', () => {
    const code = [
      'const part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'const part1 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'const asm1 = cad.assembly({',
      "  name: 'demo',",
      '  members: [part0, part1],',
      '  constraints: [',
      "    { type: 'mate', a: { part: 'part0', face: 0 }, b: { part: 'part1', face: 3 } },",
      "    { type: 'distance', a: { part: 'part0', face: 1 }, b: { part: 'part1', face: 2 }, value: 5 },",
      '  ],',
      '})',
      'asm1.do_assemble()',
      'let part2 = cad.translate(part0, { offset: [0, 0, 5] })',
    ].join('\n')
    const meta = extractMetadata(code)
    const asmLine = meta.lines.find((l) => l.callee === 'assembly')!
    expect(asmLine.namespace).toBeUndefined()
    expect(asmLine.outputs).toEqual(['asm1'])
    expect(asmLine.isAssembly).toBe(true)
    // 摘要不提取约束全文，只给类型名列表
    expect(asmLine.assembly).toEqual({
      name: 'demo',
      memberCount: 2,
      constraintTypes: ['mate', 'distance'],
    })
    // 约束全文仍走 args 通道（宿主 structuralStmtArgs 保留）
    expect(Array.isArray(asmLine.args.constraints)).toBe(true)
    // do_assemble 行：receiver 调用 → isAssembly，无 assembly 摘要字段
    const doLine = meta.lines.find((l) => l.callee === 'do_assemble')!
    expect(doLine).toMatchObject({ receiver: 'asm1', hasAssignment: false })
    expect(doLine.isAssembly).toBe(true)
    expect(doLine.assembly).toBeUndefined()
    // 普通 op 行不标记
    const tLine = meta.lines.find((l) => l.callee === 'translate')!
    expect(tLine.isAssembly).toBeUndefined()
  })

  it('cad.assembly + asmN.solve()：无 name 摘要；solve 行 isAssembly + outputs', () => {
    const code = [
      'const part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'const part1 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'const asm1 = cad.assembly({',
      '  members: [part0, part1],',
      '  constraints: [',
      "    { type: 'align', a: { part: 'part0', face: 0 }, b: { part: 'part1', face: 3 } },",
      '  ],',
      '})',
      'const pose = asm1.solve()',
    ].join('\n')
    const meta = extractMetadata(code)
    const asmLine = meta.lines.find((l) => l.callee === 'assembly')!
    expect(asmLine.isAssembly).toBe(true)
    expect(asmLine.assembly).toEqual({
      memberCount: 2,
      constraintTypes: ['align'],
    })
    expect(asmLine.assembly?.name).toBeUndefined()
    const solveLine = meta.lines.find((l) => l.callee === 'solve')!
    expect(solveLine).toMatchObject({ receiver: 'asm1', outputs: ['pose'], hasAssignment: true })
    expect(solveLine.isAssembly).toBe(true)
  })

  it('含 face_mate legacy 约束：constraintTypes 收录 face_mate', () => {
    const code = [
      'const part0 = cad.box(20, 20, 20, { pnt: [-10, -10, -10] })',
      'const part1 = cad.box(10, 10, 10, { pnt: [-5, -5, -5] })',
      'const asm1 = cad.assembly({',
      '  members: [part0, part1],',
      '  constraints: [',
      "    { type: 'face_mate', a: { part: 'part0', face: 0 }, b: { part: 'part1', face: 3 } },",
      '  ],',
      '})',
      'asm1.do_assemble()',
    ].join('\n')
    const meta = extractMetadata(code)
    const asmLine = meta.lines.find((l) => l.callee === 'assembly')!
    expect(asmLine.isAssembly).toBe(true)
    expect(asmLine.assembly?.constraintTypes).toEqual(['face_mate'])
    expect(asmLine.assembly?.memberCount).toBe(2)
    // args 通道保留完整约束对象（face_mate 无 value 字段）
    const c = (asmLine.args.constraints as Record<string, unknown>[])[0]
    expect(c.type).toBe('face_mate')
  })

  it('第三方库命名空间 assembly 不标记（归属 cad 缺省命名空间）', () => {
    const code = [
      "import * as mech from 'test-fixture-lib'",
      'let a = mech.assembly({ members: [1, 2], constraints: [] })',
    ].join('\n')
    const meta = extractMetadata(code)
    const l = meta.lines.find((x) => x.callee === 'assembly')!
    expect(l.namespace).toBe('mech')
    expect(l.isAssembly).toBeUndefined()
    expect(l.assembly).toBeUndefined()
  })
})

describe('A3: 引用错误分类诚实化（E_GLOBAL_NOT_ADMITTED vs E_REFERENCE）', () => {
  it('安全全局被某判定点漏放行 → E_GLOBAL_NOT_ADMITTED（诚实文案，不误导为「语言没有该全局」）', () => {
    for (const name of ['Math', 'JSON', 'Number', 'Infinity', 'undefined'] as const) {
      let err: ParseError | undefined
      try {
        throwReferenceError(name, 7, 'in test')
      } catch (e) {
        err = e as ParseError
      }
      expect(err, `${name} 必须抛 ParseError`).toBeInstanceOf(ParseError)
      expect(err!.code, `${name} 必须是 E_GLOBAL_NOT_ADMITTED`).toBe('E_GLOBAL_NOT_ADMITTED')
      expect(err!.message).toContain('免 import 安全全局')
      expect(err!.message).toContain('S4_SAFE_GLOBALS')
    }
  })

  it('真未知标识符 → 仍是 E_REFERENCE（语义不变）', () => {
    let err: ParseError | undefined
    try {
      throwReferenceError('totally_unknown_xyz', 3, 'in test')
    } catch (e) {
      err = e as ParseError
    }
    expect(err).toBeInstanceOf(ParseError)
    expect(err!.code).toBe('E_REFERENCE')
    expect(err!.message).toContain('unknown identifier')
  })

  it('分类逻辑对 S4_SAFE_GLOBALS 全集自洽：每个成员都给 E_GLOBAL_NOT_ADMITTED', () => {
    const mismatched: string[] = []
    for (const name of S4_SAFE_GLOBALS) {
      try {
        throwReferenceError(name, 1, 'in test')
      } catch (e) {
        if ((e as ParseError).code !== 'E_GLOBAL_NOT_ADMITTED') mismatched.push(name)
      }
    }
    expect(mismatched).toEqual([])
  })

  it('集成：shorthand 对象键里的免 import 安全全局被放行（修复「{ Math } 报 E_REFERENCE」）', () => {
    // 曾经 `{ Math }` 在提取阶段抛 E_REFERENCE "unknown shorthand identifier" —— 与 longhand
    // `{ q: Math }` 放行形态矛盾，且文案误导为「Math 不认识」。现与 longhand 一致放行。
    expect(() => extractMetadata('let p = { Math }')).not.toThrow()
    expect(() => extractMetadata('let p = cad.box(1, 1, 1, { segments: 8, center: Math.PI > 3 })')).not.toThrow()
  })

  it('已声明变量的 shorthand 对象键放行，与 longhand 同形；未声明仍报 E_REFERENCE', () => {
    const code = [
      'const contours = [{ segments: [] }]',
      'const f = cad.profile({ plane: "XZ", contours })',
      'const g = cad.profile({ plane: "XZ", contours: contours })',
    ].join('\n')
    const meta = extractMetadata(code)
    expect(meta.lines).toHaveLength(2)
    expect(meta.lines[0].refs).toContain('contours')
    expect(meta.lines[1].refs).toContain('contours')

    let err: ParseError | undefined
    try {
      extractMetadata('const f = cad.profile({ plane: "XZ", missing_contours })')
    } catch (e) {
      err = e as ParseError
    }
    expect(err).toBeInstanceOf(ParseError)
    expect(err!.message).toContain('unknown identifier')
    expect(err!.message).toContain('missing_contours')
  })
})

describe('控制流收窄（2026-12-11）：禁用构造全 AST 位拒绝，if 全位放行', () => {
  /** 构造 → 三位置模板。`%s` 为构造体（声明 + 语句形态由用例给出）。 */
  const positions = (stmt: string): Record<'top' | 'fnBody' | 'arrowBody', string> => ({
    top: `let warm = cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })\n${stmt}`,
    fnBody: [
      'function makePart() {',
      `  ${stmt}`,
      '  return cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })',
      '}',
      'let part0 = makePart()',
    ].join('\n'),
    arrowBody: [
      'const mk = () => {',
      `  ${stmt}`,
      '  return cad.box(1, 1, 1, { pnt: [-0.5, -0.5, -0.5] })',
      '}',
      'let part0 = mk()',
    ].join('\n'),
  })

  /** 禁用构造 × 三位置：一律 E_CONTROL_FLOW（循环安全三缺口收口）。 */
  const banned: Array<[name: string, construct: RegExp, stmt: string]> = [
    ['for', /for loops are not allowed in faijs model code/, 'for (let i = 0; i < 3; i++) { cad.box(1, 1, 1) }'],
    ['for-in', /for-in loops are not allowed in faijs model code/, 'for (const k in { a: 1 }) { cad.box(1, 1, 1) }'],
    ['for-of', /for-of loops are not allowed in faijs model code/, 'for (const v of [1]) { cad.box(1, 1, 1) }'],
    ['while', /while loops are not allowed in faijs model code/, 'while (false) { cad.box(1, 1, 1) }'],
    ['do-while', /do-while loops are not allowed in faijs model code/, 'do { cad.box(1, 1, 1) } while (false)'],
    ['switch', /switch statements are not allowed in faijs model code/, 'switch (1) { case 1: cad.box(1, 1, 1) }'],
    ['try', /try\/catch are not allowed in faijs model code/, 'try { cad.box(1, 1, 1) } catch (e) { }'],
    ['throw', /throw statements are not allowed in faijs model code/, "throw new Error('x')"],
    ['labeled', /labeled statements are not allowed in faijs model code/, 'lbl: cad.box(1, 1, 1)'],
  ]

  for (const [name, reason, stmt] of banned) {
    it(`banned ${name} → E_CONTROL_FLOW at top level / function body / arrow block body`, () => {
      const p = positions(stmt)
      for (const where of ['top', 'fnBody', 'arrowBody'] as const) {
        let err: ParseError | undefined
        try {
          extractMetadata(p[where])
        } catch (e) {
          err = e as ParseError
        }
        expect(err, `${name}@${where} 必须抛 ParseError`).toBeInstanceOf(ParseError)
        expect(err!.code, `${name}@${where} 必须是 E_CONTROL_FLOW`).toBe('E_CONTROL_FLOW')
        expect(err!.message, `${name}@${where} 消息可自纠`).toMatch(reason)
      }
    })
  }

  it('break/continue：裸用（无循环包裹）acorn 解析期即拒；经循环包裹则循环先抛 E_CONTROL_FLOW', () => {
    // break/continue 只能出现在循环/switch 内；循环已被禁 → 任何合法解析路径都到不了
    // Break/Continue case（表项保留是对直构 AST 的防御）。
    expect(() => extractMetadata('if (true) { break }')).toThrow(/break/)
    expect(() => extractMetadata('if (true) { continue }')).toThrow(/continue/)
    expect(() => extractMetadata('while (true) { break }')).toThrow(
      /while loops are not allowed in faijs model code/,
    )
  })

  it('if/else 全位放行（顶层 blocks kind=condition；函数体/箭头块体不抛）', () => {
    const p = positions('if (true) { cad.box(2, 2, 2) } else { cad.box(3, 3, 3) }')
    const meta = extractMetadata(p.top)
    expect(meta.blocks).toHaveLength(1)
    expect(meta.blocks[0].kind).toBe('condition')
    expect(() => extractMetadata(p.fnBody)).not.toThrow()
    expect(() => extractMetadata(p.arrowBody)).not.toThrow()
  })

  it('嵌套位置同样拒绝：函数体 for 内嵌 if、comprehension 箭头体内 while', () => {
    // for 在函数体（外层禁用）——首个命中按访问序（先 for）
    expect(() =>
      extractMetadata([
        'function mk() {',
        '  for (let i = 0; i < 2; i++) {',
        '    if (i > 0) { return cad.box(1, 1, 1) }',
        '  }',
        '}',
        'let p = mk()',
      ].join('\n')),
    ).toThrow(/for loops are not allowed in faijs model code/)
    // while 在 comprehension 箭头块体内（最深位置）
    expect(() =>
      extractMetadata('let arr = [1, 2].map((v) => { while (false) { } return v })'),
    ).toThrow(/while loops are not allowed in faijs model code/)
  })
})

/**
 * 预扫描失败路径的报错保真（2026-12-13）。
 *
 * 旧实现：头部含 import 的扁平脚本一旦有任意语法错误，预扫描静默失败 → 放弃 import
 * hoist → import 被包进箭头函数体 → acorn 固定报 "'import' and 'export' may only
 * appear at the top level"，与根因无关；且 E_SYNTAX 行号未减 lineOffset（+1 偏移）。
 * 方案见 docs/analysis/2026-12-13-metadata-extractor-prescan-misleading-error.md。
 */
describe('extractMetadata: 预扫描失败路径报错保真', () => {
  const IMP = "import * as cad from '@faicad/faijs'"
  /** 旧实现的误导文案，任何用例都不得再出现。 */
  const MISLEADING = /'import' and 'export' may only appear at the top level/

  const catchMeta = (code: string): ParseError => {
    try {
      extractMetadata(code)
    } catch (e) {
      return e as ParseError
    }
    throw new Error('expected extractMetadata to throw')
  }

  it('头部 import + 重复 let：真实文案 + 原文行号，不退化', () => {
    const code = [
      IMP,
      'let part0 = cad.box(1, 1, 1)',
      'let part1 = cad.translate(part0, [20, 0, 0])',
      'let part1 = cad.rotate_euler(part1, { angles: [0, 0, 30], pivot: [0, 0, 0] })',
    ].join('\n')
    const err = catchMeta(code)
    expect(err).toBeInstanceOf(ParseError)
    expect(err.code).toBe('E_SYNTAX')
    expect(err.message).toMatch(/already been declared/)
    expect(err.line).toBe(4)
    expect(err.message).not.toMatch(MISLEADING)
  })

  it.each([
    ['with 语句', 'with ({}) {}', /Unexpected token/, 2],
    ['八进制字面量', 'let n = 0123', /Invalid number/, 2],
    ['未闭合括号', 'let n = (1 + 2', /Unexpected token/, 2],
    ['重复参数名', 'function f(x, x) { return x }', /Argument name clash/, 2],
    ['delete 裸标识符', 'let q = 1\ndelete q', /Deleting local variable in strict mode/, 3],
    ['重复标签', 'a: a: 1', /already declared/, 2],
  ])('头部 import + %s → 预扫描文案 + 原文行号', (_name, body, pattern, line) => {
    const err = catchMeta(`${IMP}\n${body}`)
    expect(err.code).toBe('E_SYNTAX')
    expect(err.message).toMatch(pattern)
    expect(err.line).toBe(line)
    expect(err.message).not.toMatch(MISLEADING)
  })

  it('头部 import + 顶层 return：合法终端声明，不再报误导错误', () => {
    const meta = extractMetadata([IMP, 'let p = cad.box(1, 1, 1)', 'return p'].join('\n'))
    expect(meta.terminalShapes).toEqual([{ id: 'p' }])
  })

  it('无 import + 顶层 return：保持可用', () => {
    const meta = extractMetadata(['let p = 1', 'return p'].join('\n'))
    expect(meta.terminalShapes).toEqual([{ id: 'p' }])
  })

  it('无 import 的扁平语法错误：文案准确、行号为原文行且不带偏移后缀', () => {
    const err = catchMeta(['let a = 1', 'let b = 2', 'let a = 3'].join('\n'))
    expect(err.code).toBe('E_SYNTAX')
    expect(err.message).toMatch(/already been declared/)
    expect(err.line).toBe(3)
    expect(err.message).not.toMatch(/\(\d+:\d+\)$/)
  })

  it('容器形态：文案与行号口径不变', () => {
    const err = catchMeta('export default async (cad) => {\nlet a = 1\nlet b = 2\nlet a = 3\n}')
    expect(err.code).toBe('E_SYNTAX')
    expect(err.message).toMatch(/already been declared/)
    expect(err.line).toBe(4)
  })
})
