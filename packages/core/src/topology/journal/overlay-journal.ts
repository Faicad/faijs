/**
 * Immutable overlay journal operations: lookup, creation, propagation and compaction.
 *
 * All identity keys are birth-layer Shape objects (`FeatureOrigin`); role buckets
 * are keyed by `roleIndexKey(role)` and tombstones by `${kind}\0${roleIndexKey(role)}`.
 */
import type {
  FeatureOrigin,
  JournalLastOp,
  JournalLookupResult,
  Role,
  TopoJournal,
  TopoKey,
  TopoKeyKind,
  TrackedEntity,
} from './types'
import { failTopo } from './types'
import {
  normalizeRole,
  normalizeTopoKey,
  roleIndexKey,
  sameRole,
  assertTopoKind,
  topoKeyIndexKey,
  mapRoleOrigin,
} from './role'
import { assertRuntimeOriginShape } from './origin-validation'
import { shapeIdentityId } from '../../runtime-state'
import { hasRoleSupport, hasRoleSupportForKind, type EngineId } from './support-table'
import { isAuthoritativeHashEngine } from '../../brep/engine/native-history'

const KINDS: readonly TopoKeyKind[] = ['face', 'edge', 'vertex']

type DeltaTable = Map<FeatureOrigin, Map<string, TrackedEntity>>
type RemovedTable = Map<FeatureOrigin, Set<string>>

/**
 * Role bucket key (stable string encoding of a canonical Role).
 * @param _origin - birth-layer Shape; the outer journal map is keyed by Shape identity, so it is not encoded here.
 * @param role - canonical structured Role.
 * @returns stable string key for the role within an origin bucket.
 */
export function journalBucketKey(_origin: FeatureOrigin, role: Role): string {
  return roleIndexKey(role)
}

/**
 * Tombstone bucket key (kind-qualified), stored under the origin's inner map.
 * @param _kind - topology entity kind (`face` | `edge` | `vertex`).
 * @param _origin - birth-layer Shape; the outer removed map is keyed by Shape identity.
 * @param role - canonical structured Role of the removed entity.
 * @returns kind-qualified string key for the tombstone within an origin bucket.
 */
export function journalRemovedKey(_kind: TopoKeyKind, _origin: FeatureOrigin, role: Role): string {
  return `${_kind}\0${roleIndexKey(role)}`
}

function deltaMapOf(journal: TopoJournal, kind: TopoKeyKind): ReadonlyMap<FeatureOrigin, ReadonlyMap<string, TrackedEntity>> {
  return kind === 'face' ? journal.faceDeltas : kind === 'edge' ? journal.edgeDeltas : journal.vertexDeltas
}

function removedMapOf(journal: TopoJournal): ReadonlyMap<FeatureOrigin, ReadonlySet<string>> {
  return journal.removed
}

function setDelta(table: DeltaTable, origin: FeatureOrigin, roleKey: string, entity: TrackedEntity): void {
  let roles = table.get(origin)
  if (!roles) {
    roles = new Map()
    table.set(origin, roles)
  }
  roles.set(roleKey, entity)
}

function getDelta(table: ReadonlyMap<FeatureOrigin, ReadonlyMap<string, TrackedEntity>>, origin: FeatureOrigin, roleKey: string): TrackedEntity | undefined {
  return table.get(origin)?.get(roleKey)
}

function deleteDelta(table: DeltaTable, origin: FeatureOrigin, roleKey: string): void {
  const roles = table.get(origin)
  if (!roles) return
  roles.delete(roleKey)
  if (roles.size === 0) table.delete(origin)
}

function addRemoved(table: RemovedTable, origin: FeatureOrigin, key: string): void {
  let keys = table.get(origin)
  if (!keys) {
    keys = new Set()
    table.set(origin, keys)
  }
  keys.add(key)
}

function deleteRemoved(table: RemovedTable, origin: FeatureOrigin, key: string): void {
  const keys = table.get(origin)
  if (!keys) return
  keys.delete(key)
  if (keys.size === 0) table.delete(origin)
}

function hasRemoved(table: ReadonlyMap<FeatureOrigin, ReadonlySet<string>>, origin: FeatureOrigin, key: string): boolean {
  return table.get(origin)?.has(key) === true
}

/**
 * Anchor-based lookup result: matches a live or effectively tombstoned role
 * across every internal bucket, regardless of the key's top-level origin.
 * Callers decide which native error class (TopoRefError / TopoKeyError) to throw.
 */
export type JournalAnchorLookupResult =
  | { readonly status: 'found'; readonly entity: TrackedEntity; readonly bucketOrigin: FeatureOrigin }
  | { readonly status: 'deleted' }
  | { readonly status: 'missing' }
  | { readonly status: 'ambiguous'; readonly candidates: ReadonlyArray<{ readonly origin: FeatureOrigin; readonly entity: TrackedEntity }> }

/**
 * Looks up one role across every internal bucket of the effective live view.
 * The top-level key origin is an anchor, not a bucket filter. Tombstones are
 * reported only when effective (not superseded by a live entry).
 * @param journal - root journal, if any.
 * @param kind - sub-shape kind.
 * @param role - structured role to match.
 * @returns anchor lookup result.
 */
