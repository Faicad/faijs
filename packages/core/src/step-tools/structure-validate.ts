import type { StepOverview } from './types'

/** StepStructureError: exported step-tools API. */
export interface StepStructureError {
  path: string
  reason: string
}

/** StepStructureValidation: exported step-tools API. */
export type StepStructureValidation =
  | { ok: true; value: Record<string, unknown>; errors: [] }
  | { ok: false; errors: StepStructureError[] }

const TOP_KEYS = new Set(['schemaVersion', 'units', 'deliveryMode', 'solids', 'notModeledSolids', 'notes'])
const SOLID_KEYS = new Set(['index', 'structure', 'route', 'forming', 'features', 'symmetry', 'uncertainties'])
const FORMING_KEYS = new Set(['kind', 'summary', 'params'])
const FEATURE_KEYS = new Set(['id', 'op', 'type', 'params', 'evidence', 'dependsOn', 'note'])
const PARAM_KEYS = new Set(['name', 'value', 'unit', 'source', 'evidence'])
const EVIDENCE_KEYS = new Set(['faceIds', 'edgeIds', 'note'])
const SYMMETRY_KEYS = new Set(['kind', 'planePoint', 'planeNormal', 'center', 'axis', 'direction', 'count', 'stepAngleDeg', 'pitch'])
const NOT_MODELED_KEYS = new Set(['index', 'reason'])

const STRUCTURES = new Set(['prismatic', 'revolved', 'sheet', 'swept', 'ring', 'shell', 'hybrid', 'freeform'])
const ROUTES = new Set([
  'prism-bands',
  'revolve-profile',
  'sheetmetal-authorPart',
  'sweep-profile',
  'ring-pattern',
  'shell-bodies',
  'hybrid-features',
  'compound-solids',
])
const FORMING_KINDS = new Set(['extrude', 'revolve', 'sweep', 'loft', 'shell', 'sheetmetal', 'compound'])
const OPS = new Set(['base', 'add', 'subtract', 'pattern', 'transition'])
const PARAM_UNITS = new Set(['mm', 'deg', 'rad', 'count'])
const PARAM_SOURCES = new Set(['measured', 'design', 'derived'])
const SYMMETRY_KINDS = new Set(['none', 'mirror', 'circular', 'linear'])
const FEATURE_ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function isFiniteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v)
}

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v)
}

function checkKeys(obj: Record<string, unknown>, allowed: Set<string>, path: string, errors: StepStructureError[]): void {
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) errors.push({ path: `${path}.${k}`, reason: 'unknown_key' })
  }
}

function checkString(v: unknown, path: string, maxLen: number, errors: StepStructureError[], minLen = 1): void {
  if (typeof v !== 'string' || v.length < minLen || v.length > maxLen) {
    errors.push({ path, reason: `must_be_string_length_${minLen}_${maxLen}` })
  }
}

function checkVec3(v: unknown, path: string, errors: StepStructureError[], unit = false): void {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(isFiniteNum)) {
    errors.push({ path, reason: 'must_be_3_finite_numbers' })
    return
  }
  if (unit) {
    const len = Math.hypot(v[0] as number, v[1] as number, v[2] as number)
    if (Math.abs(len - 1) > 1e-6) errors.push({ path, reason: 'must_be_unit_vector' })
  }
}

function checkEvidence(v: unknown, path: string, errors: StepStructureError[]): void {
  if (!isObj(v)) {
    errors.push({ path, reason: 'must_be_object' })
    return
  }
  checkKeys(v, EVIDENCE_KEYS, path, errors)
  for (const key of ['faceIds', 'edgeIds'] as const) {
    if (v[key] === undefined) continue
    if (!Array.isArray(v[key])) {
      errors.push({ path: `${path}.${key}`, reason: 'must_be_array' })
      continue
    }
    if ((v[key] as unknown[]).length > 64) errors.push({ path: `${path}.${key}`, reason: 'max_64_items' })
    ;(v[key] as unknown[]).forEach((id, i) => {
      if (!isInt(id) || id < 0) errors.push({ path: `${path}.${key}[${i}]`, reason: 'must_be_non_negative_integer' })
    })
  }
  if (v.note !== undefined) checkString(v.note, `${path}.note`, 200, errors, 0)
}

