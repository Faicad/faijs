/**
 * P1-4: two real async kernel ops interleaved at a native `await`.
 *
 * `cad.load` awaits `assets.resolveByKey` and then (after the await) calls
 * `buildBrepPart`, which reads `getCurrentStmt()`, builds the role table and
 * records lineage. Two runtimes each start a load; both suspend at the asset
 * resolver; we resolve runtime 2 first and let it finish before resolving
 * runtime 1. The resumed runtime 1 must still observe its own statement anchor,
 * tessellation and lineage — not runtime 2's "last execution context".
 */
import { describe, it, expect } from 'vitest'
import { createRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts, EventSink } from '../../src/cad-runtime/ports'
import { getCurrentStmt, getTessellation } from '../../src/runtime-state'
import { asPartName } from '../../src/identity'

class TestEventSink implements EventSink {
  readonly events: Array<{ event: string; detail: Record<string, unknown> }> = []
  emit(event: string, detail: Record<string, unknown>): void {
    this.events.push({ event, detail: { ...detail } })
  }
}

interface Gate {
  readonly promise: Promise<void>
  open(): void
}

function makeGate(): Gate {
  let open!: () => void
  const promise = new Promise<void>((resolve) => {
    open = resolve
  })
  return { promise, open }
}

function toArrayBuffer(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text)
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

async function stepTextForBox(sx: number, sy: number, sz: number): Promise<string> {
  const rt = createRuntime({ events: new TestEventSink(), host: 'node', hostEnv: 'node' } as unknown as HostPorts)
  try {
    const r = await rt.execute(
      `const p = cad.box(${sx}, ${sy}, ${sz})\n` +
        "const s = cad.exportStep(p)\n",
    )
    expect(r.failedAt).toBeUndefined()
    const text = r.activeValues?.get(asPartName('s'))
    expect(typeof text).toBe('string')
    return text as string
  } finally {
    rt.dispose()
  }
}

function makeLoaderRuntime(options: {
  bytes: ArrayBuffer
  linear: number
  gate: Gate
  onRequest: () => void
  log: Array<{ tag: string; tess: number }>
}) {
  const { bytes, linear, gate, onRequest, log } = options
  const lib = {
    read: () => {
      const tag = getCurrentStmt()?.id ?? 'none'
      const tess = getTessellation().linearDeflection
      log.push({ tag, tess })
      return { tag, tess }
    },
  }
  const assets = {
    resolveByKey: async (_key: string) => {
      onRequest()
      await gate.promise
      return { bytes, format: 'step' }
    },
    resolveFile: async () => bytes,
    resolveUrl: async () => ({ bytes, format: 'step' }),
  }
  const ports = { events: new TestEventSink(), assets, host: 'node', hostEnv: 'node' } as unknown as HostPorts
  const rt = createRuntime(ports, { probe: lib }, { tessellation: { linearDeflection: linear } })
  return rt
}

