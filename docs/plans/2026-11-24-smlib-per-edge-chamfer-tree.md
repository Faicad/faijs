# smlib 内核「选边倒角」可行性调查（2026-11-24）

> 触发：3d_editor mweb / weapp 里选中一条边倒角，结果变成**全部边**倒角。
> 结论先行：**faijs 可以让 smlib 支持选边倒角，但当前 wasm 二进制做不到「直通」；有两条可行路，一条不需要重编、一条需要 C++ 源码 + emsdk。本机两样都没有，所以今天无法直接把「通用版」做出来。**

---

## 1. 事实核对（先钉死现状，不猜）

### 1.1 smlib-wasm 的 ABI 里没有「按边列表倒角」

直接 dump `@faicad/smlib-wasm` 的 wasm 导出（`WebAssembly.Module.exports`，共 **93** 个导出）——与倒角相关的只有一个：

```
smw_chamfer_edges(solidId, width)      ← 整件全部边
```

对照圆角，它有按边列表的入口：

```ts
// node_modules/@faicad/smlib-wasm/dist/index.d.ts:208-209
filletEdges(solid: SolidId, edges: readonly EdgeId[], radius: number): SolidId;
chamferEdges(solid: SolidId, width: number): SolidId;      // ← 没有 edges 参数
```

### 1.2 faijs 适配器把这个差异吞掉了（错在这里）

```ts
// packages/core/src/smlib-kernel/smlibKernel.ts:782-785
chamfer(solid: BrepHandle, _edges: BrepHandle[], distance: number): BrepHandle {
  // 包壳为全局等宽倒角；edges 集合忽略（旧实现同口径）。
  return track(k.chamferEdges(solid as never, distance)) as unknown as BrepHandle
},
```

上一层 L1 又把它当成正常实现：

```ts
// packages/core/src/api/chamfer.ts:272-274（useHistory=false 的 smlib / brepkit 分支）
// brepkit 裸降级：kernel.chamfer(solid, edges, width)——几何正确，无面演化。
resultSolid = kernel.chamfer(solid, edgeHandles, params.width as number)
```

`smlib` 走的正是这条 `else`（`hasNativeHistory('chamferWithHistory')` 为 false）。注释写的「几何正确」对 brepkit 成立、对 smlib 不成立 —— 用户选 1 条边、内核倒全部边，**几何错、还不报错**。

### 1.3 SMLib 本身的能力形态（决定「能不能补」）

faijs 自己的引擎调研文档早有记录（`docs/plans/2026-10-26-smlib-brep-engine-plan.md`）：

- `:144` 倒角 → `SmApiChamferFillet`，标注「**全局自动**，按斜切面宽，**非逐边** `Add(distance,E)`」，判为 **B 类语义差异**，并写明「需探针确认是否支持边集合限定；不支持则该 L1 方法在 smlib 下按能力缺口处理（§5.6 显式失败）」。
- `:425` 桥侧现状：`SmApiChamferFilletEx`「原地，**全体边自动斜切**」；而 `SmApiFilletEdgesEx` 是「选边 + 半径 + 截面 + 连续性」。
- 对照 `:145`：圆角正是靠 `SmApiFilletEdges`（逐边）才做到选边 —— **倒角缺的正是这个「逐边」形态**。

所以：不是 faijs 写错了参数，而是 SMLib/SM_API 这一层只提供了全局倒角，桥也没暴露逐边入口。

---

## 2. 为什么 CI 一路绿灯（这是真正该补的守卫）

`packages/core/test/brep/engine/multi-engine-op-parity.test.ts` 是跨引擎对拍主力，但它有两个致命盲点：

1. **用例表里根本没有 chamfer**（`:194` 只有 `fillet`，`cad.fillet(b, {edges:[cad.edgeRef(b,1)], radius:2})`）。倒角从来没进对拍。
2. 就算加进去，**oracle 也抓不到**：该 harness 取的是**精确 AABB**（文件头 `:7-9`，1% 容差）。盒子单边 d=2 倒角 vs 全边倒角，AABB 完全一样（被切掉的都在边界拐角，包络仍由其余部分撑满）。**必须用 volume 才能区分**：20³ 盒子，单边 d=2 → 7960；12 条边全倒 → 7520。

结论：这是一条「测试各自自洽、从不与另一引擎按体量对拍」的典型漏网，不是运气问题。

---

## 3. 三条路，逐条判可行性

### 路 A：桥侧新增逐边 ABI（通用解，需重编 wasm）

做法：在 smlib-wasm 的 C++ facade 里补一个导出，例如

```
smw_chamfer_edges_subset(solidId, const uint32_t* edgeIds, n, width, outId)
```

内部两种实现任选：

- A1 若 SMLib 有逐边倒角入口（需看 `SM_API/inc` 与 `SmBrep.h` 实际签名）→ 直接转调；
- A2 若无 → 桥侧组合：按边取两侧平移平面 + 端点，用 `SmApiCreatePlanarFaces` 建三角截面、拉伸成楔形体、`SmApiCut` 减掉（同 §4 的算法，只是放到 C++ 里做）。

然后 TypeScript 侧：`dist/index.d.ts` 加方法、`smlibKernel.chamfer` 把 `edges` 传真下去、`api/chamfer.ts` 去掉「几何正确」的错误注释，并补 volume 门禁。

**状态：今天做不了。** 证据：

| 需要的东西 | 本机事实 |
|---|---|
| SMLib / SM_API 源码树 | 计划文档指向 `C:\git\new\usd-brep` → **不存在**；`C:\my\Faicad\usd-brep` → 不存在；云主机全盘 `find -name usd-brep` / `smlib_kernel.h` → 无结果 |
| 构建脚本 / facade | `C:\my\smlib-wasm` 只有 `dist/` + `wasm/` + `package.json`（其 `files` 仅含 dist/wasm，README 明说「构建脚本、facade 源码和测试不进入发布 tarball」） |
| emsdk / emcc / wasm-opt | `C:\emsdk` → **不存在**；云主机亦无 |

