# PointInPlane 装配约束归因（F14）

日期：2026-12-25

## 结论

faijs 的装配全局求解器对 `PointInPlane`（`coincident` point→plane）求解正确，**faijs 侧零改动**。CQ 用例 `test_PointInPlane_3_parts__box_and_vertex` 的阻塞点在 CQ 侧的姿态规范判等/比较器通道（自由顶点沿 y 平移），不在 faijs 约束残差或雅可比。

## 最小复现（不经 CQ Constraint 包装）

直接调用 `solveAssembly(..., { solver: 'global' })`，输入三成员 `box / vertex / cylinder` 与四条约束：

- `fixed(box)`
- `mate(box >Z face center [0,0,1.5] normal [0,0,1] ↔ cylinder <Z face center [0,0,0] normal [0,0,-1])`
- `coincident(vertex point [0,0,0] ↔ cylinder >Z face center [0,0,2] normal [0,0,1])`
- `coincident(vertex point [0,0,0] ↔ box >X face center [0.5,0,0] normal [1,0,0])`

## 实测结果

- 收敛，`residuals = [0, 9.19e-22, 3.53e-22, 6.00e-27]`，`unsupported = []`。
- `cylinder` 终态平移 `[~0, ~0, 1.5]`（局部 z[0,2] → 世界 z[1.5,3.5]），符合 CQ 参考。
- `vertex` 终态平移 `[0.5, -0.1350179580606407, 3.5]`：x = 0.5（box >X 面）、z = 3.5（cylinder >Z 面）均精确满足；y 为无约束自由度，数值取决于优化器轨迹（与 CQ manifest 记录 IPOPT/LM 轨迹差 0.245 一致）。
- cylinder/vertex 的四元数存在绕自由轴的小角度分量，但点/面约束残差已到机器精度；symmetrical 几何在绕自身轴旋转下不变。

## 归属

- CQ manifest 该条 `blockedBy: op:assembly-solve`、`poseMode: canonical-pose`、`poseFreeTranslation: [0,1,0]`，reason 已写明“solid 部分逐位一致，free vertex 仅剩 y 平移自由度……P8 canonical-pose 同构，自由顶点沿 y 扫描判等（compare.ts vertex-degenerate 通道）”。
- 因此由 CQ 侧采用/修复自由顶点 y 扫描比较通道完成收口；不在 faijs 新增脚本 API，也不改求解器签名。