# 统一变换 API 开发方案（translate / rotate / scale / place / applyMatrix）

> 日期：2026-12-25
> 核对基线：`6bd714d9`（实施前已 `pull --rebase gitcode main`）
> 状态：已实施；实施记录见 `./2026-12-23-test-and-quality-system-improvement-implementation.md` §24。

## 1. 背景与决策

上一轮把 `translate` / `scale` / `scale3d` 等一并标为 deprecated，替代方案指向 `place` 或 `applyMatrix`。
对照其他 CAD/建模软件后发现问题：

- OpenSCAD、CadQuery、OCCT、Rhino 等把纯平移命名为 `translate` / `Move` / `Translation`；
- 平移 + 旋转的组合语义通常叫 `Placement` / `Location` / `pose` / `place`；
- 平移 + 旋转 + 缩放的全仿射通常落到 `transform` / `applyMatrix` 矩阵，不叫 `translate`；
- `applyMatrix` 做日常平移/缩放过于冗长，且 `place` 不适合塞入非刚体的缩放。

**最终决策（五类职责，互不重叠）：**

| API | 职责 | 语义 |
|---|---|---|
| `cad.translate(shape, offset)` | 纯平移 | 只改位置；正式 API，取消 deprecated |
| `cad.rotate(shape, angle, { at?, axis? })` | 纯旋转 | 轴角（弧度）绕 `at` 旋转；方向/位置都不变以外的部分不处理 |
| `cad.scale(shape, factor, { center? })` | 纯缩放 | 标量等比 / 三轴 vec3，`[s,s,s]` 归一为等比；正式 API |
| `cad.place(shape, { position?, rotation? })` | 刚体放置 | 先绕局部原点四元数旋转，再平移（`T∘R`）；**不含缩放** |
| `cad.applyMatrix(shape, matrix)` | 任意仿射 | 平移 + 旋转 + 缩放 + 错切，通用兜底 |

**保留 deprecated 的旧变换：**

- `cad.rotate_euler`：由 `cad.rotate` 分轴组合或 `cad.place` 替代；
- `cad.scale3d`：兼容别名，替代指向 `cad.scale(shape, [x,y,z], { center })`；
- 二者继续从双引擎对拍矩阵排除（deprecated 守卫）。

**组合关系（概念等价，实现各自保留最优路径）：**

```js
cad.translate(p, offset)              // ≡ cad.place(p, { position: offset })
cad.place(p, { position, rotation })  // ≣ cad.translate(cad.rotate(p, ...), position)
```

## 2. 目标签名与接受形态

### 2.1 translate

```ts
cad.translate(shape: Shape, offset: [number, number, number]): Shape
```

保留 D11 兼容形态：

```js
cad.translate(p, [10, 0, 0])              // 主推
cad.translate(p, 10, 0, 0)               // 三分量位置形态
cad.translate(p, { offset: [10, 0, 0] }) // 对象形态
```

### 2.2 rotate（已存在，本轮纳入统一口径）

```ts
cad.rotate(
  shape: Shape,
  angle: number,
  options?: { at?: [number, number, number]; axis?: [number, number, number] },
): Shape
```

- `angle` 为弧度；`axis` 缺省 `+Z`；`at` 缺省原点；
- 需要“绕任意点旋转 + 平移”时使用 `place` 的 `T∘R`，或与 `translate` 组合。

### 2.3 scale

```ts
cad.scale(
  shape: Shape,
  factor: number | [number, number, number],
  options?: { center?: [number, number, number] },
): Shape
```

保留既有 D11 对象形态与尾参：

```js
cad.scale(p, 2)
cad.scale(p, 2, { center: [1, 0, 0] })
cad.scale(p, { factor: 2, center: [1, 0, 0] })

cad.scale(p, [2, 1.5, 0.5])
cad.scale(p, [2, 1.5, 0.5], { center: [1, 0, 0] })
cad.scale(p, { factor: [2, 1.5, 0.5], center: [1, 0, 0] })
```

### 2.4 place（不改语义）

```ts
cad.place(
  shape: Shape,
  params: { position?: [number, number, number]; rotation?: [number, number, number, number] },
): Shape
```

- `rotation` 是四元数 `[x, y, z, w]`，绕局部原点；`position` 是平移向量；
- 执行顺序为 `T∘R`，等价 FreeCAD `Placement(Base, Rotation)`；
- 不含 `scale`；需要三者一次表达时使用 `applyMatrix`。

### 2.5 applyMatrix

```ts
cad.applyMatrix(shape: Shape, matrix: number[][] | number[]): Shape
```

