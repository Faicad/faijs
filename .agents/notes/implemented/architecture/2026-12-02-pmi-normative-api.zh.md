# Agent Note：PMI API 对齐规范特征名并拆分全局/局部

Status: implemented

[English](2026-12-02-pmi-normative-api.md) | 中文

## Problem

faijs 的 PMI 模型使用了非规范名称，且与绘图流水线 ann-class 的特征全集存在缺口。`surfaceFinish` 不是规范类别——规范名是表面结构（GB/T 131 / ISO 21920），roughness 只是其 R 轮廓成分；单一的 `surfaceFinish` 类型还迫使每条图样统一标注都伪造一个 `faceBySelector('>Z')` 面。四项几何公差沿用 ASME 叫法（`circularity` / `concentricity` / `profileLine` / `profileSurface`），而 ann-class 已把它们统一为 ISO/GB 名，导致 ann-class 结果无法直接写入 `gdtType`。GB/T 4458.4 的 11 种尺寸注法没有对应 `dimType`，六类结构要素标记（中心孔、花键、焊缝、齿轮参数、滚花、退刀槽、未定义形状边）完全没有 PMI 类型。

## Decision

改造 PMI API，使 ann-class 输出无需翻译表即可落到 faijs，并把有歧义的类别拆成独立的全局/局部 API。

1. **名称遵循规范**。写入面移除 `PmiSurfaceFinish` / `surfaceFinish()` / `addSurfaceFinish()` / `kind:'surfaceFinish'`；四项 ASME 几何公差名改为 `roundness` / `coaxiality` / `lineProfile` / `surfaceProfile`。旧字面量只在读取侧接受（`kind-alias.ts`、STEP 导入），包括把 `theoreticalExact` 标志升格为 `dimType:'theoreticallyExactDimension'`。`Rmax` 刻意不映射到当前参数集。
2. **全局与局部是两个 API**。`addGeneralSurfaceTexture()`（无 target，程序为图样统一标注写入）与 `addLocalSurfaceTexture()`（必须有 `FaceTopoRef`，AI/model 阶段写入）。注记早已按此拆分（`generalNote` / `localNote`）。没有引入 `scope` 字段——适用范围由 kind 与 API 名承载，`target` 有无由类型强制。dimension / gdt / datum / threadHole 保持单一 API，它们天生是局部的。
3. **覆盖完整特征全集**。`dimType` 补齐缺失的 11 种 GB/T 4458.4 注法；新增 `PmiFeatureDesignation` 类型，其七个 `featureType` 值原样取自 ann-class。两个查询辅助函数（`pmiGeneralSurfaceTextures` / `pmiLocalSurfaceTextures`）注册到 cad 命名空间、符号表与 API 手册。
4. **渲染与导出跟随拆分**。全局表面结构以参数行的形式画进图纸级块——无引线、无伪造符号锚点；局部表面结构在目标面上画 √ 符号。STEP 导出对两类保留显式 skip 分支（occt-wasm 未暴露 AP242 表面结构写入绑定）。

## Alternatives considered

- **保留单一 `surfaceTexture` 类型，用 `scope:'general'|'local'` 字段区分**。否决：该字段加条件 `target` 正是用户要求消除的歧义；两个 kind 让适用范围与 target 规则成为编译期事实。
- **保留 ASME 几何公差名，在绘图流水线加翻译表**。否决：ann-class 已统一为 ISO/GB 名，加表等于引入第二个真源；faijs 改用规范名后两边取值天然一致。
- **结构要素只用 `generalNote` 文字承载**。API 层否决：结构要素有规范类别与结构化参数，`PmiFeatureDesignation` 给 ann-class 一个带类型的落点。绘图侧当前仍输出通用注记，接入新类型属后续节点的工作。
- **全局表面结构用 `faceBySelector('>Z')` 写入**。否决：那会凭空造出图纸未指定的面；全局块根本不需要 target。

## Consequences

- 使用 `addSurfaceFinish` 的脚本须迁移到 `addLocalSurfaceTexture`（挂面）或 `addGeneralSurfaceTexture`（图样级）。写入面没有兼容别名；旧数据在读取时迁移。
- 新的写入闭集：20 个 `dimType` 值、14 个 ISO/GB `gdtType` 值。`theoreticalExact:true` 仍可读，但新写入使用 dimType 值。
- 绘图流水线（ann-class / pmi_claims / note_pmi / model 提示词）需另行更新以输出新名称与全局/局部拆分；该侧回归 stub 文件与 manifest 仍是唯一来源。
- 已用 254 项 PMI/view 测试、`doc-sync`、typecheck、lint 与 API 测试覆盖门禁验证，全部通过。
