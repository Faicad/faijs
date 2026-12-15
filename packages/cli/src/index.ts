/**
 * `@faicad/faijs-cli` — 装配型 CLI：一条 `faijs` 命令看见所有积木。
 *
 * 为什么单独一个包（方案 2026-12-15-api-split-brep-mesh 之后的分层）：
 * core 是所有人的底座（mesh / gears / sheetmetal / fasteners 都单向依赖它），
 * 让它反过来 `import` 下游包等于把刚拆掉的环装回去。所以「谁认识所有人」这件事
 * 只能发生在**叶子**：本包依赖全部下游，core 一个都不认识。
 *
 * core 侧只开了一条缝：`cliMain(argv, libs, ports)` / `cliRun(..., { ports })`
 * （`node-host/cli.ts` 的 `withExtraPorts`）。网格面的 `csg` / `sdf` /
 * `meshNamespace` 从这里进来 —— 传了才有 `cad_mesh`，不传就是纯 BREP CLI。
 *
 * 脚本面可见的绑定：`cad`（内核内置）、`cad_mesh`（经 ports 注入）、
 * `gears` / `sheetmetal` / `fasteners`（经 libs 注入）。**cam 故意不在内**：
 * 它还在测试阶段，未达到随 CLI 发布的成熟度。
 *
 * @example
 * // part.fai.js
 * let b = cad.box(40, 20, 4, { align: 'min' })
 * let g = gears.spurGear({ module: 2, teeth_number: 24, width: 8 })
 * let u = cad.union(b, g)
 * let m = cad_mesh.fromBrep(u)
 *
 * @example
 * // shell：faijs run part.fai.js --out part.step
 */

import type { HostPorts } from '@faicad/faijs/cad-runtime/ports'
import type { LibNamespace } from '@faicad/faijs/runtime-state'
import { cliMain } from '@faicad/faijs/node'
import { createNodeMeshPorts } from '@faicad/faijs-mesh/node'
import * as gears from '@faicad/faijs-gears'
import * as sheetmetal from '@faicad/sheetmetal'
import * as fasteners from '@faicad/faijs-fasteners'

/** 脚本面绑定的库名（顺序即 `createAssembledLibs()` 的键序）。 */
export const LIB_BINDINGS = ['gears', 'sheetmetal', 'fasteners'] as const

/** `createAssembledLibs()` 的返回类型。 */
export type AssembledLibs = Record<string, LibNamespace>

/**
 * 装配脚本面的第三方库绑定。
 *
 * 每个库都是纯函数命名空间（没有 dual-op），`registerLib` 的 `autoLift` 推断为
 * true —— 库返回的内核句柄在边界自动装成 `Shape`，脚本侧可以直接和 `cad.*`
 * 的结果一起进布尔运算。
 *
 * @returns `{ gears, sheetmetal, fasteners }`，值即各包的模块命名空间。
 */
export function createAssembledLibs(): AssembledLibs {
  return {
    gears: gears as unknown as LibNamespace,
    sheetmetal: sheetmetal as unknown as LibNamespace,
    fasteners: fasteners as unknown as LibNamespace,
  }
}

/**
 * 装配宿主额外端口（网格面）。
 *
 * 只取 `@faicad/faijs-mesh/node` 的三项（`csg` / `sdf` / `meshNamespace`）；
 * 其余端口（events / assets / fonts / libLoader）由 core 的 `createNodePorts()`
 * 提供，CLI 侧的两个 loader 始终压住宿主传进来的同名字段。
 *
 * @returns 可整体传给 `cliMain(argv, libs, ports)` 的部分端口。
 */
export function createAssembledPorts(): Partial<HostPorts> {
  return createNodeMeshPorts() as Partial<HostPorts>
}

/**
 * 跑 CLI（`bin` 与测试共用同一入口）。
 *
 * @param argv - 进程参数（`process.argv` 形态，含 node 与脚本两项）。
 * @returns 进程退出码（0 = 成功）。
 */
export async function runFaijsCli(argv: string[]): Promise<number> {
  return cliMain(argv, createAssembledLibs(), createAssembledPorts())
}