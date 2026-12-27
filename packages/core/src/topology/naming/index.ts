/**
 *
 * 跨历史身份层：TopoRef（纯数据、写进 .faijs）+ RoleTable（运行期、不序列化）。
 * 解析方向固定为单向：TopoRef（稳定）→ 解析器 → 当前快照的序号 FaceId/EdgeId
 * 或活 BREP 句柄。绝不反向把序号当稳定身份存进脚本。
 */

export * from './types'
export * from './role-name'
export * from './lineage'
export * from './geom-hint'
export * from './geom-key'
export * from './score'
export * from './roles'
export * from './resolve-face'
export * from './resolve-edge'
export * from './resolve-vertex'
export * from './resolve-derived'
export * from './resolver'
export * from './ref-params'
export * from './capture-topo-ref'
export * from './build-naming'
export { migrateLegacyRefs } from './migrate'
export type { MigrateLegacyRefsOptions, MigrateLegacyRefsResult } from './migrate'
