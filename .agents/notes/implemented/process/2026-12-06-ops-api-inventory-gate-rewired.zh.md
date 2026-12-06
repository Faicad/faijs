# Agent Note: ops-api-inventory 门禁接回 CI（推翻 DEC-8）

Status: implemented

[English](2026-12-06-ops-api-inventory-gate-rewired.md) | 中文

## Problem

ops 手册生成器（`scripts/gen-ops-api-inventory.ts`）于 2026-10-08 被裁定弃用（DEC-8，`docs/plans/2026-10-08-assembly-hierarchy-and-export-plan.md`）：从一切测试与门禁摘除，`--check` 步离开 `doc-sync` 链，覆盖守卫（`packages/core/src/lang/ops-inventory-coverage.test.ts`）删除，意图是 `docs/ops-api-inventory.md` 沦为陈旧残留、生成器将来删除。

实际演化偏离了意图。手册仍是现行 AI/用户手册，2026-11-08 至 2026-12-06 至少五次手动重生成；而门禁缺席让两次 op 提交漂移无人察觉：2026-12-04 加了六个查询 op（`bounds3D` / `faceCount` / `edgeCount` / `vertexCount` / `isSolid` / `shapeType`）未进 `DERIVED_GROUP` 归类，2026-12-05 加了 `beginSketch` 没有手册章节——生成器在两点上都拒跑，直到 2026-12-06 的 P3 清扫手工修复漂移前，手册再没生成过。活文档配零门禁是最糟的组合：它被信任，又在静默腐烂。

## Decision

用户裁定（2026-12-06）：「文档+门禁，接入 CI」——手册与门禁都保留；DEC-8 的弃用-删除路线作废。

- `check-ops-api-inventory`（`gen-ops-api-inventory.ts --check`）回到根 `package.json` 的 **`doc-sync` 链首**（按 2026-08-30 note 的历史位置）。一处改动覆盖三条 CI 流水线——`ci.yml`（8/9）、`ci.ps1`（8/8）、`ci.sh`（8/8）的文档步都是 `npm run doc-sync`。
- `scripts/gen-ops-api-inventory.ts` 的弃用头替换为状态头：记录裁定推翻、历史与已知脆性。
- 旧覆盖守卫**不**复活（它从不被任何 vitest project 匹配，从未真正执行过）。
- 同日 P3 note（`2026-12-06-chained-docs-sweep`）的 follow-up 条目从「提议的后续工作项」改为已完成；该 note 里两句冒烟前的旧陈述（builder 示例归属）一并修正为最终落地。

## Known fragility（在案；改进是后续工作项，不是阻塞项）

- 生成器内嵌 `capability-map.json` 与手维护的 `DERIVED_GROUP` 表；新增 op 会让它拒跑且提示有限（最迟 2026-11-16 还 outright throw）。
- 与 `gen-skill-docs.ts` 职责部分重叠（AI 提示词手册 vs 用户手册）；长期收敛方向未定。

## Alternatives considered

- **完成 DEC-8 原意：删除生成器与手册。** 被用户裁定否决：手册是现行 AI/用户手册（弃用后已有五次手动重生成）；删掉它就没有逐 op 参考了。
- **维持现状：活手册、仅手动门禁。** 否决：2026-12-04/05 的漂移证明手册只在有人记得时才会重生成；被信任的文档配零门禁只会静默腐烂。
- **复活旧覆盖守卫（`ops-inventory-coverage.test.ts`）。** 否决：它从不被任何 vitest project 匹配、从未真正执行过；doc-sync 链里的 `--check` 才是已证明能拦住这类漂移的门禁。

## Consequences

- 忘了重生成手册的 op 变更现在会让本地 `npm run doc-sync` 与三条 CI 流水线的文档步变红——2026-12-04/05 那类漂移不可能再静默落地。
- DEC-8 的生成器「未来删除」出局，除非显式重新裁定；生成器作为手册真源被维护。
- `check-ops-api-inventory` 步给每次 doc-sync 增加一次生成器运行（秒级）。
