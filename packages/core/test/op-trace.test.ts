/**
 * op-trace (M1): read-only ExecuteOptions.trace hook.
 *
 * Covers: handle refs for evaluated args / results, statement line + output
 * names + callee, nested-call suppression, chained sketch terminals, error
 * events, and session cleanup after execution.
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { registerOcctBrepEngine } from '../src/brep/engine/adapters/occt'
import { executeScript } from '../src/node-host/execute-script'
import type { OpTraceEvent } from '../src/op-trace'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

describe('op-trace: ExecuteOptions.trace', () => {
  it('records box + translate with handle refs, line, outputs and callee', async () => {
    const events: OpTraceEvent[] = []
    const r = await executeScript(
      [
        'let b = cad.box(10, 20, 30, { pnt: [0, 0, 0] })',
        'let c = cad.translate(b, { offset: [5, 0, 0] })',
      ].join('\n'),
      { trace: (ev) => events.push(ev) },
    )
    expect(r.failedAt).toBeUndefined()
    expect(events).toHaveLength(2)

    const [boxEv, trEv] = events
    expect(boxEv).toMatchObject({
      seq: 1,
      op: 'box',
      callee: 'box',
      line: 1,
      stmtId: 's1',
      outputs: ['b'],
      args: [{ width: 10, height: 30, depth: 20, pnt: [0, 0, 0] }],
    })
    expect(boxEv!.out).toMatchObject({ kind: 'solid' })
    const boxHandle = (boxEv!.out as { $h: string }).$h
    expect(boxHandle).toMatch(/^h\d+$/)

    expect(trEv).toMatchObject({
      seq: 2,
      op: 'translate',
      line: 2,
      stmtId: 's2',
      outputs: ['c'],
      args: [{ $h: boxHandle, kind: 'solid' }, { offset: [5, 0, 0] }],
    })
    expect(trEv!.out).toMatchObject({ kind: 'solid' })
    expect((trEv!.out as { $h: string }).$h).not.toBe(boxHandle)
  }, 120000)

  it('records chained sketch-builder ops as sequential outermost ops on one line', async () => {
    const events: OpTraceEvent[] = []
    const r = await executeScript(
      "let p = cad.beginSketch('XY').rect(10, 20).extrude(5)",
      { trace: (ev) => events.push(ev) },
    )
    expect(r.failedAt).toBeUndefined()
    // createSketch (from .extrude()'s build) then extrude — both outermost ops.
    // Builder method events (kind:'method', e.g. rect) are interleaved on the
    // same line; op-level sequence itself is unchanged.
    const opEvents = events.filter((e) => (e.kind ?? 'op') === 'op')
    expect(opEvents.map((e) => e.op)).toEqual(['createSketch', 'extrude'])
    expect(opEvents.every((e) => e.line === 1 && e.stmtId === 's1')).toBe(true)
    expect(opEvents[1]!.args[0]).toMatchObject({ $h: opEvents[0]!.out && (opEvents[0]!.out as { $h: string }).$h })
  }, 120000)

  it('recorded events are JSON-serializable (no runtime objects leak)', async () => {
    const events: OpTraceEvent[] = []
    const r = await executeScript('let a = cad.box(1, 2, 3)', {
      trace: (ev) => events.push(ev),
    })
    expect(r.failedAt).toBeUndefined()
    expect(() => JSON.stringify(events)).not.toThrow()
    const round = JSON.parse(JSON.stringify(events)) as OpTraceEvent[]
    expect(round[0]!.op).toBe('box')
  }, 120000)

  it('emits an error event when an op throws, then stops tracing after execution', async () => {
    const events: OpTraceEvent[] = []
    const r = await executeScript(
      [
        'let b = cad.box(10, 10, 10)',
        'let c = cad.translate(b, { offset: [NaN, 0, 0] })',
      ].join('\n'),
      { trace: (ev) => events.push(ev) },
    )
    expect(r.failedAt).toBeDefined()
    expect(events.length).toBeGreaterThanOrEqual(2)
    expect(events[0]!.op).toBe('box')
    expect(events[0]!.error).toBeUndefined()
    const last = events[events.length - 1]!
    expect(last.op).toBe('translate')
    expect(typeof last.error).toBe('string')
    expect(last.error).toContain('E_ARGS_NOT_FINITE')
    expect(last.out).toBeUndefined()

    // Session must be gone after the run: a direct op call emits nothing.
    const before = events.length
    const { createApiNamespace } = await import('../src/api/api-namespace')
    const ns = createApiNamespace()
    await (ns.box as (...a: unknown[]) => Promise<unknown>)(1, 1, 1)
    expect(events.length).toBe(before)
  }, 120000)
})