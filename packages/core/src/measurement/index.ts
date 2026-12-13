/**
 * `measurement/` — 测量数据层（K 层：经 `BrepEngineApi` 问内核，但无任何平台 API）。
 *
 * 为什么单独成层：名册要同时给 Node CLI、浏览器工具层和小程序 worker 用。
 * 它只依赖 `TerminalShape` / `BrepHandle` / `BrepEngineApi` 的**类型**，没有
 * `node:*`、没有 wasm 装载器，所以可以进 `env-agnostic` 共享面。
 *
 * 历史位置是 `node-host/measure-roster.ts`；那里保留一层 re-export，等外部调用方
 * 都改到 `measurement/` 后再删（P2 迁移，2026-12-13）。
 */

export { measureTerminals, formatMeasurementRoster } from './measure-roster'
export type { PartMeasurement, MeasurementSource } from './measure-roster'
