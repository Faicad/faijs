/**
 * 拓扑基准专用装配：显式注册 OCCT 并让它成为默认 BREP 引擎。
 *
 * 不使用 bench/setup-perf.ts（那套只注册 brepkit，面向端侧 perf 探针）；
 * 拓扑 journal / dressup 基准必须跑在真实 OCCT 上，并在 bench 首行断言当前
 * 默认引擎 id 为 `occt`，防止静默跑错引擎导致数据作废。
 */
import { initOcctWasm } from '../src/occt-kernel/occtKernel'
import { registerOcctBrepEngine } from '../src/brep/engine/adapters/occt'

await initOcctWasm()
await registerOcctBrepEngine()