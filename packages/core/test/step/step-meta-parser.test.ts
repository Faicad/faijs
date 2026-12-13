/**
 * @vitest-environment node
 *
 * STEP 元数据解析验收（2026-12-13，设计 §10 P1 收敛）：
 * 旧的逐行正则会在第一个 `)` 处截断、把参数列表形如 `('x')` 的作者/组织错位到
 * 后续字段、并漏掉字符串里带括号的 PRODUCT 描述。这里逐项钉住新实现。
 */

import { describe, it, expect } from 'vitest'
import { parseStepHeaderMeta, parseStepPartMeta } from '../../src/step/stepMetaParser'

/** Wrap header + data body in a minimal-but-valid STEP skeleton. */
function step(header: string[], body: string[]): string {
  return [
    'ISO-10303-21;',
    'HEADER;',
    ...header,
    'ENDSEC;',
    'DATA;',
    ...body,
    'ENDSEC;',
    'END-ISO-10303-21;',
  ].join('\n')
}

describe('parseStepHeaderMeta', () => {
  it('按位置映射 FILE_NAME 的六个字段，作者/组织是列表也不串位', () => {
    const text = step(
      [
        "FILE_DESCRIPTION(('part','rev A'),'2;1');",
        "FILE_NAME('bracket.step','2026-12-13T10:00:00',('alice','bob'),('ACME'),'pre-proc','origin-app','');",
        "FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));",
      ],
      ['#1 = CARTESIAN_POINT(\'\',(0.,0.,0.));'],
    )
    expect(parseStepHeaderMeta(text)).toEqual({
      title: 'bracket.step',
      creationDate: '2026-12-13T10:00:00',
      author: 'alice, bob',
      organization: 'ACME',
      application: 'pre-proc',
      designer: 'origin-app',
      description: 'part, rev A',
    })
  })

  it('缺 header / 损坏文本时不抛，只给空对象', () => {
    expect(parseStepHeaderMeta('')).toEqual({})
    expect(parseStepHeaderMeta("ISO-10303-21;\nHEADER;\nFILE_NAME('a','b'")).toEqual({})
  })
})

describe('parseStepPartMeta', () => {
  it('取第一个 PRODUCT 的描述，字符串里带逗号与括号也不截断', () => {
    const text = step(
      ["FILE_SCHEMA(('AP214'));"],
      [
        "#1 = PRODUCT('P1','block (40x20), rev B','');",
        "#2 = PRODUCT('P2','second part','');",
      ],
    )
    expect(parseStepPartMeta(text).description).toBe('block (40x20), rev B')
  })

  it('空描述不设字段', () => {
    const text = step(["FILE_SCHEMA(('AP214'));"], ["#1 = PRODUCT('P1','','');"])
    expect(parseStepPartMeta(text).description).toBeUndefined()
  })

  it('收集 GENERAL_PROPERTY 自定义属性，值与名字都去引号', () => {
    const text = step(
      ["FILE_SCHEMA(('AP214'));"],
      [
        "#1 = PRODUCT_DEFINITION('design','',#2,#3);",
        "#10 = PROPERTY_DEFINITION('part number','PN-42',#1);",
        "#11 = GENERAL_PROPERTY('part number','PN-42');",
        "#12 = GENERAL_PROPERTY('material','AL6061');",
      ],
    )
    expect(parseStepPartMeta(text).metadata).toEqual({
      'part number': 'PN-42',
      material: 'AL6061',
    })
  })
})
