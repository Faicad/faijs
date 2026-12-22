# Bug: pattern（circular/linear/rectangular）在大份数下耗尽 wasm 内存（`fuseAll` 一次性融合全部副本）

English | [中文](2026-12-22-circular-pattern-fuseall-oom.zh.md)

> 状态：**已修复（2026-12-23）**——分组分层归并已落地到全部活跃 fuse 出口，count=76 复现段转绿（203s OOM → 13.0s 成功）。回归用例见 §5，修法见 §6。

| 字段 | 内容 |
|---|---|
| 严重度 | High（现实齿数/阵列规模直接不可用，且以原始 wasm 文案失败、白跑数分钟） |
| 组件 | `packages/core/src/api/replicate.ts`（circularPattern / rectangularPattern）、`api/pattern.ts`（linearPattern）、`api/pattern-object.ts`（sites 模式）；TS 库桥 `api/brep-operations/patternFns.ts`；`occt-kernel/occt-primitives.ts#gridPattern`；新增 `brep/fuse-groups.ts` |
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

| count | 修复前 | 体积 (mm³) | 面数 | solids | 修复前耗时 | 修复后耗时 |
|---|---|---|---|---|---|---|
| 原件 | OK | 2102.0935 | 10 | 1 | 0.32s | 0.31s |
| 8 | OK | 9621.2015 | 130 | 1 | 0.76s | 0.65s |
| 16 | OK | 18214.4678 | 386 | 1 | 1.46s | 1.32s |
| 56 | OK | 61144.79027514346 | 3548 | 1 | 115s | **8.2s** |
| 64 | OK | 69702.71496007446 | 4556 | 1 | 147s | **9.5s** |
| **76** | **失败** | — | — | — | **203s → OOM** | **13.0s / 81636.02973422987 mm³ / 6308 面 / 1 solid** |
| 120 | 未测 | — | — | — | — | **31.3s / 与 76 同几何（整周已被 76 份覆盖）** |

修复后 56/64 的体积与修复前**逐位一致**（相对差 ≤ 2e-14），面数/solids 相同——归并顺序没有改变几何结果，只改变了资源占用。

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

**脚本面的活跃路径并不在 `patternFns.ts`**，而在手写的 API op（`api-namespace.ts` 以 spread 覆盖生成版）：

```ts ignore-check
// api/replicate.ts（circularPattern，:204）
let resultSolid: BrepHandle
try {
  resultSolid = kernel.fuseAll(raw)   // raw = kernel.circularPattern(...) 拆出的 N 个副本句柄
} finally {
  for (const c of raw) kernel.release(c)
}
```

同构的还有 `api/replicate.ts#rectangularPattern`（:337，`kernel.fuseAll(copies)`）、`api/pattern.ts#linearPatternBrep`（:71）、`api/pattern-object.ts` sites 模式（:433），以及 TS 库桥 `api/brep-operations/patternFns.ts#fuseReplicas`。也就是**副本数即 BOP 输入数**，内存/时间随 N（以及单件面数）超线性增长，没有分批、没有增量归并，也没有资源上限或提前拒绝。到临界点后 wasm 线性内存无法再增长，OCCT 侧 abort，经内核适配层抛成裸文案。

> 诊断留档：最初把修复落在 `patternFns.ts`（该文件确是同类缺陷），但复现段仍 OOM——排查后发现 DSL 走的是 `replicate.ts` 等手写 op，`patternFns.ts` 只是生成桥的一条并行路径。教训是改 fuse 出口要按**实际注册路径**逐一核对，不能只看同名实现。

## 5. 复现（回归用例，已落库）

用例文件：`packages/core/test/api/pattern-fuseall-oom/pattern-fuseall-oom-regression.test.ts`（夹具 `fixtures/063-pad-head.fai.js` = 063 转换产物的自包含头部）。

常驻段（约 2.5s，无需环境变量）：真实 Pad 在 count=8/16 的 solid 数与体积基线，防止后续修复把几何改坏。

复现段（需显式开启）：

