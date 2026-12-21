import { STEP_LIMITS_RAW } from './limits.generated'
import { STEP_TOOL_CATALOG_RAW } from './catalog.generated'

/** StepLimits: exported step-tools API. */
export interface StepLimits {
  schemaVersion: string
  STEP_MAX_FILE_BYTES: number
  STEP_MAX_ENTITIES: number
  STEP_MAX_FACES: number
  STEP_COMMIT_MAX_CODE_BYTES: number
  STEP_FEEDBACK_MAX_BYTES: number
  STEP_TOOL_RESULT_MAX_BYTES: number
  STEP_TOOL_BATCH_RESULT_MAX_BYTES: number
  STEP_STRUCTURE_TOOL_OUTPUT_TOTAL_BYTES: number
  STEP_TASK_INLINE_PAYLOAD_MAX_BYTES: number
  STEP_TOOL_BATCH_MAX_CALLS: number
  STEP_SECTION_MAX_LOOPS: number
  STEP_STRUCTURE_MAX_AI_TURNS: number
  STEP_STRUCTURE_MAX_TOOL_CALLS: number
  STEP_STRUCTURE_MAX_SUBMIT_REJECTS: number
  STEP_MODEL_MAX_RETRIES: number
  STEP_MODEL_MAX_ATTEMPTS: number
  STEP_MODEL_MAX_AI_TURNS: number
  STEP_MODEL_MAX_READ_TOOL_CALLS: number
  STEP_MODEL_MAX_PROTOCOL_ERRORS: number
  STEP_PROGRAM_ACCEPT_DEVIATION: number
  STEP_VERIFY_TIMEOUT_MS: number
  STEP_CLIENT_TASK_MAX_REISSUES: number
  STEP_JOB_MAX_WALL_MS: number
  STEP_JOB_MAX_AI_TOKENS: number
}

/** STEP_LIMITS: exported step-tools API. */
export const STEP_LIMITS: Readonly<StepLimits> = Object.freeze({ ...STEP_LIMITS_RAW })

/** StepToolCatalogEntry: exported step-tools API. */
export interface StepToolCatalogEntry {
  name: string
  tier: 'P0' | 'P1'
  description: string
  parameters: Record<string, unknown>
}

/** StepToolCatalog: exported step-tools API. */
export interface StepToolCatalog {
  schemaVersion: string
  nodes: { structure: string[]; model: string[] }
  tools: StepToolCatalogEntry[]
}

/** STEP_TOOL_CATALOG: exported step-tools API. */
export const STEP_TOOL_CATALOG: Readonly<StepToolCatalog> = Object.freeze(STEP_TOOL_CATALOG_RAW as unknown as StepToolCatalog)

/**
 * getStepToolCatalogEntry: exported step-tools API.
 * @param name parameter.
 * @returns return value (StepToolCatalogEntry | undefined).
 */
export function getStepToolCatalogEntry(name: string): StepToolCatalogEntry | undefined {
  return STEP_TOOL_CATALOG.tools.find((t) => t.name === name)
}