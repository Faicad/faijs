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
  mapRoleOrigin,
  assertTopoKind,
  topoKeyIndexKey,
} from './role'
import { assertValidOriginKey, claimOriginKey, claimVariableBindingOrigin } from './origin'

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

function decodeRemovedKey(key: string): { kind: TopoKeyKind; origin: FeatureOrigin; role: Role } | undefined {
  const i = key.indexOf('\0')
  const j = key.indexOf('\0', i + 1)
  if (i < 0 || j < 0) return undefined
  const kind = key.slice(0, i)
  if (kind !== 'face' && kind !== 'edge' && kind !== 'vertex') return undefined
  const origin = key.slice(i + 1, j)
  let role: Role
  try {
    role = normalizeRole(JSON.parse(key.slice(j + 1)) as Role)
  } catch {
    return undefined
  }
  return { kind, origin, role }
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

/**
 *  Lists effective live entries for one kind across overlay layers.
 * @param journal - journal value.
 * @param kind - kind value.
 * @returns Array<{ origin: FeatureOrigin; entity: TrackedEntity }>
 */
export function listLiveEntries(
  journal: TopoJournal | undefined,
  kind: TopoKeyKind,
): Array<{ origin: FeatureOrigin; entity: TrackedEntity }> {
  if (journal === undefined) return []
  const seen = new Map<string, { origin: FeatureOrigin; entity: TrackedEntity }>()
  const blocked = new Set<string>()
  for (let layer: TopoJournal | undefined = journal; layer !== undefined; layer = layer.parent) {
    for (const key of layer.removed) {
      const decoded = decodeRemovedKey(key)
      if (decoded && decoded.kind === kind) {
        const b = journalBucketKey(decoded.origin, decoded.role)
        if (!seen.has(b)) blocked.add(b)
      }
    }
    for (const [bucket, entity] of deltaMapOf(layer, kind)) {
      if (seen.has(bucket) || blocked.has(bucket)) continue
      const origin = bucket.slice(0, bucket.indexOf('\0'))
      seen.set(bucket, { origin, entity })
    }
  }
  return [...seen.values()]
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
  const key = roleIndexKey(target)
  return listLiveEntries(journal, kind).filter(({ entity }) => roleIndexKey(entity.role) === key)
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
}

/**
 * Creates the initial birth journal for a construct op.
 * @param input - role assignments and optional origin.
 * @returns a flat root journal; anonymous input yields no-tracking.
 */
export function createBirthJournal(input: CreateBirthJournalInput): TopoJournal {
  if (input.origin === undefined) return createNoTrackingJournal()
  const origin = input.origin
  if (origin.startsWith('var:')) {
    // variable origins are validated by variableOrigin; accept both forms here if syntactically valid
    if (!claimVariableBindingOrigin(origin)) return createNoTrackingJournal()
  } else {
    assertValidOriginKey(origin)
  }
  const build = (kind: TopoKeyKind, entries: readonly BirthEntityInput[] | undefined): Map<string, TrackedEntity> => {
    const map = new Map<string, TrackedEntity>()
    for (const entry of entries ?? []) {
      const role = normalizeRole(entry.role, kind)
      const ordinals = entry.ordinals ?? (entry.ordinal !== undefined ? [entry.ordinal] : [])
      if (ordinals.length === 0 || ordinals.some((o) => !Number.isInteger(o) || o < 0)) {
        failTopo('E_TOPO_ROLE_INVALID', `${kind} birth entry requires non-negative integer ordinal(s)`)
      }
      const uniq = [...new Set(ordinals)].sort((a, b) => a - b)
      const bucket = journalBucketKey(origin, role)
      const prev = map.get(bucket)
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
  const noTracking = faceDeltas.size + edgeDeltas.size + vertexDeltas.size === 0
  const journal: TopoJournal = {
    faceDeltas,
    edgeDeltas,
    vertexDeltas,
    removed: new Set(),
    ...(input.lastOp !== undefined ? { lastOp: input.lastOp } : {}),
    ...(noTracking ? { noTracking: true } : {}),
  }
  setMeta(journal, { birthId: nextBirthId(), ancestry: new Set() })
  if (!origin.startsWith('var:')) claimOriginKey(origin, metaOf(journal).birthId, new Set())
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
  readonly defaultRoles?: boolean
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

  // Origin namespace rebind guard across unrelated birth lineages.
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
        if (relatedBirths(inputJournals, list[i]!, list[j]!)) continue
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
    if (unavailable.has(kind)) continue
    const total = kindCount(input.output, kind)
    const outHashes = input.output.hashes?.[kind]
    const covered = new Set<number>()
    let uncertain = false

    type Candidate = { origin: FeatureOrigin; role: Role; ordinals: number[] }
    const accumulated = new Map<string, Candidate>()

    for (let inputIndex = 0; inputIndex < inputObjs.length; inputIndex++) {
      const inp = inputObjs[inputIndex]!
      const journal = inp.journal
      if (journal === undefined || journal.noTracking) continue
      const inHashes = inp.hashes?.[kind]
      for (const { origin, entity } of listLiveEntries(journal, kind)) {
        for (const inOrdinal of entity.ordinals) {
          const del = historiesDeleted.find((h) =>
            h.kind === kind && h.inputIndex === inputIndex && h.inputOrdinal === inOrdinal)
          let targets: number[] = []
          if (del !== undefined) {
            targets = []
          } else {
            const mod = historiesModified.find((h) =>
              h.kind === kind && h.inputIndex === inputIndex && h.inputOrdinal === inOrdinal)
            if (mod !== undefined) {
              targets.push(...validOrdinals(mod.outputs, total))
            } else if (input.identityByOrdinal === true) {
              // Demonstrated 1:1 order-preserving transform (translate/rotate/...):
              // hash values change under rigid motion, so ordinal identity wins.
              if (inOrdinal < total || total === 0) targets.push(inOrdinal)
            } else if (input.hashMatching !== false && outHashes !== undefined && inHashes !== undefined) {
              const h = inHashes[inOrdinal]
              if (h === undefined) {
                uncertain = true
              } else {
                outHashes.forEach((oh, idx) => {
                  if (oh === h) targets.push(idx)
                })
              }
            } else {
              uncertain = true
            }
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
          if (prev) prev.ordinals.push(...uniq)
          else accumulated.set(bucket, { origin, role: entity.role, ordinals: [...uniq] })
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
        const ords = spec.ordinals ?? (spec.ordinal !== undefined ? [spec.ordinal] : [])
        if (spec.assignAllMatch === true) generatedAll.push(key)
        for (const o of ords) explicitByOrdinal.set(o, key)
      } else {
        if ((raw as TopoKey).kind !== kind) continue
        const key = normalizeTopoKey(raw as TopoKey, kind)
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
      } else if (outOrigin !== undefined && input.output.defaultRoles !== false) {
        const role = normalizeRole({ type: 'indexed', base: kind, index: ordinal }, kind)
        addDelta(deltas[kind], removed, kind, outOrigin, role, ordinal)
      }
    }
  }

  if (channelUnavailable) {
    // Contract: a failed/unavailable history channel poisons the whole
    // propagation rather than fabricating partial identities.
    parent = undefined
    deltas.face.clear()
    deltas.edge.clear()
    deltas.vertex.clear()
    removed.clear()
  }

  const hasLive = deltas.face.size + deltas.edge.size + deltas.vertex.size > 0 ||
    (parent !== undefined && listLiveEntries(parent, 'face').length + listLiveEntries(parent, 'edge').length + listLiveEntries(parent, 'vertex').length > 0)
  const journal: TopoJournal = {
    ...(parent !== undefined ? { parent } : {}),
    faceDeltas: deltas.face,
    edgeDeltas: deltas.edge,
    vertexDeltas: deltas.vertex,
    removed,
    ...(input.lastOp !== undefined ? { lastOp: input.lastOp } : {}),
    ...(!hasLive ? { noTracking: true } : {}),
  }
  const ancestry = new Set<string>()
  for (const j of inputJournals) {
    if (!j) continue
    const m = metaOf(j)
    ancestry.add(m.birthId)
    for (const a of m.ancestry) ancestry.add(a)
  }
  const newBirth = nextBirthId()
  setMeta(journal, { birthId: newBirth, ancestry })
  if (outOrigin !== undefined && !outOrigin.startsWith('var:')) {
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

function relatedBirths(inputs: readonly (TopoJournal | undefined)[], a: string, b: string): boolean {
  if (a === b) return true
  for (const j of inputs) {
    if (!j) continue
    const m = metaOf(j)
    if ((m.birthId === a && m.ancestry.has(b)) || (m.birthId === b && m.ancestry.has(a))) return true
    if (m.ancestry.has(a) && m.ancestry.has(b)) return true
  }
  return false
}

function materializeMany(journals: readonly TopoJournal[]): TopoJournal {
  // Merge each compacted journal as a synthetic overlay chain so later layers win.
  let merged: TopoJournal | undefined
  const mergedAncestry = new Set<string>()
  for (const layer of journals) {
    const flat = compactJournal(layer)
    const lm = metaOf(flat)
    mergedAncestry.add(lm.birthId)
    for (const a of lm.ancestry) mergedAncestry.add(a)
    merged = {
      ...(merged !== undefined ? { parent: merged } : {}),
      faceDeltas: flat.faceDeltas,
      edgeDeltas: flat.edgeDeltas,
      vertexDeltas: flat.vertexDeltas,
      removed: flat.removed,
    }
    setMeta(merged, { birthId: nextBirthId(), ancestry: new Set(mergedAncestry) })
  }
  const result = compactJournal(merged ?? createNoTrackingJournal())
  setMeta(result, { birthId: metaOf(result).birthId, ancestry: new Set(mergedAncestry) })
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