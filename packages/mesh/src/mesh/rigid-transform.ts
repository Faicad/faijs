/**
 * Rigid transform application (historical entry; implementation lives in `shape/rigid-transform`).
 *
 * 刚体变换是「三角载荷上的纯数据运算」，装配回放（`cad-runtime/direct-executor`）与
 * mesh 面 op 必须共用同一份公式，所以唯一实现在 `src/shape/rigid-transform.ts`，
 * 本文件只保留历史名字转发（一个事实一个家）。
 *
 * Ownership (engine-library-contract.md §10.1): constraint solving lives in the
 * library (api/assembly); applying the solved transform to member geometry is
 * done by the engine during replay (F2: libraries must not query/mutate the DAG).
 */

export { applyTransform } from '@faicad/faijs/shape/rigid-transform'