function checkParams(arr: unknown, path: string, errors: StepStructureError[]): void {
  if (!Array.isArray(arr)) {
    errors.push({ path, reason: 'must_be_array' })
    return
  }
  arr.forEach((raw, i) => {
    const p = `${path}[${i}]`
    if (!isObj(raw)) {
      errors.push({ path: p, reason: 'must_be_object' })
      return
    }
    checkKeys(raw, PARAM_KEYS, p, errors)
    checkString(raw.name, `${p}.name`, 64, errors)
    if (!isFiniteNum(raw.value)) errors.push({ path: `${p}.value`, reason: 'must_be_finite_number' })
    if (!PARAM_UNITS.has(String(raw.unit))) errors.push({ path: `${p}.unit`, reason: 'invalid_unit' })
    if (!PARAM_SOURCES.has(String(raw.source))) errors.push({ path: `${p}.source`, reason: 'invalid_source' })
    if (raw.evidence !== undefined) checkEvidence(raw.evidence, `${p}.evidence`, errors)
  })
}

function checkSymmetry(raw: unknown, path: string, errors: StepStructureError[]): void {
  if (!isObj(raw)) {
    errors.push({ path, reason: 'must_be_object' })
    return
  }
  checkKeys(raw, SYMMETRY_KEYS, path, errors)
  const kind = raw.kind
  if (!SYMMETRY_KINDS.has(String(kind))) {
    errors.push({ path: `${path}.kind`, reason: 'invalid_kind' })
    return
  }
  const allowedByKind: Record<string, string[]> = {
    none: ['kind'],
    mirror: ['kind', 'planePoint', 'planeNormal'],
    circular: ['kind', 'center', 'axis', 'count', 'stepAngleDeg'],
    linear: ['kind', 'direction', 'count', 'pitch'],
  }
  const allowed = new Set(allowedByKind[kind as string]!)
  for (const k of Object.keys(raw)) {
    if (SYMMETRY_KEYS.has(k) && !allowed.has(k)) errors.push({ path: `${path}.${k}`, reason: `not_allowed_for_${String(kind)}` })
  }
  if (kind === 'mirror') {
    checkVec3(raw.planePoint, `${path}.planePoint`, errors)
    checkVec3(raw.planeNormal, `${path}.planeNormal`, errors, true)
  } else if (kind === 'circular') {
    checkVec3(raw.center, `${path}.center`, errors)
    checkVec3(raw.axis, `${path}.axis`, errors, true)
    if (!isInt(raw.count) || raw.count < 2) errors.push({ path: `${path}.count`, reason: 'must_be_integer_ge_2' })
    if (!isFiniteNum(raw.stepAngleDeg)) errors.push({ path: `${path}.stepAngleDeg`, reason: 'must_be_finite_number' })
  } else if (kind === 'linear') {
    checkVec3(raw.direction, `${path}.direction`, errors, true)
    if (!isInt(raw.count) || raw.count < 2) errors.push({ path: `${path}.count`, reason: 'must_be_integer_ge_2' })
    if (!isFiniteNum(raw.pitch) || raw.pitch < 0) errors.push({ path: `${path}.pitch`, reason: 'must_be_non_negative_number' })
  }
}

function checkSolidRange(evidence: Record<string, unknown> | undefined, solidIndex: number, overview: StepOverview | undefined, path: string, errors: StepStructureError[]): void {
  if (!evidence || !overview) return
  const solid = overview.solids.find((s) => s.index === solidIndex)
  if (!solid) return
  for (const [key, range] of [['faceIds', solid.faceIdRange], ['edgeIds', solid.edgeIdRange]] as const) {
    const ids = evidence[key]
    if (!Array.isArray(ids)) continue
    ids.forEach((id, i) => {
      if (!isInt(id) || id < range[0] || id >= range[1]) {
        errors.push({ path: `${path}.evidence.${key}[${i}]`, reason: `out_of_solid_${solidIndex}_range_${range[0]}_${range[1]}` })
      }
    })
  }
}

