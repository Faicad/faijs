/**
 * @vitest-environment node
 *
 * F2 — engine gate: non-default shell options (`joinType !== 'arc'` or
 * `outward: true`) are occt-only and must fail before touching the kernel on
 * brepkit with E_BREP_UNSUPPORTED; the default shell still works on brepkit.
 *
 * brepkit-only file (never mix occt in the same process) — mirrors
 * test/api/assembly/noncentered-face-toporef.test.ts setup.
 *
 * Run: npx vitest run test/api/shell-outward-engine-gate.test.ts
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { createRuntime } from '../../src/index'
import { createNodePorts } from '../../src/node'
import { getActiveBrepEngine } from '../../src/brep/engine/registry'
import { __resetEngineRegistriesForTests } from '../support/engine-registry-reset'
import { registerBrepkitBrepEngine } from '../../src/brep/engine/adapters/brepkit'
import { configureBackends, CONTRACT_VERSION } from '../../src/runtime-state'
import { disposeBrepkit } from '../../src/brepkit-kernel/brepkitKernel'

beforeAll(async () => {
  __resetEngineRegistriesForTests()
  await registerBrepkitBrepEngine()
  const brep = await getActiveBrepEngine()
  configureBackends({
    contractVersion: CONTRACT_VERSION,
    config: { brepEngineId: 'brepkit' },
    kernel: { brep: brep.primitives, csg: undefined, sdf: undefined },
    fonts: undefined,
    texture: undefined,
    assets: undefined,
    events: { emit: () => undefined },
  } as unknown as Parameters<typeof configureBackends>[0])
}, 120000)

afterAll(() => {
  disposeBrepkit()
})

async function run(code: string): Promise<{ failedAt?: unknown }> {
  const runtime = createRuntime(createNodePorts(), undefined, { execBackend: 'interpreter' })
  try {
    return await runtime.execute(code, { topology: 'auto' })
  } finally {
    runtime.dispose()
  }
}

const BOX = 'let p = cad.box(20, 20, 20)\n'

describe('F2 — shell non-default options on brepkit', () => {
  it('default shell still succeeds on brepkit', async () => {
    const r = await run(`${BOX}let s = cad.shell(p, { openFaces: ">Z", thickness: 2 })\n`)
    expect(r.failedAt).toBeUndefined()
  })

  it('joinType intersection is rejected before execution with E_BREP_UNSUPPORTED', async () => {
    const r = await run(`${BOX}let s = cad.shell(p, { openFaces: ">Z", thickness: 2, joinType: "intersection" })\n`)
    expect(r.failedAt).toBeDefined()
    const msg = JSON.stringify(r.failedAt)
    expect(msg).toMatch(/E_BREP_UNSUPPORTED/)
    expect(msg).toMatch(/shell/)
    expect(msg).toMatch(/current=brepkit/)
  })

  it('outward: true (open faces and closed) is rejected before execution with E_BREP_UNSUPPORTED', async () => {
    for (const faces of ['">Z"', '[]']) {
      const r = await run(`${BOX}let s = cad.shell(p, { openFaces: ${faces}, thickness: 2, outward: true })\n`)
      expect(r.failedAt, `openFaces=${faces}`).toBeDefined()
      const msg = JSON.stringify(r.failedAt)
      expect(msg).toMatch(/E_BREP_UNSUPPORTED/)
      expect(msg).toMatch(/outward=true/)
      expect(msg).toMatch(/current=brepkit/)
    }
  })
})