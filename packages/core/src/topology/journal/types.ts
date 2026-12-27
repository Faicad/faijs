/**
 * Structured topology roles and durable topology keys.
 *
 * Runtime keys keep `role` as an object tree. Only the external JSON boundary
 * (encodeRole / exportTopoKey) turns it into a string.
 */
import type { TopoErrorCode } from '../naming/types'

/** Sub-shape kinds that can carry persistent topology identity. */
export type TopoKeyKind = 'face' | 'edge' | 'vertex'

/** Runtime origin: `var:<binding>` or a validated explicit originKey. */
export type FeatureOrigin = string

/** Structured role variants. */
export type Role =
  | { readonly type: 'named'; readonly name: string }
  | { readonly type: 'indexed'; readonly base: string; readonly index: number }
  | { readonly type: 'instance'; readonly base: Role; readonly index: number }
  | { readonly type: 'adjacent'; readonly faces: readonly Role[] }
  | { readonly type: 'xsect'; readonly faces: readonly [TopoKey, TopoKey] }
  | { readonly type: 'incident'; readonly edges: readonly TopoKey[] }
  | { readonly type: 'fillet-face'; readonly parent: TopoKey }
  | { readonly type: 'fillet-rim'; readonly parent: TopoKey; readonly side: 'a' | 'b' | 'rim' }

/** Runtime durable topology key. */
export interface TopoKey {
  readonly kind: TopoKeyKind
  readonly origin: FeatureOrigin
  readonly role: Role
}

/** Public runtime alias. */
export type TopoRef = TopoKey

/** External JSON form (role is encoded as a JSON string). */
export interface ExportedTopoKey {
  readonly kind: TopoKeyKind
  readonly origin: FeatureOrigin
  readonly role: string
}

/** Tracked live entity in one journal layer. Ordinals are 0-based. */
export interface TrackedEntity {
  readonly role: Role
  readonly ordinals: readonly number[]
  readonly state: 'alive' | 'split'
  readonly hashes?: readonly number[]
}

/** Root-owned last-op snapshot for evolution queries; never inherited from parent layers. */
export interface JournalLastOp {
  readonly op: string
  /** Root-owned evolution snapshot captured for this op (never inherited). */
  readonly snapshot?: import('../evolution-types').ShapeEvolution
}

/**
 * Immutable overlay journal attached to a Shape slot (process-local).
 * Tombstone keys are kind-qualified so different kinds never shadow each other.
 */
export interface TopoJournal {
  readonly parent?: TopoJournal
  readonly faceDeltas: ReadonlyMap<string, TrackedEntity>
  readonly edgeDeltas: ReadonlyMap<string, TrackedEntity>
  readonly vertexDeltas: ReadonlyMap<string, TrackedEntity>
  readonly removed: ReadonlySet<string>
  readonly lastOp?: JournalLastOp
  readonly noTracking?: boolean
}

/** Internal lookup result. */
export type JournalLookupResult =
  | { readonly status: 'found'; readonly entity: TrackedEntity }
  | { readonly status: 'deleted' }
  | { readonly status: 'missing' }

/** Structured topology error carrying a stable code. */
export class TopoKeyError extends Error {
  /** code property. */
readonly code: TopoErrorCode
  /** hint property. */
readonly hint?: string

  constructor(code: TopoErrorCode, message: string, hint?: string) {
    super(`${code}: ${message}`)
    this.name = 'TopoKeyError'
    this.code = code
    if (hint !== undefined) this.hint = hint
  }
}

/**
 * Throws a coded topology error.
 * @param code - stable error code.
 * @param message - human-readable explanation.
 * @param hint - optional remediation hint.
 * @returns never
 */
export function failTopo(code: TopoErrorCode, message: string, hint?: string): never {
  throw new TopoKeyError(code, message, hint)
}

/**
 *  True for a plain object (not array / null / class instance).
 * @param value - value value.
 * @returns value is Record<string, unknown>
 */
export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}