```bash
cd packages/core
FAIJS_RUN_PATTERN_OOM_REPRO=1 npx vitest run test/api/pattern-fuseall-oom/pattern-fuseall-oom-regression.test.ts
# 修复前：1 failed / 3 passed，失败信息即
# "[faijs/op] <anon>: OUT_OF_MEMORY: fuseAll: out of memory: the WebAssembly memory could not grow"
# 修复后（2026-12-23）：4 passed / 0 failed；count=76 用时 13.4s（含整套 3 个小例），
# 断言：成功 + 恰 1 solid + 体积落在 [count=16 基线, 76×原件体积] 区间。
```

设计说明：`it.failing` 已在 vitest 4 移除，因此复现段用 `describe.skipIf(!process.env.FAIJS_RUN_PATTERN_OOM_REPRO)` 门控——既保留「一键复现」，又避免默认套件付出不必要的 wasm 内存压力；同时用常驻小份数段保证日常 CI 仍有语义保护。修复后单次 13s，若愿意也可去掉门控纳入默认套件（暂保持门控，避免 CI 抖动）。

## 6. 处理

### 6.1 已实现（2026-12-23）

新增 `packages/core/src/brep/fuse-groups.ts`：`fuseAllInGroups(kernel, shapes, groupSize = FUSE_GROUP_SIZE = 16)`——每 16 个相邻输入一组做组内 `fuseAll`，组结果作为下一级输入重复该过程，直到只剩一组。任意一次 BOP 参数 ≤ 16，峰值内存由 O(N) 降到 O(k)。

```ts ignore-check
export function fuseAllInGroups<H>(kernel, shapes, groupSize): H {
  let level = shapes
  let owned = false                       // 只有本函数创建的中间句柄可安全释放
  while (level.length > groupSize) {
    const next = []
    for (let i = 0; i < level.length; i += groupSize) {
      const slice = level.slice(i, i + groupSize)
      next.push(kernel.fuseAll(slice))
      if (owned) for (const h of slice) kernel.release(h)
    }
    level = next
    owned = true
  }
  return kernel.fuseAll(level)
}
```

所有权约定：**不释放调用方传入的 `shapes`**（与直接 `kernel.fuseAll(shapes)` 语义一致），只释放函数内部产生的组结果。

落地的出口（全部活跃路径 + 引擎内部一处）：

| 位置 | 说明 |
|---|---|
| `api/replicate.ts#circularPattern` / `#rectangularPattern` | 脚本面主路径（本次 OOM 的实际位置） |
| `api/pattern.ts#linearPatternBrep` | 脚本面 linearPattern |
| `api/pattern-object.ts` sites 模式 | `pattern rule` 对象 `.fuse()` |
| `api/brep-operations/patternFns.ts` | TS 库桥（`generated/operations.ts` 指向它） |
| `occt-kernel/occt-primitives.ts#gridPattern` | 引擎内部原本一次 `fuseAll(all)`（N = countX×countY） |

`shapes.length ≤ groupSize` 时退化为原单次调用，行为不变（这是小份数基线保持逐位一致的原因）。

### 6.2 仍未做（建议另开 ticket）

1. **结构化错误码**：超限时抛 `E_PATTERN_FUSE_LIMIT` 之类的可判读 code，而不是让 wasm 文案透出（宿主与 Agent 都需要 code）。分组归并把临界点推高了很多，但「无限份数」仍不成立。
2. **失败前快速拒绝**：`count × 估算面数` 超过阈值时直接拒绝并提示用户降份数/分批，避免长耗时后才失败。
3. **文档**：在脚本面 `circularPattern/linearPattern/gridPattern` 的 JSDoc 写明当前可行的份数量级与内存依赖，供转换器等下游规避。
4. **同类风险复核**：`api/boolean.ts` 的多输入 `union`（`kernel.fuseAll(handles)`，:273/:449）是同一种「一次成型」形态，份数极大时有相同风险，本次未改动，建议单独评估。

## 7. 附注

- `gridPattern` 已一并处理（occt 适配器内部改为分组归并）；`smlib`/`brepkit` 的 `gridPattern` 返回 compound、不在 JS 侧 fuse，暂无同类风险。
- 063 的转换产物 `Body.fai.js` 本身忠实反映了 FreeCAD 的原始参数（76 齿），转换器无需改；这是内核容量问题，不是转换缺陷。
