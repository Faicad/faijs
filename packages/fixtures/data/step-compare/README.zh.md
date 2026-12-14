# step-compare 金标准夹具

[English](README.md) | 中文

本目录是 STEP 验收协议（L1/L2/L3）的回归基准。两个文件是同一零件的两种表达：

| 文件 | 角色 | 说明 |
|:--|:--|:--|
| `power-supply-clamp.reference.step` | 参考件（A） | 逆向目标件，含全局平移（世界系，包围盒中心距原点约 5.7 × 10³ mm），用来压测大坐标路径。 |
| `power-supply-clamp.rebuilt.step` | 重建件（B） | 由 faijs 参数化脚本重建（C 形主 strip + 左右耳片 + scoop/spot/stadium 切割），经 `unifySameDomain` 收面。 |

两件的 STEP 由不同内核写出（参考件为原始 CAD 导出，重建件为 OCCT 导出），因此是“语义等价但字节不同”的真实样本。
`.gitattributes` 把 `*.step` 标为二进制，禁止 byte-diff；只允许几何比较。

## 来源与可公开性

参考件来自用户提供的工作区文件。入库前需确认它可随 Apache-2.0 仓库公开；若不可公开，应替换为脱敏副本或移出仓库。**未获确认前不要 push 到远端。**

## L1 金标准（官方 compareStepFiles / compareStepBuffers）

下表为 2026-12-13 在 `@faicad/faijs` core（occt-wasm 5.24.1）上实测值，默认容差
（linear 1e-4 mm、volume 1e-4 = 0.01%、boolean 1e-3 mm³、非严格拓扑）。
任何一维显著偏离都说明实现或内核发生了变化，应先查原因再改测试期望。

| 维度 | 参考件 A | 重建件 B | 差值 | 判定 |
|:--|:--|:--|:--|:--|
| bbox max diff | — | — | 3.822e-5 mm | MATCH |
| volume | 11262.015923 mm³ | 11262.010071 mm³ | 5.852e-3 mm³（0.000052%） | MATCH |
| center of mass max diff | — | — | 4.083e-5 mm | MATCH |
| faces | 28 | 28 | 0 | — |
| edges | 80 | 82 | +2 | 非严格口径不判败 |
| vertices | 52 | 54 | +2 | 非严格口径不判败 |
| solids | 1 | 1 | 0 | MATCH（非严格口径唯一拓扑门） |
| boolean A−B / B−A | 0 / 0 | — | status `unavailable` | 门跳过，审计通道 `degenerate-tangent` |
| 总判定 | | | | **EQUIVALENT** |

要点：

- 布尔门是**退化相切**几何：整体 cut 与逐成员 cut 都退化，官方协议显式标
  `status: 'unavailable'` 并跳过该门，不伪造数值。这是夹具的核心价值之一——
  压测“证据缺失时不得假值”的分支。
- 非严格拓扑门只比 solid 数（1 = 1）；edge/vertex 的 +2/+2 是 `union` +
  `unifySameDomain` 在鼻锥-矩形段切线过渡区留下的切点残留，属于**应当被 L3 定位**
  的差异，而不是 L1 的失败项。

## L2 金标准（截面线框 diff）

见 `section-wireframe-snapshot.json`（由 E3 工具生成，随 E3 一并提交）：
z=0 与 z=2.3 两个平面的截面线框，两件应当 0 处多余元素。

## 复现方式

回归测试直接以本目录为输入（见 `packages/core/test/step/`），也可用 CLI：

```bash
npm run build -w @faicad/faijs
node packages/core/dist/node-host/cli.js compare \
  packages/fixtures/data/step-compare/power-supply-clamp.reference.step \
  packages/fixtures/data/step-compare/power-supply-clamp.rebuilt.step
```
