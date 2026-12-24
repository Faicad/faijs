/**
 * engine/adapters/brepkit — brepkit BREP 引擎适配器（对照 adapters/occt.ts 形态）
 *
 * @deprecated brepkit is kept only for backward compatibility; new code should
 * target `occt` or `smlib`. Existing registrations continue to work unchanged.
 *
 * 把 createBrepkitPrimitives 包装为 BrepEngine 注册进注册表。业务层只经注册表取
 * 引擎，不直接 import brepkit 初始化函数——引擎本体可整体替换（换适配器即换引擎）。
 *
 * 小程序装配顺序（§6.1）：Worker 启动时先 setBrepkitWasmInitFn + 本函数注册，
 * ensureOcctDefaultEngine 的动态 import('occt-wasm') 永不触发。
 */

import {
  registerBrepEngine, isBrepEngineRegistered, hasBrepEngine,
  type BrepEngine,
} from '../registry'
import type { AssertSatisfiesBrepEngineApi } from '../primitives'
import { createBrepkitPrimitives,  type BrepkitPrimitives } from '../../../brepkit-kernel/brepkitKernel'

/**
 * brepkit 引擎注册 id。
 *
 * @deprecated 仅兼容保留；新代码请使用 `occt` / `smlib`。
 */
export const BREPKIT_BREP_ENGINE_ID = 'brepkit'

/**
 * 装配 brepkit BREP 引擎（宿主启动时调用一次，幂等）。
 *
 * 预初始化 createBrepkitPrimitives()：wasm 装载完成后立即注册——注册返回后
 * provider 直接返回就绪实例。幂等：已注册则跳过。
 *
 * 引擎能做什么由实现本身决定（`createBrepkitPrimitives` 的方法面），没有能力声明表：
 * 面演化三员（fuse/cut/fillet）在 `brep/engine/native-history.ts` 按引擎 id 记录，
 * 其余 `*WithHistory` 在 brepkit 内核里是 `unsupported(...)` 桩 —— 依赖它们的 op 走
 * 裸方法轨或由 `engines: ['occt']` 在装配前拒绝，绝无"声明了却跑不动"。
 */
export async function registerBrepkitBrepEngine(): Promise<void> {
  const primitives = await createBrepkitPrimitives()
  if (isBrepEngineRegistered(BREPKIT_BREP_ENGINE_ID)) return
  registerBrepEngine(BREPKIT_BREP_ENGINE_ID, async (): Promise<BrepEngine> => ({
    id: BREPKIT_BREP_ENGINE_ID,
    primitives,
  }))
}

/** 已注册任何 BREP 引擎则 no-op；否则注册 brepkit（可作为宿主的显式缺省装配点）。 */
export async function ensureBrepkitDefaultEngine(): Promise<void> {
  if (hasBrepEngine()) return
  await registerBrepkitBrepEngine()
}

// ── 网格实体后端（方案 2026-10-01 §3.3） ──


// §7.8 编译期完整性守卫：brepkit 原语集合必须满足 BrepEngineApi。
// 实现缺方法或签名不兼容 → tsc 在此报错列出缺失（与 occt 适配器同守卫）。
type _AssertBrepkitApi = AssertSatisfiesBrepEngineApi<BrepkitPrimitives>
void (undefined as _AssertBrepkitApi | undefined)
