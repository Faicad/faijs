/**
 * 兼容层：名册实现在 `../measurement/measure-roster`（2026-12-13 迁出 node-host）。
 *
 * 保留本文件是为了不让既有 `./node-host/measure-roster` 引用一次性断掉；
 * 新代码请直接引 `../measurement`。删本文件时把 `cli.ts` / `index.ts` 一起改到
 * `measurement/`。
 */

export { measureTerminals, formatMeasurementRoster } from '../measurement/measure-roster'
export type { PartMeasurement, MeasurementSource } from '../measurement/measure-roster'
