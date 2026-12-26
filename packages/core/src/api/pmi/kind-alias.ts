/**
 * api/pmi/kind-alias — legacy literals normalized on read (external data compatibility)
 *
 * `PmiItemKind` separates by **scope**: `localNote` / `localSurfaceTexture`
 * (attached to a topology) vs `generalNote` / `generalSurfaceTexture`
 * (drawing-level). Historical data uses legacy literals:
 * - `note` / `techNote` — one type spanning both note scopes;
 * - `surfaceFinish` — pre-normative surface texture name, scope inferred from
 *   the presence of a `target`;
 * - ASME GD&T spellings (`circularity` / `concentricity` / `profileLine` /
 *   `profileSurface`) and the `theoreticalExact` flag / `textureDirection` /
 *   `method` fields.
 *
 * This module is **read-only**: any `PmiSet` entering faijs from outside (3MF
 * metadata, historical JSON, imported STEP PMI) passes through here first.
 * Writes only ever use current literals — there is no legacy write path.
 */

import type {
  PmiItem, PmiItemKind, PmiLocalNote, PmiGeneralNote, PmiSet, PmiSetMeta,
} from './types'
import { FaijsError } from '../faijs-error'

/**
 * A PMI set exactly as it arrives from outside faijs (3MF metadata, historical JSON,
 * imported STEP PMI).
 *
 * `items` is deliberately `unknown[]`: legacy kinds (`note` / `techNote`) are not part of
 * `PmiItemKind` any more, so a foreign set genuinely cannot be typed as `PmiSet` before
 * this module has migrated it. Typing the input as `PmiSet` forced callers to cast away
 * exactly the legacy literals this function exists to handle.
 */
export interface PmiSetInput {
  readonly items: readonly unknown[]
  readonly meta?: PmiSetMeta
}

/** 旧 kind → 新 kind 的静态对照（`note` / `surfaceFinish` 的去向还需「有无落点」）。 */
const LEGACY_KINDS = {
  note: 'localNote',
  techNote: 'generalNote',
  surfaceFinish: 'localSurfaceTexture',
} as const

/**
 * 这条数据是否使用旧 kind 字面量。
 *
 * @param kind - the raw kind literal from external data.
 * @returns `true` when `kind` is one of the legacy literals.
 */
export function isLegacyKind(kind: unknown): kind is keyof typeof LEGACY_KINDS {
  return typeof kind === 'string' && kind in LEGACY_KINDS
}

/** 对象是否带落点（`target` 或 `anchor`）——`localNote` 的判据。 */
function hasPlacement(o: Record<string, unknown>): boolean {
  return o.target !== undefined || o.anchor !== undefined
}

/**
 * Normalize a kind literal into the current enum.
 *
 * `note` and `surfaceFinish` scope is decided by `hasPlacement`: with a
 * `target`/`anchor` → local, otherwise → general. New literals pass through;
 * unknown values also pass through (the caller's type boundary rejects them —
 * this module never guesses).
 *
 * @param kind - the raw kind literal from external data.
 * @param hasPlacement - whether the item carries a `target` or an `anchor`.
 * @returns the normalized kind.
 */
export function normalizePmiKind(kind: unknown, hasPlacement: boolean): PmiItemKind {
  if (kind === 'note') return hasPlacement ? 'localNote' : 'generalNote'
  if (kind === 'surfaceFinish') return hasPlacement ? 'localSurfaceTexture' : 'generalSurfaceTexture'
  if (kind === 'techNote') return 'generalNote'
  return kind as PmiItemKind
}

/** ASME GD&T spelling → normative ISO/GB name (read side only). */
const GDT_ALIASES: Record<string, string> = {
  circularity: 'roundness',
  concentricity: 'coaxiality',
  profileLine: 'lineProfile',
  profileSurface: 'surfaceProfile',
}

/**
 * Normalize one externally supplied PMI item into the current types.
 *
 * Structural migrations (all read-side only):
 * - legacy `note` splits by placement into `generalNote` / `localNote`; the
 *   general form lifts `text` into `items[0]`;
 * - legacy `surfaceFinish` splits by placement into `general/localSurfaceTexture`,
 *   and `textureDirection` / `method` are renamed to `lay` / `productionMethod`.
 *   `parameter:'Rmax'` is NOT remapped into the current closed set — it is a
 *   legacy parameter and must not be disguised as a current member;
 * - a gdt item's `gdtType` maps ASME spellings to ISO/GB names;
 * - a dimension with the legacy `theoreticalExact:true` flag gets
 *   `dimType:'theoreticallyExactDimension'` (the flag is kept for diagnostics).
 *
 * @param raw - one item parsed from external data.
 * @returns the migrated item, or `undefined` when the entry is not an object.
 */
export function migratePmiItem(raw: unknown): PmiItem | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const o = raw as Record<string, unknown>
  const kind = normalizePmiKind(o.kind, hasPlacement(o))
  if (o.kind === 'note' && kind === 'generalNote') {
    const text = typeof o.text === 'string' ? o.text : ''
    return { kind: 'generalNote', items: [{ text }] } satisfies PmiGeneralNote
  }
  if (o.kind === 'note' && kind === 'localNote') {
    return { ...(o as unknown as Omit<PmiLocalNote, 'kind'>), kind: 'localNote' }
  }
  if (o.kind === 'surfaceFinish') {
    const { kind: _drop, textureDirection, method, ...rest } = o as Record<string, unknown> & {
      textureDirection?: unknown; method?: unknown
    }
    const migrated: Record<string, unknown> = { ...rest, kind }
    if (textureDirection !== undefined) migrated.lay = textureDirection
    if (method !== undefined) migrated.productionMethod = method
    return migrated as unknown as PmiItem
  }
  if (kind === 'gdt' && typeof o.gdtType === 'string') {
    const mapped = GDT_ALIASES[o.gdtType]
    if (mapped !== undefined) return { ...o, kind, gdtType: mapped } as PmiItem
  }
  if (kind === 'dimension' && o.theoreticalExact === true) {
    return { ...o, kind, dimType: 'theoreticallyExactDimension' } as PmiItem
  }
  return { ...o, kind } as PmiItem
}

/**
 * 把一个外部来的 PMI 集归一到当前类型（逐条过 `migratePmiItem`）。
 *
 * @param raw - the parsed PMI set, as it arrived from outside faijs.
 * @returns a new set whose `kind` literals are all current; `meta` untouched.
 * @throws when `items` is not an array — a malformed foreign set is a caller bug, and
 *   returning it unmigrated would hand legacy `kind` literals to code that no longer
 *   accepts them.
 */
export function migratePmiSet(raw: PmiSetInput): PmiSet {
  if (!raw || !Array.isArray(raw.items)) {
    throw new FaijsError("E_PMI_SET_BAD_ITEMS", 'migratePmiSet: `items` must be an array (malformed foreign PMI set)', { hint: 'PMI 集合的 items 必须是数组（PMI 数据格式有误）。' })
  }
  const items: PmiItem[] = []
  for (const it of raw.items) {
    const migrated = migratePmiItem(it)
    if (migrated !== undefined) items.push(migrated)
  }
  return { items, meta: raw.meta }
}
