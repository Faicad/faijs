---
name: faijs-occt-wasm-upgrade
description: 在 faijs 仓库升级 occt-wasm（BREP 内核依赖）版本时使用；覆盖所有版本声明、lockfile、CDN 元数据、引擎命名空间分类、能力覆盖快照、相关测试与单步验证清单。
---

# Skill: faijs occt-wasm 升级

当用户要求把 faijs 的 `occt-wasm` 升级到某个 npm 已发布版本时使用本流程。目标是一次改齐并验证：**所有版本声明一致、生成物与快照同步、测试不测过期基准、不留旧 peer range 或旧内核快照**。

## 核心原则

- 先确认目标版本已发布并在本地安装成功（`node_modules/occt-wasm/package.json` 的实际 `version`），再改生成物和跑几何测试。
- **不能只改根 `overrides` 和 `package-lock.json`。** 全仓每个 `package.json` 的 `occt-wasm` 声明、CDN 元数据、内核版本检查脚本的样例版本都要同步，否则会出现 core peer 仍停在旧版本之类遗漏。
- 引擎命名空间台账与 `occt-op-coverage.json` 都是随内核版本更新的产物，**不允许保留旧 `upstreamVersion` 让测试继续测旧内核**；过期基线不是“与本次升级无关的既存问题”。
- 生成文件只由生成器产出，不手改；生成器报错（例如出现未分类方法）要先补台账/修生成器再重生成。
- 本机验证按仓库规则单步执行；低配本机不整条跑 CI profile，未跑项如实说明。文档与分析台账随代码同一提交，commit message 用英文 conventional commits。

## 一、同步所有版本声明

逐个修改并核对以下位置（把 `<VER>` 换成目标版本，例如 `5.29.0`）：

| 文件 | 字段与写法 |
|---|---|
| `package.json`（仓库根） | `overrides["occt-wasm"]`：精确版本 `<VER>` |
| `packages/core/package.json` | `peerDependencies["occt-wasm"]`：`^<VER>`，**不能遗漏** |
| `packages/cq-compat-compare/package.json` | `peerDependencies["occt-wasm"]`：`^<VER>` |
| `packages/demo/package.json` | `dependencies["occt-wasm"]`：`^<VER>` |
| `packages/faijs-fasteners/package.json` | `peerDependencies["occt-wasm"]`：`^<VER>` |
| `packages/faijs-gears/package.json` | `peerDependencies["occt-wasm"]`：`^<VER>` |
| `packages/faijs-viewer/package.json` | `peerDependencies` 保持精确 pin `<VER>`；同步 `devDependencies` 为 `^<VER>` |
| `packages/sheetmetal/package.json` | `peerDependencies["occt-wasm"]`：`^<VER>` |
| `cdn/lib-meta.json` | 由 `node scripts/gen-importmap.mjs` 生成，不手改 |
| `package-lock.json` | 由 `npm install`（或 `npm install --package-lock-only`）刷新；确认 `node_modules/occt-wasm` 精确为目标版本，workspace 记录同步 |
| `scripts/check-kernel-version.mjs` | 更新 `--self-test` 中写死的新旧版本样例 |

```powershell
# 修改完各 package.json 后刷新依赖与 lockfile
npm install
node scripts/gen-importmap.mjs
node scripts/check-kernel-version.mjs
node scripts/check-kernel-version.mjs --self-test
npm ls occt-wasm --workspaces

# 核对声明面没有遗漏或旧 range
git grep -n '"occt-wasm"' -- package.json 'packages/*/package.json'
git grep -n '<OLD_VER>'
```

注意：

- 手动核对安装版本时直接读文件，不用 `require('occt-wasm/package.json')`（该包 `exports` 可能不开放 `package.json`）。
- `npm ls occt-wasm --workspaces` 必须全部解析到目标版本且无 `invalid` / peer 警告。
- `package-lock.json` 中已发布第三方包自带的嵌套 `occt-wasm: "^5.6.0"` 等 peer 元数据不是本仓声明，不要手改。
- 若上游许可证或 NOTICE 有变化，才同步 `packages/core/NOTICE` 与许可证清单文档；纯版本升级不动。

## 二、更新引擎方法分类台账与命名空间生成物

`gen-engine-namespaces.ts` 会读取 `node_modules/occt-wasm/dist/index.d.ts` 的 `OcctKernel` 方法，并与分类台账比对；**发现台账外方法会报错拒绝生成**（防升级后命名空间静默缩水）。

1. 看新版本 `dist/index.d.ts` 相对旧版的 `OcctKernel` 方法增删。
2. 更新 `docs/analysis/2026-12-18-occt-smlib-api-classification.json`：
   - `source.occtWasm` 改为 `occt-wasm <VER> dist/index.d.ts`；更新 `note`、`generatedAt` 与 `counts`；
   - 在 `occt` 数组按名称顺序补齐新增方法/调整失效条目；
   - 分类口径：`occt-only` / `exempt-candidate` / `occt-only-opaque` 会暴露到 `occt` 命名空间；`common` 只走 `cad`；`not-exposed` 不暴露。新方法只有确认 smlib 有等价能力且已有对应 `cad` op 时才归 `common`，否则保守归 `occt-only`。
3. 同步 `docs/analysis/2026-12-18-occt-smlib-api-classification.md`：版本号、唯一方法总数、各类数量/占比、`occt` 命名空间暴露数、新增方法列表与说明。
4. 运行生成器并更新测试基线：