function checkFeatures(raw: unknown, solidIndex: number, overview: StepOverview | undefined, path: string, errors: StepStructureError[]): void {
  if (!Array.isArray(raw) || raw.length < 1) {
    errors.push({ path, reason: 'must_be_non_empty_array' })
    return
  }
  const seen = new Set<string>()
  raw.forEach((item, i) => {
    const p = `${path}[${i}]`
    if (!isObj(item)) {
      errors.push({ path: p, reason: 'must_be_object' })
      return
    }
    checkKeys(item, FEATURE_KEYS, p, errors)
    if (typeof item.id !== 'string' || !FEATURE_ID_RE.test(item.id)) {
      errors.push({ path: `${p}.id`, reason: 'invalid_feature_id' })
    } else if (seen.has(item.id)) {
      errors.push({ path: `${p}.id`, reason: 'duplicate_feature_id' })
    }
    if (!OPS.has(String(item.op))) errors.push({ path: `${p}.op`, reason: 'invalid_op' })
    if (i === 0 && item.op !== 'base') errors.push({ path: `${p}.op`, reason: 'first_feature_must_be_base' })
    if (i > 0 && item.op === 'base') errors.push({ path: `${p}.op`, reason: 'base_only_allowed_first' })
    checkString(item.type, `${p}.type`, 64, errors)
    checkParams(item.params, `${p}.params`, errors)
    if (item.evidence !== undefined) {
      checkEvidence(item.evidence, `${p}.evidence`, errors)
      checkSolidRange(item.evidence as Record<string, unknown>, solidIndex, overview, p, errors)
    }
    if (!Array.isArray(item.dependsOn)) {
      errors.push({ path: `${p}.dependsOn`, reason: 'must_be_array' })
    } else {
      if (i === 0 && item.dependsOn.length > 0) errors.push({ path: `${p}.dependsOn`, reason: 'base_dependsOn_must_be_empty' })
      item.dependsOn.forEach((dep, j) => {
        if (typeof dep !== 'string' || !seen.has(dep)) {
          errors.push({ path: `${p}.dependsOn[${j}]`, reason: 'must_reference_earlier_feature_id' })
        }
      })
    }
    if (item.note !== undefined) checkString(item.note, `${p}.note`, 200, errors, 0)
    if (typeof item.id === 'string') seen.add(item.id)
  })
}

/**
 * 纯函数校验 step-structure@1；传入 overview 时附带全部服务端交叉校验（§13.3）。
 * @param raw parameter.
 * @param overview parameter.
 * @returns return value (StepStructureValidation).
 */
