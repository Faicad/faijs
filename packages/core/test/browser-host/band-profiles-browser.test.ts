/**
 * @vitest-environment node
 *
 * P2 浏览器链路冒烟：在不依赖 Node API 的 browser 入口上跑通
 * `parseStepBuffer(ArrayBuffer)` → `analyzeStepGeometry` → 浏览器端口 `cad.import_step`
 * → `cad.sections`（精确 segments）→ `cad.bandProfiles`（精确 band 轮廓）。
 *
 * 运行：npx vitest run packages/core/test/browser-host/band-profiles-browser.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import * as browserApi from '../../src/browser'
import { createEditorRuntime } from '../support/editor-ops'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import type { HostPorts } from '../../src/cad-runtime/ports'
import type { PartName } from '../../src/identity'

const FIXTURE = resolve(__dirname, '../../../fixtures/data/step-reverse/box_boss.step')

function nullEventSink() {
  return { emit: () => {} }
}

function memoryAssets(bytes: ArrayBuffer): HostPorts['assets'] {
  return {
    resolveByKey: async () => ({ bytes }),
    resolveFile: async () => bytes,
    resolveUrl: async () => bytes,
  }
}

describe('browser host: STEP reverse-engineering pipeline', () => {
  beforeAll(async () => {
    await registerOcctBrepEngine()
  }, 120000)

  it('parseStepBuffer + analyzeStepGeometry are exported from the browser entry', () => {
    const raw = readFileSync(FIXTURE)
    const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer
    const parsed = browserApi.parseStepBuffer(buf)
    expect(parsed.entities.size).toBeGreaterThan(0)
    const report = browserApi.analyzeStepGeometry(buf, { file: 'box_boss.step' })
    expect(report.faces).toHaveLength(8)
    expect(report.cylinders.some((c) => Math.abs((c.radius ?? 0) - 30) < 1e-9)).toBe(true)
  })

  it('runs import_step → sections(segments) → bandProfiles on browser ports', async () => {
    const raw = readFileSync(FIXTURE)
    const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer
    const ports = await browserApi.createBrowserPorts({
      events: nullEventSink(),
      assets: memoryAssets(buf),
    })
    expect(ports.hostEnv).toBe('browser')
    const runtime = createEditorRuntime(ports, 'brep')
    const script = [
      "let part = cad.import_step({ path: 'mem://box_boss.step' })",
      "let sec = cad.sections(part, { plane: { axis: 'z' }, levels: [20] })",
      "let bp = cad.bandProfiles(part, { axis: 'z' })",
    ].join('\n')
    const res = await runtime.execute(script)
    expect(res.failedAt ?? null).toBeNull()
    const bp = res.activeValues?.get('bp' as PartName) as browserApi.BandProfileSet | undefined
    expect(bp).toBeDefined()
    expect(bp!.angleUnit).toBe('deg')
    expect(bp!.bands).toEqual([[0, 40], [40, 90]])
    expect(bp!.radii).toEqual([30])
    expect(bp!.islands['0']![0]!.area).toBeCloseTo(18000, 6)
    expect(bp!.islands['1']![0]!.area).toBeCloseTo(Math.PI * 900, 6)
    expect(bp!.band_checks.every((c) => c.constantCrossSection === true)).toBe(true)

    const sec = res.activeValues?.get('sec' as PartName) as { levels: Array<{ rings: Array<{ segments?: unknown[] }> }> } | undefined
    expect(sec).toBeDefined()
    expect(sec!.levels[0]!.rings[0]!.segments?.length).toBe(4)

    // library surface from the browser entry: summary/slice helpers are exported too
    const summary = browserApi.formatBandProfilesSummary(bp!)
    expect(summary).toContain('[0, 40]')
    expect(summary).toContain('[40, 90]')
    const sliced = browserApi.sliceBandProfiles(bp!, { band: 0, limit: 2 })
    expect(sliced.bands).toHaveLength(1)
    expect(sliced.page?.total).toBe(1)
    expect(sliced.page?.returned).toBe(1)
  }, 120000)
})