- 4×4 / 3×4 行主序矩阵，或 16 / 12 长度扁平行主序；
- 通用仿射兜底，保留现有 `pmiRemap` 缺口为后续项。

## 3. 缩放语义与契约

### 3.1 factor 归一规则

| 输入 | 归一化结果 | 执行路径 |
|---|---|---|
| `number`（有限且 > 0） | 等比标量 | 引擎支持 `scaleWithHistory` 时走权威历史路径；否则走 L1 `scaleBrep` + identity 演化 |
| `[sx, sy, sz]` 且三分量精确相等（`sx === sy && sy === sz`） | 等比标量 | 同上；保证 `scale(p, [2,2,2])` 与 `scale(p, 2)` 完全同路径、同结果 |
| `[sx, sy, sz]` 其他正向量 | 三轴向量 | L1 `scaleBrep` + identity 面演化（保持现有 `scale3d` 语义） |
| 其他数组长度/非数字/≤0/非有限 | 抛稳定 `E_` 码 | 不进入内核 |

补充规则：

- `center` 缺省 `[0, 0, 0]`；提供时必须是有限 `vec3`，作为缩放不动点：`p' = center + f · (p − center)`。
- 反射（负因子）仍不支持；需要镜像时用 `cad.mirror`。
- 变换保持 1:1 拓扑与面序：
  - `roleTable` 沿 identity/hash evolution 传播；
  - `planeNormal` 提示随变换共变：等比方向不变，三轴按 `S⁻ᵀ` 归一化；
  - `pmiRemap` 用 `scalingAffine([s,s,s] | [sx,sy,sz], center)` 登记，PMI 裸世界坐标随缩放移动。
- 输入校验：缺输入/非 BREP 沿用现有 `E_SCALE_NO_INPUT` / `E_TRANSFORM_NO_BREP`；因子/中心点使用既有参数错误码：
  - 非有限数：`E_ARG_NOT_FINITE_NUMBER`
  - 非 vec3 或长度不为 3：`E_ARG_NOT_VEC3`
  - 标量或任一分量 ≤ 0：`E_ARG_NOT_POSITIVE`
  - 统一错误 message 使用 `E_` 前缀、带 `hint`，不得泄漏 `TypeError`。

### 3.2 `scale3d` 兼容别名

- `scale3d(p, [x,y,z], options)` / `scale3d(p, { factor: [x,y,z], center })` 与 `scale(p, [x,y,z], options)` 复用同一实现，结果/指标/命名/PMI/提示一致。
- `scale3d(p, 2)` 继续抛 `E_SCALE3D_ARGS_FORM`，message/hint 指向 `cad.scale(p, 2)`；保持既有兼容错误契约。
- `scale3d` 的 `defineOp.deprecated` 与 JSDoc 指向 `cad.scale(p, [x,y,z], { center })`，仍从双引擎对拍矩阵排除。
- 当仓库与 `../3d_editor` 中 `scale3d` 调用清零后，在后续批次删除该别名；本轮不删。

### 3.3 与旧行为的兼容性

| 旧调用 | 本轮行为 |
|---|---|
| `translate(p, { offset })` / `translate(p, dx, dy, dz)` | 不变；取消 deprecated，重新进入对拍 |
| `translate(p, [x,y,z])` | 继续合法，正式推荐的向量简写 |
| `scale(p, 2)` / `scale(p, { factor: 2, center })` | 不变，继续可用 |
| `scale(p, [x,y,z])` | 由原来的 `E_SCALE_ARGS_FORM` 拒绝改为合法（三轴缩放） |
| `scale3d(p, [x,y,z])` / 对象形态 | 不变，委托统一 scale 实现 |
| `scale3d(p, 2)` | 仍拒绝，错误码 `E_SCALE3D_ARGS_FORM` 不变 |
| `scale(p, [2,2,2])` | 归一为等比路径，与 `scale(p, 2)` 逐项一致 |
| `place(p, { position, rotation })` | 不变；继续作为刚体放置正式入口 |
| `applyMatrix(p, matrix)` | 不变，继续作为通用仿射兜底 |

## 4. 修改清单（已实施）

### 4.1 核心实现

`packages/core/src/api/transform.ts`：

1. 新增 `assertPositiveVec3` / `normalizeScaleFactor`：返回 `{ uniform: true, scalar } | { uniform: false, vec }`；`assertScaleParams` 允许 `number | vec3`，校验中心点与因子；等值三轴归一到 uniform。
2. `transformBrep` 的缩放分支读取归一结果：
   - uniform：保持现有 `scaleWithHistory` / `scaleBrep` 双轨；
   - vec：保持现有 `scaleBrep(..., vec, center)` + identity 面演化；
   - 同时接收 `scale` 与 `scale3d`，不再维护第二套分支。