export function validateStepStructure(raw: unknown, overview?: StepOverview): StepStructureValidation {
  const errors: StepStructureError[] = []
  if (!isObj(raw)) return { ok: false, errors: [{ path: '$', reason: 'must_be_object' }] }
  checkKeys(raw, TOP_KEYS, '$', errors)
  if (raw.schemaVersion !== 'step-structure@1') errors.push({ path: '$.schemaVersion', reason: 'must_be_step-structure@1' })
  if (raw.units !== 'mm') errors.push({ path: '$.units', reason: 'must_be_mm' })
  if (raw.deliveryMode !== 'single' && raw.deliveryMode !== 'compound') errors.push({ path: '$.deliveryMode', reason: 'invalid_deliveryMode' })
  if (raw.notes !== undefined) {
    if (!Array.isArray(raw.notes) || raw.notes.length > 8) {
      errors.push({ path: '$.notes', reason: 'must_be_array_max_8' })
    } else {
      raw.notes.forEach((n, i) => checkString(n, `$.notes[${i}]`, 200, errors, 0))
    }
  }

  const solids = raw.solids
  if (!Array.isArray(solids) || solids.length < 1) {
    errors.push({ path: '$.solids', reason: 'must_be_non_empty_array' })
  } else {
    const seenSolidIdx = new Set<number>()
    solids.forEach((s, i) => {
      const p = `$.solids[${i}]`
      if (!isObj(s)) {
        errors.push({ path: p, reason: 'must_be_object' })
        return
      }
      checkKeys(s, SOLID_KEYS, p, errors)
      if (!isInt(s.index) || s.index < 0) {
        errors.push({ path: `${p}.index`, reason: 'must_be_non_negative_integer' })
      } else if (seenSolidIdx.has(s.index)) {
        errors.push({ path: `${p}.index`, reason: 'duplicate_solid_index' })
      } else {
        seenSolidIdx.add(s.index)
      }
      const solidIndex = isInt(s.index) ? s.index : i
      if (!STRUCTURES.has(String(s.structure))) errors.push({ path: `${p}.structure`, reason: 'invalid_structure' })
      if (!ROUTES.has(String(s.route))) errors.push({ path: `${p}.route`, reason: 'invalid_route' })
      if (!isObj(s.forming)) {
        errors.push({ path: `${p}.forming`, reason: 'must_be_object' })
      } else {
        checkKeys(s.forming, FORMING_KEYS, `${p}.forming`, errors)
        if (!FORMING_KINDS.has(String(s.forming.kind))) errors.push({ path: `${p}.forming.kind`, reason: 'invalid_kind' })
        checkString(s.forming.summary, `${p}.forming.summary`, 200, errors)
        checkParams(s.forming.params, `${p}.forming.params`, errors)
      }
      checkFeatures(s.features, solidIndex, overview, `${p}.features`, errors)
      checkSymmetry(s.symmetry, `${p}.symmetry`, errors)
      if (!Array.isArray(s.uncertainties) || s.uncertainties.length > 8) {
        errors.push({ path: `${p}.uncertainties`, reason: 'must_be_array_max_8' })
      } else {
        s.uncertainties.forEach((u, j) => checkString(u, `${p}.uncertainties[${j}]`, 120, errors, 0))
      }
    })
  }

  const notModeled = raw.notModeledSolids ?? []
  if (!Array.isArray(notModeled)) {
    errors.push({ path: '$.notModeledSolids', reason: 'must_be_array' })
  } else {
    const seenNm = new Set<number>()
    notModeled.forEach((nm, i) => {
      const p = `$.notModeledSolids[${i}]`
      if (!isObj(nm)) {
        errors.push({ path: p, reason: 'must_be_object' })
        return
      }
      checkKeys(nm, NOT_MODELED_KEYS, p, errors)
      if (!isInt(nm.index) || nm.index < 0) {
        errors.push({ path: `${p}.index`, reason: 'must_be_non_negative_integer' })
      } else {
        if (seenNm.has(nm.index)) errors.push({ path: `${p}.index`, reason: 'duplicate_notModeled_index' })
        seenNm.add(nm.index)
      }
      checkString(nm.reason, `${p}.reason`, 200, errors)
    })
    if (Array.isArray(solids)) {
      for (const s of solids) {
        if (isObj(s) && isInt(s.index) && seenNm.has(s.index)) {
          errors.push({ path: `$.solids`, reason: `solid_${s.index}_also_in_notModeledSolids` })
        }
      }
    }
  }

  if (overview) {
    const modeledIdx = new Set<number>()
    if (Array.isArray(solids)) {
      for (const s of solids) if (isObj(s) && isInt(s.index)) modeledIdx.add(s.index)
    }
    const nmIdx = new Set<number>()
    if (Array.isArray(notModeled)) {
      for (const nm of notModeled) if (isObj(nm) && isInt(nm.index)) nmIdx.add(nm.index)
    }
    const allOverviewIdx = new Set(overview.solids.map((s) => s.index))
    for (const s of overview.solids) {
      const count = (modeledIdx.has(s.index) ? 1 : 0) + (nmIdx.has(s.index) ? 1 : 0)
      if (count !== 1) errors.push({ path: '$', reason: `overview_solid_${s.index}_must_appear_exactly_once` })
    }
    for (const idx of [...modeledIdx, ...nmIdx]) {
      if (!allOverviewIdx.has(idx)) errors.push({ path: '$', reason: `solid_index_${idx}_not_in_overview` })
    }
    const solidCount = overview.source.solidCount
    if (solidCount === 1) {
      if (raw.deliveryMode !== 'single') errors.push({ path: '$.deliveryMode', reason: 'must_be_single_for_single_solid' })
      if (Array.isArray(solids) && solids.length !== 1) errors.push({ path: '$.solids', reason: 'must_have_1_solid_for_single_solid' })
      if (Array.isArray(notModeled) && notModeled.length > 0) errors.push({ path: '$.notModeledSolids', reason: 'must_be_empty_for_single_solid' })
    } else if (solidCount > 1) {
      if (raw.deliveryMode !== 'compound') errors.push({ path: '$.deliveryMode', reason: 'must_be_compound_for_multi_solid' })
    }
  }

  if (errors.length > 0) return { ok: false, errors }
  const value = { ...raw } as Record<string, unknown>
  if (Array.isArray(value.solids)) {
    value.solids = [...(value.solids as Array<Record<string, unknown>>)].sort((a, b) => Number(a.index) - Number(b.index))
  }
  if (!Array.isArray(value.notModeledSolids)) value.notModeledSolids = []
  return { ok: true, value, errors: [] }
}