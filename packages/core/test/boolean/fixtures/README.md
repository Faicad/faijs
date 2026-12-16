# discs_union_order_blade —— 逐叶融合静默出错回归夹具

`discs_union_order_blade.fai.js` 是 `union-order-blade-regression.test.ts` 的输入，
来自 **真实零件**：`model3/discs.stl`（4 盘 2×2 阵列）的单盘参数化重建
`faijs-step/model3/discs_recon/out/discs_nurbs.fai.js`（10 叶盘，叶片为真曲线 NURBS
截面）。夹具只保留与缺陷直接相关的几何，自包含、无外部依赖。

## 夹具内容

| 件 | 来源（原文件行号） | 体积 (mm³) |
| --- | --- | --- |
| `plate` | 13 | 189.5504 |
| `rim` | 14 | 4.8661 |
| `hubSolid` | 15 | 0.5453 |
| `blade6` | 329-379 | 0.519156 |
| `blade7` | 381-431 | 0.575214 |
| `blade9` | 485-535 | 0.550071 |

## 四个案例与实测（2026-12-16，OCCT 内核；修复后）

缺陷在两条执行链路上都复现：本测试走仓库 vitest（`src`），体积读数取自本地
`fai_run.mjs`（`packages/core/dist`）。

基座 `nb = union(union(plate, rim), hubSolid)` = **194.7097**。

修复前（原始内核行为）：

| 案例 | 代码 | 期望 | 修复前实测 |
| --- | --- | --- | --- |
| A | `cad.union(nb, blade6)` | ≈ nb + b6 − overlap ≈ **195.18** | **−208.3536**（反转壳） |
| D | `cad.union(nb, blade9)` | ≈ **195.26** | **0**（吞成空） |
| C | `boolean([nb],[b6],'fuse',{glue:2})` → 再 `boolean([g2_a],[b7],'fuse',{glue:2})` | 第二叶并入，增量 ≈ v_b7 | g2_a = 195.2289，g2_b − g2_a ≈ **−5e-10**（第二叶被吞） |
| B | `union(union(hubSolid, rim), blade6)` | 正体积，介于 base 与 base+b6 | base = 5.41134，结果 **5.88958**（正常对照） |

修复后（`api/internal/boolean-guard.ts` + `boolean-recover.ts`，见下）：

| 案例 | 修复后行为 |
| --- | --- |
| A | 体检命中（负体积）→ 确定性恢复（compound 拆 solid 成员重算）→ **195.1762**，不抛错 |
| D | 恢复无效 ⇒ 抛 `E_BOOLEAN_SUSPECT`（消息含「结果体积 0.0000 非正」） |
| C | 容纳性复核命中 ⇒ 抛 `E_BOOLEAN_SUSPECT`（消息含「输入[1]未被结果包含 … 顶点见证 13.3% 在结果内」） |
| B | 不变（本来就正常） |

## 修复口径：出口体检 + 确定性恢复，绝不把坏壳交回脚本面

- **体检**（`boolean-guard.ts`）：体积区间（`max ≤ V_res ≤ Σ`）、包围盒包含、结果正性。
- **容纳性复核**（cheap 判据的盲区补丁）：当「结果 ≤ 最大输入」（零增长签名）或
  「缺失质量 > 输入总和 0.1%」时，先量 `cut(输入, 结果)` 残量找**疑点**，再用
  **顶点见证**裁决：取输入顶点（`getSubShapes(...,'vertex')` + `vertexPosition`）
  逐个 `containsPoint(结果, 顶点)`，≥50% 落在结果内即判「确被包含」，残量假象放行。
  为什么需要见证：OCCT 在近切触薄拱接触上会让 cut **静默空转**（返回未修剪的
  工具）——实测对正确的 `good = fuse(base, blade6)`，`cut(blade6, good)` 返回完整体积
  0.5192；而 `common`/`intersect` 同样不可靠（对真包含的 blade6 返回 0）。顶点见证
  实测分离度：正确融合 **98%**（300 顶点）vs 被吞的相邻叶 **23%**（案例 C 实测 13.3%）。
- **恢复**（`boolean-recover.ts`）：把 compound/compsolid 输入拆成 solid 成员原样重算
  一次（对「布尔产物再布尔」稳定有效）；恢复结果必须**再过一次体检**才算成功。
- **显式失败**：恢复仍败 ⇒ 抛 `E_BOOLEAN_SUSPECT`（带全部判据读数与 workaround 建议）。

实测旁证（修复前，`fai_run.mjs` 直测内核）：`fuse(sub0, blade6)` = **195.1762**
（sub0 = nb 的内层 solid）；`cut(blade6, good)` = 0.5192（假象），`cut(good, blade6)`
= 194.6837；`common(blade7, nb)` = 0.0296（根部薄拱真重叠），`cut(blade7, nb)`
= 0.5456。

## 根因假设（未证实，供 faijs 修复时参考）

`cad.union` 的 fuse 在「叶片—轮缘」近切触/退化接触区（叶片根部贴着 rim 的型面，
间隙在公差量级）产出无效 BREP：一是法向反转（有向体积变负），二是整体为空。
`glue:2` 会改变接触处理路径，能把单对救回，但在**链式逐叶**里又演变成「吞掉整叶」。
`fuzzyValue` / 微扰工具 / 把工具深埋进基座，均不能稳定消除（已实测排除）。

与 plate 强相关：同样的 `blade6` 在 `hub∪rim` 基座上 fuse 正常（案例 B），
一旦基座含 plate 就崩坏——疑似 plate 与 rim 共面/贴面（z=3.505）放大了退化接触。

## 规避写法（不是修复）

`hub ∪ rim` 打底 → 逐叶 `union` → **最后** `union(plate)`。实测 10 叶全绿，
整盘体积 ≈200.1，四盘导出 STL 截面与源件最大偏差 ≤0.09%。

## 重生成夹具

源文件行号若变动需同步。提取脚本位于
`faijs-step/model3/discs_recon/scripts/make_union_order_fixture.py`：取 13-15、329-379、
381-431、485-535 行，去掉两格缩进，追加文件尾部的四个案例即可。改完直接覆写本文件。

## 测试结构（修复后）

`union-order-blade-regression.test.ts` 用**两个变体各执行一次夹具前缀**（旧版单段
已废弃，因为修复后 C/D 会按设计抛错、DSL 里没有 try/catch）：

- 变体 1：`nb`/叶片体积/案例 A/案例 B/案例 D。断言 A 经恢复后为 ≈195.1762；D 以
  `E_BOOLEAN_SUSPECT` 终止脚本（空壳不再静默交付），且 `v_bad9` 未产出。
- 变体 2：`nb`/案例 C。断言 `g2_b` 抛 `E_BOOLEAN_SUSPECT`，报错含「输入[1]未被结果包含」
  与「顶点见证」，`v_g2_a > v_nb`，`v_g2_b` 未产出。

判据边界的行为锁定在 `boolean-guard.test.ts`（纯合成 stub，秒级）。真实件回归的
beforeAll 超时为 3_000_000 ms（实测整套夹具单次 >300s，勿按 300s 保护）。

## 运行

单跑：`npx vitest run test/boolean/union-order-blade-regression.test.ts`
（套件内含真实 OCCT 布尔与两次完整夹具执行，约数分钟；测试内以 3,000,000ms 超时保护。）
全量：`npx vitest run test/boolean/`。
