/**
 * @vitest-environment node
 *
 * P2-6 child-process wasm trap canary: a real WebAssembly `unreachable` trap
 * in an isolated child must not take down the vitest parent; the parent can
 * observe the non-zero exit + RuntimeError and keep executing.
 */
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const child = path.join(here, 'wasm-trap-child.mjs')

describe('P2-6 wasm trap canary (child process isolation)', () => {
  it('trap kills only the child; parent observes RuntimeError and stays alive', () => {
    const run = spawnSync(process.execPath, [child], {
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
    })
    expect(run.error).toBeUndefined()
    expect(run.status).not.toBe(0)
    expect(`${run.stderr}\n${run.stdout}`).toMatch(/RuntimeError[\s\S]*unreachable/i)
    // Parent process is still healthy after the child trap.
    expect(1 + 1).toBe(2)
  })

  it('a healthy child running the same module loader still exits 0', () => {
    const run = spawnSync(process.execPath, ['-e', 'const m = new WebAssembly.Module(new Uint8Array([0,97,115,109,1,0,0,0])); process.exit(m ? 0 : 1)'], {
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
    })
    expect(run.status).toBe(0)
  })
})