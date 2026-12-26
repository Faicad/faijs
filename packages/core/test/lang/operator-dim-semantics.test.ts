/**
 * operator-dim-semantics — 算子级量纲语义（2026-10-25，阶段 1）
 *
 * 锁两条常开规则（`checkOperatorDimSemantics`）：
 * - 规则 P：`**` 的指数必须无量纲（`26.0 ** MM` → E_DIM_MISMATCH）
 * - 规则 B：`+` / `-` 不得一侧裸数字、另侧带量纲（`10 + MM` → E_DIM_MISMATCH）
 *
 * 以及同批的 R2 收窄 + 0 例外：
 * - length/mass/time 槽位的裸数字按基本单位读（`cad.box(20, 20, 20)` 合法）
 * - angle 槽位必须显式带单位；折叠后是 0 的值在任何槽位放行
 *
 * 关键接线：这两条规则走 `extractMetadata` 的常开 pass，`execute()`（不传 opDims）
 * 与 `check()`（传 opDims）必须**同时**报错 —— 见最后两组用例。
 */
import { describe, it, expect } from 'vitest'
import { extractMetadata, type OpDimMap } from '../../src/lang/metadata-extractor'
import { ParseError } from '../../src/lang/parse-error'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts, EventSink } from '../../src/cad-runtime/ports'

class TestEventSink implements EventSink {
  readonly events: Array<{ event: string; detail: Record<string, unknown> }> = []
  emit(event: string, detail: Record<string, unknown>): void {
    this.events.push({ event, detail: { ...detail } })
  }
}

function makeRuntime() {
  const ports: HostPorts = { events: new TestEventSink() }
  return createRuntime(ports)
}

/** 扁平代码（会被 extractMetadata 包进 export default）→ { ok, code, line, message, warnings }。 */
function check(
  code: string,
  opDims?: OpDimMap,
): { ok: boolean; code?: string; line?: number; message?: string; warnings: string[] } {
  try {
    const meta = extractMetadata(code, { opDims })
    return { ok: true, warnings: (meta.dimWarnings ?? []).map((w) => w.message) }
  } catch (err) {
    if (!(err instanceof ParseError)) throw err
    return { ok: false, code: err.code, line: err.line, message: err.message, warnings: [] }
  }
}

/** 假 op：box（length×3，位置形态）+ rot（angle 对象形态）+ 一个单角度槽。 */
const opDims: OpDimMap = {
  'cad.box': {
    paramDims: { width: 'length', depth: 'length', height: 'length' },
    slotMap: { keys: ['width', 'depth', 'height'] },
  },
  'cad.rot': {
    paramDims: { angles: 'angle', angle: 'angle' },
  },
}

// ── 规则 P：`**` 的指数必须无量纲 ──

describe('规则 P — "**" 的指数必须无量纲', () => {
  it('声明 rhs 里的 `26.0 ** MM` → E_DIM_MISMATCH，行号为用户行号', () => {
    const r = check('const zz = 26.0 ** MM')
    expect(r.ok).toBe(false)
    expect(r.code).toBe('E_DIM_MISMATCH')
    // 扁平代码会包一层 export default；行号必须扣掉封装偏移（= 用户编辑器行号）
    expect(r.line).toBe(1)
    expect(r.message).toContain('exponent of "**" must be dimensionless, got length')
    expect(r.message).toContain('26.0 ** MM')
  })

  it('op 实参位置的 `2 ** MM` 也报', () => {
    const r = check('let p0 = cad.box(2 ** MM, 20 * MM, 30 * MM)')
    expect(r.ok).toBe(false)
    expect(r.code).toBe('E_DIM_MISMATCH')
    expect(r.message).toContain('exponent of "**" must be dimensionless')
  })

  it('`2 ** (3 * MM)` 与 `MM ** MM` 报（指数侧带量纲）', () => {
    expect(check('const a = 2 ** (3 * MM)').code).toBe('E_DIM_MISMATCH')
    expect(check('const a = MM ** MM').code).toBe('E_DIM_MISMATCH')
  })

  it('`2 ** 3` / `2 ** 0.5` / `MM ** 2` 通过（指数无量纲）', () => {
    expect(check('const k = 2 ** 3').ok).toBe(true)
    expect(check('const k = 2 ** 0.5').ok).toBe(true)
    // 结果 mm² 无法用单个 DimName 表达 → 与 MM*MM 同策略放行（见方案 §4.3）
    expect(check('const k = MM ** 2').ok).toBe(true)
  })

  it('指数是变量 → 静态不可判 → 放行（R5）', () => {
    expect(check('const k = 3\nconst a = 2 ** k').ok).toBe(true)
  })

  it('指数折叠后是 0 → 放行（0 例外，指数侧同样适用）', () => {
    expect(check('const a = 2 ** (0 * MM)').ok).toBe(true)
  })
})

