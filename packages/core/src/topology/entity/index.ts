/**
 * topology/entity — 实体引用公开子路径入口。
 */

export type { EntityKind, EntityRef, EntityLocatorDTO, SelectorSpec } from './types'
export type { TopoErrorCode } from './errors'
export { entityRefOf, isEntityRef, sameEntityRef } from './ref'
export { resolveEntity } from '../evolution/resolve'