即：**源码与工具链都不在可执行范围内**，无法产出新 wasm。

### 路 B：faijs 在 TypeScript 侧用现有 ABI 组合出逐边倒角（不需要重编）

关键发现：做这件事需要的**原语其实全都在现有 93 个导出里**：

| 需要 | 现有 ABI |
|---|---|
| 边的两个端点、方向 | `smw_edge_vertices` |
| 边的相邻两个面 | `smw_get_faces` + `smw_face_loops`（faijs 已实现 `edgeToFaceMap`，`smlibKernel.ts:1323-1335`，返回 `Map<edgeId, faceId[]>`) |
| 面的法向 | `smw_surface_normal`（`surfaceNormal(face,u,v)`），配合 `smw_face_uv_bounds` 取 uv 中点 |
| 构造截面多边形 | `smw_planar_faces(curves)`、`smw_make_line_segment` |
| 把截面拉成楔形体 | `smw_linear_sweep(curves, dir, dist, cap)` |
| 减料 | `smw_cut(a,b)` |
| 校验 | `smw_brep_volume` / `smw_brep_bbox` |

算法（**平面-平面、凸、直边**可精确）：

1. 对每条选中边 E：`edgeVertices` → `p0,p1`，方向 `v`；`edgeToFaceMap` → 相邻面 `F1,F2`；`surfaceType` 必须为平面，否则显式失败。
2. 取 `F1/F2` 的法向 `n1,n2`；面内方向 `t1 = normalize(cross(n1,v))`，用 `dot(t1, n2) < 0` 定符号（朝材料侧），`t2` 对称。
3. 截面三角形 `A=p0, B=p0+d·t1, C=p0+d·t2`，三条 `makeLineSegment` → `linearSweep(tri, v, |p1-p0|, cap=true)` 得楔形体。
4. `cut(solid, wedge)` → 该边倒角。多条边时逐条减（每条一个楔形体）。
5. 凸凹判定用「相邻面对该边遍历方向相反 = 凸」（`faceLoops` 给方向）；**凹边 / 曲边 / 非平面面 → 显式失败**，不投近似、不静默。

**限制诚实写明**：这条路只覆盖「平的、直的、凸的边」——盒体、拉伸件、棱柱类零件的绝大多数倒角都是这一类；曲面边（圆角面与平面交线、圆柱母线切口）与凹边不支持，会明确报错。

工作量：几何构造 + 凸凹判定 + 体积单测，约 1–2 天；风险集中在符号/朝向（`t1` 取反会切错侧）与端点收尾（楔形体长度必须严格等于边长，超出会啃到相邻材料）。

### 路 C：把倒角单独路由到 occt 内核（不成立）

两个内核的句柄是各自的 arena id，没有共享的 brep 表示（faijs 也没有跨内核搬运形状的通道）；且内核选择是**会话级**（mweb `VITE_GEO_KERNEL`）。要做只能整会话换 occt（首屏 wasm 从 5.2MB 回到 20MB），不是本问题的解。

---

## 4. 建议

1. **立即（faijs 侧，10 行内）**：把 `smlibKernel.chamfer` 的静默忽略改成显式失败 —— 这正是本仓 `2026-10-26` 计划 §5.6 已经写下的处置原则。任何端（mweb / weapp / 桌面）再选单边倒角会拿到「smlib 不支持逐边倒角」的明确错误，而不是错的几何。**这一步需要版本号流转（`set-version` → `pack` → 下游 `update-faijs`）才会生效。**
2. **随后（推荐）**：走路 B，把「平/直/凸边」的逐边倒角真正做出来，配 volume 对拍门禁（20³ 盒子单边 d=2 → 7960、全边 → 7520）。这一步在本机可编译可测，不需要 usd-brep。
3. **补齐守卫**（无论走哪条路都要做）：`multi-engine-op-parity` 增加 `chamfer` 用例，且**比较 volume 而不是 AABB**；`probe-weapp-ops.mjs` 加同样度量 —— 否则下次还会在白名单里悄悄漂移。
4. **要通用（含曲边/凹边）**：只能走路 A。需要你提供 `usd-brep` 源码树位置与 emsdk（或告诉我它们在别的机器上，我在那台机器上编）。

---

## 5. 附：证据索引

| 事实 | 位置 |
|---|---|
| wasm 93 个导出，倒角只有全局入口 | `node_modules/@faicad/smlib-wasm/wasm/smlib_wasm.wasm`（`WebAssembly.Module.exports` dump） |
| ABI 声明 | `node_modules/@faicad/smlib-wasm/dist/index.d.ts:208-209` |
| 适配器丢弃 edges | `packages/core/src/smlib-kernel/smlibKernel.ts:782-785` |
| L1 错误注释「几何正确」 | `packages/core/src/api/chamfer.ts:272-274` |
| SMLib 倒角为全局语义（早已知情） | `docs/plans/2026-10-26-smlib-brep-engine-plan.md:144`、`:425` |
| 对拍缺 chamfer 用例 + AABB oracle | `packages/core/test/brep/engine/multi-engine-op-parity.test.ts:7-9`、`:194` |
| 已有 `edgeToFaceMap` | `packages/core/src/smlib-kernel/smlibKernel.ts:1323-1335` |
| 源码/工具链缺失 | `C:\git\new\usd-brep`、`C:\my\Faicad\usd-brep`、`C:\emsdk` 均不存在；`C:\my\smlib-wasm` 仅 dist/wasm |