export function lookupJournalForAnchor(
  journal: TopoJournal | undefined,
  kind: TopoKeyKind,
  role: Role,
): JournalAnchorLookupResult {
  assertTopoKind(kind)
  if (journal === undefined) return { status: 'missing' }
  const target = normalizeRole(role, kind)
  const matches = findByRole(journal, kind, target)
  if (matches.length === 1) {
    const only = matches[0]!
    return { status: 'found', entity: only.entity, bucketOrigin: only.origin }
  }
  if (matches.length > 1) {
    return { status: 'ambiguous', candidates: matches }
  }
  if (journal.noTracking === true) return { status: 'missing' }
  const tombKey = `${kind}\0${roleIndexKey(target)}`
  const flat = compactJournal(journal)
  for (const tombs of flat.removed.values()) {
    if (tombs.has(tombKey)) return { status: 'deleted' }
  }
  return { status: 'missing' }
}

/**
 * Looks up one key across overlay layers.
 * Order per layer: live delta, then kind-qualified tombstone, then parent.
 * @param journal - journal value.
 * @param kind - kind value.
 * @param origin - birth-layer Shape object.
 * @param role - role value.
 * @returns JournalLookupResult
 */
export function lookupJournal(
  journal: TopoJournal | undefined,
  kind: TopoKeyKind,
  origin: FeatureOrigin,
  role: Role,
): JournalLookupResult {
  assertTopoKind(kind)
  assertRuntimeOriginShape(origin)
  if (journal === undefined) return { status: 'missing' }
  const r = normalizeRole(role, kind)
  const roleKey = journalBucketKey(origin, r)
  const tomb = journalRemovedKey(kind, origin, r)
  for (let layer: TopoJournal | undefined = journal; layer !== undefined; layer = layer.parent) {
    const entity = getDelta(deltaMapOf(layer, kind), origin, roleKey)
    if (entity !== undefined) return { status: 'found', entity }
    if (hasRemoved(removedMapOf(layer), origin, tomb)) return { status: 'deleted' }
  }
  return { status: 'missing' }
}

interface LiveBucketEntry {
  readonly origin: FeatureOrigin
  readonly roleKey: string
  readonly entity: TrackedEntity
}

function collectLiveBucketEntries(
  journal: TopoJournal | undefined,
  kind: TopoKeyKind,
): LiveBucketEntry[] {
  if (journal === undefined) return []
  const seen = new Map<FeatureOrigin, Map<string, TrackedEntity>>()
  const blocked = new Map<FeatureOrigin, Set<string>>()
  const prefix = `${kind}\0`
  for (let layer: TopoJournal | undefined = journal; layer !== undefined; layer = layer.parent) {
    for (const [origin, tombs] of removedMapOf(layer)) {
      const seenForOrigin = seen.get(origin)
      let blockedForOrigin = blocked.get(origin)
      for (const key of tombs) {
        if (!key.startsWith(prefix)) continue
        const roleKey = key.slice(prefix.length)
        if (seenForOrigin?.has(roleKey) === true) continue
        ;(blockedForOrigin ??= new Set()).add(roleKey)
      }
      if (blockedForOrigin) blocked.set(origin, blockedForOrigin)
    }
    for (const [origin, roles] of deltaMapOf(layer, kind)) {
      let seenForOrigin = seen.get(origin)
      const blockedForOrigin = blocked.get(origin)
      for (const [roleKey, entity] of roles) {
        if (seenForOrigin?.has(roleKey) === true || blockedForOrigin?.has(roleKey) === true) continue
        ;(seenForOrigin ??= new Map()).set(roleKey, entity)
      }
      if (seenForOrigin) seen.set(origin, seenForOrigin)
    }
  }
  const out: LiveBucketEntry[] = []
  for (const [origin, roles] of seen) {
    for (const [roleKey, entity] of roles) out.push({ origin, roleKey, entity })
  }
  return out
}

/**
 *  Lists effective live entries for one kind across overlay layers.
 * @param journal - journal value.
 * @param kind - kind value.
 * @returns Array<{ origin, entity }>
 */
export function listLiveEntries(
  journal: TopoJournal | undefined,
  kind: TopoKeyKind,
): Array<{ origin: FeatureOrigin; entity: TrackedEntity }> {
  return collectLiveBucketEntries(journal, kind).map(({ origin, entity }) => ({ origin, entity }))
}

/**
 * Finds all effective live entries with a structurally equal role.
 * @param journal - root journal, if any.
 * @param kind - sub-shape kind.
 * @param role - structured role to match.
 * @returns matching origin/entity pairs.
 */
export function findByRole(
  journal: TopoJournal | undefined,
  kind: TopoKeyKind,
  role: Role,
): Array<{ origin: FeatureOrigin; entity: TrackedEntity }> {
  if (journal === undefined) return []
  const target = normalizeRole(role, kind)
  const roleKey = roleIndexKey(target)
  return collectLiveBucketEntries(journal, kind)
    .filter((entry) => entry.roleKey === roleKey)
    .map(({ origin, entity }) => ({ origin, entity }))
}

