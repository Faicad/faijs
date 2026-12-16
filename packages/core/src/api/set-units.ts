/**
 * `cad.setUnits` — script-face declaration of default units.
 *
 * The static metadata layer already validates the call and converts bare
 * numbers (via source wraps). At runtime this is a validating no-op so the
 * call succeeds inside scripts and host-side direct calls get clear errors.
 */

import { validateScriptUnitsObject, type ScriptUnitDecls } from '../lang/script-units'

/**
 * Validate and return script default-unit declarations (`cad.setUnits`).
 * @param config - literal object with optional `length` / `angle` unit names.
 * @returns normalized unit declarations.
 */
export function setUnits(config: Record<string, string>): ScriptUnitDecls {
  const result = validateScriptUnitsObject(config)
  if (!result.ok) {
    const err = new Error(`[access] ${result.message}`) as Error & { code: string }
    err.code = result.code
    throw err
  }
  return result.decls
}