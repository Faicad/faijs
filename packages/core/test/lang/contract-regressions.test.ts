/**
 * Regression tests for the 18 upstream faijs conformance gaps fixed on 2026-12-21:
 *  - 15 syntax-contract diagnostics (E_IMPORT / E_SYNTAX / E_CONTROL_FLOW / E_STATEMENT /
 *    E_REFERENCE / E_ARGS_UNKNOWN_KEY / E_ARGS_CONFLICT + spread-of-array-literal)
 *  - 3 kinematics fixtures migrated to the radian contract (`minRad`/`maxRad`/`valueRad`)
 *
 * Language contracts live in docs/language-design.md §2.1/§2.4/§2.5/§2.7.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import type { CheckResult } from '../../src/cad-runtime/runtime'
import { extractMetadata, type UiMetadata } from '../../src/lang/metadata-extractor'
import type { ParseError } from '../../src/lang/parse-error'

const PORTS: HostPorts = { events: { emit: (): void => { /* nothing */ } } }

function runtime() {
  return createRuntime(PORTS)
}

function check(code: string): CheckResult {
  return runtime().check(code)
}

function expectParseError(fn: () => unknown, code: string): string {
  try {
    fn()
  } catch (e) {
    const err = e as ParseError
    expect(err.code, `message: ${err.message}`).toBe(code)
    return err.message
  }
  throw new Error(`expected ParseError ${code}, but call succeeded`)
}

function fixturePath(rel: string): string {
  return fileURLToPath(new URL(`../../../tests/conformance/cases/${rel}`, import.meta.url))
}

describe('faijs contract regressions — syntax diagnostics', () => {
  it('dynamic import() → E_IMPORT', () => {
    expectParseError(() => extractMetadata("const p = import('fs')"), 'E_IMPORT')
  })

  it('eval / new Function → E_SYNTAX (not E_SECURITY)', () => {
    expectParseError(() => extractMetadata("eval('1')"), 'E_SYNTAX')
    expectParseError(() => extractMetadata("const f = new Function('return 1')"), 'E_SYNTAX')
  })

  it('new Date() in const init → E_SYNTAX', () => {
    expectParseError(() => extractMetadata('const d = new Date()'), 'E_SYNTAX')
  })

  it('top-level break / continue → E_CONTROL_FLOW (not generic E_SYNTAX)', () => {
    expectParseError(() => extractMetadata('break'), 'E_CONTROL_FLOW')
    expectParseError(() => extractMetadata('continue'), 'E_CONTROL_FLOW')
  })

  it('import declaration inside a function → E_IMPORT', () => {
    expectParseError(
      () => extractMetadata("function f() {\n  import * as cad from 'cad'\n}"),
      'E_IMPORT',
    )
  })

  it('unknown local function call → E_REFERENCE; plain free identifier stays SEC_FREE_IDENT', () => {
    const msg = expectParseError(() => extractMetadata('const b = noSuchFn(1)'), 'E_REFERENCE')
    expect(msg).toContain('noSuchFn')
    // non-call free identifier still follows §2.7 security rule
    try {
      extractMetadata('const b = unknownName')
      throw new Error('expected failure')
    } catch (e) {
      const err = e as ParseError
      expect(err.code).toBe('E_SECURITY')
      expect(err.ruleId).toBe('SEC_FREE_IDENT')
    }
  })

  it('duplicate top-level function name → E_STATEMENT', () => {
    expectParseError(
      () => extractMetadata('function f(x) { return x }\nfunction f(x) { return x }'),
      'E_STATEMENT',
    )
  })

  it('calling a local function inside a function body → E_STATEMENT', () => {
    expectParseError(
      () => extractMetadata('function inner(x) { return x }\nfunction outer(x) { return inner(x) }'),
      'E_STATEMENT',
    )
  })

  it('spread of an array literal into positional args folds to literals (§2.4)', () => {
    const meta: UiMetadata = extractMetadata('const b = cad.box(...[10, 10, 10])')
    expect(meta.lines).toHaveLength(1)
    expect(meta.lines[0].callee).toBe('box')
    expect(meta.lines[0].positional.slice(0, 3)).toEqual([10, 10, 10])
  })
})

describe('faijs contract regressions — closed argument-key sets (§2.5)', () => {
  it('cad.box unknown option key → E_ARGS_UNKNOWN_KEY at check time', () => {
    const res = check('const b = cad.box(10, 10, 10, { bogusKey: 1 })')
    expect(res.ok).toBe(false)
    expect(res.errors[0].code).toBe('E_ARGS_UNKNOWN_KEY')
    expect(res.errors[0].message).toContain('bogusKey')
  })

  it('cad.pattern mode/kind alias conflict → E_ARGS_CONFLICT at check time', () => {
    const res = check('const b = cad.box(10, 10, 10)\nconst p = cad.pattern(b, { mode: "linear", kind: "polar", count: 2, spacing: 10 })')
    expect(res.ok).toBe(false)
    expect(res.errors[0].code).toBe('E_ARGS_CONFLICT')
    expect(res.errors[0].message).toMatch(/alias conflict/)
  })

  it('cad.pattern unknown rule key → E_ARGS_UNKNOWN_KEY at check time', () => {
    const res = check('const b = cad.box(10, 10, 10)\nconst p = cad.pattern(b, { mode: "linear", count: 2, spacing: 10, bogusKey: 1 })')
    expect(res.ok).toBe(false)
    expect(res.errors[0].code).toBe('E_ARGS_UNKNOWN_KEY')
    expect(res.errors[0].message).toContain('bogusKey')
  })
})

describe('faijs contract regressions — unregistered import & kinematics radians', () => {
  it('import of an unregistered namespace module is rejected at execute', async () => {
    const out = await runtime().execute("import * as ghost from 'no-such-module'\nconst b = cad.box(1, 1, 1)")
    expect(out.failedAt).toBeDefined()
    expect(out.failedAt?.message ?? '').toMatch(/E_IMPORT/)
    expect(out.failedAt?.message ?? '').toContain('no-such-module')
  })

  it.each(['jointTrajectory', 'inverseKinematics', 'mechanismDOF'])(
    'kinematics conformance fixture %s uses *Rad fields and executes',
    async (name) => {
      const code = readFileSync(fixturePath(`ops/${name}.fai.js`), 'utf8')
      expect(code).not.toMatch(/\b(min|max|value)\s*:/)
      expect(code).toMatch(/Rad\s*:/)
      const out = await runtime().execute(code)
      expect(out.failedAt, out.failedAt?.message).toBeUndefined()
    },
  )
})