describe('P1-4 real async kernel op interleaving at await', () => {
  it('two cad.load continuations keep own stmt, tessellation and naming lineage', async () => {
    const [stepA, stepB] = await Promise.all([stepTextForBox(10, 10, 10), stepTextForBox(20, 10, 10)])

    const gate1 = makeGate()
    const gate2 = makeGate()
    const requested = { r1: false, r2: false }
    let mark1!: () => void
    let mark2!: () => void
    const req1 = new Promise<void>((resolve) => {
      mark1 = resolve
    })
    const req2 = new Promise<void>((resolve) => {
      mark2 = resolve
    })
    const log1: Array<{ tag: string; tess: number }> = []
    const log2: Array<{ tag: string; tess: number }> = []

    const rt1 = makeLoaderRuntime({
      bytes: toArrayBuffer(stepA),
      linear: 0.31,
      gate: gate1,
      onRequest: () => {
        requested.r1 = true
        mark1()
      },
      log: log1,
    })
    const rt2 = makeLoaderRuntime({
      bytes: toArrayBuffer(stepB),
      linear: 0.77,
      gate: gate2,
      onRequest: () => {
        requested.r2 = true
        mark2()
      },
      log: log2,
    })

    try {
      const code1 =
        "cad.setUnits({ length: 'mm' })\n" +
        "const loaded = cad.load({ file: 'part-a.step' })\n" +
        'const after = probe.read()\n' +
        'const vol = cad.volume(loaded)\n'
      // Two leading comment lines shift runtime 2's statement ids by 2.
      const code2 =
        '// pad 1\n' +
        '// pad 2\n' +
        "cad.setUnits({ length: 'mm' })\n" +
        "const loaded = cad.load({ file: 'part-b.step' })\n" +
        'const after = probe.read()\n' +
        'const vol = cad.volume(loaded)\n'

      const run1 = rt1.execute(code1)
      const run2 = rt2.execute(code2)
      // Wait until both real async ops are suspended inside resolveByKey.
      await Promise.all([req1, req2])
      expect(requested).toEqual({ r1: true, r2: true })

      // Reverse order: resume runtime 2 to completion first, then runtime 1.
      gate2.open()
      const res2 = await run2
      gate1.open()
      const res1 = await run1

      // 1) Both executions succeed and each gets its own loaded geometry.
      expect(res1.failedAt).toBeUndefined()
      expect(res2.failedAt).toBeUndefined()
      expect(res1.activeValues?.get(asPartName('vol'))).toBeCloseTo(1000, 3)
      expect(res2.activeValues?.get(asPartName('vol'))).toBeCloseTo(2000, 3)

      // 2) Post-await script probes see their own runtime statement + tessellation.
      expect(log1).toEqual([{ tag: 's3', tess: 0.31 }])
      expect(log2).toEqual([{ tag: 's5', tess: 0.77 }])

      // 3) `buildBrepPart` runs AFTER the await inside the real op. Its role table
      //    must be keyed to the runtime's own load statement (s2 / s4), not the
      //    other runtime's statement that happened to finish last.
      const naming1 = res1.naming?.get(asPartName('loaded'))
      const naming2 = res2.naming?.get(asPartName('loaded'))
      expect(naming1).toBeDefined()
      expect(naming2).toBeDefined()
      expect(naming1!.source).toBe('brep')
      expect(naming2!.source).toBe('brep')
      const origins1 = naming1!.faceNaming.map((f) => String(f.origin))
      const origins2 = naming2!.faceNaming.map((f) => String(f.origin))
      expect(origins1.length).toBeGreaterThan(0)
      expect(origins2.length).toBeGreaterThan(0)
      expect(new Set(origins1)).toEqual(new Set(['s2']))
      expect(new Set(origins2)).toEqual(new Set(['s4']))
      expect(naming1!.faceNaming.every((f) => f.role?.startsWith('imported:') ?? false)).toBe(true)
      expect(naming2!.faceNaming.every((f) => f.role?.startsWith('imported:') ?? false)).toBe(true)
    } finally {
      rt1.dispose()
      rt2.dispose()
    }
  }, 60000)

  it('cad.load and cad.import_step interleave at their own await without cross-runtime lineage', async () => {
    const [stepA, stepB] = await Promise.all([stepTextForBox(6, 5, 4), stepTextForBox(8, 5, 4)])
    const gateLoad = makeGate()
    const gateImport = makeGate()
    let markLoad!: () => void
    let markImport!: () => void
    const reqLoad = new Promise<void>((resolve) => {
      markLoad = resolve
    })
    const reqImport = new Promise<void>((resolve) => {
      markImport = resolve
    })

    const rtLoad = createRuntime(
      {
        events: new TestEventSink(),
        host: 'node',
        hostEnv: 'node',
        assets: {
          resolveByKey: async () => {
            markLoad()
            await gateLoad.promise
            return { bytes: toArrayBuffer(stepA), format: 'step' }
          },
          resolveFile: async () => toArrayBuffer(stepA),
          resolveUrl: async () => ({ bytes: toArrayBuffer(stepA), format: 'step' }),
        },
      } as unknown as HostPorts,
      {},
      { tessellation: { linearDeflection: 0.31 } },
    )
    const rtImport = createRuntime(
      {
        events: new TestEventSink(),
        host: 'node',
        hostEnv: 'node',
        assets: {
          resolveByKey: async () => ({ bytes: toArrayBuffer(stepB), format: 'step' }),
          resolveFile: async () => {
            markImport()
            await gateImport.promise
            return toArrayBuffer(stepB)
          },
          resolveUrl: async () => ({ bytes: toArrayBuffer(stepB), format: 'step' }),
        },
      } as unknown as HostPorts,
      {},
      { tessellation: { linearDeflection: 0.77 } },
    )

    try {
      const runLoad = rtLoad.execute(
        "cad.setUnits({ length: 'mm' })\n" +
          "const loaded = cad.load({ file: 'part-a.step' })\n" +
          'const vol = cad.volume(loaded)\n',
      )
      const runImport = rtImport.execute(
        '// pad 1\n' +
          '// pad 2\n' +
          "cad.setUnits({ length: 'mm' })\n" +
          "const loaded = cad.import_step({ path: 'part-b.step' })\n" +
          'const vol = cad.volume(loaded)\n',
      )
      await Promise.all([reqLoad, reqImport])

      // Resume the import_step runtime first, then let the load runtime finish.
      gateImport.open()
      const resImport = await runImport
      gateLoad.open()
      const resLoad = await runLoad

      expect(resLoad.failedAt).toBeUndefined()
      expect(resImport.failedAt).toBeUndefined()
      expect(resLoad.activeValues?.get(asPartName('vol'))).toBeCloseTo(120, 3)
      expect(resImport.activeValues?.get(asPartName('vol'))).toBeCloseTo(160, 3)

      const namingLoad = resLoad.naming?.get(asPartName('loaded'))
      const namingImport = resImport.naming?.get(asPartName('loaded'))
      expect(namingLoad?.source).toBe('brep')
      expect(namingImport?.source).toBe('brep')
      expect(new Set(namingLoad!.faceNaming.map((f) => String(f.origin)))).toEqual(new Set(['s2']))
      expect(new Set(namingImport!.faceNaming.map((f) => String(f.origin)))).toEqual(new Set(['s4']))
      expect(namingLoad!.faceNaming.every((f) => f.role?.startsWith('imported:') ?? false)).toBe(true)
      expect(namingImport!.faceNaming.every((f) => f.role?.startsWith('imported:') ?? false)).toBe(true)
    } finally {
      rtLoad.dispose()
      rtImport.dispose()
    }
  }, 60000)
})