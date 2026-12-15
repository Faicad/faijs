/**
 * Determinism .fai.js tests — two independent runs agree on bbox
 *
 * 2026-12-15 分面后 cad 只有 BREP 一条链（原「BREP vs mesh」双链对拍已废除：没有 mesh 模式）。
 * 这个文件保留原有夹具（boolean / drill / primitives / screw / text / transforms）作为
 * BREP 链的冒烟覆盖，断言改为「两个独立 runtime 执行同一脚本，包围盒一致」。
 *
 * For each .fai.js file in test/faijs/parity/:
 * 1. Analyze with analyzeCode (syntax check + statement summary)
 * 2. Execute the script in two fresh runtimes (both BREP-only)
 * 3. Verify bbox/size are equivalent (within tolerance)
 *
 * Run: npx vitest run faijs/parity/parity.test.ts
 */

import { describe, it, expect, beforeAll } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { extractMetadata } from '@faicad/faijs/lang/metadata-extractor'

/** `analyzeCode` 已迁至宿主层（A4）；旧实现即 extractMetadata(code).lines。 */
const analyzeCode = (code: string) => extractMetadata(code).lines
import { createRuntime } from '@faicad/faijs'
import { createNodePorts } from '@faicad/faijs/node'
import { registerOcctBrepEngine } from '@faicad/faijs'
import type { Shape } from '@faicad/faijs/shape/types'
import { ensureTestFontLoader } from '@faicad/faijs/brep/text/fontTestHelper'
import { yieldWorkerRpc } from '../_support/worker-yield.js'
import { createEditorRuntime } from '../_support/editor-runtime'

beforeAll(async () => {
  await registerOcctBrepEngine()
  ensureTestFontLoader()
}, 120000)

const PARITY_DIR = fileURLToPath(new URL('.', import.meta.url))

function listFaijsFiles(): string[] {
  return readdirSync(PARITY_DIR)
    .filter(f => f.endsWith('.fai.js'))
    .sort()
}

function computeBBox(positions: Float32Array): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity]
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < positions.length; i += 3) {
    min[0] = Math.min(min[0], positions[i])
    min[1] = Math.min(min[1], positions[i + 1])
    min[2] = Math.min(min[2], positions[i + 2])
    max[0] = Math.max(max[0], positions[i])
    max[1] = Math.max(max[1], positions[i + 1])
    max[2] = Math.max(max[2], positions[i + 2])
  }
  return { min, max }
}

function bboxSize(bbox: ReturnType<typeof computeBBox>): [number, number, number] {
  return [
    bbox.max[0] - bbox.min[0],
    bbox.max[1] - bbox.min[1],
    bbox.max[2] - bbox.min[2],
  ]
}

/** Check if two values are close within relative tolerance */
function closeTo(a: number, b: number, relTol: number = 0.01): boolean {
  const diff = Math.abs(a - b)
  const mag = Math.max(Math.abs(a), Math.abs(b))
  return diff <= relTol * mag || diff < 1e-6
}

describe('determinism .fai.js tests (two fresh runtimes, BREP-only)', () => {
  const files = listFaijsFiles()

  for (const file of files) {
    const filePath = join(PARITY_DIR, file)
    const code = readFileSync(filePath, 'utf-8')

    it(`${file}: parses successfully`, () => {
      const summaries = analyzeCode(code)
      expect(summaries.length).toBeGreaterThan(0)
    })

    it(`${file}: two independent runs produce equivalent bbox (1% tolerance)`, async () => {
      // First run
      const brepRuntime = createEditorRuntime(createNodePorts())
      const brepResult = await brepRuntime.execute(code)
      expect(brepResult.failedAt).toBeUndefined()

      const geoStmts = analyzeCode(code).filter(s => s.hasAssignment)
      const lastStmt = geoStmts[geoStmts.length - 1]

      const brepShape = brepResult.outputs.get(lastStmt.outputs[0] as never) as Shape | undefined
      expect(brepShape).toBeDefined()
      const brepBBox = computeBBox(brepShape!.positions)
      const brepSize = bboxSize(brepBBox)

      // The BREP execute above is the longest un-yielding stretch in this file
      // (35s for parity-screw in isolation). Hand the worker back to the event
      // loop before the mesh phase so two heavy phases cannot accumulate into
      // birpc's hard-coded 60s `onTaskUpdate` budget — see
      // `faijs/_support/worker-yield.ts`. This file also runs in its own vitest
      // pass (packages/tests/package.json), because contention is what pushes
      // that single atomic execute past 60s.
      await yieldWorkerRpc()

      // Second, independent run (same BREP chain — there is no mesh mode any more)
      const meshRuntime = createEditorRuntime(createNodePorts())
      const meshResult = await meshRuntime.execute(code)
      expect(meshResult.failedAt).toBeUndefined()

      const meshShape = meshResult.outputs.get(lastStmt.outputs[0] as never) as Shape | undefined
      expect(meshShape).toBeDefined()
      const meshBBox = computeBBox(meshShape!.positions)
      const meshSize = bboxSize(meshBBox)

      // For screw, allow a slightly larger tolerance (thread tessellation is the heaviest read)
      const tolerance = file.includes('screw') ? 0.05 : 0.01

      // Verify bbox sizes are close (tolerance)
      for (let i = 0; i < 3; i++) {
        expect(closeTo(brepSize[i], meshSize[i], tolerance)).toBe(true)
      }
    })
  }
})
