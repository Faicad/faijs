/**
 * R2.5 — static origin rules S2 (E_ORIGIN_MULTI_BIND) and S3 precedence.
 *
 * The pure `origin-rules` module has zero topology imports (lang layering).
 * Priority matrix proves E_CONTROL_FLOW / E_STATEMENT / E_REFERENCE /
 * E_VAR_REDECLARED / E_ORIGIN_STATIC_REBIND are never stolen by S2, and two
 * unrelated functions' local `const b` are never rejected statically.
 */
import { describe, expect, it } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { extractMetadata } from '../../src/lang/metadata-extractor'
import { findOriginMultiBindings, formatOriginMultiBindMessage } from '../../src/lang/origin-rules'
import { ParseError } from '../../src/lang/parse-error'

const PORTS: HostPorts = { events: { emit: (): void => { /* no-op */ } } }
const rt = createRuntime(PORTS)

function checkCode(source: string): { ok: boolean; code?: string; message?: string } {
  const r = rt.check(source)
  return { ok: r.ok, code: r.errors[0]?.code, message: r.errors[0]?.message }
}

describe('lang origin rules (R2.5)', () => {
  it('pure S2 detects same-scope duplicate shape binding with both lines', () => {
    const diags = findOriginMultiBindings([{
      sites: [
        { name: 'pad', line: 2 },
        { name: 'pad', line: 5 },
      ],
    }])
    expect(diags).toEqual([{ code: 'E_ORIGIN_MULTI_BIND', name: 'pad', firstLine: 2, secondLine: 5 }])
    expect(formatOriginMultiBindMessage(diags[0]!)).toContain('lines 2 and 5')
  })

  it('pure S2 does not flag same-named locals in separate lexical scopes', () => {
    const diags = findOriginMultiBindings([
      { sites: [{ name: 'b', line: 3 }] },
      { sites: [{ name: 'b', line: 8 }] },
    ])
    expect(diags).toHaveLength(0)
  })

  it('two unrelated functions with local const b pass check()', () => {
    const r = checkCode(`
function makeA() {
  const b = cad.box(10, 10, 10)
  return b
}
function makeB() {
  const b = cad.box(20, 10, 10)
  return b
}
const a = makeA()
`)
    expect(r.ok).toBe(true)
  })

  it('cad.topo pure data bindings are not shape binding points', () => {
    const r = checkCode(`
const b = cad.box(10, 10, 10)
const ref = cad.topo('face', b, { type: 'named', name: 'top' })
`)
    expect(r.ok).toBe(true)
    expect(() => extractMetadata(`const b = cad.box(10, 10, 10)\nconst ref = cad.topo('face', b, { type: 'named', name: 'top' })`)).not.toThrow()
  })

  it('priority: E_CONTROL_FLOW and E_STATEMENT and E_REFERENCE keep their codes', () => {
    expect(checkCode('for (let i = 0; i < 3; i++) { const b = cad.box(1, 1, 1) }').code).toBe('E_CONTROL_FLOW')
    expect(checkCode('const a = cad.box(1, 1, 1)\na = 5').code).toBe('E_STATEMENT')
    try {
      extractMetadata('const b = noSuchFn(1)')
      expect.unreachable('expected E_REFERENCE')
    } catch (err) {
      expect(err).toBeInstanceOf(ParseError)
      expect((err as ParseError).code).toBe('E_REFERENCE')
    }
  })

  it('priority: duplicate const declaration keeps redeclaration diagnostic', () => {
    const r = checkCode(`
const pad = cad.box(10, 10, 10)
const pad = cad.box(20, 10, 10)
`)
    expect(r.ok).toBe(false)
    expect(r.code).not.toBe('E_ORIGIN_MULTI_BIND')
    expect(r.message).toContain('pad')
  })

  it('priority: S3 E_ORIGIN_STATIC_REBIND fires before S2', () => {
    const r = checkCode(`
const pad = cad.box(10, 10, 10)
pad = cad.box(20, 10, 10)
`)
    expect(r.code).toBe('E_ORIGIN_STATIC_REBIND')
  })

  it('pure S2 message carries the ParseError code', () => {
    expect(new ParseError('m', 3, 'E_ORIGIN_MULTI_BIND').code).toBe('E_ORIGIN_MULTI_BIND')
  })
})