/**
 * Finds the unique alive reverse entry covering one 0-based ordinal.
 * @param journal - root journal.
 * @param kind - sub-shape kind.
 * @param ordinal - 0-based ordinal.
 * @returns matched origin/entity, or undefined.
 */
export function findByOrdinal(
  journal: TopoJournal | undefined,
  kind: TopoKeyKind,
  ordinal: number,
): { origin: FeatureOrigin; entity: TrackedEntity } | { ambiguous: true } | undefined {
  if (journal === undefined || !Number.isInteger(ordinal) || ordinal < 0) return undefined
  const matches = listLiveEntries(journal, kind).filter(({ entity }) => entity.ordinals.includes(ordinal))
  if (matches.length === 0) return undefined
  if (matches.length > 1 || matches[0]!.entity.state === 'split' || matches[0]!.entity.ordinals.length > 1) {
    return { ambiguous: true }
  }
  return matches[0]
}

/**
 *  Creates a no-tracking journal (empty, no parent).
 * @returns TopoJournal
 */
export function createNoTrackingJournal(): TopoJournal {
  return {
    faceDeltas: new Map(),
    edgeDeltas: new Map(),
    vertexDeltas: new Map(),
    removed: new Map(),
    noTracking: true,
  }
}

// ── birth metadata (process-local, never serialized) ──

interface JournalMeta {
  readonly birthId: string
  readonly ancestry: ReadonlySet<string>
}

const journalMetadata = new WeakMap<TopoJournal, JournalMeta>()
let birthCounter = 0

function nextBirthId(): string {
  birthCounter += 1
  return `journal-birth-${birthCounter}`
}

function setMeta(journal: TopoJournal, meta: JournalMeta): void {
  journalMetadata.set(journal, meta)
}

function metaOf(journal: TopoJournal): JournalMeta {
  let meta = journalMetadata.get(journal)
  if (meta === undefined) {
    meta = { birthId: nextBirthId(), ancestry: new Set() }
    journalMetadata.set(journal, meta)
  }
  return meta
}

/**
 *  Returns the process-local birth identifier for a journal.
 * @param journal - journal value.
 * @returns string | undefined
 */
export function birthIdOf(journal: TopoJournal | undefined): string | undefined {
  return journal ? metaOf(journal).birthId : undefined
}

/**
 *  Returns the ancestor birth identities carried by a journal.
 * @param journal - journal value.
 * @returns ReadonlySet<string>
 */
export function ancestryOf(journal: TopoJournal | undefined): ReadonlySet<string> {
  return journal ? metaOf(journal).ancestry : new Set()
}

/**
 * Adds the birth identities of input journals to a journal's ancestry closure,
 * preserving the journal's own birth identity. Used when an op produces an
 * explicit noTracking result but consumed tracked or noTracking inputs.
 * @param journal - output journal to extend.
 * @param inputs - input journals that contributed to the output.
 */
export function inheritJournalAncestry(journal: TopoJournal, inputs: readonly (TopoJournal | undefined)[]): void {
  const meta = metaOf(journal)
  const ancestry = new Set(meta.ancestry)
  for (const input of inputs) {
    if (input === undefined) continue
    const inputMeta = metaOf(input)
    ancestry.add(inputMeta.birthId)
    for (const ancestor of inputMeta.ancestry) ancestry.add(ancestor)
  }
  if (ancestry.size !== meta.ancestry.size || [...ancestry].some((id) => !meta.ancestry.has(id))) {
    journalMetadata.set(journal, { birthId: meta.birthId, ancestry })
  }
}

/**
 * Resets the process-local birth counter (for deterministic tests only).
 */
export function resetJournalBirthCounter(): void {
  birthCounter = 0
}

/**
 *  Returns a materialized flat view (live + effective tombstones) without a parent.
 * @param journal - journal value.
 * @returns TopoJournal
 */
export function materializeJournal(journal: TopoJournal | undefined): TopoJournal {
  if (journal === undefined) return createNoTrackingJournal()
  return compactJournal(journal)
}

// ── flatten / compact ──

/**
 * Compacts an overlay chain into one flat journal. Effective tombstones are
 * retained; root-owned lastOp and noTracking are preserved.
 * @param journal - journal value.
 * @returns TopoJournal
 */
