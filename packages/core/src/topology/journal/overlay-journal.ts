/**
 * Immutable overlay journal operations: lookup, creation, propagation,
 * compaction and origin rebasing.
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
  mapRoleOrigin,
  assertTopoKind,
  topoKeyIndexKey,
} from './role'
import { assertValidOriginKey, claimOriginKey, claimVariableBindingOrigin } from './origin'
import { isRuntimeOrigin } from './origin-validation'
import { currentRootBindingSite } from './origin-context'
import { hasRoleSupport, hasRoleSupportForKind, type EngineId } from './support-table'
import { isAuthoritativeHashEngine } from '../../brep/engine/native-history'

const KINDS: readonly TopoKeyKind[] = ['face', 'edge', 'vertex']

/**
 *  Internal bucket key. Tombstones include the kind prefix to avoid cross-kind shadowing.
 * @param origin - origin value.
 * @param role - role value.
 * @returns string
 */
export function journalBucketKey(origin: FeatureOrigin, role: Role): string {
  return `${origin}\0${roleIndexKey(role)}`
}

/**
 *  Tombstone bucket key (kind-qualified).
 * @param kind - kind value.
 * @param origin - origin value.
 * @param role - role value.
 * @returns string
 */
export function journalRemovedKey(kind: TopoKeyKind, origin: FeatureOrigin, role: Role): string {
  return `${kind}\0${origin}\0${roleIndexKey(role)}`
}

interface RawRemovedKey {
  readonly kind: TopoKeyKind
  readonly origin: FeatureOrigin
  readonly roleKey: string
}

function parseRemovedKeyRaw(key: string): RawRemovedKey | undefined {
  const i = key.indexOf('\0')
  if (i < 0) return undefined
  const j = key.indexOf('\0', i + 1)
  if (j < 0) return undefined
  const kind = key.slice(0, i)
  if (kind !== 'face' && kind !== 'edge' && kind !== 'vertex') return undefined
  // Removed keys are written from canonical journalRemovedKey(kind, origin, role)
  // output, so the suffix is already the normalized roleIndexKey JSON string.
  return { kind, origin: key.slice(i + 1, j), roleKey: key.slice(j + 1) }
}

function decodeRemovedKey(key: string): { kind: TopoKeyKind; origin: FeatureOrigin; role: Role } | undefined {
  const raw = parseRemovedKeyRaw(key)
  if (!raw) return undefined
  let role: Role
  try {
    role = normalizeRole(JSON.parse(raw.roleKey) as Role)
  } catch {
    return undefined
  }
  return { kind: raw.kind, origin: raw.origin, role }
}

function deltaMapOf(journal: TopoJournal, kind: TopoKeyKind): ReadonlyMap<string, TrackedEntity> {
  return kind === 'face' ? journal.faceDeltas : kind === 'edge' ? journal.edgeDeltas : journal.vertexDeltas
}