```powershell
npm run gen:engine-namespaces
```

- 生成物 `packages/core/src/api/engine-namespaces.generated.ts` 不手改；若生成器提示 `method(s) ... have no category`，先补台账再重跑。
- 更新 `packages/core/test/api/engine-namespaces.test.ts` 里写死的 `OCCT_NAMESPACE_METHOD_NAMES.length`、版本注释与“新版本新增方法”名单。
- 顺带检查同源生成器 `packages/core/scripts/gen-engine-method-map.ts`：运行 `npx tsx packages/core/scripts/gen-engine-method-map.ts`，若 `_occtKernelMethodCount` 等产物因新版本发生漂移，确认新增/变更映射后一并提交。

## 三、刷新 occt-op 能力覆盖快照

`packages/core/src/api/surface/occt-op-coverage.json` 是扫描器产物，必须按新内核重新生成，并作为本次升级的一部分验证：

```powershell
npm run scan:occt-ops
```

生成后检查：

- `upstreamVersion` 等于目标版本，`generatedAt`、`kernelMethodCount`、`contractMemberCount`、`opCount` 已更新；
- 六类（C1/C2/L3/C3/C4/C5/C6）两两不交，并集等于 `kernelMethodCount`；
- `L3` 为空（平台裸调违规为零）；
- 新版本新增的方法出现在可达集或 C4/C6 等待办中；若扫描器因 `.d.ts` 结构、声明写法或包装函数变化而误判，先修 `packages/core/scripts/scan-occt-op-coverage.ts`，不要手改 JSON 快照。

已踩过的扫描器口径坑（后续升级要留意）：

- 平台 op 的能力声明读取 `kernel: 'occt'`，不要再依赖旧 `engines` 字段；
- `brep: withResultRoles('<op>', __own_<op>Brep, ...)` 需要先解包到实现标识符；
- `get shapeCount()` 这类 accessor 不是方法，不能计入方法总数（要与命名空间台账的 TS AST 方法口径一致）；
- 扫描器里的 `PLAN_C3` / `PLAN_C5` / `PLAN_C6` 是人工判定表：方法已接入或认定已覆盖后要删掉旧条目，否则会出现重复计数或误分类。

## 四、验证与测试

先跑直接受版本升级影响的门禁和测试，再按失败域扩展：

```powershell
npx vitest run packages/core/test/api/engine-namespaces.test.ts
npx vitest run packages/core/test/occt-scan/coverage-baseline.test.ts
npx vitest run packages/core/test/brep/engine/phase0-kernel-probes.test.ts
npx vitest run packages/tests/faijs/engine-compare/occt-vs-smlib.test.ts

node scripts/check-lockstep.mjs
npm run lint
npm run doc-sync

# 被改动包的类型检查（或按仓库方式跑 typecheck；低配机单步逐包）
node node_modules/typescript/bin/tsc -p packages/core/tsconfig.json --noEmit
```

处理失败时遵守：

- **先核对实际安装的内核版本**：`node_modules/occt-wasm/package.json` 若是旧版会造成成片假红，先 `npm ci` 再复跑。
- 新版 OCCT 可能修好旧缺陷、改变几何/STEP/测量结果；若旧测试断言的正是旧版行为，判定为测试基准过期后按新版本重标定容差、守卫或夹具，并在注释中写明依据，**不要为了变绿直接删断言**。
- 不要留下旧版 `occt-op-coverage.json`、旧 `OCCT_NAMESPACE_METHOD_NAMES.length` 或其他写死旧版本号的基准。
- 生成器幂等：全部改完后重跑 `npm run gen:engine-namespaces` 与 `npm run scan:occt-ops` 不应再产生新的 diff；`git diff --check` 无空白错误。

## 五、提交前自检

- 全仓 `package.json` 的 `occt-wasm` 声明全部为目标版本，`packages/core` peer 未遗漏，`faijs-viewer` 精确 pin 与 devDependencies 均同步。
- `package-lock.json`、`cdn/lib-meta.json`、`scripts/check-kernel-version.mjs` 已同步；`npm ls occt-wasm --workspaces` 全部目标版本。
- 引擎分类台账（JSON + 说明文档）、`engine-namespaces.generated.ts`、`engine-namespaces.test.ts` 已同步。
- `occt-op-coverage.json` 的 `upstreamVersion` 与统计/基线测试已同步。
- 相关测试、lint、typecheck、doc-sync 通过；本机未跑的检查如实说明。
- 一次升级作为一个连贯提交（文档随代码同提交），英文 conventional commit，例如 `chore(deps): upgrade occt-wasm to <VER>`；推送前按仓库 git 规则先 rebase 远端 main，并推送 gitcode / github（若远端缺失如实说明）。

## 相关文件与技能

- `.agents/skills/faijs-occt-wasm-pr/SKILL.md`：给 occt-wasm 上游加能力/提 PR 的流程
- `.agents/skills/faijs-git-operations/SKILL.md`：faijs git 提交与推送约定
- `scripts/check-kernel-version.mjs`：安装版本、lockfile、core peer 三方校验
- `packages/core/scripts/gen-engine-namespaces.ts`：引擎命名空间生成器
- `packages/core/scripts/scan-occt-op-coverage.ts`：occt 能力覆盖扫描器
- `docs/analysis/2026-12-18-occt-smlib-api-classification.json`：引擎方法分类权威台账
- `packages/core/src/api/surface/occt-op-coverage.json`：能力覆盖快照