# occt-wasm 5.24.1 历史族扩容（12→21）

Status: implemented

[English](2026-12-12-occt-5241-history-family-expansion.md) | 中文

## 决策

occt-wasm 从 5.6.0 升级到 5.24.1 后，将 `phase0-kernel-probes.test.ts` 的历史族基线从 12 更新到 21 个 `*WithHistory` 成员。

## 事实

occt-wasm 5.24.1 在内核对象上暴露 **21** 个 `*WithHistory` 方法（通过运行时枚举 own + inherited 属性名确认）。新增的 9 个成员：

1. `extrudeWithHistory`
2. `revolveWithHistory`
3. `pipeWithHistory`
4. `sweepWithHistory`
5. `loftWithHistory`
6. `draftWithHistory`
7. `transformWithHistory`
8. `unifySameDomainWithHistory`
9. `chamferDistAngleWithHistory`

healing 家族（`heal` / `simplify` / `fix` / `sew` / `repair`）在历史族中仍为空——§7 探针的分支 B 维持有效。

## 未变更项

`evolution-bindings.test.ts` 已验证不需要更新：它断言的是 Phase 0.1 已绑定的 12 个子集的存在性和行为，不是完备性。在 5.24.1 上仍然全绿。

## 后续机遇

`sweep` / `loft` / `extrude` 现在有了权威内核历史（`sweepWithHistory` / `loftWithHistory` / `extrudeWithHistory`）。naming 架构此前认为这些 op 没有历史、只能做几何归账（`c02e141` 的前提），现在可以升级为使用权威历史——但这属于独立特性，不在本轮测试修复范围内。