// ── 规则 B：`+` / `-` 不得裸数字混量纲 ──

describe('规则 B — "+"/"-" 不得一侧裸数字一侧带量纲', () => {
  it('`const a = 10 + MM` → E_DIM_MISMATCH', () => {
    const r = check('const a = 10 + MM')
    expect(r.ok).toBe(false)
    expect(r.code).toBe('E_DIM_MISMATCH')
    expect(r.line).toBe(1)
    expect(r.message).toContain('"+" mixes a bare number with a length')
  })

  it('`MM + 10` / `10 * MM - 5` / `10 * MM + 5` 都报', () => {
    expect(check('const a = MM + 10').code).toBe('E_DIM_MISMATCH')
    expect(check('const a = 10 * MM - 5').code).toBe('E_DIM_MISMATCH')
    expect(check('const a = 10 * MM + 5').code).toBe('E_DIM_MISMATCH')
  })

  it('`10 + 5` / `10 * MM + 5 * MM` 通过', () => {
    expect(check('const a = 10 + 5').ok).toBe(true)
    expect(check('const a = 10 * MM + 5 * MM').ok).toBe(true)
  })

  it('任一侧推不出量纲 → 放行（R5：`x + 5`）', () => {
    expect(check('const x = 5\nconst y = x + 5').ok).toBe(true)
  })

  it('裸数字那侧折叠后是 0 → 放行（0 例外）', () => {
    expect(check('const a = 0 + MM').ok).toBe(true)
    expect(check('const a = 10 * MM - 0').ok).toBe(true)
  })

  it('两侧都带量纲但不同 → 仍由 checkDim 的 mismatch 路径报，规则 B 不抢报', () => {
    const r = check('let p0 = cad.box(10 * MM + 5 * DEGREE, 20 * MM, 30 * MM)', opDims)
    expect(r.ok).toBe(false)
    expect(r.code).toBe('E_DIM_MISMATCH')
    // checkDim 的既有文案（不是规则 B 的 "mixes a bare number"）
    expect(r.message).toContain('dimension mismatch in "10 * MM + 5 * DEGREE"')
    expect(r.message).toContain('left of "+" is length ("10 * MM")')
    expect(r.message).toContain('right is angle ("5 * DEGREE")')
    expect(r.message).not.toContain('mixes a bare number')
  })

  it('不级联：`10 + MM + 5` 只报内层 `10 + MM`', () => {
    const r = check('const a = 10 + MM + 5')
    expect(r.ok).toBe(false)
    expect(r.message).toContain('"10 + MM"')
    expect(r.message).not.toContain('"10 + MM + 5"')
  })

  it('规则 B2：裸表达式 `10 * MM + 5 * DEGREE` 双端报 E_DIM_MISMATCH（P1-3 覆盖缺口已闭合）', async () => {
    const code = 'const a = 10 * MM + 5 * DEGREE'
    const r = check(code)
    expect(r.ok).toBe(false)
    expect(r.code).toBe('E_DIM_MISMATCH')
    expect(r.line).toBe(1)
    expect(r.message).toContain('left of "+" is length ("10 * MM")')
    expect(r.message).toContain('right is angle ("5 * DEGREE")')
    const rt = makeRuntime()
    expect(rt.check(code).ok).toBe(false)
    let thrown: unknown
    try {
      await rt.execute(code)
    } catch (err) {
      thrown = err
    }
    expect(thrown instanceof ParseError ? thrown.code : '').toBe('E_DIM_MISMATCH')
  })

  it('规则 B2：同量纲、任一侧折叠为 0 或不可判 → 放行', () => {
    expect(check('const a = 10 * MM + 5 * MM').ok).toBe(true)
    expect(check('const a = 0 * DEGREE + 10 * MM').ok).toBe(true)
    expect(check('const a = 10 * MM - 0 * DEGREE').ok).toBe(true)
    expect(check('const x = 5 * MM\nconst a = 10 * MM + x').ok).toBe(true)
  })
})

