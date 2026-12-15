/**
 * @vitest-environment node
 */

import { describe, it, expect } from 'vitest'
import { parseStepText, parseStepBuffer, describeStepForAi } from '../../src/step/parse-step-text'
import { StepParseError } from '../../src/step/p21-parser'

const SKELETON = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('test'),'2;1');",
  "FILE_NAME('part.step','2026-12-13T00:00:00',(''),(''),'faijs','faijs','');",
  "FILE_SCHEMA(('AP214'));",
  'ENDSEC;',
  'DATA;',
  'ENDSEC;',
  'END-ISO-10303-21;',
].join('\n')

function padded(bytes: number): string {
  return SKELETON + ' '.repeat(bytes - SKELETON.length)
}

const MIB = 1024 * 1024

describe('STEP text size limits', () => {
  it('accepts 9 MiB text under the 32 MiB default', () => {
    const text = padded(9 * MIB)
    expect(parseStepText(text).entities.size).toBe(0)
  })

  it('accepts exactly 32 MiB under the default', () => {
    expect(parseStepText(padded(32 * MIB)).entities.size).toBe(0)
  })

  it('rejects 33 MiB bytes before syntax parsing and exposes bytes/limit', () => {
    let caught: unknown
    try {
      parseStepBuffer(new Uint8Array(33 * MIB))
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(StepParseError)
    const err = caught as StepParseError
    expect(err.code).toBe('E_STEP_TOO_LARGE')
    expect(err.bytes).toBe(33 * MIB)
    expect(err.limit).toBe(32 * MIB)
    expect(err.message).toContain(`STEP text is ${33 * MIB} bytes`)
    expect(err.message).toContain(`pass { maxTextBytes: ${33 * MIB} }`)
  })

  it('describeStepForAi honours an explicit maxTextBytes override for 10 MiB', () => {
    const text = padded(10 * MIB)
    expect(describeStepForAi(text, { maxTextBytes: 10 * MIB }).bytes).toBe(10 * MIB)
  })

  it('rejects non-finite or non-positive limits with E_STEP_BAD_LIMIT', () => {
    for (const bad of [Infinity, 0, -1, Number.NaN]) {
      let caught: unknown
      try {
        parseStepText(SKELETON, { maxTextBytes: bad })
      } catch (err) {
        caught = err
      }
      expect(caught).toBeInstanceOf(StepParseError)
      const err = caught as StepParseError
      expect(err.code).toBe('E_STEP_BAD_LIMIT')
      expect(err.message).toBe(`maxTextBytes must be a finite positive number, got ${String(bad)}`)
      expect(err.bytes).toBeUndefined()
      expect(err.limit).toBeUndefined()
    }
  })
})