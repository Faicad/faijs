# Skill: faijs npm 发布

在 faijs monorepo 上向 npm 发布包时，遵守以下约定。**发布是不可逆的外部副作用操作，流程以 `scripts/publish-all.ps1` 的代码为准：先查 git 状态（工作区必须干净，见第一步），再做环境识别。**

## ⚠️ 第一步：git 工作区必须干净（有未提交文件就停止）

任何发布动作（set-version、DryRun、真实发布）开始前，先现场执行 `git status` 检查：

- **存在任何未提交文件（staged / unstaged / untracked）→ 停止发版**，报告用户并由用户决定处置（提交或明确授权清理），处置完、`git status` 干净后才继续。会话开始时的 git 状态快照不算数，必须现场查。
- 原因：① 发版会做 clean 全量构建，构建会重生成文件（如 `packages/faijs-all/index.js` / `index.d.ts`——2026-12-30 实例：提交态的生成文件落后于 core 导出，一构建漂移立即显性化），脏工作区无法区分哪些改动属于本次发版；② Step 5 发布提交只提交版本文件，脏工作区的遗留改动会以"残留"形式留在发布后状态里，归属无法追溯；③ `chore(release): v<版本号>` 必须是只含版本文件的干净独立提交（见"提交与版本约束"）。

## ⚠️ 第二步：环境识别——先确认"我的 npm 是谁、读哪个 .npmrc"

发布 / 认证类操作开始前，第一件事核对（2026-10-04 事故教训，见 `docs/analysis/2026-10-04-publish-retrospective.md`）：

- `npm config get userconfig` / `$env:NPM_CONFIG_USERCONFIG`
- `(Get-Command npm | node).Source` 是否指向 `sandbox_runtime`
- 失败日志路径是否含 `sandbox_runtime`

**发现沙箱环境（`sandbox_runtime`）→ 立即停止认证类操作。** 沙箱的 npm 读的是沙箱 `.npmrc`（无用户 npmjs token）、registry 默认是 npmmirror 镜像，任何发布操作必然 `ENEEDAUTH`。此时发布必须在**用户真实终端**执行，不要在我方环境反复试错、更不要把沙箱失败归因为"用户凭证失效"。

- `npm whoami` 返回的 `ENEEDAUTH` **不代表用户 token 失效**——先对照用户真实终端的环境证据（用户终端的 `npm whoami --registry=https://registry.npmjs.org/` 是最优先级事实）。
- 同一动作在同一环境失败 2 次 → 停止重试，重新观察环境证据（路径 / 配置 / 日志位置），而不是加大重试次数。

## 版本号升级流程（唯一写入口，禁止手改）

发布前版本号一律由脚本改写，禁止手改（手改会被 `check-lockstep.mjs` 判失败）：

| 顺序 | 命令 | 作用 |
|---|---|---|
| 1 | `npm run set-version -- <MAJOR.MINOR.PATCH>` | **唯一**的版本写入端 |
| 2 | `node scripts/check-lockstep.mjs` | 改完必须跑 |

`set-version.mjs <ver>` 一次改到位：root `config.faijsVersion` + 全部家族包 `version` + 每个 `@faicad/*` registry range（一律规范成 `^<major>.<minor>.0`）+ `cdn/versions.json` + `package-lock.json`。同版本重跑是幂等的修复入口。**随版本线发布到 npm 的只有 `@faicad/faijs` 与 `@faicad/faijs-all` 两个包**；其余 `@faicad/*` 包 publish-frozen——**冻结的是 npm 上已发布的版本**（`scripts/lockstep-lib.mjs` 的 `PUBLISH_FROZEN_NPM_VERSION`），其本地 `version` 照常随家族线前移，但指向它们的 range 与 CDN pin 停在该冻结版本上（registry 上不会有更新版本）。

### 提交与版本约束（强制）

- **每次版本升级必须是独立的提交**：版本号只能由 `set-version` 升级；升级产生的版本文件改动必须单独提交为 `chore(release): v<版本号>`，禁止把版本升级与功能修复、测试、文档混在同一个提交里。
- **每次发版必须对应这个版本号**：每一次实际发布到 npm 的版本必须与当前仓库锁定的版本号（`config.faijsVersion`、各包 `version`、`cdn/versions.json`）完全一致，并有且只有一个对应的 `chore(release): v<版本号>` 提交与 `v<版本号>` tag；禁止发布与仓库版本号不一致的包，禁止跳过或复用其他版本的提交/tag 补发。

## publish-all.ps1 调用方式

统一入口是 `scripts/publish-all.ps1`（以源码为准，默认 DryRun 干跑，不发布）：