3. `scale` 的 `defineOp`：
   - JSDoc 移除 `@deprecated`，写明两种因子与 `center`，示例覆盖标量/三轴/对象形态；
   - `schema.factor` 改为 `'number | [number, number, number]'`；
   - 删除 `deprecated` 字段；`slotMap` 的 `vec3Keys` 提升为通用向量槽；
   - `pmiRemap` 改用 `scalePmiRemap`，同时处理数字与 vec3；
   - `paramDims` 为 `factor: 'plain'`、`center: 'length'`。
4. `translate` 的 `defineOp`：删除 `deprecated`，JSDoc 改为正式纯平移说明与向量示例；其余 slotMap / pmiRemap / naming 不变。
5. `scale3d` 的 `defineOp`：
   - 校验保持只收 vec3（`E_SCALE3D_ARGS_FORM` 不变）；
   - 实现内部调用统一 `transformBrep('scale', ...)`；
   - `pmiRemap` 复用 `scalePmiRemap`；`deprecated` 文案指向 `cad.scale(p, [x,y,z], { center })`。
6. `rotate` / `place` / `applyMatrix`：实现不变；在文档与生成器中纳入统一变换 API 口径。

`packages/core/src/api/internal/plane-normal-hint.ts`、`packages/core/src/api/pmi/affine.ts`：

- 复用既有 `scaleHint` 与 `scalingAffine`；确认 `scalingAffine` 接受标量与 vec3 两种路径；
- 保持 `place` 的 `pmiRemap` / `planeNormal` 传播不回退。

### 4.2 测试

新增 `packages/core/test/api/scale.test.ts`：

| 用例 | 断言 |
|---|---|
| `box(10,20,30)` + `scale(p, 2)` | bbox `20×40×60`、体积 `48000`、面积 `8800` |
| `box(10,20,30)` + `scale(p, [2,1.5,0.5])` | bbox `20×30×15`、体积 `9000`、面积 `2700` |
| `scale(p, 2)` vs `scale(p, [2,2,2])` | 指标一致 |
| `scale(box pnt [1,2,3] 8×12×10, 2, center [1,0,0])` | bbox x `[1,17]`、y `[4,28]`、z `[6,26]`，体积 `7680` |
| `scale(p, [2,1,1])` 与 `scale3d(p, [2,1,1])` | bbox/体积一致 |
| `scale3d(p, 2)` | 仍抛 `E_SCALE3D_ARGS_FORM`，提示指向 `cad.scale` |
| 负例：`scale(p, 0)`、`[2,0,1]`、`[2,1]`、`{ center: [0,0] }` | 稳定 `E_ARG_*` 码，无 `TypeError` |
| 球体 `r=10` + `scale(p, 2)` / `scale(p, [2,1,1])` | bbox `40×40×40` / `40×20×20`，体积与椭球闭式一致 |
| deprecated 元数据 | `translate` / `scale` 无；`scale3d` 仍有且指向 `cad.scale` |

同步修改：

- `packages/core/test/api/assert.test.ts`：更新 `scale` / `scale3d` 参数守卫断言（数组因子合法、正向量约束、`[2,1]` 拒绝）。
- `packages/core/test/api/dual-form-contract.test.ts`：新增 `scale(p, [2,1,0.5])` 位置/对象形态一致。
- `packages/core/test/api/pmi/pmi-transform.test.ts`：补 `cad.scale(part0, [2,1,3], { center })` 的 PMI anchor 断言。
- `packages/core/test/api/profile-plane-normal.test.ts`：补三轴 `scale` 后按 `S⁻ᵀ` 归一化、等比方向不变。
- `packages/core/test/parity-engines/common-ops.test.ts`：恢复 `translate` 与 `scale` 进对拍（当前 41 例 / 42 个 common op），废弃守卫继续拦截 `scale3d`。
- `packages/core/test/contract/main-ops.manifest.ts`：移除 `rotate_euler` / `scale3d` / `copy`，补入 `makeBaseBox`、`screw`（无螺纹无头光杆）、`roof`，维持 50 唯一 op；`translate` / `scale` 保留。

### 4.3 文档与生成器

