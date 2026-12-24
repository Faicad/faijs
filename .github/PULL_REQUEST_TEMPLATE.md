## 变更说明

<!-- 描述本次修改及验证范围 -->

## 定向验证

- [ ] 已跑本轮改动影响的定向测试（命令：______）
- [ ] 已同步必要文档与守卫

## P0 / P1 Bug 修复变异证明（仅 `[P0]` / `[P1]` 修复必填）

若提交标题或 PR 正文标注 `[P0]` / `[P1]`，须随 PR 提供 `out/mutation-proof.json`（字段模板见 `scripts/mutation-proof.template.json`），由 `scripts/check-mutation-proof.mjs` 机器校验：

| 字段 | 含义 |
|---|---|
| `target` | 涉及的 op / 模块 |
| `mutation` | 注入的定向变异 |
| `baseline` | 原有必失败的断言 / 解析 oracle |
| `detected` | 必须为 `true`（变异被检出） |
| `test` | 仓库内真实存在的测试文件 |
| `command` | 可复跑的测试命令 |

证明必须说明「注入该变异后，原有测试/解析 oracle 会失败」，不得以新增断言代替变异证明。