| 命令 | 含义 |
|---|---|
| `pwsh .\scripts\publish-all.ps1 -DryRun -SkipCI` | 本地干跑：只做 lockstep/构建/pack 白名单断言，**不发布**（默认推荐） |
| `pwsh .\scripts\publish-all.ps1 -SkipCI` | 跳过 CI，真实发布（在**用户真实终端**、需 npmjs 官方 registry 有效凭证） |
| `-Tag <tag>` | dist-tag，默认 `latest`；首发布用 `next` |
| `-From <N>` | 从第 N 个包开始（1-based，断点续发；前序跳过） |
| `-Otp <otp>` | 2FA 一次性密码（账号开 2FA 时需要） |
| `-SkipBuild` | 跳过逐包 build（已手工构建时用） |
| `-Provenance` | 加 `--provenance`（需要 OIDC CI 环境，本地不可用） |

### 六步流程（对应脚本逐段）

1. **[1/6] 版本 lockstep 硬门禁**：`node scripts/check-lockstep.mjs`。断言①所有可发布包 `version` == root `config.faijsVersion`；②所有 `@faicad/*` registry range 指向该版本线。失败即 `throw`，**发布前中止**。
2. **[2/6] 全量 CI（可选）**：`-SkipCI` 跳过；否则直接调 `scripts/ci.ps1` / `ci.sh`。
3. **[3/6] 逐包（拓扑序，见脚本 `$Packages`）**：
   - 每包 `npm run build` → **必须在包目录内**执行 `npm pack --dry-run --json .`（路径必须是 `.`，从仓库根传路径会被当 package spec 触发 GitHub shorthand 解析）→ `Assert-Tarball` 白名单断言；
   - **Tarball 白名单**：禁止 `(^|/)src/`、`tests?/`、`__tests__/`、`out/`、`fixtures/`、`scripts/`、`out-`、`probe-`、`node_modules/`、`*.test.*`、`*.spec.*`、`*.faijs`、`*.brp`、`*.step`、`*.log`；必须含 `package.json`；必须含 `dist/` 内容（缺则视为空构建）；
   - 非 DryRun 时：`npm publish --access public [--tag] [--otp] --registry https://registry.npmjs.org/`（**固定官方 registry**）；失败即 `throw`；
   - **验证延迟到 Step 4**（不在循环内卡等 CDN 传播）。
4. **[4/6] 发布后验证（warn-only，绝不 abort）**：对每个已发包 `curl.exe -s https://registry.npmjs.org/<urlencoded-name>/<version>` 最多 5 次重试，响应 `name`+`version` 匹配即通过；CDN 传播延迟未命中只 warn，不视为失败。
5. **[5/6] 提交版本改动 + git tag（仅真实发布，DryRun 不做）**：把 set-version 产出（root/各包 `package.json`、`package-lock.json`、`cdn/versions.json`）提交为 `chore(release): v<版本号>`，再打本地 annotated tag `v<版本号>`。**只提交版本文件**，其它未提交改动原样保留并 warn；**commit/tag 只落本地，不自动 push**（push 需显式 `git push origin v<版本>`）；tag 已存在时保留旧 tag 只 warn。tag 名写入发布记录 JSON 的 `gitTag` 字段。
6. **[6/6] 发布记录**：写 `out-publish-<YYYYMMDD-HHMMSS>.json`。

### 判定发布成功

- 脚本层面：Step 4 对每个包输出 `OK verified <pkg>@<version>`（warn 除外）；
- 手动复核：`npm view <pkg> version` 返回目标版本号。

## 行为准则（2026-10-04 复盘预防复发）

1. git 工作区干净先行（见第一步），环境识别次之（见上）——有未提交文件停止发版；沙箱环境绝不执行发布/认证操作。
2. 我环境的失败 ≠ 用户环境的失败；涉及用户凭证的结论先对照用户真实终端证据。
3. 读代码读到环境语义：`publish-all.ps1` 用当前 shell PATH 解析 `$npm`，在沙箱里注定读到沙箱 `.npmrc`。
4. 发布从 DryRun 开始；真实发布失败报告"哪个环节 + 失败日志路径"，不得反复用真实发布命令试错。
5. 让用户操作前先穷尽我方可查（配置 / 环境 / 远端）。
6. 先信任用户陈述的事实。

## 相关文件

- `scripts/publish-all.ps1` —— 发布入口（权威流程，本 skill 以其代码为准）
- `scripts/set-version.mjs` / `scripts/check-lockstep.mjs` —— 版本写入口与 lockstep 守卫
- `docs/analysis/2026-10-04-publish-retrospective.md` —— 本次事故复盘（根因：执行环境隔离 + 错误归因）
- `AGENTS.md` —— 版本号升级流程、check-lockstep 硬门禁的权威出处