// ── 位置覆盖（声明 rhs / op 实参 / if 条件） ──

describe('位置覆盖 — 整棵 AST 单遍，不只看 op 实参', () => {
  it('op 实参里的 `10 + MM` 由规则 B 报（不是被 checkDim 顺手拦下）', () => {
    const r = check('let p0 = cad.box(10 + MM, 20 * MM, 30 * MM)', opDims)
    expect(r.ok).toBe(false)
    expect(r.code).toBe('E_DIM_MISMATCH')
    expect(r.message).toContain('"+" mixes a bare number with a length')
  })

  it('if 条件里的 `10 + MM` 也报（控制流块不经过 checkDim）', () => {
    const r = check('if (10 + MM > 5) {\n  const k = 1\n}\nconst p0 = cad.box(10 * MM, 10 * MM, 10 * MM)')
    expect(r.ok).toBe(false)
    expect(r.code).toBe('E_DIM_MISMATCH')
    expect(r.message).toContain('"+" mixes a bare number with a length')
  })
})

// ── R2 收窄：裸数字按基本单位读 ──

describe('R2 收窄 — length 槽位裸数字合法（默认 mm）', () => {
  it('`cad.box(20, 20, 20)` 通过（永久放行）', () => {
    expect(check('let p0 = cad.box(20, 20, 20)', opDims).ok).toBe(true)
  })

  it('对象形态 `{ width: 10, depth: 10, height: 10 }` 通过', () => {
    expect(check('let p0 = cad.box({ width: 10, depth: 10, height: 10, pnt: [0, 0, 0] })', opDims).ok).toBe(true)
  })

  it('负裸数字与 `-10 * MM` 都通过', () => {
    expect(check('let p0 = cad.box(-10, -10, -10)', opDims).ok).toBe(true)
    expect(check('let p0 = cad.box(-10 * MM, -10 * MM, -10 * MM)', opDims).ok).toBe(true)
  })

  it('量的量纲不符（45 * DEGREE 落在 length 槽位）仍然报 E_DIM_MISMATCH', () => {
    const r = check('let p0 = cad.box(45 * DEGREE, 10 * MM, 10 * MM)', opDims)
    expect(r.ok).toBe(false)
    expect(r.code).toBe('E_DIM_MISMATCH')
  })
})

// ── angle 槽位：默认弧度读（2026-12-26 起）：按弧度读静默放行，0 例外；degree 默认下只有裸 Math.PI 告警 ──

describe('angle 槽位 — 默认弧度静默放行，0 放行', () => {
  it('`angles: [45, 0, 0]` → 通过且无警告（裸数字按弧度读，只要读成弧度就不警告）', () => {
    const r = check('const p0 = 0\nlet q = cad.rot(p0, { angles: [45, 0, 0] })', opDims)
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([])
  })

  it('`angles: [45 * DEGREE, 0, 0]` 通过且无警告（0 走例外）', () => {
    const r = check('const p0 = 0\nlet q = cad.rot(p0, { angles: [45 * DEGREE, 0, 0] })', opDims)
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([])
  })

  it('`angles: [0, 0, 0]` 通过且无警告（全 0 数组，0 例外必须按折叠判）', () => {
    const r = check('const p0 = 0\nlet q = cad.rot(p0, { angles: [0, 0, 0] })', opDims)
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([])
  })

  // 2026-10-25 阶段 2：变量量纲环境接上后 `tilt` 的 `bare` 可判；
  // 2026-12-26 起角度默认弧度：bare 经变量进角度槽按弧度读，静默放行。
  it('`angles: [tilt, 0, 0]` 且 tilt = 30（裸数字）→ 通过且无警告', () => {
    const r = check('const tilt = 30\nconst p0 = 0\nlet q = cad.rot(p0, { angles: [tilt, 0, 0] })', opDims)
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([])
  })

  it('单角度槽 `angle: 45`、`angle: 0` 与 `angle: 45 * DEGREE` 均无警告', () => {
    expect(check('const p0 = 0\nlet q = cad.rot(p0, { angle: 45 })', opDims).warnings).toEqual([])
    expect(check('const p0 = 0\nlet q = cad.rot(p0, { angle: 0 })', opDims).warnings).toEqual([])
    expect(check('const p0 = 0\nlet q = cad.rot(p0, { angle: 45 * DEGREE })', opDims).warnings).toEqual([])
  })

  it('0 例外不限角度：`0 * DEGREE` 落在 length 槽位也放行且无警告', () => {
    const r = check('let p0 = cad.box(0 * DEGREE, 20 * MM, 30 * MM)', opDims)
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([])
  })

  it('`cad.box(0, 0, 0)` 通过且无警告', () => {
    const r = check('let p0 = cad.box(0, 0, 0)', opDims)
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([])
  })
})

