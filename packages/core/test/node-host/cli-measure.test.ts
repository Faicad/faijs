/**
 * @vitest-environment node
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { cliRun, cliMain } from '../../src/node-host/cli'
import { getMeasureMode } from '../../src/runtime-state'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'

let dir: string
let script: string
let badScript: string

beforeAll(async () => {
  await registerOcctBrepEngine()
  dir = mkdtempSync(join(tmpdir(), 'faijs-cli-measure-'))
  script = join(dir, 'consume.fai.js')
  writeFileSync(script, [
    'let a = cad.box(10, 10, 10)',
    'let b = cad.box(20, 20, 20)',
    'let c = cad.union(a, b)',
  ].join('\n') + '\n')
  badScript = join(dir, 'bad.fai.js')
  writeFileSync(badScript, 'let a = cad.box(10, 10, 10)\nlet b = cad.noSuchOp(a)\n')
}, 120000)

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

async function captureMain(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = ''
  let stderr = ''
  const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    stdout += String(chunk)
    return true
  }) as never)
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: string | Uint8Array) => {
    stderr += String(chunk)
    return true
  }) as never)
  try {
    const code = await cliMain(argv)
    return { code, stdout, stderr }
  } finally {
    outSpy.mockRestore()
    errSpy.mockRestore()
  }
}

describe('FA-8: CLI measurement switches', () => {
  it('cliRun --measure keeps unconsumed terminal and drops consumed entries; resets mode', async () => {
    const r = await cliRun(script, join(dir, 'out1.stl'), { measure: { includeConsumed: false } })
    expect(r.ok).toBe(true)
    expect(r.measurementSnapshot).toBeDefined()
    const names = r.measurementSnapshot!.map((m) => m.name)
    expect(names).toContain('c')
    expect(names).not.toContain('a')
    expect(names).not.toContain('b')
    expect(r.measurementSnapshot!.every((m) => m.consumedAt === undefined)).toBe(true)
    expect(getMeasureMode()).toBe('off')
  })

  it('cliRun --measure-all includes consumed intermediates with consumedAt', async () => {
    const r = await cliRun(script, join(dir, 'out2.stl'), { measure: { includeConsumed: true } })
    expect(r.ok).toBe(true)
    const snap = r.measurementSnapshot!
    const a = snap.find((m) => m.name === 'a')
    const b = snap.find((m) => m.name === 'b')
    const c = snap.find((m) => m.name === 'c')
    expect(a?.consumedAt).toBeTypeOf('number')
    expect(b?.consumedAt).toBeTypeOf('number')
    expect(c).toBeDefined()
    expect(getMeasureMode()).toBe('off')
  })

  it('opts.measure does not change existing measurements/roster', async () => {
    const withMeasure = await cliRun(script, join(dir, 'out3.stl'), { measure: { includeConsumed: false } })
    const without = await cliRun(script, join(dir, 'out4.stl'))
    expect(withMeasure.measurements).toEqual(without.measurements)
    expect(withMeasure.roster).toBe(without.roster)
    expect(without.measurementSnapshot).toBeUndefined()
  })

  it('failed script path resets measure mode', async () => {
    const r = await cliRun(badScript, join(dir, 'bad.stl'), { measure: { includeConsumed: false } })
    expect(r.ok).toBe(false)
    expect(getMeasureMode()).toBe('off')
  })

  it('--measure-spec volume,bbox only fills requested values and prints snapshot', async () => {
    const r = await captureMain(['node', 'faijs', 'run', script, '--out', join(dir, 'out5.stl'), '--measure', '--measure-spec', 'volume,bbox'])
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('measurement snapshot:')
    expect(r.stdout).toMatch(/name=c volume=\d+\.\d{6} area=- bbox=\d+\.\d{6},/)
    expect(r.stdout).toMatch(/bbox=\d+\.\d{6},\d+\.\d{6},\d+\.\d{6}\.\.\d+\.\d{6},\d+\.\d{6},\d+\.\d{6} com=-/)
    expect(getMeasureMode()).toBe('off')
  })

  it('--measure-spec repeated uses last value', async () => {
    const r = await captureMain(['node', 'faijs', 'run', script, '--out', join(dir, 'out6.stl'), '--measure', '--measure-spec', 'volume', '--measure-spec', 'area'])
    expect(r.code).toBe(0)
    // area present, volume absent in the printed snapshot
    expect(r.stdout).toMatch(/name=c volume=- area=\d+\.\d{6} bbox=- com=-/)
  })

  it('invalid argument combinations exit with code 2 and clear errors', async () => {
    const base = ['node', 'faijs', 'run', script, '--out', join(dir, 'out7.stl')]
    const cases: Array<[string[], RegExp]> = [
      [[...base, '--measure', '--measure-all'], /--measure and --measure-all are mutually exclusive/],
      [[...base, '--measure', '--measure-spec', 'all,volume'], /"all" cannot be combined/],
      [[...base, '--measure', '--measure-spec', 'volume,bogus'], /invalid spec "bogus"/],
      [[...base, '--measure-spec', 'volume'], /--measure-spec requires --measure or --measure-all/],
      [[...base, '--measure-spec'], /--measure-spec requires a value/],
    ]
    for (const [argv, pattern] of cases) {
      const r = await captureMain(argv)
      expect(r.code).toBe(2)
      expect(r.stderr).toMatch(pattern)
    }
  })
})