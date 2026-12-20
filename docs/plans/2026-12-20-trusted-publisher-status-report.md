# Trusted Publisher 工作总结与后续方案

> 日期：2026-12-20
> 状态：**GitHub workflow 自动发布全部失败（npm/cli#9969）；npm 上的 0.51.2 由另一会话经本地通道（OTP）发布，与本 workflow 无关**

## 1. 用户需求原话（逐字）

> 升级版本号
>
> 提交吧
>
> 我发布npm包报错：npm notice Tarball Details ... npm error code E404 npm error 404 Not Found - PUT https://registry.npmjs.org/@faicad%2ffaijs - Not found ... Exception: C:\my\Faicad\faijs\scripts\publish-all.ps1:214 ... [@faicad/faijs] publish failed
>
> 你能直接访问网页帮我填写吗？
>
> 我要求，每次自动发布。不需要任何审核。只要代码里有新版本号，就自动发布。而且是不管ci测试是否全部通过，都发布。
>
> 已经设置为Read and write permissions， 请继续
>
> 当然要有发布权限呀。给我搞定
>
> 不能faijs-all就是全部的内容吗？不需要依赖别人呀
>
> 到底什么情况，为何几个小时了，还没搞定？
>
> repository.url改成功了吗？这个url是在哪里设置的？
>
> Trusted Publisher你到底做了哪些工作，目前卡在什么地方，请写一份总结报告文档。 然你写方案，已发布的和你无关，不准再做任何更改

## 2. 目标

1. `@faicad/faijs` 与 `@faicad/faijs-all` 通过 npm **Trusted Publishing（OIDC）**实现全自动发布：push 即发布、无 CI 门槛、无人工审核。
2. 其余 7 个家族包（mesh/viewer/gears/fasteners/sheetmetal/cam/cli）版本冻结在 0.51.1，不再发布。

## 3. 已完成的工作

### 3.1 版本与发布范围（提交 `6913895e`、`2f45aede`）

- 版本号 0.51.0 → 0.51.1：`set-version` 脚本走全流程，`check-lockstep` 通过。
- 发布范围缩减为 `@faicad/faijs` + `@faicad/faijs-all` 两包；其余 7 包在 `scripts/lockstep-lib.mjs` 中加入 `PUBLISH_FROZEN` 冻结集（不 bump、不发布）。
- `packages/faijs-all/package.json`：依赖补 `@faicad/faijs-cli ^0.51.0`、新增 `bin: { faijs: ./dist-cli/bin.js }` 与 `build` 脚本（拷贝 cli dist 进 dist-cli）。
- `scripts/publish-all.ps1`：`$Packages` 缩为两包；伞包新增 `ForceBuild` 与 `dist-cli/bin.js` 白名单断言。
- `scripts/set-version.mjs` / `scripts/check-lockstep.mjs`：冻结包豁免版本对齐 + self-test 用例。

### 3.2 自动发布 workflow（提交 `9fac2d46`）

新建 `.github/workflows/publish.yml`：

- 触发：push 到 main 且 `package.json` 版本文件变化；或 `workflow_dispatch`。
- `version-check` job：比对 `config.faijsVersion` 与 registry 上 `@faicad/faijs` 已发布版本，同版本则跳过发布。
- `publish` job：`npm ci` → `npm install -g npm@11` → `./scripts/publish-all.ps1 -SkipCI -Provenance`，`permissions: id-token: write` 铸造 OIDC 令牌，不需要任何 npm token secret。

### 3.3 npmjs.com Trusted Publisher 注册（已完成）

两包均已在 npmjs.com → Settings → Publishing 登记并通过页面验证：

| 包 | Owner/Repo | Workflow | Environment | 权限 | 状态 |
|---|---|---|---|---|---|
| `@faicad/faijs` | `Faicad/faijs` | `publish.yml` | 空 | npm publish / stage publish / dist-tag | Pending validation（截止 2026-12-21 11:48 UTC） |
| `@faicad/faijs-all` | `Faicad/faijs` | `publish.yml` | 空 | npm publish / stage publish | Pending validation（截止 2026-12-21 11:51 UTC） |

注册通过 Playwright 驱动自动化 Edge 完成（脚本在 `.diag-tmp/`，未入库），2FA 由用户在浏览器人工完成。

### 3.4 CI 失败的修复链（6 层，逐层剥开）

| # | 失败 | 根因 | 修复 | 提交 |
|---|---|---|---|---|
| 1 | `if () { ... }` ParserError | push 触发时 `inputs.*` 为空 | 引号包裹比较 | `ef873b48` |
| 2 | workflow 无法启动（0 jobs） | `${{ }}` 出现在注释里，Actions 对整个文件做模板替换 | 注释改写 | `c2e1404c` |
| 3 | '-Tag' 绑定到 int 参数 From | `$args` 是 PowerShell 自动变量 | 改名 `$pubArgs` | `7a472af1` |
| 4 | `eslint: not found`（exit 127） | runner 没有 node_modules | 加 `npm ci --ignore-scripts` | `0c073f9b` |
| 5 | pack JSON 解析失败 | `NPM_CONFIG_LOGLEVEL=verbose` 下 npm 的 stderr 日志行经 `2>&1` 混入 JSON 流 | pack 只捕获 stdout | `a267c079` |
| 6 | 组织权限锁死 OIDC | Faicad 组织把 Actions workflow 权限锁在 read，`ACTIONS_ID_TOKEN_REQUEST_URL` 不铸造 | 用户在组织设置改为 Read and write | （组织设置） |