// ── 规则 D：除数不得带量纲（2026-12-14） ──

describe('规则 D — 除以带量纲的量不是换算（E_DIM_DIVIDE_BY_UNIT）', () => {
  it('GOTCHA：`98.5524 / RADIAN` 的算术结果是 1.72，不是 98.55 —— 这就是必须拦的原因', () => {
    // 角度基准是「度」，RADIAN 是「1 弧度 = 180/π 度」，所以 rad→deg 是**乘**。
    // 除回去得到的是 deg⁻¹ 量级的小数；此前该写法完全静默（inferDim 把 bare/dim
    // 判成 null → R5 放行），几何上表现为角度被压到 0.03° 级的退化轮廓。
    expect(98.5524 / (180 / Math.PI)).toBeCloseTo(1.7200638657424596, 12)
    expect(98.5524 / (180 / Math.PI)).not.toBeCloseTo(98.5524, 3)
  })

  it('`const a = 98.5524 / RADIAN`（声明 rhs）→ 报错，行号为用户行号', () => {
    const r = check('const a = 98.5524 / RADIAN')
    expect(r.ok).toBe(false)
    expect(r.code).toBe('E_DIM_DIVIDE_BY_UNIT')
    expect(r.line).toBe(1)
    expect(r.message).toContain('division by a value carrying angle')
    expect(r.message).toContain('98.5524 / RADIAN')
    expect(r.message).toContain('DEGREE(x)')
  })

  it('`1 / RADIAN`（被除数是裸数字）报 —— 判据只看除数', () => {
    const r = check('const a = 1 / RADIAN')
    expect(r.code).toBe('E_DIM_DIVIDE_BY_UNIT')
    expect(r.message).toContain('1 / RADIAN')
  })

  it('`Math.atan2(y, x) / RADIAN` 合法：两侧同为 angle，得到无量纲比值', () => {
    const r = check('const a = Math.atan2(1, 1) / RADIAN')
    expect(r.code).toBeUndefined()
  })

  it('经变量中转（`const U = RADIAN` 后 `1 / U`）也报 —— dimEnv 认得 U 是 angle', () => {
    const r = check('const U = RADIAN\nconst a = 1 / U')
    expect(r.code).toBe('E_DIM_DIVIDE_BY_UNIT')
    expect(r.line).toBe(2)
  })

  it('复合赋值的 `/=` 也报（裸语句先被语言拒绝，作为表达式时由规则 D 拦）', () => {
    // GOTCHA（2026-12-14 实测）：faijs 不允许裸表达式语句，`a /= RADIAN` 单独成句会先撞
    // `E_STATEMENT: bare expression statements not allowed`；但复合赋值出现在括号表达式、
    // if 体内时是可达的，规则 D 必须管到（此前 AssignmentExpression 完全不在本 pass 里）。
    expect(check('let a = 1\na /= RADIAN').code).toBe('E_STATEMENT')
    const r = check('let a = 1\nconst b = (a /= RADIAN)')
    expect(r.code).toBe('E_DIM_DIVIDE_BY_UNIT')
    expect(r.line).toBe(2)
    expect(r.message).toContain('a /= RADIAN')
  })

  it('取模 `10 % RADIAN` / `b %= RADIAN` 同样报（除数量纲一样是 1/dim）', () => {
    const r = check('const a = 10 % RADIAN')
    expect(r.code).toBe('E_DIM_DIVIDE_BY_UNIT')
    expect(r.message).toContain('modulo by a value carrying angle')
    const r2 = check('let b = 10\nif (b) { b %= RADIAN }')
    expect(r2.code).toBe('E_DIM_DIVIDE_BY_UNIT')
  })

  it('`1 / SECOND` 同样报 —— 脚本面没有 1/time 这种量（写出来就是 1）', () => {
    const r = check('const hz = 1 / SECOND')
    expect(r.code).toBe('E_DIM_DIVIDE_BY_UNIT')
    expect(r.message).toContain('1/time')
  })

  // ── 以下必须放行，否则规则 D 会误伤合法写法 ──

  it('0 例外：`0 / RADIAN` 放行（与任何槽位放行 0 同一口径）', () => {
    expect(check('const a = 0 / RADIAN').ok).toBe(true)
  })

  it('dim/dim 是被允许的比值：`(60 * DEGREE) / RADIAN` 放行', () => {
    const r = check('const a = (60 * DEGREE) / RADIAN')
    expect(r.ok).toBe(true)
    // 结果是「多少弧度」（1.047），dimEnv 记为无量纲
    expect(r.warnings).toEqual([])
  })

  it('dim/dim 单位比：`INCH / MM` 放行（= 25.4）', () => {
    expect(check('const k = INCH / MM').ok).toBe(true)
  })

  it('dim/bare 是普通的按数缩放：`10 * MM` 放行', () => {
    expect(check('const a = 10 * MM').ok).toBe(true)
  })

  it('除数无量纲/不可知：`b / (Math.PI / 180)` 放行（这是**正确**的 rad→deg 写法）', () => {
    expect(check('const b = 2\nconst a = b / (Math.PI / 180)').ok).toBe(true)
    expect(check('const a = 2 / (2 * Math.PI)').ok).toBe(true)
  })
})

