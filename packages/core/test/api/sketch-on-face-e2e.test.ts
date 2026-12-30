/**
 * @vitest-environment node
 *
 * E3 `cad.sketchOnFace` placement e2e (occt platform surface).
 *
 * Lays a closed 2D contour on the UV space of an existing face of a solid via
 * `geometry2d/bridge/on-surface.ts` (sample → UV map → surface eval →
 * interpolate), then wraps the placed wire as a face. Extruding that face along
 * the host face normal must give a positive volume — proving the face-sketch
 * entrance feeds the unified profile/draw/sketch placement + extrude pipeline.
 *
 * 面定位使用 Z-up 选择器 `'top'`（外法向 +Z 平面），不写死内核枚举序号。
 *
 * Run: npx vitest run src/api/sketch-on-face-e2e.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { ExecutionResult } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { initOcctWasm } from '../../src/occt-kernel/occtKernel'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerOcctBrepEngine } from '../../src/brep/engine/adapters/occt'
import { getBrepApi } from '../../src/brep/handle-bridge'
import { brepOf } from '../../src/shape'
import type { Shape } from '../../src/shape/types'
import type { ProfileLoop } from '../../src/api/profile'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'
import { asPartName } from '../../src/identity'
import type {} from '../support/modes'

beforeAll(async () => {
  await initOcctWasm()
  await registerOcctBrepEngine()
}, 120000)

afterAll(() => {
  __resetEngineRegistriesForTests()
})

function ports(): HostPorts {
  return { events: { emit: () => {} } } as HostPorts
}

async function exec(code: string): Promise<ExecutionResult> {
  return new CadRuntime(ports(), {
    cad: createApiNamespaceWithEditorOps(),
  }).execute(code)
}

/** 轴对齐正方形环（size 为边长）。 */
function sq(x: number, y: number, s: number): ProfileLoop {
  return {
    segments: [
      { kind: 'line', x1: x, y1: y, x2: x + s, y2: y },
      { kind: 'line', x1: x + s, y1: y, x2: x + s, y2: y + s },
      { kind: 'line', x1: x + s, y1: y + s, x2: x, y2: y + s },
      { kind: 'line', x1: x, y1: y + s, x2: x, y2: y },
    ],
  }
}

function handleOf(result: ExecutionResult, part: string): never {
  const s = result.outputs.get(asPartName(part)) as Shape | undefined
  if (!s) throw new Error(`no output for ${part}`)
  return brepOf(s) as never
}

function solidsOf(handle: never): never[] {
  return getBrepApi().getSubShapes(handle, 'solid' as never) as never[]
}

describe('cad.sketchOnFace placement e2e (E3, occt)', () => {
  it('places a square contour on the box top face and extrudes → positive volume', async () => {
    const result = await exec(
      `const p0 = cad.box(20, 20, 10, { pnt: [0, 0, 0] })\n` +
        `const sk = cad.sketchOnFace({ contours: ${JSON.stringify([sq(5, 5, 5)])}, on: p0, face: 'top', scaleMode: 'original' })\n` +
        `const part1 = cad.extrude(sk, [0, 0, 3])`,
    )
    if (result.failedAt) throw new Error(`sketchOnFace failed: ${result.failedAt.message}`)
    const solids = solidsOf(handleOf(result, 'part1'))
    expect(solids).toHaveLength(1)
    expect(getBrepApi().getVolume(solids[0]!)).toBeGreaterThan(0)
  })

  it("as:'wire' returns a 1D curve placed on the face", async () => {
    const result = await exec(
      `const p = cad.box(20, 20, 10, { pnt: [0, 0, 0] })\n` +
        `const sk = cad.sketchOnFace({ contours: ${JSON.stringify([sq(0, 0, 4)])}, on: p, face: 'top', scaleMode: 'bounds', as: 'wire' })\n`,
    )
    if (result.failedAt) throw new Error(`sketchOnFace failed: ${result.failedAt.message}`)
    const s = result.outputs.get(asPartName('sk')) as Shape
    expect((s as { kind?: string }).kind).toMatch(/^(wire|edge|curve)$/)
    const len = getBrepApi().getLength(handleOf(result, 'sk'))
    // 'bounds' mode affine-fits the contour onto the top face UV bounds; a closed
    // 4×4 square must yield a non-degenerate on-face wire (length > 0).
    expect(len).toBeGreaterThan(0)
  })

  it("scaleMode 'bounds' affine-fits the contour onto the face UV bounds and still extrudes", async () => {
    const result = await exec(
      `const p0 = cad.box(20, 20, 10, { pnt: [0, 0, 0] })\n` +
        `const sk = cad.sketchOnFace({ contours: ${JSON.stringify([sq(0, 0, 4)])}, on: p0, face: 'top', scaleMode: 'bounds' })\n` +
        `const part1 = cad.extrude(sk, [0, 0, 3])`,
    )
    if (result.failedAt) throw new Error(`sketchOnFace failed: ${result.failedAt.message}`)
    const solids = solidsOf(handleOf(result, 'part1'))
    expect(solids).toHaveLength(1)
    expect(getBrepApi().getVolume(solids[0]!)).toBeGreaterThan(0)
  })
})