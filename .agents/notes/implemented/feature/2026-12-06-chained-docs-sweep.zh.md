# Agent Note: 链式优先的 AI 可见面文档清扫（P3）

Status: implemented

[English](2026-12-06-chained-docs-sweep.md) | 中文

## Problem

P1（expandChains + check() 链式警告）与 P2（Shape 方法面）让链式建模可执行、可寻址，但所有 AI 可见面仍在示范拆分/函数式形态：sketch-contract §6 把"一条语句一次调用"当可见性契约（且带着过时说法"元数据只报第一个调用"——语句位链整条零登记）；language-design 的语句语法表（§2.3）没有语句位链的产生式、映射表（§3.1）没有对应行、§8 走查还在写 `cad.drill(part0, …)` / `cad.union(part3, part5)`；8 个方法面 verb 自己的 op JSDoc 示例全是函数式。另外 ops 手册（docs/ops-api-inventory.md）已静默漂移：`beginSketch`（2026-12-05）没有章节，1dd6e01 的六个查询 op（`bounds3D` / `faceCount` / `edgeCount` / `vertexCount` / `isSolid` / `shapeType`）从未在 `DERIVED_GROUP` 归类，`npm run gen-ops-api-inventory` 直接拒跑——重生成门禁没接进 CI，两个提交之后手册都没再生成过。

## Decision

按方案的迁移纪律（同一能力只示范链式一种形态；函数式签名留在 API 参考表）做文档清扫：

- **sketch-contract §6**：解除"一条语句一次调用"契约——草图链是默认惯用法，语句位链**零登记**（连第一个调用也不记录），`check` 逐行警告（`chained statement (line N): metadata invisible; UI hosts should expandChains`），需要逐步节点的宿主先调 `expandChains(code)`；拆分形态仍每语句登记一个节点。§6 导语的英文侧同时重写（原先是中文草稿）。
- **language-design**：§2.3 补语句位链产生式（链头 = 命名空间调用或变量，一个及以上方法环节）；§3.1 补映射行（"整条没有映射行"——零登记、警告、expandChains）；§8 走查链式化（`part0.hole({ at: cad.faceCenter(part0), radius: 2.5 })`、`part3.join(part5)`）。
- **8 verb @example 清扫**：verb 自己的 op JSDoc 示例改写为方法面链式——`part0.fillet(...)` / `part0.chamfer(...)` / `part0.cut(...)` / `part0.join(...)` / `part0.intersect(...)` / `part0.shell(...)`（subtract → `cut`、fuse → `join`，网格链示例一并改）。
- **beginSketch 独立手册章节**（`@group 创建`）：作为入口契约，带一条链式示例；金样例（带孔板 `.extrude(10)`、slot sites、`as:'wire'` 扫掠脊柱、游标画笔 + `close()`）与 13 条逐图元示例链式化后**留在 sketch 章**——两个手册生成器共读该 JSDoc，而 skill-docs 生成器只读 `sketch/op.ts`（`beginSketch` 是普通函数，不是 defineOp 调用点），示例只放 beginSketch 章会从 AI 提示词手册里消失。对象式 `cad.sketch` 参考收尾 sketch 章（builder 参数参考在 sketch-contract §6）。
- **手册重生成**：`DERIVED_GROUP` 补 1dd6e01 的六个查询 op（查询组）；`docs/ops-api-inventory.md` / `.zh.md` / i18n 记录重生成——`npm run check-ops-api-inventory` 报 in sync。

## Alternatives considered

- **双形态并列示范（"等价形态"附注）。** 否决：AI 会模仿出混合风格；裁决是同一能力只示范一种形态，函数式签名保留在 API 参考表。
- **把 `check-ops-api-inventory` 接进 CI。** 当时作为基建决定移出 P3——同日完成：2026-10-08 的停用裁定（DEC-8）被用户裁定推翻，`--check` 回到 `npm run doc-sync` 链首（一处改动覆盖 ci.yml / ci.ps1 / ci.sh——三条流水线的文档步都是 `npm run doc-sync`）。本次修掉的漂移（beginSketch 缺章、六 op 未归类）正是那个门禁在 1dd6e01 当天就能拦下的。
- **逐图元 builder 示例整体迁出 sketch 章、只放 beginSketch 章。** 冒烟后否决：skill-docs 生成器只读 `sketch/op.ts`（它只扫 defineOp 调用点，`beginSketch` 是普通函数），示例只放 beginSketch 章会从 AI 提示词手册里消失。示例链式化后留在 sketch 章。

## Consequences

- AI 可见面（手册章节、走查、op JSDoc 示例）只示范链式惯用法；AI 读一遍手册就能写对链式代码。
- ops 手册现在覆盖 `beginSketch` 与六个查询 op；sketch 章承载链式化后的金样例/逐图元示例与对象式参考，beginSketch 章是入口契约。
- 手册检查门禁已接回门禁链（同日门禁接线提交）：`--check` 跑在 `npm run doc-sync` 链首，覆盖三条 CI 流水线。
- 双语文档对内的代码块必须逐字一致（pairing 检查拒绝分叉的 fence）——§2.3 语法表注释两侧都保持英文。
