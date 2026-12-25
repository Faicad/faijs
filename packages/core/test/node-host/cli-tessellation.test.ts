/**
 * @vitest-environment node
 * WP5 6.3 — CLI tessellation knobs reach STL export triangulation.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { cliRun, parseArgs } from '../../src/node-host/cli'

function readBinaryStl(file: string): Float32Array {
  const buf = readFileSync(file)
  const count = buf.readUInt32LE(80)
  const verts = new Float32Array(count * 9)
  for (let i = 0; i < count; i++) {
    const base = 84 + i * 50 + 12
    for (let k = 0; k < 9; k++) verts[i * 9 + k] = buf.readFloatLE(base + k * 4)
  }
  return verts
}

/** Max radial sag of a triangle chord midpoint from the R=95 cylindrical surface. */
function maxRadialDeviation(verts: Float32Array): number {
  let max = 0
  for (let t = 0; t < verts.length / 9; t++) {
    const zs = [verts[t * 9 + 2]!, verts[t * 9 + 5]!, verts[t * 9 + 8]!]
    // Side-wall triangles span both cap heights; cap triangles are flat and their
    // fan diagonals cross the interior (not a surface chord).
    if (Math.max(...zs) - Math.min(...zs) < 1) continue
    for (let e = 0; e < 3; e++) {
      const a = t * 9 + e * 3
      const b = t * 9 + ((e + 1) % 3) * 3
      const ra = Math.hypot(verts[a]!, verts[a + 1]!)
      const rb = Math.hypot(verts[b]!, verts[b + 1]!)
      // Horizontal rim chords on the side wall have both endpoints on the R95 circle.
      if (Math.abs(ra - 95) > 1e-3 || Math.abs(rb - 95) > 1e-3) continue
      if (Math.abs(verts[a + 2]! - verts[b + 2]!) > 1e-6) continue
      for (const w of [0, 0.25, 0.5, 0.75]) {
        const x = verts[a]! + (verts[b]! - verts[a]!) * w
        const y = verts[a + 1]! + (verts[b + 1]! - verts[a + 1]!) * w
        const r = Math.hypot(x, y)
        const dev = Math.abs(r - 95)
        if (dev > max) max = dev
      }
    }
  }
  return max
}

describe('WP5 6.3: CLI tessellation deflection flags', () => {
  it('parseArgs accepts --linear-deflection / --angular-deflection', () => {
    const a = parseArgs(['node', 'cli', 'run', 'x.faijs', '--out', 'a.stl', '--linear-deflection', '0.002', '--angular-deflection', '0.02'])
    expect(a.linearDeflectionRaw).toBe('0.002')
    expect(a.angularDeflectionRaw).toBe('0.02')
  })

  it('finer deflection shrinks STL radial sag below 0.005 mm for R95 cylinder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'faijs-wp5-tess-'))
    try {
      const script = join(dir, 'cyl.faijs')
      writeFileSync(script, 'const c = cad.cylinder(95, 10)\n')
      const defaultOut = join(dir, 'default.stl')
      const fineOut = join(dir, 'fine.stl')
      const rDefault = await cliRun(script, defaultOut, {})
      expect(rDefault.ok).toBe(true)
      const rFine = await cliRun(script, fineOut, { linearDeflection: 0.002, angularDeflection: 0.02 })
      expect(rFine.ok).toBe(true)
      const defDev = maxRadialDeviation(readBinaryStl(defaultOut))
      const fineDev = maxRadialDeviation(readBinaryStl(fineOut))
      expect(fineDev).toBeLessThanOrEqual(0.005)
      expect(fineDev).toBeLessThan(defDev)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 120_000)
})