/**
 * Looks up one key across overlay layers.
 * Order per layer: live delta, then kind-qualified tombstone, then parent.
 * @param journal - journal value.
 * @param kind - kind value.
 * @param origin - origin value.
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
  if (journal === undefined) return { status: 'missing' }
  const r = normalizeRole(role, kind)
  const bucket = journalBucketKey(origin, r)
  const tomb = journalRemovedKey(kind, origin, r)
  for (let layer: TopoJournal | undefined = journal; layer !== undefined; layer = layer.parent) {
    const entity = deltaMapOf(layer, kind).get(bucket)
    if (entity !== undefined) return { status: 'found', entity }
    if (layer.removed.has(tomb)) return { status: 'deleted' }
  }
  return { status: 'missing' }
}

interface LiveBucketEntry {
  readonly bucket: string
  readonly origin: FeatureOrigin
  readonly roleKey: string
  readonly entity: TrackedEntity
}

function collectLiveBucketEntries(
  journal: TopoJournal | undefined,
  kind: TopoKeyKind,
): LiveBucketEntry[] {
  if (journal === undefined) return []
  const seen = new Map<string, { origin: FeatureOrigin; roleKey: string; entity: TrackedEntity }>()
  const blocked = new Set<string>()
  for (let layer: TopoJournal | undefined = journal; layer !== undefined; layer = layer.parent) {
    for (const key of layer.removed) {
      const raw = parseRemovedKeyRaw(key)
      if (raw !== undefined && raw.kind === kind) {
        const b = `${raw.origin}\0${raw.roleKey}`
        if (!seen.has(b)) blocked.add(b)
      }
    }
    for (const [bucket, entity] of deltaMapOf(layer, kind)) {
      if (seen.has(bucket) || blocked.has(bucket)) continue
      const sep = bucket.indexOf('\0')
      const origin = bucket.slice(0, sep)
      const roleKey = bucket.slice(sep + 1)
      seen.set(bucket, { origin, roleKey, entity })
    }
  }
  const out: LiveBucketEntry[] = []
  for (const [bucket, { origin, roleKey, entity }] of seen) {
    out.push({ bucket, origin, roleKey, entity })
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
  const roleKey = JSON.stringify(target)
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
    removed: new Set(),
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
  const live: Record<TopoKeyKind, Map<string, { origin: FeatureOrigin; entity: TrackedEntity }>> = {
    face: new Map(),
    edge: new Map(),
    vertex: new Map(),
  }
  const removed = new Set<string>()
  for (const layer of chain) {
    for (const key of layer.removed) {
      const decoded = decodeRemovedKey(key)
      if (!decoded) continue
      const bucket = journalBucketKey(decoded.origin, decoded.role)
      live[decoded.kind].delete(bucket)
      removed.add(key)
    }
    for (const kind of KINDS) {
      for (const [bucket, entity] of deltaMapOf(layer, kind)) {
        const origin = bucket.slice(0, bucket.indexOf('\0'))
        live[kind].set(bucket, { origin, entity })
        removed.delete(journalRemovedKey(kind, origin, entity.role))
      }
    }
  }
  const faceDeltas = new Map<string, TrackedEntity>()
  const edgeDeltas = new Map<string, TrackedEntity>()
  const vertexDeltas = new Map<string, TrackedEntity>()
  for (const kind of KINDS) {
    const target = kind === 'face' ? faceDeltas : kind === 'edge' ? edgeDeltas : vertexDeltas
    for (const [bucket, { entity }] of live[kind]) target.set(bucket, entity)
  }
  const flat: TopoJournal = {
    faceDeltas,
    edgeDeltas,
    vertexDeltas,
    removed,
    ...(journal.lastOp !== undefined ? { lastOp: journal.lastOp } : {}),
    ...(journal.noTracking === true || (faceDeltas.size + edgeDeltas.size + vertexDeltas.size === 0) ? { noTracking: true } : {}),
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
 * @param input - role assignments and optional origin.
 * @returns a flat root journal; anonymous input yields no-tracking.
 */
