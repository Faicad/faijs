/**
 * op-trace D4: method events (sketch builder / appearance), keep directives and
 * query return values. All events remain read-only and JSON-serializable.
 */
import { describe, it, expect, beforeAll } from 'vitest'
import { registerOcctBrepEngine } from '../src/brep/engine/adapters/occt'
import { executeScript } from '../src/node-host/execute-script'
import type { OpTraceEvent } from '../src/op-trace'

beforeAll(async () => {
  await registerOcctBrepEngine()
}, 120000)

describe('op-trace D4: methods / keep / queries', () => {
  it('builder chain records rect/circle/build method events on the same builder receiver', async () => {
    const events: OpTraceEvent[] = []
    const r = await executeScript(
      [
        "let sk = cad.beginSketch('XY')",
        'sk.rect(10, 20)',
        'sk.circle(3, { at: [5, 10] })',
        'let f = sk.build()',
      ].join('\n'),
      { trace: (ev) => events.push(ev) },
    )
    expect(r.failedAt?.message).toBeUndefined()
    const methods = events.filter((e) => e.kind === 'method')
    expect(methods.map((e) => e.op)).toEqual(['rect', 'circle', 'build'])
    const receiverIds = methods.map((e) => e.receiver?.$h)
    expect(receiverIds[0]).toBeDefined()
    expect(new Set(receiverIds).size).toBe(1)
    expect(methods[0]!.receiver?.kind).toBe('builder')
    expect(methods[0]!.args).toEqual([10, 20])
    expect(methods[1]!.args).toEqual([3, { at: [5, 10] }])
  }, 120000)

  it('chained builder expression keeps method events on one receiver', async () => {
    const events: OpTraceEvent[] = []
    const r = await executeScript(
      "let p = cad.beginSketch('XY').rect(10, 20).circle(3, { at: [5, 10] }).extrude(5)",
      { trace: (ev) => events.push(ev) },
    )
    expect(r.failedAt?.message).toBeUndefined()
    const methods = events.filter((e) => e.kind === 'method')
    expect(methods.map((e) => e.op)).toEqual(['rect', 'circle', 'extrude'])
    expect(new Set(methods.map((e) => e.receiver?.$h)).size).toBe(1)
  }, 120000)

  it('appearance methods emit method events with shape receiver, args and out ref', async () => {
    const events: OpTraceEvent[] = []
    const r = await executeScript(
      [
        'let s = cad.box(10, 10, 10)',
        "s.setColor('#ff0000')",
        's.setOpacity(0.5)',
      ].join('\n'),
      { trace: (ev) => events.push(ev) },
    )
    expect(r.failedAt?.message).toBeUndefined()
    const boxEv = events.find((e) => e.kind !== 'method' && e.op === 'box')!
    const methods = events.filter((e) => e.kind === 'method')
    expect(methods.map((e) => e.op)).toEqual(['setColor', 'setOpacity'])
    const boxRef = (boxEv.out as { $h: string }).$h
    expect(methods[0]).toMatchObject({
      kind: 'method',
      op: 'setColor',
      receiver: { $h: boxRef, kind: 'solid' },
      args: ['#ff0000'],
      out: { $h: boxRef },
    })
    expect(methods[1]).toMatchObject({ op: 'setOpacity', args: [0.5] })
  }, 120000)

  it('keep directive emits kind:keep with the shape ref', async () => {
    const events: OpTraceEvent[] = []
    const r = await executeScript(
      [
        'let a = cad.box(10, 10, 10)',
        'let b = cad.translate(a, { offset: [5, 0, 0] })',
        'a.keep()',
      ].join('\n'),
      { trace: (ev) => events.push(ev) },
    )
    expect(r.failedAt?.message).toBeUndefined()
    const boxEv = events.find((e) => e.op === 'box')!
    const keepEv = events.find((e) => e.kind === 'keep')!
    expect(keepEv).toBeDefined()
    expect(keepEv.op).toBe('keep')
    expect(keepEv.line).toBe(3)
    expect(keepEv.args[0]).toMatchObject({ $h: (boxEv.out as { $h: string }).$h })
  }, 120000)

  it('query functions emit kind:query with evaluated value', async () => {
    const events: OpTraceEvent[] = []
    const r = await executeScript(
      [
        'let s = cad.box(10, 20, 30, { pnt: [0, 0, 0] })',
        'let h = cad.bboxMax(s)',
        'let v = cad.volume(s)',
      ].join('\n'),
      { trace: (ev) => events.push(ev) },
    )
    expect(r.failedAt?.message).toBeUndefined()
    const q = events.find((e) => e.kind === 'query' && e.op === 'bboxMax')
    expect(q).toBeDefined()
    expect(q!.op).toBe('bboxMax')
    expect(q!.value).toEqual([10, 20, 30])
    expect(q!.line).toBe(2)
    expect(JSON.stringify(q!.args)).toContain('"kind":"solid"')
    const vq = events.find((e) => e.kind === 'query' && e.op === 'volume')
    expect(vq).toBeDefined()
    expect(vq!.value).toBeCloseTo(6000, 3)
  }, 120000)

  it('all D4 events are JSON-serializable', async () => {
    const events: OpTraceEvent[] = []
    const r = await executeScript(
      [
        "let sk = cad.beginSketch('XY')",
        'sk.rect(10, 20)',
        'let f = sk.build()',
        "let s = cad.box(5, 5, 5)",
        "s.setColor('#00ff00')",
        's.keep()',
        'let m = cad.bboxMin(s)',
      ].join('\n'),
      { trace: (ev) => events.push(ev) },
    )
    expect(r.failedAt?.message).toBeUndefined()
    expect(() => JSON.stringify(events)).not.toThrow()
    expect(events.some((e) => e.kind === 'method' && e.op === 'rect')).toBe(true)
    expect(events.some((e) => e.kind === 'method' && e.op === 'setColor')).toBe(true)
    expect(events.some((e) => e.kind === 'keep')).toBe(true)
    expect(events.some((e) => e.kind === 'query' && e.op === 'bboxMin')).toBe(true)
  }, 120000)
})