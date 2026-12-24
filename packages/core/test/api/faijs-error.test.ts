/**
 * @vitest-environment node
 *
 * C2 (建模实测问题整改) — FaijsError structured error tests.
 *
 * Covers:
 * 1. `FaijsError` carries `code`, `message`, `hint`, `docsRef`.
 * 2. `message` includes the `E_` prefix (backward compat with regex assertions).
 * 3. `instanceof Error` — existing error handling chains still work.
 * 4. `toOpFailure` / `toOpError` can extract `.code` from a `FaijsError`.
 * 5. `JSON.stringify(err)` includes structured fields.
 * 6. `faijsError()` helper produces the correct message format.
 *
 * Run: npx vitest run src/api/faijs-error.test.ts
 */

import { describe, it, expect } from 'vitest'
import { FaijsError, faijsError } from '../../src/api/faijs-error'
import { toOpFailure, toOpError } from '../../src/api/internal/result-unwrap'

describe('FaijsError (C2 structured error)', () => {
  it('carries code, message, hint, and docsRef', () => {
    const err = new FaijsError(
      'E_SECTION_BY_PLANE_NO_INTERSECTION',
      'E_SECTION_BY_PLANE_NO_INTERSECTION: plane does not intersect the shape',
      { hint: 'try translating the solid near the origin first', docsRef: '#sectionbyplane' },
    )
    expect(err.code).toBe('E_SECTION_BY_PLANE_NO_INTERSECTION')
    expect(err.message).toContain('E_SECTION_BY_PLANE_NO_INTERSECTION')
    expect(err.hint).toBe('try translating the solid near the origin first')
    expect(err.docsRef).toBe('#sectionbyplane')
    expect(err.name).toBe('FaijsError')
  })

  it('is an instance of Error', () => {
    const err = faijsError('E_TEST', 'something went wrong')
    expect(err).toBeInstanceOf(Error)
    expect(err).toBeInstanceOf(FaijsError)
  })

  it('message includes the E_ prefix for backward-compat regex assertions', () => {
    const err = faijsError('E_SECTION_BY_PLANE_NO_INTERSECTION', 'plane does not intersect the shape')
    // Existing tests use toThrow(/E_SECTION_BY_PLANE_NO_INTERSECTION/)
    expect(err.message).toMatch(/E_SECTION_BY_PLANE_NO_INTERSECTION/)
    // GOTCHA: the message format is "CODE: detail", not just "detail"
    expect(err.message).toBe('E_SECTION_BY_PLANE_NO_INTERSECTION: plane does not intersect the shape')
  })

  it('works without optional hint and docsRef', () => {
    const err = faijsError('E_SIMPLE', 'just a message')
    expect(err.code).toBe('E_SIMPLE')
    expect(err.message).toBe('E_SIMPLE: just a message')
    expect(err.hint).toBeUndefined()
    expect(err.docsRef).toBeUndefined()
  })

  it('toJSON includes structured fields', () => {
    const err = faijsError('E_BOOL_DEGENERATE', 'boolean produced a degenerate result', {
      hint: 'try fuzzy: 1e-6',
      docsRef: '#boolean-ops',
    })
    const json = err.toJSON()
    expect(json.code).toBe('E_BOOL_DEGENERATE')
    expect(json.message).toBe('E_BOOL_DEGENERATE: boolean produced a degenerate result')
    expect(json.hint).toBe('try fuzzy: 1e-6')
    expect(json.docsRef).toBe('#boolean-ops')
    expect(json.name).toBe('FaijsError')
  })

  it('JSON.stringify includes code and hint', () => {
    const err = faijsError('E_TEST', 'test error', { hint: 'do something else' })
    const str = JSON.stringify(err)
    const parsed = JSON.parse(str)
    expect(parsed.code).toBe('E_TEST')
    expect(parsed.hint).toBe('do something else')
    expect(parsed.message).toContain('E_TEST')
  })

  it('toOpFailure extracts code from FaijsError', () => {
    const err = faijsError('E_SECTION_BY_PLANE_NO_INTERSECTION', 'plane does not intersect')
    const opFailure = toOpFailure('sectionByPlane', err)
    // toOpFailure reads err.code — bare Error had no .code, but FaijsError does
    expect(opFailure.code).toBe('E_SECTION_BY_PLANE_NO_INTERSECTION')
    expect(opFailure.op).toBe('sectionByPlane')
    expect(opFailure.message).toContain('E_SECTION_BY_PLANE_NO_INTERSECTION')
  })

  it('toOpError extracts code from FaijsError', () => {
    const err = faijsError('E_ANCHOR_CONFLICT', 'anchor and at are mutually exclusive')
    const opErr = toOpError('box', err)
    expect(opErr.message).toContain('E_ANCHOR_CONFLICT')
    expect(opErr.message).toContain('[faijs/op] box')
  })

  it('can be caught and inspected by callers', () => {
    try {
      throw faijsError('E_TEST_CODE', 'test detail', { hint: 'fix hint', docsRef: '#test' })
    } catch (e: unknown) {
      expect(e).toBeInstanceOf(FaijsError)
      const fe = e as FaijsError
      expect(fe.code).toBe('E_TEST_CODE')
      expect(fe.hint).toBe('fix hint')
      expect(fe.docsRef).toBe('#test')
    }
  })

  it('preserves cause when provided', () => {
    const cause = new Error('underlying kernel crash')
    const err = faijsError('E_WRAPPED', 'wrapper', { cause })
    expect((err as { cause?: unknown }).cause).toBe(cause)
  })

  it('carries structured op and exposes it in toJSON()', () => {
    const a = faijsError('E_ARG_NOT_POSITIVE', 'radius must be > 0', { op: 'cylinder', hint: 'pass radius > 0' })
    const b = new FaijsError('E_ARG_NOT_ARRAY', 'joints must be an array', { op: 'jointTrajectory' })
    expect(a.op).toBe('cylinder')
    expect(a.toJSON()).toMatchObject({ name: 'FaijsError', code: 'E_ARG_NOT_POSITIVE', op: 'cylinder', hint: 'pass radius > 0' })
    expect(b.op).toBe('jointTrajectory')
    expect(b.toJSON().op).toBe('jointTrajectory')
  })
})
