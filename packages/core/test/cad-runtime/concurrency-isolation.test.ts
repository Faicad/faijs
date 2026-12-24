/**
 * P1-4 concurrency isolation (B1/B2):
 * 8 runtimes run concurrently with mixed unit declarations and async latency
 * injection. Each runtime must observe only its own currentStmt and tessellation
 * context after every await boundary; 50 mixed rounds must end with zero
 * cross-talk.
 */
import { describe, it, expect } from 'vitest'
import { createRuntime, type CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts, EventSink } from '../../src/cad-runtime/ports'
import { getCurrentStmt, getTessellation } from '../../src/runtime-state'
import { isShape } from '../../src/shape'

class TestEventSink implements EventSink {
  readonly events: Array<{ event: string; detail: Record<string, unknown> }> = []
  emit(event: string, detail: Record<string, unknown>): void {
    this.events.push({ event, detail: { ...detail } })
  }
}

const sleepMs = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

interface Probe {
  readonly tags: string[]
  readonly tess: number[]
}

function makeRuntimes(): Array<{ rt: CadRuntime; probe: Probe; linear: number }> {
  return Array.from({ length: 8 }, (_, i) => {
    const probe: Probe = { tags: [], tess: [] }
    const linear = 0.25 + i * 0.125
    const lib = {
      sleep: async (ms: number) => {
        await sleepMs(ms)
        return { slept: ms }
      },
      tag: () => {
        const stmt = getCurrentStmt()
        const id = stmt?.id ?? 'none'
        probe.tags.push(id)
        return { id }
      },
      tess: () => {
        const v = getTessellation().linearDeflection
        probe.tess.push(v)
        return { v }
      },
    }
    const ports: HostPorts = { events: new TestEventSink() }
    const rt = createRuntime(ports, { probe: lib }, { tessellation: { linearDeflection: linear } })
    return { rt, probe, linear }
  })
}

describe('P1-4 concurrency isolation: 8-way mixed units + latency injection', () => {
  it('50 rounds keep currentStmt and tessellation isolated per runtime', async () => {
    const units = ['mm', 'cm', 'm', 'inch', 'mm', 'inch', 'cm', 'm'] as const
    const runtimes = makeRuntimes()

    for (let round = 0; round < 50; round++) {
      for (const r of runtimes) {
        r.probe.tags.length = 0
        r.probe.tess.length = 0
      }
      await Promise.all(
        runtimes.map(async ({ rt }, i) => {
          const delay = 1 + ((i * 3 + round * 5) % 4)
          const pad = '// pad\n'.repeat(i)
          const code =
            `${pad}cad.setUnits({ length: '${units[i]}' })\n` +
            `const w1 = probe.sleep(${delay})\n` +
            `const tag = probe.tag()\n` +
            `const t1 = probe.tess()\n` +
            `const w2 = probe.sleep(${delay})\n` +
            `const t2 = probe.tess()\n` +
            `const tag2 = probe.tag()\n`
          const expectedFirst = `s${i + 3}`
          const expectedLast = `s${i + 7}`
          const res = await rt.execute(code)
          expect(res.failedAt, `runtime ${i} round ${round}`).toBeUndefined()
          // Each probe.tag/tess call executed after an await must observe THIS runtime's stmt.
          const tags = runtimes[i]!.probe.tags
          expect(tags, `runtime ${i} round ${round} tags`).toEqual([expectedFirst, expectedLast])
          expect(runtimes[i]!.probe.tess, `runtime ${i} round ${round} tess`).toEqual([
            runtimes[i]!.linear,
            runtimes[i]!.linear,
          ])
        }),
      )
      for (let i = 0; i < runtimes.length; i++) {
        expect(runtimes[i]!.probe.tags[0]).toBe(`s${i + 3}`)
      }
    }
    for (const r of runtimes) r.rt.dispose()
  }, 60000)
})

describe('P1-4 concurrency isolation: real BREP geometry across runtimes', () => {
  it('concurrent OCCT runtimes keep statement anchors and outputs isolated', async () => {
    const probes = [0, 1, 2, 3].map((i) => {
      const tags: string[] = []
      const lib = {
        tag: () => {
          const id = getCurrentStmt()?.id ?? 'none'
          tags.push(id)
          return { id }
        },
      }
      const rt = createRuntime({ events: new TestEventSink() }, { probe: lib })
      return { rt, tags, pad: i, size: 2 + i }
    })
    try {
      for (let round = 0; round < 3; round++) {
        for (const p of probes) p.tags.length = 0
        await Promise.all(
          probes.map(async ({ rt, tags, pad, size }) => {
            const code =
              '// pad\n'.repeat(pad) +
              `const a = cad.box(${size}, 2, 3, { pnt: [0, 0, 0] })\n` +
              'const t1 = probe.tag()\n' +
              `const b = cad.box(${size}, 2, 3, { pnt: [${size}, 0, 0] })\n` +
              'const c = cad.union(a, b)\n' +
              'const t2 = probe.tag()\n'
            const res = await rt.execute(code)
            expect(res.failedAt, `runtime pad=${pad} round=${round}`).toBeUndefined()
            expect(isShape(res.outputs.get('a' as never))).toBe(true)
            expect(isShape(res.outputs.get('b' as never))).toBe(true)
            expect(isShape(res.outputs.get('c' as never))).toBe(true)
            expect(tags).toEqual([`s${pad + 2}`, `s${pad + 5}`])
          }),
        )
      }
    } finally {
      for (const p of probes) p.rt.dispose()
    }
  }, 120000)
})