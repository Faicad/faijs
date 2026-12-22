# Bug: pattern（circular/linear/rectangular）在大份数下耗尽 wasm 内存（`fuseAll` 一次性融合全部副本）

English | [中文](2026-12-22-circular-pattern-fuseall-oom.zh.md)

> 状态：**待处理**（真实零件触发，非测试域问题；回归用例已落地，见 §5）

| 字段 | 内容 |
|---|---|
| 严重度 | High（现实齿数/阵列规模直接不可用，且以原始 wasm 文案失败、白跑数分钟） |
| 组件 | `packages/core/src/api/brep-operations/patternFns.ts`（`fuseReplicas` / `linearPatternBrep` / `rectangularPatternBrep`）；底层 `occt-kernel` 的 `fuseAll` |
| 标签 | `core`, `pattern`, `boolean`, `memory`, `wasm` |
| 发现时机 | 2026-12-22 faijs-freecad 库件批处理（library 语料 063 齿轮） |
| 版本 | faijs core 0.52.1（本地开发版）；npm 已发布版同为 0.51.x 系列 |

---

## 1. 现象

脚本面调用 `cad.circularPattern(shape, axis, count, angleStep, center)`，当 `count × 单件复杂度` 足够大时执行失败，错误信息是裸的 wasm 内存文案，而不是可判读的错误码：

```
[faijs/op] <anon>: OUT_OF_MEMORY: fuseAll: out of memory: the WebAssembly memory could not grow
```

失败前会白跑几分钟并持续抬高内存，最终宿主侧可能直接打印 `Aborted(OOM)`。在 faijs-freecad 的宿主里同一失败曾表现为 `BOOLEAN_FAILED: fuseAll: unreachable`（同一根因的不同表面）。

## 2. 证据与测量（真实 063 齿轮 Pad）

触发件为 faijs-freecad `fixtures/library` 的 063：齿轮 Pad（单一 tooth 拉伸体，10 个面，根部汇于旋转轴、幅角≈步距因此相邻副本大幅重叠），参数逐字来自其转换产物 `Body.fai.js`。用仓库自带的 vitest harness（`CadRuntime` + `registerOcctBrepEngine`）跑真实脚本头 + `cad.circularPattern(Pad, [0,1,-1.11e-16], n, 0.08267349088394192, [0,0,0])`：

| count | 结果 | 体积 (mm³) | 面数 | solids | 耗时 |
|---|---|---|---|---|---|
| 原件 | OK | 2102.0935 | 10 | 1 | 0.32s |
| 8 | OK | 9621.2015 | 130 | 1 | 0.76s |
| 16 | OK | 18214.4678 | 386 | 1 | 1.46s |
| 56 | OK | 61144.7903 | 3548 | 1 | 115s |
| 64 | OK | 69702.7150 | 4556 | 1 | 147s |
| **76** | **失败** | — | — | — | **203s → OOM** |

注意体积远小于 `count × 原件体积`（如 count=8 只有 4.6×），说明副本在根部大面积重叠——这正是「一次 fuse 全部副本」最坏的情形：BOP 需要同时持有所有工具的历史与相交关系。

## 3. 负向对照（排除「共面/相切退化」类几何原因）

同一份数规模下，简单几何完全正常，说明问题不是几何退化而是资源规模：

| 探针 | 结果 |
|---|---|
| 76 个相互贴合的单位立方体 `cad.linearPattern` | OK |
| 76 个互不相交、绕圆分布的圆柱 | OK |
| 76 份合成扇形（相邻轻微重叠） | OK，但耗时 383s |
| 真实 063 tooth，相邻两份 `cad.union` | OK |

## 4. 根因

`packages/core/src/api/brep-operations/patternFns.ts`：

```ts ignore-check
function fuseReplicas(kernel, copies: BrepHandle[]): BrepHandle {
  const fused = kernel.fuseAll(copies)   // :38 —— 一次性融合全部 N 份
  for (const c of copies) kernel.release(c)
  return fused
}
```

`circularPatternBrep`（:110-117）先 `kernel.circularPattern(...)` 生成全部 N 个副本句柄，再 `fuseReplicas`；`linearPatternBrep`（:53-）与 `rectangularPatternBrep`（:205-222，`kernel.fuseAll(copies)`）同构。也就是**副本数即 BOP 输入数**，内存/时间随 N（以及单件面数）超线性增长，没有分批、没有增量归并，也没有资源上限或提前拒绝。到临界点后 wasm 线性内存无法再增长，OCCT 侧 abort，经内核适配层抛成裸文案。

## 5. 复现（回归用例，已落库）

用例文件：`packages/core/test/api/pattern-fuseall-oom/pattern-fuseall-oom-regression.test.ts`（夹具 `fixtures/063-pad-head.fai.js` = 063 转换产物的自包含头部）。

常驻段（约 2.5s，无需环境变量）：真实 Pad 在 count=8/16 的 solid 数与体积基线，防止后续修复把几何改坏。

复现段（重，默认跳过，需显式开启）：

```bash
cd packages/core
FAIJS_RUN_PATTERN_OOM_REPRO=1 npx vitest run test/api/pattern-fuseall-oom/pattern-fuseall-oom-regression.test.ts
# 当前（未修复）结果：1 failed / 3 passed，失败信息即
# "[faijs/op] <anon>: OUT_OF_MEMORY: fuseAll: out of memory: the WebAssembly memory could not grow"
# 修复后该例应转绿（断言：成功 + 恰 1 solid + 体积落在 [count=16 基线, 76×原件体积] 区间）。
```

设计说明：`it.failing` 已在 vitest 4 移除，因此复现段用 `describe.skipIf(!process.env.FAIJS_RUN_PATTERN_OOM_REPRO)` 门控——既保留「一键复现」，又避免默认套件每次付出 ~200s 与 wasm 内存压力；同时用常驻小份数段保证日常 CI 仍有语义保护。

## 6. 建议处理（按性价比排序）

1. **分批归并**：`fuseReplicas` 改为有界批次（如每批 k=8~16 份）渐进 `fuseAll` 并释放已归并句柄，把峰值内存从 O(N) 降到 O(k)；这是治本且改动局部（只动 `patternFns.ts` 的三个出口）。
2. **显式资源契约**：为 pattern 增加可选 `maxFuseBatch` / 内存上限参数，超限时抛出带 `E_PATTERN_FUSE_LIMIT` 之类的**结构化错误码**，而不是让 wasm 文案透出（宿主与 Agent 都需要可判读的 code）。
3. **失败前快速拒绝**：`count × 估算面数` 超过阈值时直接拒绝并提示用户降份数或分批，避免「几分钟后才 OOM」的糟糕体验。
4. **文档**：在脚本面 `circularPattern/linearPattern/gridPattern` 的 JSDoc 中写明当前可行的份数量级与内存依赖，供转换器等下游规避。

## 7. 附注

- `gridPattern` 走 `kernel.gridPattern`（引擎内部实现），本次未测其大份数行为；若同样一次成型，建议一并复核。
- 063 的转换产物 `Body.fai.js` 本身忠实反映了 FreeCAD 的原始参数（76 齿），转换器无需改；这是内核容量问题，不是转换缺陷。
