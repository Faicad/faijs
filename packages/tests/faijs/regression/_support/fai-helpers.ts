/**
 * FAI-1～FAI-9 回归测试公共辅助（Node / OCCT 通道）。
 *
 * 证据来源：faijs-step/docs/2026-12-31-faijs-surface-partial-and-wire-on-improvements.md
 * 所有测试通过 @faicad/faijs/node 的一等 executeScript / compareStepFiles 入口复现，
 * 与下游 faijs-step 逆向管线使用同一套 Host 装配与测量口径。
 */
import { executeScript } from '@faicad/faijs/node'
import { getBrepApi } from '@faicad/faijs/brep/handle-bridge'
import { brepOf } from '@faicad/faijs/shape'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
export type FaiRunResult = Awaited<ReturnType<typeof executeScript>>
export type FaiRunOptions = NonNullable<Parameters<typeof executeScript>[1]>

export async function runFai(code: string, opts: FaiRunOptions = {}): Promise<FaiRunResult> {
  return executeScript(code, { measure: true, includeOutputs: true, ...opts })
}

export function activeText(res: FaiRunResult, name: string): string {
  const v = res.activeValues?.get(name)
  return typeof v === 'string' ? v : ''
}

export function activeValue<T = unknown>(res: FaiRunResult, name: string): T {
  return res.activeValues?.get(name) as T
}

export function measured(res: FaiRunResult, name: string): NonNullable<FaiRunResult['measurements']>[number]['values'] | null {
  return res.measurements?.find((m) => m.name === name)?.values ?? null
}

export function strictFailures(res: FaiRunResult): string[] {
  return (res.diagnosticEntries ?? [])
    .filter((e) => e.severity === 'warn' || String(e.code ?? '').startsWith('E_'))
    .map((e) => String(e.code ?? ''))
}

export interface TempStep {
  dir: string
  path: string
  cleanup: () => void
}

/** 把 STEP 文本写到隔离临时目录，返回可直接传给 cad.import_step({ path }) 的 POSIX 路径。 */
export function writeTempStep(text: string, label = 'step'): TempStep {
  const dir = mkdtempSync(join(tmpdir(), `faijs-fai-${label}-`))
  const file = join(dir, `${label}.step`)
  writeFileSync(file, text, 'utf8')
  return {
    dir,
    path: file.replace(/\\/g, '/'),
    cleanup: () => { try { rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ } },
  }
}

export function assertNoFail(res: FaiRunResult, label: string): void {
  if (res.failedAt) throw new Error(`${label}: failedAt=${JSON.stringify(res.failedAt)}`)
}

export interface FaceDetail {
  surfaceType?: string
  area?: number
  params?: Record<string, unknown>
  samples?: { paramsU?: number[]; paramsV?: number[] }
  uvBounds?: { uMin: number; uMax: number; vMin: number; vMax: number }
  nativeUvBounds?: { uMin: number; uMax: number; vMin: number; vMax: number }
  bsplineUvDomain?: { uMin: number; uMax: number; vMin: number; vMax: number }
}

/** 回归 fixture 的 POSIX 绝对路径（供 cad.import_step({ path }) 使用）。 */
export function fixturePath(name: string): string {
  return fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)).replace(/\\/g, '/')
}

/** 直接经内核 getSurfaceArea 读取独立 face shape 的面积（不受 measurements 管线覆盖限制）。 */
export function surfaceAreaOf(res: FaiRunResult, name: string): number | undefined {
  const shape = activeValue(res, name)
  if (!shape || typeof shape !== 'object') return undefined
  const h = brepOf(shape as never)
  return h === undefined ? undefined : getBrepApi().getSurfaceArea(h as never)
}

export function faceDetailsOf(res: FaiRunResult, name = 'faces'): FaceDetail[] {
  const v = activeValue<unknown>(res, name)
  return Array.isArray(v) ? (v as FaceDetail[]) : []
}
