#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

# Windows guard — use ci.ps1 instead
case "$ROOT" in
  /mnt/*)
    echo "ERROR: ci.sh is a Linux/macOS script. On Windows, run: pwsh -NoProfile scripts/ci.ps1" >&2
    exit 1
    ;;
esac

cd "$ROOT"

echo "==> 1/8  npm run lint"
npm run lint

echo "==> 2/8  npm run typecheck（根 + workspaces）"
npm run typecheck
npm run typecheck --workspaces --if-present

echo "==> 3/8  npm run build（core → 门面）"
# Ensure workspace junctions exist (npm workspaces may fail to create them)
if [ ! -f "node_modules/@faicad/faijs/package.json" ]; then
    echo "    [ci] workspace junction missing — running npm install"
    npm install
fi
npm run build

echo "==> 4/8  npm run test --workspaces"
set +o pipefail
npm run test --workspaces --if-present --no-color 2>&1 | tee /tmp/vitest-out.txt
exit_code=${PIPESTATUS[0]}
set -o pipefail

if [ "$exit_code" -ne 0 ]; then exit "$exit_code"; fi
# Check for unexpected stderr — allowlist known false positives
unexpected_stderr=""
while IFS= read -r line; do
  if [[ "$line" == "stderr |"* ]]; then
    IFS= read -r content
    unexpected_stderr="${unexpected_stderr}${line}"$'\n'"${content}"$'\n'
  fi
done < /tmp/vitest-out.txt
if [ -n "$unexpected_stderr" ]; then
  echo ""
  echo "ERROR: Tests produced unexpected stderr output — all test stderr must be resolved." >&2
  echo "$unexpected_stderr" >&2
  exit 1
fi

echo "==> 5/8  守卫：幽灵依赖 / workspaces 顺序 / 包族版本 lockstep / 发布包 zero-three / 包图无环 / 导出面 / dist 脱节"
node scripts/check-ghost-deps.mjs
node scripts/check-workspaces-order.mjs
node scripts/check-lockstep.mjs
# 发布包 zero-three 门禁（测试基准 three-162 与 private demo 按约定放行）
node scripts/check-no-three-published.mjs
node scripts/check-facade.mjs
npx madge --circular packages/core/src
node scripts/api-surface-snapshot.mjs
# A5 / M4：dist 是构建产物（gitignored），可能落后于 src。构建后比对 src 符号表与
# dist 符号表键集，脱节则拦截 publish。fresh checkout / 未构建环境无 dist 时跳过。
node scripts/check-dist-sync.mjs
# core-decouple wrapup §4.1：brepjs 归零守卫（包名/路径零依赖）
node scripts/check-core-no-brepjs.mjs

# op 量纲声明防遗漏（D8+）：每个 defineOp/compatOp 必须声明 paramDims（或 spec）
node scripts/check-op-dims.mjs

# API 测试覆盖门禁：每个可发布包的导出 API 必须被本包测试引用（L1），
# 且每个参数必须在调用点被覆盖（L2）。基于源码 AST，不依赖 build。
for pkg in core sheetmetal faijs-gears faijs-fasteners faijs-viewer; do
  npx tsx scripts/check-api-test-coverage.ts --package="$pkg"
done

echo "==> 6/8  demo e2e（dev server 模式，M7 链路）"
cd "$ROOT"
npx playwright install chromium
npm run test:e2e -w @faicad/faijs-demo

echo "==> 7/8  demo e2e:preview（CDN/importmap 产物路径）"
npm run test:e2e:preview -w @faicad/faijs-demo

echo "==> 8/8  npm run doc-sync（文档规范检查）"
npm run doc-sync

echo "==> All CI checks passed"