export function compactJournal(journal: TopoJournal): TopoJournal {
  const chain: TopoJournal[] = []
  for (let layer: TopoJournal | undefined = journal; layer !== undefined; layer = layer.parent) chain.push(layer)
  chain.reverse()
  const live: Record<TopoKeyKind, DeltaTable> = { face: new Map(), edge: new Map(), vertex: new Map() }
  const removed: RemovedTable = new Map()
  for (const layer of chain) {
    for (const [origin, tombs] of removedMapOf(layer)) {
      for (const key of tombs) {
        const kind = key.slice(0, key.indexOf('\0')) as TopoKeyKind
        if (!KINDS.includes(kind)) continue
        deleteDelta(live[kind], origin, key.slice(key.indexOf('\0') + 1))
        addRemoved(removed, origin, key)
      }
    }
    for (const kind of KINDS) {
      for (const [origin, roles] of deltaMapOf(layer, kind)) {
        for (const [roleKey, entity] of roles) {
          setDelta(live[kind], origin, roleKey, entity)
          deleteRemoved(removed, origin, journalRemovedKey(kind, origin, entity.role))
        }
      }
    }
  }
  const flat: TopoJournal = {
    faceDeltas: live.face,
    edgeDeltas: live.edge,
    vertexDeltas: live.vertex,
    removed,
    ...(journal.lastOp !== undefined ? { lastOp: journal.lastOp } : {}),
    ...(journal.noTracking === true || (live.face.size + live.edge.size + live.vertex.size === 0) ? { noTracking: true } : {}),
  }
  const rootMeta = metaOf(journal)
  setMeta(flat, { birthId: rootMeta.birthId, ancestry: rootMeta.ancestry })
  return flat
}

/**
 * Re-anchors every origin in a journal overlay chain through `originMap` and
 * folds the result into one flat journal. Outer bucket keys and nested Role
 * TopoKey origins are rewritten together, roles are re-normalized, and
 * effective tombstones are remapped with the same fold order as compactJournal.
 * @param journal - journal overlay chain to re-anchor.
 * @param originMap - old Shape → replacement Shape mapping.
 * @returns flat re-anchored journal (birth metadata preserved from the chain root).
 */
export function reanchorJournalOrigins(
  journal: TopoJournal,
  originMap: ReadonlyMap<FeatureOrigin, FeatureOrigin>,
): TopoJournal {
  const chain: TopoJournal[] = []
  for (let layer: TopoJournal | undefined = journal; layer !== undefined; layer = layer.parent) chain.push(layer)
  chain.reverse()
  const mapOrigin = (origin: FeatureOrigin): FeatureOrigin => originMap.get(origin) ?? origin
  const replacements: Array<[string, string]> = []
  for (const [fromOrigin, toOrigin] of originMap) {
    if (fromOrigin === toOrigin) continue
    replacements.push([
      `"origin":{"#shape":${shapeIdentityId(fromOrigin)}}`,
      `"origin":{"#shape":${shapeIdentityId(toOrigin)}}`,
    ])
  }
  const remapTombKey = (key: string): string => {
    if (replacements.length === 0) return key
    let out = key
    for (const [from, to] of replacements) {
      if (out.includes(from)) out = out.split(from).join(to)
    }
    return out
  }
  const live: Record<TopoKeyKind, DeltaTable> = { face: new Map(), edge: new Map(), vertex: new Map() }
  const removed: RemovedTable = new Map()
  for (const layer of chain) {
    for (const [origin, tombs] of removedMapOf(layer)) {
      const nextOrigin = mapOrigin(origin)
      for (const key of tombs) {
        const sep = key.indexOf('\0')
        if (sep < 0) continue
        const kind = key.slice(0, sep) as TopoKeyKind
        if (!KINDS.includes(kind)) continue
        const nextKey = remapTombKey(key)
        deleteDelta(live[kind], nextOrigin, nextKey.slice(sep + 1))
        addRemoved(removed, nextOrigin, nextKey)
      }
    }
    for (const kind of KINDS) {
      for (const [origin, roles] of deltaMapOf(layer, kind)) {
        const nextOrigin = mapOrigin(origin)
        for (const [, entity] of roles) {
          const newRole = normalizeRole(mapRoleOrigin(entity.role, mapOrigin), kind)
          const roleKey = roleIndexKey(newRole)
          setDelta(live[kind], nextOrigin, roleKey, { ...entity, role: newRole })
          deleteRemoved(removed, nextOrigin, journalRemovedKey(kind, nextOrigin, newRole))
        }
      }
    }
  }
  const flat: TopoJournal = {
    faceDeltas: live.face,
    edgeDeltas: live.edge,
    vertexDeltas: live.vertex,
    removed,
    ...(journal.lastOp !== undefined ? { lastOp: journal.lastOp } : {}),
    ...(journal.noTracking === true || (live.face.size + live.edge.size + live.vertex.size === 0) ? { noTracking: true } : {}),
  }
  const rootMeta = metaOf(journal)
  setMeta(flat, { birthId: rootMeta.birthId, ancestry: rootMeta.ancestry })
  return flat
}

// ── birth journal ──

/** Birth entity input. Accepts a single ordinal or an explicit ordinal list. */
export interface BirthEntityInput {
  readonly role: Role
  readonly ordinal?: number
  readonly ordinals?: readonly number[]
  readonly hashes?: readonly number[]
}

/** Input accepted by createBirthJournal. Plural/singular kind arrays are both accepted. */
export interface CreateBirthJournalInput {
  readonly origin?: FeatureOrigin
  readonly face?: readonly BirthEntityInput[]
  readonly edge?: readonly BirthEntityInput[]
  readonly vertex?: readonly BirthEntityInput[]
  readonly faces?: readonly BirthEntityInput[]
  readonly edges?: readonly BirthEntityInput[]
  readonly vertices?: readonly BirthEntityInput[]
  readonly lastOp?: JournalLastOp
  /** R2.1: when set, every born role is gated through hasRoleSupport. */
  readonly opKind?: string
  readonly engineId?: EngineId
}