// ── 端到端：check() 与 execute() 两条路径同时生效 ──
describe('接线 — check() 与 execute() 同一判据', () => {
  const bad = `// apiVersion: 1
export default async (cad) => {
  const zz = 26.0 ** MM
  const p0 = cad.box(26.0 * MM, 20.5 * MM, zz)
  return { shape: p0 }
}`

  const good = `// apiVersion: 1
export default async (cad) => {
  const zz = 26.0 * MM
  const p0 = cad.box(26.0 * MM, 20.5 * MM, zz)
  return { shape: p0 }
}`

  it('check() 拦下 `**`（stage=dimension）', () => {
    const r = makeRuntime().check(bad)
    expect(r.ok).toBe(false)
    expect(r.errors[0].stage).toBe('dimension')
    expect(r.errors[0].code).toBe('E_DIM_MISMATCH')
    expect(r.errors[0].line).toBe(3)
  })

  it('execute() 也拦下 `**`（execute 不传 opDims，靠常开 pass）', async () => {
    const rt = makeRuntime()
    await expect(rt.execute(bad)).rejects.toMatchObject({ code: 'E_DIM_MISMATCH' })
  })

  it('对照组：`26.0 * MM` 正常执行', async () => {
    const rt = makeRuntime()
    const result = await rt.execute(good)
    expect(result.outputs.size).toBeGreaterThan(0)
  })

  it('execute() 也拦下 `10 + MM`', async () => {
    const rt = makeRuntime()
    const code = `export default async (cad) => {
  const w = 10 + MM
  const p0 = cad.box(w, 20 * MM, 30 * MM)
  return { shape: p0 }
}`
    await expect(rt.execute(code)).rejects.toMatchObject({ code: 'E_DIM_MISMATCH' })
  })

  it('execute() 接受 length 裸数字（`cad.box(20, 20, 20)`）', async () => {
    const rt = makeRuntime()
    const code = `export default async (cad) => {
  const p0 = cad.box(20, 20, 20)
  return { shape: p0 }
}`
    const result = await rt.execute(code)
    expect(result.outputs.size).toBeGreaterThan(0)
  })

  it('规则 D 同样两条路径生效：check() 报 stage=dimension、execute() 抛同码', async () => {
    const code = `export default async (cad) => {
  const a = 98.5524 / RADIAN
  const p0 = cad.box(a, 20 * MM, 30 * MM)
  return { shape: p0 }
}`
    const r = makeRuntime().check(code)
    expect(r.ok).toBe(false)
    expect(r.errors[0].stage).toBe('dimension')
    expect(r.errors[0].code).toBe('E_DIM_DIVIDE_BY_UNIT')
    expect(r.errors[0].line).toBe(2)
    await expect(makeRuntime().execute(code)).rejects.toMatchObject({ code: 'E_DIM_DIVIDE_BY_UNIT' })
  })
})

