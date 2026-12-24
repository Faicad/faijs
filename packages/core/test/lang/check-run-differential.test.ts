/**
 * P1-3 check() vs run() 差分测试（防预扫描误导）。
 *
 * 用例与期望全部来自 `src/lang/syntax-capabilities.ts` 的单一事实源矩阵：
 * - 正例：check.ok === true 且 execute 无 failedAt；
 * - 负例：check 首错码与行号精确命中矩阵声明，execute 也以同码失败；
 * - 边界误用例：无声明码时要求 check/execute 成败一致，不静默分叉。
 *
 * 另附一组静态/执行变异语料（类型、单位、未声明名、未知 op、量纲），
 * 钉死 `check` 的误拒率与漏报率为 0。
 */
import { describe, it, expect } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { LOOP_REWRITE_HINT } from '../../src/lang/metadata-extractor'
import { ParseError } from '../../src/lang/parse-error'
import {
  HOF_WITH_CALLBACK,
  SYNTAX_CASES,
  assertSyntaxCapabilityMatrix,
} from '../../src/lang/syntax-capabilities'

const PORTS: HostPorts = { events: { emit: (): void => { /* no-op */ } } }

interface ExecOutcome {
  ok: boolean
  code?: string
  message?: string
}

function extractCode(msg: string): string | undefined {
  return /E_[A-Z0-9_]{2,}/.exec(msg)?.[0]
}

async function execute(code: string): Promise<ExecOutcome> {
  try {
    const out = await createRuntime(PORTS).execute(code)
    if (!out.failedAt) return { ok: true }
    const message = out.failedAt.message ?? ''
    return { ok: false, code: out.failedAt.code ?? extractCode(message), message }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const code = err instanceof ParseError ? err.code : extractCode(message)
    return { ok: false, code, message }
  }
}

describe('syntax capability matrix — check/run differential', () => {
  it('matrix itself is well-formed (single source of truth)', () => {
    expect(() => assertSyntaxCapabilityMatrix()).not.toThrow()
    expect(SYNTAX_CASES.length).toBeGreaterThan(20)
    expect(HOF_WITH_CALLBACK).toEqual([
      'forEach', 'map', 'filter', 'reduce', 'flatMap', 'some', 'every', 'find', 'findIndex',
    ])
  })

  it.each(SYNTAX_CASES.map((c) => [
    `${c.capabilityId} / ${c.name}`,
    c,
  ] as const))('%s', async (_label, c) => {
    const chk = createRuntime(PORTS).check(c.code)
    const run = await execute(c.code)

    if (c.kind === 'negative' || c.errorCode !== undefined) {
      expect(chk.ok, `check must reject: ${chk.errors.map((e) => e.message).join(' | ')}`).toBe(false)
      expect(chk.errors[0]?.code, `check errorCode mismatch: ${chk.errors[0]?.message}`).toBe(c.errorCode)
      if (c.errorLine !== undefined) {
        expect(chk.errors[0]?.line, `check error must not point to an innocent line: ${chk.errors[0]?.message}`).toBe(c.errorLine)
      }
      expect(run.ok, `execute must reject too, got success for: ${c.code}`).toBe(false)
      expect(run.code, `execute errorCode mismatch: ${run.message}`).toBe(c.errorCode)
      return
    }

    expect(chk.ok, `check must accept positive/boundary case: ${chk.errors.map((e) => e.message).join(' | ')}`).toBe(true)
    expect(run.ok, `execute must accept positive/boundary case: ${run.message}`).toBe(true)
  })

  it('LOOP_REWRITE_HINT gives executable code (no stale map(cad.*) advice)', async () => {
    const snippet = LOOP_REWRITE_HINT.split('\n')
      .filter((line) => line.startsWith('  const '))
      .map((line) => line.trim().replace(/;$/, ''))
      .join('\n')
    expect(snippet).toContain('const parts = [b0, b1]')
    expect(createRuntime(PORTS).check(snippet).ok).toBe(true)
    expect((await execute(snippet)).ok).toBe(true)
  })
})

/**
 * 变异语料：同一脚本同时送 check 与实际执行，校验静态诊断不误导。
 * 每条携带 `checkCode`（静态期应命中的稳定码）与 `line`（精确行号）。
 *
 * 按 `runtime.check` 既定契约「extractMetadata 全量解析（语法 + 引用），
 * 不查符号表；未知 callee 放行，试执行见 execute 的 failedAt」，
 * 未知 op 属于「静态放行、执行期拦截」类，单列于下方 describe。
 */
const MUTATION_CORPUS: ReadonlyArray<{
  name: string
  code: string
  checkCode: string
  line: number
}> = [
  {
    name: '未声明名',
    code: 'const a = 1\nconst b = undeclaredName + a',
    checkCode: 'E_SECURITY',
    line: 2,
  },
  {
    name: '未声明 op 调用',
    code: 'const a = 1\nconst b = noSuchFn(a)',
    checkCode: 'E_REFERENCE',
    line: 2,
  },
  {
    name: '动态 import',
    code: "const a = 1\nconst p = import('cad')",
    checkCode: 'E_IMPORT',
    line: 2,
  },
  {
    name: '循环构造',
    code: 'const a = 1\nwhile (a > 0) { const b = a }',
    checkCode: 'E_CONTROL_FLOW',
    line: 2,
  },
  {
    name: '高阶回调调 cad.*',
    code: 'const xs = [1, 2]\nconst parts = xs.map((i) => cad.box(i, i, i))',
    checkCode: 'E_CONTROL_FLOW',
    line: 2,
  },
]

describe('check/run mutation corpus — no static misreport', () => {
  it.each(MUTATION_CORPUS.map((m) => [m.name, m] as const))('%s', async (_name, m) => {
    const chk = createRuntime(PORTS).check(m.code)
    expect(chk.ok, `check must reject mutation: ${m.code}`).toBe(false)
    expect(chk.errors[0]?.code, `expected ${m.checkCode}, got: ${chk.errors[0]?.message}`).toBe(m.checkCode)
    expect(chk.errors[0]?.line, `error must point to mutated line ${m.line}: ${chk.errors[0]?.message}`).toBe(m.line)
    const run = await execute(m.code)
    expect(run.ok, `execute must also reject mutation: ${m.code}`).toBe(false)
    expect(run.code, `execute errorCode mismatch: ${run.message}`).toBe(m.checkCode)
  })
})

describe('check/run differential — documented static-allow boundaries', () => {
  it('unknown op is not statically rejected; execute reports E_UNKNOWN_MEMBER', async () => {
    const code = 'const a = cad.noSuchOp(1)'
    expect(createRuntime(PORTS).check(code).ok).toBe(true)
    const run = await execute(code)
    expect(run.ok).toBe(false)
    expect(run.code).toBe('E_UNKNOWN_MEMBER')
  })

  it('GOTCHA: bare-unit arithmetic mixing dimensions is accepted by both check and run (known coverage gap)', async () => {
    const code = 'const a = 10 * MM + 5 * DEGREE'
    expect(createRuntime(PORTS).check(code).ok).toBe(true)
    expect((await execute(code)).ok).toBe(true)
  })
})