/**
 * Creates the initial birth journal for a construct op.
 * @param input - role assignments and required Shape origin.
 * @returns a flat root journal; anonymous input yields no-tracking.
 */
export function createBirthJournal(input: CreateBirthJournalInput): TopoJournal {
  if (input.origin === undefined) return createNoTrackingJournal()
  const origin = input.origin
  assertRuntimeOriginShape(origin)

  const engine = input.engineId ?? 'occt'
  const build = (kind: TopoKeyKind, entries: readonly BirthEntityInput[] | undefined): Map<string, TrackedEntity> => {
    const map = new Map<string, TrackedEntity>()
    for (const entry of entries ?? []) {
      const role = normalizeRole(entry.role, kind)
      if (input.opKind !== undefined && !hasRoleSupport(input.opKind, kind, role, engine)) continue
      const ordinals = entry.ordinals ?? (entry.ordinal !== undefined ? [entry.ordinal] : [])
      if (ordinals.length === 0 || ordinals.some((o) => !Number.isInteger(o) || o < 0)) {
        failTopo('E_TOPO_ROLE_INVALID', `${kind} birth entry requires non-negative integer ordinal(s)`)
      }
      const uniq = [...new Set(ordinals)].sort((a, b) => a - b)
      const bucket = journalBucketKey(origin, role)
      const prev = map.get(bucket)
      // Use structural role equality (sameRole), never reference identity.
      if (prev && !sameRole(prev.role, role)) {
        failTopo('E_TOPO_ROLE_INVALID', `${kind} bucket collided for structurally distinct roles`)
      }
      const merged = prev ? [...new Set([...prev.ordinals, ...uniq])].sort((a, b) => a - b) : uniq
      const entity: TrackedEntity = {
        role,
        ordinals: merged,
        state: merged.length > 1 ? 'split' : 'alive',
        ...(entry.hashes !== undefined && entry.hashes.length > 0 ? { hashes: entry.hashes } : {}),
      }
      map.set(bucket, entity)
    }
    return map
  }
  const faceDeltas = build('face', input.faces ?? input.face)
  const edgeDeltas = build('edge', input.edges ?? input.edge)
  const vertexDeltas = build('vertex', input.vertices ?? input.vertex)
  if (faceDeltas.size + edgeDeltas.size + vertexDeltas.size === 0) return createNoTrackingJournal()
  const journal: TopoJournal = {
    faceDeltas: faceDeltas.size > 0 ? new Map([[origin, faceDeltas]]) : new Map(),
    edgeDeltas: edgeDeltas.size > 0 ? new Map([[origin, edgeDeltas]]) : new Map(),
    vertexDeltas: vertexDeltas.size > 0 ? new Map([[origin, vertexDeltas]]) : new Map(),
    removed: new Map(),
    ...(input.lastOp !== undefined ? { lastOp: input.lastOp } : {}),
  }
  setMeta(journal, { birthId: nextBirthId(), ancestry: new Set() })
  return journal
}

// ── propagation ──

/** One decoded history relation. Input/output ordinals are 0-based. */
export interface HistoryMapping {
  readonly kind: TopoKeyKind
  readonly inputIndex: number
  readonly inputOrdinal: number
  readonly outputs: readonly number[]
}

/** Decoded operator history used by propagateJournal. */
export interface SubShapeHistory {
  readonly modified?: readonly HistoryMapping[]
  readonly deleted?: readonly HistoryMapping[]
  readonly unavailableKinds?: readonly TopoKeyKind[]
}

/** A single input passed to propagateJournal. */
export interface PropagateInput {
  readonly journal?: TopoJournal
  readonly counts?: Partial<Record<TopoKeyKind, number>>
  readonly hashes?: Partial<Record<TopoKeyKind, readonly number[]>>
}

/** Output snapshot passed to propagateJournal. */
export interface GeneratedRoleSpec {
  readonly key: TopoKey
  readonly ordinal?: number
  readonly ordinals?: readonly number[]
  readonly assignAllMatch?: boolean
}

/** PropagateOutput declaration. */
export interface PropagateOutput {
  readonly counts?: Partial<Record<TopoKeyKind, number>>
  readonly hashes?: Partial<Record<TopoKeyKind, readonly number[]>>
  readonly generatedRoles?: readonly (TopoKey | GeneratedRoleSpec)[]
}

/** Input object accepted by propagateJournal. */
export interface PropagateJournalInput {
  readonly inputs: readonly (TopoJournal | undefined | PropagateInput)[]
  readonly output: PropagateOutput
  readonly history?: SubShapeHistory
  readonly origin?: FeatureOrigin
  /** For demonstrated 1:1 order-preserving transforms without hashes. */
  readonly identityByOrdinal?: boolean
  /** Plain-data lastOp snapshot for the new root journal. */
  readonly lastOp?: JournalLastOp
  /** Whether unchanged matching uses kernel hashes (disable for smlib-like engines). */
  readonly hashMatching?: boolean
  /** R2.1: when set, inherited/generated roles are gated through hasRoleSupport. */
  readonly opKind?: string
  readonly engineId?: EngineId
}