// ── WP3: Math.* dimension inference + rule D null pass-through ──

describe('WP3 — Math.* 量纲推断与规则 D 误杀修复', () => {
  it('M4: a*Math.sin(0.5) keeps length so (b+a)/a is a legal ratio', () => {
    const r = check(
      'const a = 10 * MM\nconst b = a * Math.sin(0.5)\nconst ratio = (b + a) / a\nlet p0 = cad.box(ratio * 10 * MM, 5 * MM, 5 * MM)',
      opDims,
    )
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([])
  })

  it('Math.max over two lengths keeps length and passes a length slot without bare warnings', () => {
    const r = check(
      'const wallA = 2 * MM\nconst wallB = 3 * MM\nconst m = Math.max(wallA, wallB)\nlet p0 = cad.box(m, m, m)',
      opDims,
    )
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([])
  })

  it('Math.PI constants are dimensionless', () => {
    const r = check('const b = 2 * Math.PI\nlet p0 = cad.box(b * MM, 1 * MM, 1 * MM)', opDims)
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([])
  })

  it('confirmed bare-number dividend over length still reports E_DIM_DIVIDE_BY_UNIT', () => {
    const r = check('const a = 10 + 2\nconst ratio = a / (4 * MM)', opDims)
    expect(r.ok).toBe(false)
    expect(r.code).toBe('E_DIM_DIVIDE_BY_UNIT')
    expect(r.message).toContain('bare number')
  })

  it('unknown-dimension (null) dividend over length passes (R5)', () => {
    const r = check('function f(x) { return x }\nconst a = f(2)\nconst ratio = a / (4 * MM)', opDims)
    expect(r.ok).toBe(true)
  })

  it('Math.sqrt/bare arg stays dimensionless', () => {
    const r = check('const a = Math.sqrt(4)\nlet p0 = cad.box(a, 1, 1)', opDims)
    expect(r.ok).toBe(true)
    expect(r.warnings.some((w) => /bare number/i.test(w))).toBe(true)
  })
})

// ── 规则 B 角度例外：角度量纲默认弧度（2026-12-26） ──

