/**
 * I-8: exportStep schema option and output diagnostics.
 *
 * Verifies:
 *  - Default export produces AP214 STEP text.
 *  - schema: 'AP242' upgrades FILE_SCHEMA to AP242.
 *  - schema: 'AP214' keeps FILE_SCHEMA as AP214 (default behavior).
 *  - Returned text contains FILE_SCHEMA entity.
 *  - STEP text contains ISO-10303-21 header.
 *  - Unit option: exporting with inch unit produces valid STEP.
 *  - Exported STEP text is non-empty and well-formed (END-ISO-10303-21).
 *  - Schema option does not corrupt the geometric content.
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { configureBackends, CONTRACT_VERSION, type Backends } from '../../src/runtime-state'
import { box } from '../../src/api/primitives'
import { exportStep, exportStepInfo } from '../../src/api/export-step'
import {} from '../../src/api/internal/l3-bridge'

beforeAll(async () => {
  await registerOcctBrepEngine()
  const brep = await getActiveBrepEngine()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'occt', hostEnv: 'node' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Backends)
}, 120000)

function extractFileSchema(stepText: string): string {
  const match = stepText.match(/FILE_SCHEMA\s*\(\s*\(([^)]*)\)\s*\)\s*;/i)
  return match ? match[1]!.trim() : ''
}

/**
 * GOTCHA: exportStep and exportStepInfo each perform an INDEPENDENT STEP export.
 * OCCT writes a wall-clock timestamp (1-second resolution) into the FILE_NAME
 * header, so two exports that straddle a second boundary differ in bytes even
 * though geometry, schema and unit are identical. Byte-equality assertions must
 * normalize that field first (same approach as the B12 test in
 * export-stl-brep.test.ts).
 */
function normalizeTimestamp(stepText: string): string {
  return stepText.replace(/(FILE_NAME\([^,]*,\s*')[^']*(')/, '$1<ts>$2')
}

describe('I-8: exportStep schema option', () => {
  it('default export produces AP214 STEP text', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const text = exportStep(s)!
    expect(text).toContain('FILE_SCHEMA')
    const schema = extractFileSchema(text)
    // AP214's formal name is AUTOMOTIVE_DESIGN (ISO 10303-214)
    expect(schema).toMatch(/AUTOMOTIVE_DESIGN|AP214/i)
  })

  it('schema: AP242 upgrades FILE_SCHEMA to AP242', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const text = exportStep(s, { schema: 'AP242' })!
    const schema = extractFileSchema(text)
    expect(schema).toMatch(/AP242/i)
    expect(schema).toContain('AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF')
  })

  it('schema: AP214 keeps FILE_SCHEMA as AP214', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const text = exportStep(s, { schema: 'AP214' })!
    const schema = extractFileSchema(text)
    // AP214's formal name is AUTOMOTIVE_DESIGN
    expect(schema).toMatch(/AUTOMOTIVE_DESIGN|AP214/i)
  })

  it('STEP text contains ISO-10303-21 header', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const text = exportStep(s)!
    expect(text).toContain('ISO-10303-21')
    expect(text).toContain('ENDSEC')
    expect(text).toContain('END-ISO-10303-21')
  })

  it('exported STEP text is non-empty and well-formed', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const text = exportStep(s)!
    expect(text.length).toBeGreaterThan(100)
    // Well-formed STEP starts with ISO-10303-21 and ends with END-ISO-10303-21
    expect(text.startsWith('ISO-10303-21')).toBe(true)
    expect(text.trim().endsWith('END-ISO-10303-21;')).toBe(true)
  })

  it('unit option: exporting with inch unit produces valid STEP', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const text = exportStep(s, { unit: 'inch' })!
    expect(text).toContain('FILE_SCHEMA')
    expect(text).toContain('ISO-10303-21')
    // The STEP should contain inch unit declaration
    expect(text).toMatch(/INCH|inch/i)
  })

  it('schema option does not corrupt geometric content', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const textDefault = exportStep(s)!
    const textAP242 = exportStep(s, { schema: 'AP242' })!
    // Both should contain geometric entities (CARTESIAN_POINT, DIRECTION, etc.)
    expect(textDefault).toContain('CARTESIAN_POINT')
    expect(textAP242).toContain('CARTESIAN_POINT')
    // The only difference should be the FILE_SCHEMA header
    const schemaDefault = extractFileSchema(textDefault)
    const schemaAP242 = extractFileSchema(textAP242)
    expect(schemaDefault).not.toMatch(/AP242/i)
    expect(schemaAP242).toMatch(/AP242/i)
    // Both should have the same number of CARTESIAN_POINT entities
    const countPoints = (text: string) => (text.match(/CARTESIAN_POINT/g) || []).length
    expect(countPoints(textDefault)).toBe(countPoints(textAP242))
  })
})

describe('FA-7: exportStepInfo metadata', () => {
  it('returns text identical to exportStep, byte length, unit and detected schema', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const text = exportStep(s, { schema: 'AP242', unit: 'inch' })!
    const info = exportStepInfo(s, { schema: 'AP242', unit: 'inch' })!
    expect(normalizeTimestamp(info.text)).toBe(normalizeTimestamp(text))
    expect(info.bytes).toBe(Buffer.byteLength(text, 'utf8'))
    expect(info.requestedSchema).toBe('AP242')
    expect(info.requestedUnit).toBe('inch')
    expect(info.detectedSchema).toBe('AP242')
    expect(info.members).toEqual(['<unnamed>'])
    expect(info.warnings).toEqual([])
  })

  it('reports AP214/unknown detection and omits requestedSchema when unspecified', async () => {
    const s = await box({ width: 10, depth: 10, height: 10 })
    const info = exportStepInfo(s)!
    expect(info.requestedSchema).toBeUndefined()
    expect(info.requestedUnit).toBe('mm')
    expect(info.detectedSchema).toBe('AP214')
  })
})
