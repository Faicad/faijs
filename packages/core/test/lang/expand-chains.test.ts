/**
 * expand-chains — 链式语句按需展开服务测试（2026-12-06，P1）。
 *
 * 钉住方案契约（docs/plans/2026-12-06-chained-modeling-default-proposal.md）：
 * - 产物纪律：一个函数调用独立一行、绝不一行多个 `;`；中间 temp `__c<N>` 承接，
 *   最终结果绑回原变量名（语义等价）；裸链尾环节保持丢弃语义；
 * - 幂等：展开产物再跑 `expanded: false` 且逐字相同；
 * - 边界：表达式位 / 函数体内链 / computed member / 多 declarator / 语法错误透传；
 * - 展开等价性：链式与展开产物 vm/interp 双后端执行结果一致；
 * - check 链式 warning（元数据零登记提示，执行面照常放行）。
 */
import { describe, it, expect } from 'vitest'
import { expandChains, findStatementChains } from '../../src/lang/expand-chains'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import { DirectExecutor, type Namespaces } from '../../src/cad-runtime/direct-executor'
import type { HostPorts } from '../../src/cad-runtime/ports'

function defaultPorts(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

/** 链式 mock：box→fillet 产新值；sketch builder 链累积 ops。方法挂 prototype，
 * 使 toEqual 只比较自有数据字段（fillet / rect / circle 结果均为纯数据或新实例）。 */
class BoxMock {
  constructor(public w: number, public h: number, public d: number) {}
  fillet(r: number): { shape: string; w: number; h: number; d: number; fillet: number } {
    return { shape: 'box', w: this.w, h: this.h, d: this.d, fillet: r }
  }
}
class SketchMock {
  constructor(public plane: string, public ops: string[]) {}
  rect(w: number, h: number): SketchMock {
    return new SketchMock(this.plane, [...this.ops, `rect ${w}x${h}`])
  }
  circle(r: number): SketchMock {
    return new SketchMock(this.plane, [...this.ops, `circle r${r}`])
  }
}
function chainMockNs(): Namespaces {
  return {
    cad: {
      box: (w: number, h: number, d: number) => new BoxMock(w, h, d),
      beginSketch: (plane: string) => new SketchMock(plane, []),
    },
  }
}

/** 产物纪律断言：每行至多一个 `;`（一行一语句一调用）。 */
function assertOneCallPerLine(code: string): void {
  for (const line of code.split('\n')) {
    expect(line.split(';').length, `line has more than one ';': ${line}`).toBeLessThanOrEqual(2)
  }
}

describe('expandChains — 变换规则与产物纪律', () => {
  it('let 链：逐环节拆分、temp 承接、最终绑回原变量名', () => {
    const out = expandChains('let box = cad.box(10, 20, 30, { align: "min" }).fillet(1)')
    expect(out.expanded).toBe(true)
    expect(out.steps).toBe(2)
    expect(out.code).toBe('let __c1 = cad.box(10, 20, 30, { align: "min" })\nlet box = __c1.fillet(1)')
    assertOneCallPerLine(out.code)
  })

  it('三环节草图链：链尾实体化同规则拆分', () => {
    const out = expandChains("let part = cad.beginSketch('XY').rect(60, 40).circle(5, { hole: true })")
    expect(out.expanded).toBe(true)
    expect(out.steps).toBe(3)
    expect(out.code).toBe("let __c1 = cad.beginSketch('XY')\nlet __c2 = __c1.rect(60, 40)\nlet part = __c2.circle(5, { hole: true })")
    assertOneCallPerLine(out.code)
  })

  it('裸语句链：尾环节保持裸调用（丢弃语义不变）', () => {
    const out = expandChains('cad.box(1, { align: "min" }).fillet(0.1)')
    expect(out.expanded).toBe(true)
    expect(out.steps).toBe(2)
    expect(out.code).toBe('let __c1 = cad.box(1, { align: "min" })\n__c1.fillet(0.1)')
  })

  it('分号保留：原语句带 `;` 时展开行同样带 `;`', () => {
    const out = expandChains('let box = cad.box(1, { align: "min" }).fillet(1);')
    expect(out.code).toBe('let __c1 = cad.box(1, { align: "min" });\nlet box = __c1.fillet(1);')
  })

  it('源码同行多语句拆分规范化（产物纪律：一语句一行）', () => {
    const out = expandChains('let a = 1; let b = 2')
    expect(out.expanded).toBe(true)
    expect(out.code).toBe('let a = 1;\nlet b = 2')
    assertOneCallPerLine(out.code)
  })

  it('temp 冲突逃逸：源代码已占用 `__c1` 时从下一个空闲编号起', () => {
    const out = expandChains('let __c1 = 1\nlet box = cad.box(1, { align: "min" }).fillet(1)')
    expect(out.code).toBe('let __c1 = 1\nlet __c2 = cad.box(1, { align: "min" })\nlet box = __c2.fillet(1)')
  })

  it('行间注释与空行按原文保留', () => {
    const out = expandChains('// header\nlet box = cad.box(1).fillet(1)\n\n// tail')
    expect(out.code).toBe('// header\nlet __c1 = cad.box(1)\nlet box = __c1.fillet(1)\n\n// tail')
  })
})

describe('expandChains — 幂等与透传边界', () => {
  it('幂等：展开产物再跑 expanded=false 且逐字相同', () => {
    const once = expandChains('let box = cad.box(10, 20, 30, { align: "min" }).fillet(1)')
    const twice = expandChains(once.code)
    expect(twice.expanded).toBe(false)
    expect(twice.steps).toBe(0)
    expect(twice.code).toBe(once.code)
  })

  it('无链代码原样返回（expanded=false）', () => {
    const code = 'let a = cad.box(1, 2, 3, { align: "min" })\nlet b = a'
    const out = expandChains(code)
    expect(out.expanded).toBe(false)
    expect(out.code).toBe(code)
  })

  it('表达式位（实参内嵌链）首版不展开', () => {
    const code = 'let r = cad.cut(cad.box(1, { align: "min" }).fillet(1), other)'
    const out = expandChains(code)
    expect(out.expanded).toBe(false)
    expect(out.code).toBe(code)
  })

  it('computed member 调用不展开', () => {
    const code = 'let x = a.b()[k](1)'
    const out = expandChains(code)
    expect(out.expanded).toBe(false)
    expect(out.code).toBe(code)
  })

  it('多 declarator 声明不展开', () => {
    const code = 'let a = 1, b = x.f().g()'
    const out = expandChains(code)
    expect(out.expanded).toBe(false)
    expect(out.code).toBe(code)
  })

  it('函数体内链不展开（首版只展开顶层语句位）', () => {
    const code = 'function build() {\n  return cad.box(1, { align: "min" }).fillet(1)\n}'
    const out = expandChains(code)
    expect(out.expanded).toBe(false)
    expect(out.code).toBe(code)
  })

  it('语法错误原样透传（expanded=false，由 check 期报告）', () => {
    const code = 'let = ='
    const out = expandChains(code)
    expect(out.expanded).toBe(false)
    expect(out.code).toBe(code)
  })

  it('空代码返回原样', () => {
    const out = expandChains('  \n ')
    expect(out.expanded).toBe(false)
    expect(out.steps).toBe(0)
  })
})

describe('expandChains — 展开等价性（vm/interp 双后端）', () => {
  const CHAINED = [
    'let part = cad.box(10, 20, 30, { align: "min" }).fillet(1)',
    "let sk = cad.beginSketch('XY').rect(60, 40).circle(5)",
    'cad.box(1, { align: "min" }).fillet(0.1)',
  ].join('\n')

  it('展开产物与原链式代码在 vm 下执行结果一致', async () => {
    const expanded = expandChains(CHAINED)
    expect(expanded.expanded).toBe(true)
    assertOneCallPerLine(expanded.code)
    const exChained = new DirectExecutor({ namespaces: chainMockNs() })
    const exExpanded = new DirectExecutor({ namespaces: chainMockNs() })
    const outChained = await exChained.execute(CHAINED)
    const outExpanded = await exExpanded.execute(expanded.code)
    expect(outChained.failedAt).toBeUndefined()
    expect(outExpanded.failedAt).toBeUndefined()
    expect(exExpanded.ctx.part).toEqual(exChained.ctx.part)
    expect(exExpanded.ctx.sk).toEqual(exChained.ctx.sk)
    // 3 条语句展开为 7 行（2 + 3 + 2 环节），全部执行
    expect(outChained.executedLines).toEqual([1, 2, 3])
    expect(outExpanded.executedLines).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  it('展开产物与原链式代码在 interpreter 下执行结果一致', async () => {
    const expanded = expandChains(CHAINED)
    const exChained = new DirectExecutor({ namespaces: chainMockNs(), execBackend: 'interpreter' })
    const exExpanded = new DirectExecutor({ namespaces: chainMockNs(), execBackend: 'interpreter' })
    const outChained = await exChained.execute(CHAINED)
    const outExpanded = await exExpanded.execute(expanded.code)
    expect(outChained.failedAt).toBeUndefined()
    expect(outExpanded.failedAt).toBeUndefined()
    expect(exExpanded.ctx.part).toEqual(exChained.ctx.part)
    expect(exExpanded.ctx.sk).toEqual(exChained.ctx.sk)
  })
})

describe('findStatementChains — check 期链式 warning', () => {
  it('返回链语句行号（升序）', () => {
    const code = 'let a = cad.box(1, { align: "min" })\nlet b = cad.box(1, { align: "min" }).fillet(1)\ncad.box(1, { align: "min" }).fillet(0.1)'
    expect(findStatementChains(code)).toEqual([2, 3])
  })

  it('无链返回空列表；语法错误返回空列表', () => {
    expect(findStatementChains('let a = 1')).toEqual([])
    expect(findStatementChains('let = =')).toEqual([])
  })

  it('check() 对链式语句给出 warning（执行面照常放行）', () => {
    const rt = new CadRuntime(defaultPorts(), 'mesh', chainMockNs())
    const check = rt.check('let box = cad.box(1, { align: "min" }).fillet(1)')
    expect(check.ok).toBe(true)
    expect(check.warnings).toContain('chained statement (line 1): metadata invisible; UI hosts should expandChains')
    // 展开后 warning 消失（幂等口径：展开产物无链）
    const expanded = expandChains('let box = cad.box(1, { align: "min" }).fillet(1)')
    const checkExpanded = rt.check(expanded.code)
    expect(checkExpanded.warnings).not.toContain('chained statement (line 1): metadata invisible; UI hosts should expandChains')
    expect(checkExpanded.warnings.some((w) => w.includes('expandChains'))).toBe(false)
  })

  it('check() 无链代码不含链式 warning', () => {
    const rt = new CadRuntime(defaultPorts(), 'mesh', chainMockNs())
    const check = rt.check('let a = cad.box(1, { align: "min" })')
    expect(check.warnings.some((w) => w.includes('expandChains'))).toBe(false)
  })
})