- `packages/core/scripts/gen-api-dts.ts`：更新变换分节，`translate` / `scale` 改为正式签名，补充 `rotate` / `applyMatrix` 条目，`scale3d` / `rotate_euler` 继续 deprecated 并改替代指向。
- `packages/core/src/api/api.d.ts`、`docs/ops-api-inventory.md`、`docs/ops-api-inventory.zh.md`、`docs/ops-api-inventory.i18n.yaml`：由生成器重写，不手改。
- `scripts/api-surface-snapshot.json`：运行 `node scripts/api-surface-snapshot.mjs --write` 后复核 diff。
- `docs/api-contract.md` / `docs/api-contract.zh.md`：
  - 变换类表把 `translate` / `scale` 恢复为正式 op，`rotate_euler` / `scale3d` 保留 deprecated；
  - §10.6 废弃表移出 `translate` / `scale`，保留 `rotate_euler` / `scale3d` 并写替代；
  - 补充五类变换分工与 `[s,s,s]` 归一说明；重录 i18n。
- `docs/op-index.md` / `docs/op-index.zh.md`：同步 `translate` / `rotate` / `scale` / `place` / `applyMatrix` 行；重录对应 i18n。
- `docs/faq.md` / `docs/faq.zh.md`、`docs/sketch-contract.md` / `.zh.md`：同步“`translate` / `scale` 为正式入口，`scale3d` 为兼容别名”的措辞；重录对应 i18n。
- `docs/plans/2026-12-23-test-and-quality-system-improvement-plan.md`、`2026-12-24-followup-development-plan.md`：同步变换 API 结论；实施记录追加 §24。

## 5. 实施结果与验证

### 5.1 功能验收

- `cad.translate(p, [x,y,z])` / `(p, x,y,z)` / `(p, {offset})` 均可用，且无 deprecated 元数据；
- `cad.rotate` / `cad.place` / `cad.applyMatrix` 保持原有正式语义；`place` 不含缩放；
- `cad.scale(p, 2)`、`cad.scale(p, [2,1.5,0.5])`、`cad.scale(p, {factor: ...})` 全部可用；
- `cad.scale(p, [2,2,2])` 与 `cad.scale(p, 2)` 指标/提示/历史路径一致；
- `cad.scale3d(p, [2,1.5,0.5])` 与 `cad.scale(p, [2,1.5,0.5])` 一致，且 `scale3d` 仍为 deprecated；
- `translate` / `scale` 在 OCCT 与 smlib 双引擎 common 对拍通过；`scale3d(p, 2)` 的兼容错误码不变；
- 无效参数全部返回稳定 `E_ARG_*` 码，无 TypeError；错误不消费输入；
- `roleTable`、`planeNormalOf`、PMI anchor 在 `scale` 标量/向量两条路径均正确传播。

### 5.2 已执行命令与门禁

按本机“禁止整条 CI、单步跑”的约束执行：

```text
# 定向测试
node_modules/vitest/vitest.mjs run test/api/scale.test.ts test/api/assert.test.ts \
  test/api/dual-form-contract.test.ts test/api/pmi/pmi-transform.test.ts \
  test/api/profile-plane-normal.test.ts test/parity-engines/common-ops.test.ts \
  test/contract/main-ops-oracle.test.ts

# 静态与生成物
node node_modules/typescript/bin/tsc --noEmit -p packages/core/tsconfig.json
node scripts/lint-all.mjs
node node_modules/tsx/dist/cli.mjs scripts/gen-ops-api-inventory.ts --check
node node_modules/tsx/dist/cli.mjs scripts/verify-translation-pairing.ts
node scripts/api-surface-snapshot.mjs --check
```

- 任一端口红色只修/只重跑该步骤；
- push 前按规范 `git pull --rebase gitcode main`，pre-push `typecheck-all` 13/13 通过；
- 不恢复 `rotate_euler` 进对拍矩阵；`translate` / `scale` 作为正式 API 已恢复进对拍。

## 6. 风险与待决点

| 风险/待决 | 对策 |
|---|---|
| `[s,s,s]` 浮点近似相等是否归一到 uniform | 第一阶段只做精确相等归一，避免“近似等比”误改路径；行为写入文档与测试 |
| `schema.factor` 联合类型字符串的消费端是否支持 | 已检查 schema 消费方；`gen-api-dts` / 文档生成均按文本输出，不依赖单一 token |
| `scale` 恢复后 `main-ops` 与对拍计数变动 | 已同步改测试台账/清单：common 对拍 41 例 / 42 op；C1 清单 50 唯一 op |
| `applyMatrix` 仍缺 `pmiRemap` | **2026-12-25 已补**：`applyMatrixPmiRemap` 经生成器 `pmiRemap` 声明接入（见 `2026-12-23-test-and-quality-system-improvement-implementation.md` §26） |
| 三轴缩放对解析曲面/历史演化的限制 | 保持既有 `scale3d` 语义，不承诺非等比后仍为原始解析曲面；文档明确 uniform vs per-axis 差异 |