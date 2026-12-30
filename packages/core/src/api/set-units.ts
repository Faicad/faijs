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
 *
 * Contract: once a dimension is declared (e.g. `length: 'inch'`), every value
 * placed in a slot of that dimension that does not already carry an explicit
 * dimension of its own is interpreted in the declared unit — bare number
 * literals as well as expressions whose dimension cannot be determined
 * statically (constants derived from `Math.*`, helper results, ...). Bare numbers
* on either side of `+` / `-` with a value of that dimension are also read in
* the declared unit. Values with an explicit dimension (`MM(2)`, `DEGREE(30)`)
* are left untouched.
 *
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