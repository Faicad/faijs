/**
 * meshdata/weld — 顶点焊接（历史入口，实现已归并到 `shape/weld`）。
 *
 * 焊接是「三角缓冲的纯数据规整」，BREP 侧（`api/sweep.ts` 的环焊接）与 mesh 侧
 * （`mesh/reconcile.ts`、`boolean/csg-core.ts`）必须共用同一份量化算法，否则三份
 * 实现会各自漂移。故唯一实现在 `src/shape/weld.ts`，本文件只保留历史名字转发。
 */

export { weldByPosition as weldMesh, type WeldedMesh as MeshData } from '@faicad/faijs/shape/weld'