export function createBirthJournal(input: CreateBirthJournalInput): TopoJournal {
  if (input.origin === undefined) return createNoTrackingJournal()
  const origin = input.origin
  const isVar = origin.startsWith('var:')
  // R1.3: validate the runtime origin before doing any work (do not rely on upstream).
  if (!isRuntimeOrigin(origin)) {
    failTopo('E_TOPO_ORIGIN_INVALID', `invalid runtime origin ${JSON.stringify(origin)}`)
  }
  if (!isVar) assertValidOriginKey(origin)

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
  // R1.3: normalize entries and confirm non-empty effective tracking BEFORE claiming
  // a variable binding or originKey — a noTracking result consumes no claim slot.
  const faceDeltas = build('face', input.faces ?? input.face)
  const edgeDeltas = build('edge', input.edges ?? input.edge)
  const vertexDeltas = build('vertex', input.vertices ?? input.vertex)
  if (faceDeltas.size + edgeDeltas.size + vertexDeltas.size === 0) return createNoTrackingJournal()
  const birthId = nextBirthId()
  if (isVar) {
    const site = currentRootBindingSite()
    if (!claimVariableBindingOrigin({ scriptSourceId: site.scriptSourceId, bindingSiteId: site.bindingSiteId, origin })) {
      return createNoTrackingJournal()
    }
  } else {
    claimOriginKey(origin, birthId, new Set())
  }
  const journal: TopoJournal = {
    faceDeltas,
    edgeDeltas,
    vertexDeltas,
    removed: new Set(),
    ...(input.lastOp !== undefined ? { lastOp: input.lastOp } : {}),
  }
  setMeta(journal, { birthId, ancestry: new Set() })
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
 * @param input - inputs, output snapshot, optional history and op origin.
 * @returns the output journal.
 */
export function propagateJournal(input: PropagateJournalInput): TopoJournal {
  const rawInputs = input.inputs ?? []
  const inputObjs = rawInputs.map(normalizePropInput)
  const outOrigin = input.origin
  const inputJournals = inputObjs.map((x) => x.journal)
  const historiesModified = input.history?.modified ?? []
  const historiesDeleted = input.history?.deleted ?? []
  const unavailable = new Set(input.history?.unavailableKinds ?? [])

  // R2.1: operator-level hasRoleSupport gate. If the op has no supported role
  // family on this engine, emit an explicit empty noTracking journal without
  // parent, tombstones, lastOp or origin claim.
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

  // R1.3: pre-bucket history by (kind, inputIndex, inOrdinal0) to eliminate O(N²)
  // linear `.find(...)` scans in the propagation loop.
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

  // Origin namespace rebind guard across unrelated birth lineages.
  const birthClosures = new Map<string, Set<string>>()
  for (const journal of inputJournals) {
    if (journal === undefined) continue
    const m = metaOf(journal)
    const closure = birthClosures.get(m.birthId) ?? new Set<string>()
    closure.add(m.birthId)
    for (const ancestor of m.ancestry) closure.add(ancestor)
    birthClosures.set(m.birthId, closure)
  }
  const byOrigin = new Map<string, Set<string>>()
  for (const journal of inputJournals) {
    if (journal === undefined) continue
    for (const kind of KINDS) {
      for (const entry of listLiveEntries(journal, kind)) {
        let births = byOrigin.get(entry.origin)
        if (!births) {
          births = new Set()
          byOrigin.set(entry.origin, births)
        }
        births.add(metaOf(journal).birthId)
      }
    }
  }
  for (const [origin, births] of byOrigin) {
    const list = [...births]
    if (list.length < 2) continue
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (relatedBirths(birthClosures, list[i]!, list[j]!)) continue
        failTopo(
          'E_TOPO_ORIGIN_REBIND',
          `origin ${JSON.stringify(origin)} is carried by unrelated topology lineages in one multi-input op`,
          'use different variable names or distinct explicit originKeys for unrelated shapes',
        )
      }
    }
  }

  // Base parent: materialize only for multi-input, otherwise preserve overlay chain.
  const trackedInputs = inputObjs.filter((x) => x.journal !== undefined && !x.journal.noTracking)
  let parent: TopoJournal | undefined
  if (trackedInputs.length > 1) {
    parent = materializeMany(inputJournals.filter((j): j is TopoJournal => j !== undefined))
  } else if (trackedInputs.length === 1) {
    parent = trackedInputs[0]!.journal
  }

  const deltas: Record<TopoKeyKind, Map<string, TrackedEntity>> = {
    face: new Map(),
    edge: new Map(),
    vertex: new Map(),
  }
  const removed = new Set<string>()
  let channelUnavailable = unavailable.size > 0

  const setRemoved = (kind: TopoKeyKind, origin: FeatureOrigin, role: Role): void => {
    deltas[kind].delete(journalBucketKey(origin, role))
    removed.add(journalRemovedKey(kind, origin, role))
  }

  for (const kind of KINDS) {
    if (!supportedKinds.has(kind) || unavailable.has(kind)) continue
    const total = kindCount(input.output, kind)
    const outHashes = input.output.hashes?.[kind]
    const outCountExplicit = input.output.counts?.[kind]
    const covered = new Set<number>()
    let uncertain = false

    // R1.3 rule 3③: unchanged-hash matching is only allowed for authoritative
    // content-hash engines AND when hash array lengths match getSubShapes counts.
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
        // R2.1: unsupported roles are dropped, never written as fake tombstones.
        if (gateOp !== undefined && !hasRoleSupport(gateOp, kind, entity.role, gateEngine)) continue
        for (const inOrdinal of entity.ordinals) {
          // Fixed priority per (inputIndex, inOrdinal0): ① deleted → ② modified → ③ unchanged hash.
          // No `?? [old]` passthrough: an unmatched hash yields zero targets (tombstone).
          const slot = `${inputIndex}:${inOrdinal}`
          let targets: number[] = []
          if (delKeys.has(slot)) {
            targets = []
          } else if (modByKey.has(slot)) {
            targets.push(...validOrdinals(modByKey.get(slot)!, total))
          } else if (input.identityByOrdinal === true) {
            // R1 transitional: explicit order-preserving mode; R2/R3 replace this
            // with native `*Indexed` history from the shared decoder.
            if (inOrdinal < total || total === 0) targets.push(inOrdinal)
          } else if (hashChannelUsable && inHashes !== undefined) {
            const h = inHashes[inOrdinal]
            if (h === undefined) {
              uncertain = true
            } else {
              // 0 hits → tombstone; 1 hit → alive; >=2 hits → split (deduped/sorted below).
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
          const bucket = journalBucketKey(origin, entity.role)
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
      // Channel unavailable: never fabricate tombstones or guess ordinal inheritance.
      deltas[kind].clear()
      channelUnavailable = true
      continue
    }

    for (const [bucket, cand] of accumulated) {
      const unique = [...new Set(cand.ordinals)].sort((a, b) => a - b)
      if (unique.length === 0) {
        removed.add(journalRemovedKey(kind, cand.origin, cand.role))
      } else {
        const entity: TrackedEntity = {
          role: cand.role,
          ordinals: unique,
          state: unique.length > 1 ? 'split' : 'alive',
          ...(outHashes !== undefined && unique.every((o) => outHashes[o] !== undefined)
            ? { hashes: unique.map((o) => outHashes[o]!) }
            : {}),
        }
        deltas[kind].set(bucket, entity)
        removed.delete(journalRemovedKey(kind, cand.origin, cand.role))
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
    // R1.3: a failed/unavailable history channel poisons the whole propagation:
    // explicit empty noTracking journal (empty tables, no tombstones, no lastOp,
    // no parent) and no origin claim.
    const empty: TopoJournal = {
      faceDeltas: new Map(),
      edgeDeltas: new Map(),
      vertexDeltas: new Map(),
      removed: new Set(),
      noTracking: true,
    }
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
  if (!noTracking && outOrigin !== undefined && !outOrigin.startsWith('var:')) {
    claimOriginKey(outOrigin, newBirth, ancestry)
  }
  return chainDepth(journal) > 16 ? compactJournal(journal) : journal
}

function addDelta(
  map: Map<string, TrackedEntity>,
  removed: Set<string>,
  kind: TopoKeyKind,
  origin: FeatureOrigin,
  role: Role,
  ordinal: number,
): void {
  const bucket = journalBucketKey(origin, role)
  const prev = map.get(bucket)
  const ordinals = prev ? [...new Set([...prev.ordinals, ordinal])].sort((a, b) => a - b) : [ordinal]
  map.set(bucket, {
    role,
    ordinals,
    state: ordinals.length > 1 ? 'split' : 'alive',
  })
  removed.delete(journalRemovedKey(kind, origin, role))
}

function chainDepth(journal: TopoJournal): number {
  let depth = 0
  for (let l: TopoJournal | undefined = journal; l !== undefined; l = l.parent) depth++
  return depth
}

function relatedBirths(closures: ReadonlyMap<string, ReadonlySet<string>>, a: string, b: string): boolean {
  if (a === b) return true
  // R1.3: two derived journals of one lineage are siblings even when neither
  // is the direct ancestor of the other — compare their ancestry closures.
  const ca = closures.get(a)
  const cb = closures.get(b)
  if (ca?.has(b) === true || cb?.has(a) === true) return true
  if (ca === undefined || cb === undefined) return false
  for (const id of ca) {
    if (cb.has(id)) return true
  }
  return false
}

function materializeMany(journals: readonly TopoJournal[]): TopoJournal {
  // R1.3: materialize all inputs into ONE flat parent (never parallel parent
  // chains). Same-lineage inputs carrying the same (origin, role) merge their
  // ordinals (1 -> alive, >=2 -> split, 0 -> tombstone). Unrelated birthIds
  // with the same origin were already rejected by E_TOPO_ORIGIN_REBIND above.
  const live: Record<TopoKeyKind, Map<string, TrackedEntity>> = {
    face: new Map(),
    edge: new Map(),
    vertex: new Map(),
  }
  const removed = new Set<string>()
  const mergedAncestry = new Set<string>()
  for (const layer of journals) {
    const flat = compactJournal(layer)
    const lm = metaOf(flat)
    mergedAncestry.add(lm.birthId)
    for (const a of lm.ancestry) mergedAncestry.add(a)
    for (const key of flat.removed) {
      const decoded = decodeRemovedKey(key)
      if (!decoded) continue
      live[decoded.kind].delete(journalBucketKey(decoded.origin, decoded.role))
      removed.add(key)
    }
    for (const kind of KINDS) {
      for (const [bucket, entity] of deltaMapOf(flat, kind)) {
        const origin = bucket.slice(0, bucket.indexOf('\0'))
        const prev = live[kind].get(bucket)
        const ordinals = prev
          ? [...new Set([...prev.ordinals, ...entity.ordinals])].sort((a, b) => a - b)
          : [...entity.ordinals]
        live[kind].set(bucket, {
          role: entity.role,
          ordinals,
          state: ordinals.length > 1 ? 'split' : 'alive',
          ...(entity.hashes !== undefined ? { hashes: entity.hashes } : {}),
        })
        removed.delete(journalRemovedKey(kind, origin, entity.role))
      }
    }
  }
  for (const kind of KINDS) {
    for (const [bucket, entity] of live[kind]) {
      const origin = bucket.slice(0, bucket.indexOf('\0'))
      removed.delete(journalRemovedKey(kind, origin, entity.role))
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

// ── origin rebasing ──

/**
 * Rebases every origin in a journal (keys, nested Role trees and tombstones)
 * to the given explicit originKey, preserving overlay semantics.
 * @param journal - source journal.
 * @param originKey - new explicit originKey.
 * @returns rebased journal.
 */
export function rebaseJournalOrigin(journal: TopoJournal, originKey: string): TopoJournal {
  assertValidOriginKey(originKey)
  const mapOrigin = (): FeatureOrigin => originKey
  const rebuildLayer = (layer: TopoJournal): TopoJournal => {
    const mapDeltas = (
      source: ReadonlyMap<string, TrackedEntity>,
      kind: TopoKeyKind,
    ): Map<string, TrackedEntity> => {
      const map = new Map<string, TrackedEntity>()
      for (const entity of source.values()) {
        const role = normalizeRole(mapRoleOrigin(entity.role, mapOrigin), kind)
        const bucket = journalBucketKey(originKey, role)
        const prev = map.get(bucket)
        const ordinals = prev
          ? [...new Set([...prev.ordinals, ...entity.ordinals])].sort((a, b) => a - b)
          : [...entity.ordinals]
        map.set(bucket, {
          role,
          ordinals,
          state: ordinals.length > 1 ? 'split' : 'alive',
          ...(entity.hashes !== undefined ? { hashes: entity.hashes } : {}),
        })
      }
      return map
    }
    const removed = new Set<string>()
    for (const key of layer.removed) {
      const decoded = decodeRemovedKey(key)
      if (!decoded) continue
      const role = normalizeRole(mapRoleOrigin(decoded.role, mapOrigin), decoded.kind)
      removed.add(journalRemovedKey(decoded.kind, originKey, role))
    }
    for (const kind of KINDS) {
      const delta = mapDeltas(deltaMapOf(layer, kind), kind)
      for (const entity of delta.values()) removed.delete(journalRemovedKey(kind, originKey, entity.role))
    }
    const faceDeltas = mapDeltas(layer.faceDeltas, 'face')
    const edgeDeltas = mapDeltas(layer.edgeDeltas, 'edge')
    const vertexDeltas = mapDeltas(layer.vertexDeltas, 'vertex')
    const rebuilt: TopoJournal = {
      ...(layer.parent !== undefined ? { parent: rebuildLayer(layer.parent) } : {}),
      faceDeltas,
      edgeDeltas,
      vertexDeltas,
      removed,
      ...(layer.lastOp !== undefined ? { lastOp: layer.lastOp } : {}),
      ...(layer.noTracking === true ? { noTracking: true } : {}),
    }
    const meta = metaOf(layer)
    setMeta(rebuilt, { birthId: meta.birthId, ancestry: meta.ancestry })
    return rebuilt
  }
  const out = rebuildLayer(journal)
  // Claim the rebased origin for the same lineage (allowed for derived shapes).
  const m = metaOf(journal)
  claimOriginKey(originKey, m.birthId, m.ancestry)
  return out
}

/**
 *  Returns effective live keys for a TopoKey (diagnostic helper).
 * @param journal - journal value.
 * @param key - key value.
 * @returns boolean
 */
export function journalHasKey(journal: TopoJournal | undefined, key: TopoKey): boolean {
  const k = normalizeTopoKey(key)
  return lookupJournal(journal, k.kind, k.origin, k.role).status === 'found'
}

/**
 *  Returns the stable key for one live TopoKey.
 * @param key - key value.
 * @returns string
 */
export function topoKeyLookupKey(key: TopoKey): string {
  return topoKeyIndexKey(key)
}