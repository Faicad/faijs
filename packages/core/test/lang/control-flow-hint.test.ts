/**
 * P1-6 banned loop control flow carries an actionable hint + copyable example.
 */
import { describe, it, expect } from 'vitest'
import { CadRuntime } from '../../src/cad-runtime/runtime'
import type { HostPorts } from '../../src/cad-runtime/ports'
import { createApiNamespaceWithEditorOps } from '../support/editor-ops'

const ports = (): HostPorts => ({ events: { emit: () => {} } } as HostPorts)
function rt() {
  return new CadRuntime(ports(), { cad: createApiNamespaceWithEditorOps() })
}

describe('loop control-flow hint', () => {
  it('for loop check error has E_CONTROL_FLOW, hint with map/flatMap/reduce examples', () => {
    const r = rt().check('for (let i = 0; i < 3; i++) { let b = cad.box(1,1,1) }')
    expect(r.ok).toBe(false)
    const err = r.errors.find((e) => e.code === 'E_CONTROL_FLOW')
    expect(err).toBeDefined()
    expect(err!.hint).toBeTruthy()
    expect(err!.hint).toMatch(/map/)
    expect(err!.hint).toMatch(/flatMap/)
  })

  it('while loop check error also carries hint', () => {
    const r = rt().check('let i = 0\nwhile (i < 2) { i = i + 1 }')
    const err = r.errors.find((e) => e.code === 'E_CONTROL_FLOW')
    expect(err).toBeDefined()
    expect(err!.hint).toBeTruthy()
  })

  it('runtime rejection of loop carries ParseError hint', async () => {
    let err: unknown
    try { await rt().execute('for (let i = 0; i < 2; i++) { let b = cad.box(1,1,1) }') } catch (e) { err = e }
    expect(err).toBeDefined()
    expect((err as { code?: string }).code).toBe('E_CONTROL_FLOW')
    expect((err as { hint?: string }).hint).toBeTruthy()
  })
})