/**
 * Shape topoJournal read/write helpers (single process-local attach point).
 */
import type { TopoJournal } from './types'
import { createNoTrackingJournal } from './overlay-journal'
import { getRuntimeState } from '../../runtime-state'

/**
 *  Reads a shape's topology journal (undefined for untracked/mesh shapes).
 * @param shape - shape value.
 * @returns TopoJournal | undefined
 */
export function journalOfShape(shape: object | undefined | null): TopoJournal | undefined {
  if (!shape || typeof shape !== 'object') return undefined
  return getRuntimeState().slots.get(shape)?.topoJournal
}

/**
 *  Attaches/replaces a shape's topology journal.
 * @param shape - shape value.
 * @param journal - journal value.
 */
export function setJournalOfShape(shape: object, journal: TopoJournal | undefined): void {
  const state = getRuntimeState()
  const slot = state.slots.get(shape) ?? {}
  if (journal === undefined) delete slot.topoJournal
  else slot.topoJournal = journal
  state.slots.set(shape, slot)
}

/**
 * Attaches an explicit empty no-tracking journal (no parent, no lastOp) to a shape.
 * Every untracked / undecidable output must go through this single helper so
 * `journalOfShape(shape)?.noTracking === true` holds uniformly.
 * @param shape - shape value.
 */
export function setUntrackedJournal(shape: object): void {
  setJournalOfShape(shape, createNoTrackingJournal())
}

/**
 *  Returns the shape's journal or a fresh no-tracking journal.
 * @param shape - shape value.
 * @returns TopoJournal
 */
export function journalOrNoTracking(shape: object | undefined | null): TopoJournal {
  return journalOfShape(shape) ?? createNoTrackingJournal()
}

/**
 *  Extracts the journal attached to a geometry product; non-shapes yield undefined.
 * @param value - value value.
 * @returns TopoJournal | undefined
 */
export function journalOfProduct(value: unknown): TopoJournal | undefined {
  if (!value || typeof value !== 'object') return undefined
  return journalOfShape(value)
}