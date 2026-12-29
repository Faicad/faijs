/**
 * Public topology journal exports.
 */
export type {
  FeatureOrigin,
  Role,
  TopoKey,
  TopoRef,
  TopoKeyKind,
  ExportedTopoKey,
  TrackedEntity,
  TopoJournal,
  JournalLastOp,
} from './types'
export {
  normalizeRole,
  sameRole,
  mapRoleOrigin,
  namedRole,
  indexedRole,
  instanceRole,
  adjacentRole,
  xsectRole,
  filletFaceRole,
  filletRimRole,
  incidentRole,
  encodeRole,
  decodeRole,
  exportTopoKey,
  importTopoKey,
} from './role'
export {
  renameOriginInSource,
  renameOriginInExportedRefs,
  bindShapeVariableName,
  shapeVariableNameOf,
  clearShapeExportNames,
  normalizeExportedOriginName,
  assertRuntimeOriginShape,
} from './origin'
export { hasRoleSupport } from './support-table'
export { journalOfShape } from './shape-journal'
export { topo } from './topo'