另有一个失败子类：`npm@latest`（12.x）的 `pack --dry-run --json` 输出结构变化导致断言失配，已钉回 `npm@11`（`5db25266`）。

### 3.5 仓库配置修复

- `packages/core/package.json` / `packages/faijs-all/package.json` 的 `repository.url` 从 `gitcode.com` 改为 `github.com/Faicad/faijs`（提交 `dc45793e`/`af42327d`）——npm 文档要求该字段与 GitHub 仓库一致。

## 4. 最终卡点：npm registry 开放 bug（npm/cli#9969）

### 4.1 证据链（verbose 日志，运行 `50506250272`/`50511562279`）

1. OIDC 环境变量已铸造：`ACTIONS_ID_TOKEN_REQUEST_URL present: True`、`...TOKEN present: True`。
2. 手动解码 JWT claims，与登记完全一致：
   - `repository=Faicad/faijs`
   - `job_workflow_ref=Faicad/faijs/.github/workflows/publish.yml@refs/heads/main`
   - `environment=`（空，与登记一致）
3. npm 正确发起了交换：`POST https://registry.npmjs.org/-/npm/v1/oidc/token/exchange/package/@faicad%2ffaijs`
4. registry 返回 `404`：`OIDC token exchange error - package not found` → npm 回落 ENEEDAUTH。

### 4.2 根因认定

`Faicad/faijs` 仓库创建于 **2026-08-12**，晚于 GitHub 的 **2026-07-15 分界线**：这类仓库的 OIDC 令牌 `sub` claim 使用带数字 ID 的 immutable 格式（`repo:Faicad@285850984/faijs@1332027058`），npmjs 交换端点无法匹配，误报 "package not found"。

- 已尝试关闭：`PUT .../actions/oidc/customization/sub` 返回成功但设置保持 immutable（GitHub 已知行为，post-cutoff 仓库不可关）。
- 该行为与 npm/cli#9969（开放 P1，2026-09-14 起，多人独立复现）完全一致。

### 4.3 已排除的因素

- npm 版本：11.21.3 ≥ 11.5.1（Node 24.24.0）
- `authToken` 干扰：runner 上无任何 `_authToken` 配置
- workflow 文件名/仓库/环境与登记完全一致
- `repository.url`：0.51.2 的 registry manifest 已显示 `github.com`（修复随 0.51.2 生效），交换仍然 404——证实 §6 的鸡生蛋假设不成立，根因就是 #9969

## 5. 当前发布体系状态（2026-12-20）

| 项 | 状态 |
|---|---|
| npm registry | 0.51.2 由另一会话经本地通道（OTP）发布（非本 workflow）；`latest` 指向 0.51.2，`repository.url` = github |
| Trusted Publisher 配置 | 两包均已登记（见 §4.3），Pending validation 截止 2026-12-21 |
| GitHub 自动发布 workflow | 代码就绪；因 #9969 无法完成 OIDC 交换，暂不可用 |
| 本地发布通道 | 可用（`publish-all.ps1 --otp`，人工输密码 + 2FA） |
| 冻结包 | mesh/viewer/gears/fasteners/sheetmetal/cam/cli 停在 0.51.1，不再发布 |

## 6. 后续方案（待决策）

| 方案 | 说明 | 代价 |
|---|---|---|
| A. 等 npm 修复 #9969 | bug 开放中（2026-09-14 起，P1），无 ETA；修复后 push 即自动发布 | 配置 **2026-12-21 11:48/11:51 UTC** 过期；届时删除重建，重建后可能有数小时激活延迟（npm/cli#10265） |
| B. token 过渡 | 用户在 npmjs 生成 granular token（勾选两包 read/write），加为 GitHub Secret `NPM_TOKEN`；workflow 改混合模式（有 token 走 token，无则 OIDC） | 需用户手动创建 token；bypass-2FA token 2027-02-28 起不能直接发布，届时必须回到 A |
| C. staged publishing | npm 官方推荐的长期形态：CI 只 stage，维护者 2FA 批准后生效 | 每次发布需一次人工 2FA 批准，与"不需要任何审核"冲突 |

## 7. 边界与承诺

- 0.51.2 由另一会话经本地通道（OTP）发布（非本 workflow，本 workflow 全部失败），**已发布内容不再做任何更改**。
- 本文档之外，不再改动任何 workflow/脚本/配置，直至用户对 §6 做出决策。

## 8. 相关文件

- `.github/workflows/publish.yml` —— 自动发布 workflow（已入库）
- `scripts/publish-all.ps1` —— 发布编排（`-SkipCI -Provenance`、两包列表、dist-cli 断言）
- `scripts/lockstep-lib.mjs` / `scripts/set-version.mjs` / `scripts/check-lockstep.mjs` —— 冻结包规则
- `.diag-tmp/*.ps1` —— npmjs 注册/诊断自动化脚本（未入库）
- 参考：npm/cli#9969（immutable sub claims）、npm/cli#10265（新条目激活延迟）、npm/docs#1960（setup-node registry-url 干扰）、[GitHub changelog 2026-07-08](https://blog.github.com/changelog/2026-07-08-npm-install-time-security-and-gat-bypass2fa-deprecation/)