function isJournal(value: unknown): value is TopoJournal {
  return !!value && typeof value === 'object' && 'faceDeltas' in (value as Record<string, unknown>)
}

function normalizePropInput(raw: TopoJournal | undefined | PropagateInput): PropagateInput {
  return isJournal(raw) ? { journal: raw } : (raw ?? {})
}

function kindCount(output: PropagateOutput, kind: TopoKeyKind): number {
  return output.counts?.[kind] ?? output.hashes?.[kind]?.length ?? 0
}

function validOrdinals(list: readonly number[], count: number): number[] {
  return [...new Set(list.filter((o) => Number.isInteger(o) && o >= 0 && (count === 0 || o < count)))].sort((a, b) => a - b)
}

/**
 * Propagates input journals through one op into an immutable output journal.
 * @param input - inputs, output snapshot, optional history and Shape origin.
 * @returns the output journal.
 */
export function propagateJournal(input: PropagateJournalInput): TopoJournal {
  const rawInputs = input.inputs ?? []
  const inputObjs = rawInputs.map(normalizePropInput)
  const outOrigin = input.origin
  if (outOrigin !== undefined) assertRuntimeOriginShape(outOrigin)
  const inputJournals = inputObjs.map((x) => x.journal)
  const historiesModified = input.history?.modified ?? []
  const historiesDeleted = input.history?.deleted ?? []
  const unavailable = new Set(input.history?.unavailableKinds ?? [])

  const gateOp = input.opKind
  const gateEngine = input.engineId ?? 'occt'
  const supportedKinds = gateOp === undefined
    ? new Set<TopoKeyKind>(KINDS)
    : new Set<TopoKeyKind>(KINDS.filter((k) => hasRoleSupportForKind(gateOp, k, gateEngine)))
  const rawAncestryForNoTracking = new Set<string>()
  for (const j of inputJournals) {
    if (!j) continue
    const m = metaOf(j)
    rawAncestryForNoTracking.add(m.birthId)
    for (const a of m.ancestry) rawAncestryForNoTracking.add(a)
  }
  if (supportedKinds.size === 0) {
    const empty: TopoJournal = createNoTrackingJournal()
    setMeta(empty, { birthId: nextBirthId(), ancestry: rawAncestryForNoTracking })
    return empty
  }

  // R1.3: pre-bucket history by (kind, inputIndex, inOrdinal0).
  const deletedKeys = new Map<TopoKeyKind, Set<string>>()
  const modifiedByKey = new Map<TopoKeyKind, Map<string, readonly number[]>>()
  for (const kind of KINDS) {
    const del = new Set<string>()
    for (const h of historiesDeleted) {
      if (h.kind !== kind) continue
      del.add(`${h.inputIndex}:${h.inputOrdinal}`)
    }
    const mod = new Map<string, readonly number[]>()
    for (const h of historiesModified) {
      if (h.kind !== kind) continue
      mod.set(`${h.inputIndex}:${h.inputOrdinal}`, h.outputs)
    }
    deletedKeys.set(kind, del)
    modifiedByKey.set(kind, mod)
  }

  // Base parent: materialize only for multi-input, otherwise preserve overlay chain.
  const trackedInputs = inputObjs.filter((x) => x.journal !== undefined && !x.journal.noTracking)
  let parent: TopoJournal | undefined
  if (trackedInputs.length > 1) {
    parent = materializeMany(inputJournals.filter((j): j is TopoJournal => j !== undefined))
  } else if (trackedInputs.length === 1) {
    parent = trackedInputs[0]!.journal
  }

  const deltas: Record<TopoKeyKind, DeltaTable> = { face: new Map(), edge: new Map(), vertex: new Map() }
  const removed: RemovedTable = new Map()
  let channelUnavailable = unavailable.size > 0

  const setRemoved = (kind: TopoKeyKind, origin: FeatureOrigin, role: Role): void => {
    deleteDelta(deltas[kind], origin, journalBucketKey(origin, role))
    addRemoved(removed, origin, journalRemovedKey(kind, origin, role))
  }

  for (const kind of KINDS) {
    if (!supportedKinds.has(kind) || unavailable.has(kind)) continue
    const total = kindCount(input.output, kind)
    const outHashes = input.output.hashes?.[kind]
    const outCountExplicit = input.output.counts?.[kind]
    const covered = new Set<number>()
    let uncertain = false

    const hashChannelUsable =
      input.hashMatching !== false &&
      isAuthoritativeHashEngine() &&
      outHashes !== undefined &&
      (outCountExplicit === undefined || outHashes.length === outCountExplicit)
    if (input.hashMatching !== false && outHashes !== undefined && outCountExplicit !== undefined && outHashes.length !== outCountExplicit) {
      uncertain = true
    }

    type Candidate = { origin: FeatureOrigin; role: Role; ordinals: number[] }
    const accumulated = new Map<string, Candidate>()
    const delKeys = deletedKeys.get(kind)!
    const modByKey = modifiedByKey.get(kind)!

    for (let inputIndex = 0; inputIndex < inputObjs.length; inputIndex++) {
      const inp = inputObjs[inputIndex]!
      const journal = inp.journal
      if (journal === undefined || journal.noTracking) continue
      const inHashes = inp.hashes?.[kind]
      const inCountExplicit = inp.counts?.[kind]
      if (hashChannelUsable && inCountExplicit !== undefined && inHashes !== undefined && inHashes.length !== inCountExplicit) {
        uncertain = true
      }
      for (const { origin, entity } of listLiveEntries(journal, kind)) {
        if (gateOp !== undefined && !hasRoleSupport(gateOp, kind, entity.role, gateEngine)) continue
        for (const inOrdinal of entity.ordinals) {
          const slot = `${inputIndex}:${inOrdinal}`
          let targets: number[] = []
          if (delKeys.has(slot)) {
            targets = []
          } else if (modByKey.has(slot)) {
            targets.push(...validOrdinals(modByKey.get(slot)!, total))
          } else if (input.identityByOrdinal === true) {
            if (inOrdinal < total || total === 0) targets.push(inOrdinal)
          } else if (hashChannelUsable && inHashes !== undefined) {
            const h = inHashes[inOrdinal]
            if (h === undefined) {
              uncertain = true
            } else {
              outHashes!.forEach((oh, idx) => {
                if (oh === h) targets.push(idx)
              })
            }
          } else {
            uncertain = true
          }
          if (uncertain) break
          const uniq = validOrdinals(targets, total)
          if (uniq.length === 0) {
            setRemoved(kind, origin, entity.role)
            continue
          }
          for (const o of uniq) covered.add(o)
          const bucket = `${shapeIdentityId(origin)}\0${journalBucketKey(origin, entity.role)}`
          const prev = accumulated.get(bucket)
          if (prev) {
            if (!sameRole(prev.role, entity.role)) {
              uncertain = true
              break
            }
            prev.ordinals.push(...uniq)
          } else {
            accumulated.set(bucket, { origin, role: entity.role, ordinals: [...uniq] })
          }
        }
        if (uncertain) break
      }
      if (uncertain) break
    }
    if (uncertain) {
      deltas[kind].clear()
      channelUnavailable = true
      continue
    }

    for (const cand of accumulated.values()) {
      const unique = [...new Set(cand.ordinals)].sort((a, b) => a - b)
      if (unique.length === 0) {
        addRemoved(removed, cand.origin, journalRemovedKey(kind, cand.origin, cand.role))
      } else {
        const entity: TrackedEntity = {
          role: cand.role,
          ordinals: unique,
          state: unique.length > 1 ? 'split' : 'alive',
          ...(outHashes !== undefined && unique.every((o) => outHashes[o] !== undefined)
            ? { hashes: unique.map((o) => outHashes[o]!) }
            : {}),
        }
        setDelta(deltas[kind], cand.origin, journalBucketKey(cand.origin, cand.role), entity)
        deleteRemoved(removed, cand.origin, journalRemovedKey(kind, cand.origin, cand.role))
      }
    }

    // Explicit generated roles: keyed by position, never guessed by hash.
    const explicitByOrdinal = new Map<number, TopoKey>()
    const generatedAll: TopoKey[] = []
    for (const raw of input.output.generatedRoles ?? []) {
      if ('key' in (raw as object)) {
        const spec = raw as GeneratedRoleSpec
        if (spec.key.kind !== kind) continue
        const key = normalizeTopoKey(spec.key, kind)
        if (gateOp !== undefined && !hasRoleSupport(gateOp, kind, key.role, gateEngine)) continue
        const ords = spec.ordinals ?? (spec.ordinal !== undefined ? [spec.ordinal] : [])
        if (spec.assignAllMatch === true) generatedAll.push(key)
        for (const o of ords) explicitByOrdinal.set(o, key)
      } else {
        if ((raw as TopoKey).kind !== kind) continue
        const key = normalizeTopoKey(raw as TopoKey, kind)
        if (gateOp !== undefined && !hasRoleSupport(gateOp, kind, key.role, gateEngine)) continue
        const k = key as TopoKey & { ordinal?: number; outputOrdinal?: number }
        const o = k.ordinal ?? k.outputOrdinal
        if (o !== undefined) explicitByOrdinal.set(o, key)
        else generatedAll.push(key)
      }
    }
    for (let ordinal = 0; ordinal < total; ordinal++) {
      if (covered.has(ordinal)) continue
      const explicit = explicitByOrdinal.get(ordinal) ?? (generatedAll.length === 1 ? generatedAll[0] : undefined)
      if (explicit) {
        const origin = outOrigin ?? explicit.origin
        if (origin === undefined) continue
        addDelta(deltas[kind], removed, kind, origin, explicit.role, ordinal)
      }
    }
  }

  const ancestry = new Set<string>()
  for (const j of inputJournals) {
    if (!j) continue
    const m = metaOf(j)
    ancestry.add(m.birthId)
    for (const a of m.ancestry) ancestry.add(a)
  }
  const newBirth = nextBirthId()
  if (channelUnavailable) {
    const empty: TopoJournal = createNoTrackingJournal()
    setMeta(empty, { birthId: newBirth, ancestry })
    return empty
  }

  const hasLive = KINDS.some((kind) =>
    supportedKinds.has(kind) &&
    (deltas[kind].size > 0 ||
      (parent !== undefined && listLiveEntries(parent, kind).some(({ entity }) =>
        gateOp === undefined || hasRoleSupport(gateOp, kind, entity.role, gateEngine)))))
  const noTracking = !hasLive
  const journal: TopoJournal = {
    ...(parent !== undefined ? { parent } : {}),
    faceDeltas: deltas.face,
    edgeDeltas: deltas.edge,
    vertexDeltas: deltas.vertex,
    removed,
    ...(input.lastOp !== undefined && !noTracking ? { lastOp: input.lastOp } : {}),
    ...(noTracking ? { noTracking: true } : {}),
  }
  setMeta(journal, { birthId: newBirth, ancestry })
  return chainDepth(journal) > 16 ? compactJournal(journal) : journal
}