describe('规则 B 角度例外 — angle ± bare 按默认弧度读（不按 PI / 标识符特判）', () => {
  const PRE = 'const lA = Math.atan2(1, 2)\n'

  it('angle ± Math.PI 系列表达式通过（不再 E_DIM_MISMATCH），按弧度读且静默无警告', () => {
    const cases = [
      'lA + Math.PI',
      'lA - Math.PI / 2',
      'Math.PI - lA',
      'lA + 2 * Math.PI',
      'Math.PI + lA',
    ]
    for (const rhs of cases) {
      const r = check(`${PRE}const z = ${rhs}`, opDims)
      expect(r.ok, rhs).toBe(true)
      expect(r.warnings, rhs).toEqual([])
    }
    const meta = extractMetadata(`${PRE}const z = lA + Math.PI`, { opDims })
    expect(meta.unitWraps ?? []).toEqual([])
    expect(meta.dimWarnings ?? []).toEqual([])
  })

  it('任何裸数字一视同仁（数字 / 变量 / π 常量变量）都放行且静默——读成弧度就不警告', () => {
    for (const rhs of ['lA + 1', 'lA - 0.5', 'lA + 10 * 2']) {
      const r = check(`${PRE}const z = ${rhs}`, opDims)
      expect(r.ok, rhs).toBe(true)
      expect(r.warnings, rhs).toEqual([])
    }
    const viaVar = check('const P = Math.PI * 2\nconst lA = Math.atan2(1, 2)\nconst z = lA + P', opDims)
    expect(viaVar.ok).toBe(true)
    expect(viaVar.warnings).toEqual([])
  })

  it('显式角度单位写法不告警：DEGREE(x)、RADIAN(x)、x * DEGREE、atan2', () => {
    for (const rhs of ['lA + DEGREE(15)', 'lA + RADIAN(1)', 'lA + 30 * DEGREE']) {
      const r = check(`${PRE}const z = ${rhs}`, opDims)
      expect(r.ok, rhs).toBe(true)
      expect(r.warnings, rhs).toEqual([])
    }
  })

  it('显式 cad.setUnits({ angle: "radian" }) 同样静默（pi / 裸数字都不警告）', () => {
    for (const rhs of ['lA + Math.PI', 'lA + 10']) {
      const r = check(`cad.setUnits({ angle: 'radian' })\n${PRE}const z = ${rhs}`, opDims)
      expect(r.ok, rhs).toBe(true)
      expect(r.warnings, rhs).toEqual([])
    }
  })

  it('angle ± bare 结果仍是 angle：与 length 混加仍报 E_DIM_MISMATCH', () => {
    const r = check(`${PRE}const z = lA + 10\nconst bad = z + 5 * MM`, opDims)
    expect(r.ok).toBe(false)
    expect(r.code).toBe('E_DIM_MISMATCH')
    expect(r.message).toContain('left of "+" is angle')
    expect(r.message).toContain('right is length')
  })

  it('非角度量纲不受影响：PI 无特判，length ± bare / length + Math.PI 仍报 E_DIM_MISMATCH', () => {
    for (const src of ['const a = 10 + MM', 'const a = 10 * MM - 5', 'const r = 2 * MM\nconst a = r + Math.PI', 'const r = 2 * MM\nconst a = r + 5']) {
      const r = check(src, opDims)
      expect(r.ok, src).toBe(false)
      expect(r.code, src).toBe('E_DIM_MISMATCH')
      expect(r.message, src).toContain('mixes a bare number with a length')
    }
  })

  it('cad.setUnits({ angle: "degree" })：angle ± 非 π 裸侧包 * DEGREE 且不告警', () => {
    const src = 'cad.setUnits({ angle: "degree" })\nconst lA = Math.atan2(1, 2)\nconst z = lA + 10'
    const meta = extractMetadata(src, { opDims })
    const wraps = meta.unitWraps ?? []
    expect(wraps.some((w) => w.unit === 'DEGREE' && src.slice(w.start, w.end) === '10')).toBe(true)
    expect(meta.dimWarnings ?? []).toEqual([])
  })

  it('cad.setUnits({ angle: "degree" }) 下 angle ± Math.PI：裸 PI 被当成默认角度（度）→ 包 * DEGREE + 聚合告警（PI 通常是弧度）', () => {
    const src = 'cad.setUnits({ angle: "degree" })\nconst lA = Math.atan2(1, 2)\nconst z = lA + Math.PI'
    const meta = extractMetadata(src, { opDims })
    const wraps = meta.unitWraps ?? []
    expect(wraps.some((w) => w.unit === 'DEGREE' && src.slice(w.start, w.end) === 'Math.PI')).toBe(true)
    const ws = (meta.dimWarnings ?? []).map((w) => w.message)
    expect(ws.length).toBe(1)
    expect(ws[0]).toContain('angle defaults to degree')
    expect(ws[0]).toContain('(angle arithmetic) is read in degree')
    expect(ws[0]).toContain('"Math.PI"')
    expect(ws[0]).toContain('RADIAN(Math.PI)')
  })

  it('degree 默认下非 π 裸侧不告警：lA + 10 无 dimWarnings', () => {
    const meta = extractMetadata('cad.setUnits({ angle: "degree" })\nconst lA = Math.atan2(1, 2)\nconst z = lA - 0.5', { opDims })
    expect(meta.dimWarnings ?? []).toEqual([])
  })

  it('check() 与 execute() 一致：默认弧度下 lA + Math.PI 双端不报错、无警告', async () => {
    const rt = makeRuntime()
    const code = `export default async (cad) => {\n  const lA = Math.atan2(1, 2)\n  const z = lA + Math.PI\n  return {}\n}`
    const r = rt.check(code)
    expect(r.ok).toBe(true)
    expect(r.warnings).toEqual([])
    expect(r.warningEntries ?? []).toEqual([])
    const result = await rt.execute(code)
    expect(result.outputs.size).toBe(0)
    expect(result.infos).toEqual([])
  })
})