function addDelta(
  map: DeltaTable,
  removed: RemovedTable,
  kind: TopoKeyKind,
  origin: FeatureOrigin,
  role: Role,
  ordinal: number,
): void {
  const roleKey = journalBucketKey(origin, role)
  const prev = getDelta(map, origin, roleKey)
  const ordinals = prev ? [...new Set([...prev.ordinals, ordinal])].sort((a, b) => a - b) : [ordinal]
  setDelta(map, origin, roleKey, {
    role,
    ordinals,
    state: ordinals.length > 1 ? 'split' : 'alive',
  })
  deleteRemoved(removed, origin, journalRemovedKey(kind, origin, role))
}

function chainDepth(journal: TopoJournal): number {
  let depth = 0
  for (let l: TopoJournal | undefined = journal; l !== undefined; l = l.parent) depth++
  return depth
}

function materializeMany(journals: readonly TopoJournal[]): TopoJournal {
  const live: Record<TopoKeyKind, DeltaTable> = { face: new Map(), edge: new Map(), vertex: new Map() }
  const removed: RemovedTable = new Map()
  const mergedAncestry = new Set<string>()
  for (const layer of journals) {
    const flat = compactJournal(layer)
    const lm = metaOf(flat)
    mergedAncestry.add(lm.birthId)
    for (const a of lm.ancestry) mergedAncestry.add(a)
    for (const [origin, tombs] of removedMapOf(flat)) {
      for (const key of tombs) {
        const kind = key.slice(0, key.indexOf('\0')) as TopoKeyKind
        if (!KINDS.includes(kind)) continue
        deleteDelta(live[kind], origin, key.slice(key.indexOf('\0') + 1))
        addRemoved(removed, origin, key)
      }
    }
    for (const kind of KINDS) {
      for (const [origin, roles] of deltaMapOf(flat, kind)) {
        for (const [roleKey, entity] of roles) {
          const prev = getDelta(live[kind], origin, roleKey)
          const ordinals = prev
            ? [...new Set([...prev.ordinals, ...entity.ordinals])].sort((a, b) => a - b)
            : [...entity.ordinals]
          setDelta(live[kind], origin, roleKey, {
            role: entity.role,
            ordinals,
            state: ordinals.length > 1 ? 'split' : 'alive',
            ...(entity.hashes !== undefined ? { hashes: entity.hashes } : {}),
          })
          deleteRemoved(removed, origin, journalRemovedKey(kind, origin, entity.role))
        }
      }
    }
  }
  for (const kind of KINDS) {
    for (const [origin, roles] of live[kind]) {
      for (const roleKey of roles.keys()) {
        deleteRemoved(removed, origin, `${kind}\0${roleKey}`)
      }
    }
  }
  const result: TopoJournal = {
    faceDeltas: live.face,
    edgeDeltas: live.edge,
    vertexDeltas: live.vertex,
    removed,
    ...(live.face.size + live.edge.size + live.vertex.size === 0 ? { noTracking: true } : {}),
  }
  setMeta(result, { birthId: nextBirthId(), ancestry: mergedAncestry })
  return result
}

/**
 *  Returns effective live keys for a TopoKey (diagnostic helper).
 * @param journal - journal value.
 * @param key - key value.
 * @returns boolean
 */
export function journalHasKey(journal: TopoJournal | undefined, key: TopoKey): boolean {
  const k = normalizeTopoKey(key)
  return lookupJournalForAnchor(journal, k.kind, k.role).status === 'found'
}

/**
 *  Returns the stable key for one live TopoKey.
 * @param key - key value.
 * @returns string
 */
export function topoKeyLookupKey(key: TopoKey): string {
  return topoKeyIndexKey(key)
}
