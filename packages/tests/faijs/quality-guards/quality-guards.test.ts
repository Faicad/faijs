/**
 * Quality guard unit tests — exercise the pure exported functions of the new
 * `scripts/*.mjs` guards and `scripts/ci.mjs` helpers directly (plus negative
 * mutations proving each check actually rejects bad input).
 *
 * Never import `check-dist-sync.mjs` here: it runs `main()` at module top level.
 * All modules below only execute `main()` when `process.argv[1]` matches.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../')

async function loadMod<T = any>(fileName: string): Promise<T> {
  const url = pathToFileURL(path.join(REPO_ROOT, 'scripts', fileName)).href
  return (await import(/* @vite-ignore */ url)) as T
}

const readRepoText = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
const readRepoJson = (rel: string) => JSON.parse(readRepoText(rel))

describe('ci.mjs — ANSI stripping, stderr zero-tolerance, command resolution and plans', async () => {
  const ci = await loadMod('ci.mjs')

  it('stripAnsi removes SGR color codes', () => {
    expect(ci.stripAnsi('\x1b[31mFAIL\x1b[0m plain')).toBe('FAIL plain')
  })

  it('findStderrBlocks catches ANSI-colored vitest stderr headers and ignores normal output', () => {
    const out = [
      '\x1b[32m ✓ test/foo.test.ts (2 tests)\x1b[39m',
      '\x1b[31mstderr\x1b[39m | test/bar.test.ts > case A',
      '  Error: kernel exploded',
      '  at foo.ts:10',
      '   ✓ test/baz.test.ts 120ms',
      '  stderr-like mention inside prose without leading pipe marker should not match stderr|',
      'stderr | test/qux.test.ts > case B',
      '  warning text',
    ].join('\n')
    const blocks = ci.findStderrBlocks(out)
    expect(blocks).toHaveLength(2)
    expect(blocks[0]).toContain('kernel exploded')
    expect(blocks[1]).toContain('warning text')
  })

  it('resolveCommand / resolveNpmCliPath resolve real files without shell shims', () => {
    expect(ci.resolveNpmCliPath()).toBeTruthy()
    expect(fs.existsSync(ci.resolveNpmCliPath())).toBe(true)
    const nodeCmd = ci.resolveCommand('node', ['-e', '1'])
    expect(nodeCmd.file).toBe(process.execPath)
    const npmCmd = ci.resolveCommand('npm', ['run', 'test'])
    expect(npmCmd.file).toBe(process.execPath)
    expect(npmCmd.args[0]).toMatch(/npm-cli\.js$/)
    expect(npmCmd.args.slice(1)).toEqual(['run', 'test'])
  })

  it('PROFILES and buildTestPlan wire pack-smoke and nightly special suites to the right profiles', () => {
    for (const p of ['static', 'tests', 'pack-smoke', 'pr-fast', 'merge-queue', 'nightly', 'publish']) {
      expect(ci.PROFILES[p], `missing profile ${p}`).toBeDefined()
    }
    const packPlan = ci.buildTestPlan('pack-smoke', ci.PROFILES['pack-smoke'])
    expect(packPlan.specialSuites.map((s: any) => s.id)).toContain('special:install-smoke')
    expect(packPlan.specialSuites.map((s: any) => s.id)).not.toContain('special:legacy-engine-compat')
    const nightPlan = ci.buildTestPlan('nightly', ci.PROFILES.nightly)
    expect(nightPlan.specialSuites.map((s: any) => s.id)).toContain('special:legacy-engine-compat')
  })

  it('runProcess returns ok=true on exit 0 and ok=false with real exitCode on failure', async () => {
    const good = await ci.runProcess({ cmd: 'node', args: ['-e', 'process.stdout.write("hi")'], tee: false })
    expect(good.ok).toBe(true)
    expect(good.exitCode).toBe(0)
    expect(good.output).toContain('hi')
    const bad = await ci.runProcess({ cmd: 'node', args: ['-e', 'process.exit(3)'], tee: false })
    expect(bad.ok).toBe(false)
    expect(bad.exitCode).toBe(3)
  })
})

describe('quality-manifest.mjs — SSOT topological order and script contracts', async () => {
  const m = await loadMod('quality-manifest.mjs')

  it('BUILD_ORDER is topologically sorted with respect to @faicad/* workspace dependencies', () => {
    const dirByPkgName = new Map<string, string>()
    for (const entry of m.BUILD_ORDER) {
      const pj = readRepoJson(`packages/${entry.dir}/package.json`)
      dirByPkgName.set(pj.name, entry.dir)
    }
    const posOf = new Map<string, number>(m.BUILD_ORDER.map((e: any, i: number) => [e.dir, i] as [string, number]))
    for (const entry of m.BUILD_ORDER) {
      const pj = readRepoJson(`packages/${entry.dir}/package.json`)
      const allDeps = { ...pj.dependencies, ...pj.peerDependencies }
      for (const depName of Object.keys(allDeps)) {
        const depDir = dirByPkgName.get(depName)
        if (!depDir) continue
        expect(posOf.get(depDir), `${entry.dir} depends on ${depDir} (${depName}) which must build earlier`).toBeLessThan(
          posOf.get(entry.dir)!,
        )
      }
    }
    expect(m.BUILD_ORDER[m.BUILD_ORDER.length - 1].dir).toBe('faijs-all')
    expect(m.buildNpmScript()).toContain('@faicad/faijs-all -- --no-build-deps')
  })

  it('STATIC_GUARDS entries with selfTest point at existing script files', () => {
    for (const g of m.STATIC_GUARDS) {
      expect(fs.existsSync(path.join(REPO_ROOT, g.args[0])), `${g.id} script missing`).toBe(true)
      if (g.selfTest) expect(g.selfTest[0]).toBe('--self-test')
    }
  })
})

describe('check-quality-manifest-sync.mjs — real repo passes and mutations are caught', async () => {
  const { validateManifestSync } = await loadMod('check-quality-manifest-sync.mjs')
  const { TSC_BUILD_PACKAGES, TEST_PACKAGES, buildNpmScript } = await loadMod('quality-manifest.mjs')

  function realInput() {
    const pkgJsons: Record<string, any> = {}
    const tsconfigs: Record<string, any> = {}
    for (const d of new Set([...TSC_BUILD_PACKAGES.map((p: any) => p.dir), ...TEST_PACKAGES.map((t: any) => t.dir)])) {
      pkgJsons[d] = readRepoJson(`packages/${d}/package.json`)
      tsconfigs[d] = readRepoJson(`packages/${d}/tsconfig.json`)
    }
    return {
      rootFiles: new Set<string>(),
      pkgJsons,
      rootPkg: readRepoJson('package.json'),
      tsconfigs,
      ciPs1: readRepoText('scripts/ci.ps1'),
      ciSh: readRepoText('scripts/ci.sh'),
      workflowYml: readRepoText('.github/workflows/ci.yml'),
      lefthookYml: readRepoText('lefthook.yml'),
    }
  }

  it('accepts the current repository wiring', () => {
    expect(validateManifestSync(realInput())).toEqual([])
  })

  it('rejects --package=. regression, stale build script, fat ci.ps1, and hardcoded workflow subsets', () => {
    const input = realInput()
    // mutate one core package check:api-coverage to the historic --package=. no-op
    input.pkgJsons.core.scripts['check:api-coverage'] = 'tsx ../../scripts/check-api-test-coverage.ts --package=.'
    // mutate one tsc package build back to non-clean tsc
    input.pkgJsons.core.scripts.build = 'tsc -p tsconfig.build.json'
    // mutate root build
    input.rootPkg.scripts.build = 'npm run build -w @faicad/faijs'
    // fat ci.ps1 with its own guard list
    input.ciPs1 = '# custom\n' + 'node scripts/foo.mjs\n'.repeat(80)
    // legacy workflow subset marker
    input.workflowYml += '\n# runs gears_subset test\n'
    const problems = validateManifestSync(input)
    expect(problems.some((p: string) => p.includes('core: check:api-coverage'))).toBe(true)
    expect(problems.some((p: string) => p.includes('core: scripts.build'))).toBe(true)
    expect(problems.some((p: string) => p.includes('root package.json scripts.build'))).toBe(true)
    expect(problems.some((p: string) => p.includes('scripts/ci.ps1'))).toBe(true)
    expect(problems.some((p: string) => p.includes('.github/workflows/ci.yml'))).toBe(true)
    void buildNpmScript
  })
})

describe('check-quality-budgets.mjs — AST escape-hatch counting and monotonic caps', async () => {
  const b = await loadMod('check-quality-budgets.mjs')

  it('counts only real bare `throw new Error` and `as unknown as` (ignores comments, strings, TypeError)', () => {
    const src = [
      "// throw new Error('comment')",
      "const s = 'as unknown as string'",
      "throw new Error('real')",
      "throw new TypeError('typed')",
      'const a = x as unknown as Foo',
      'const b = x as string',
    ].join('\n')
    expect(b.countEscapeHatchesInSource(src)).toEqual({ bareThrowNewError: 1, asUnknownAs: 1 })
  })

  it('compareBudgets rejects growth and reports improvement opportunities', () => {
    const cap = { bareThrowNewError: 10, asUnknownAsInSrc: 20 }
    expect(b.compareBudgets({ bareThrowNewError: 10, asUnknownAsInSrc: 20 }, cap)).toEqual({ problems: [], improved: [] })
    expect(b.compareBudgets({ bareThrowNewError: 11, asUnknownAsInSrc: 20 }, cap).problems).toHaveLength(1)
    expect(b.compareBudgets({ bareThrowNewError: 8, asUnknownAsInSrc: 20 }, cap).improved).toHaveLength(1)
  })

  it('compareApiExemptionBudgets rejects exemption growth and zombie baselines', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'q-budget-test-'))
    try {
      fs.mkdirSync(path.join(tmp, 'packages/demo'), { recursive: true })
      const exPath = path.join(tmp, 'packages/demo/api-coverage-exemptions.json')
      const entries = [
        { kind: 'l1', name: 'a' },
        { kind: 'l2', name: 'x', param: 'o1' },
        { kind: 'l2', name: 'x', param: 'o2' },
      ]
      fs.writeFileSync(exPath, JSON.stringify({ schemaVersion: 1, entries }))
      expect(b.compareApiExemptionBudgets(tmp, { demo: { l1: 1, l2Params: 2 } }, ['demo']).problems).toEqual([])
      const over = b.compareApiExemptionBudgets(tmp, { demo: { l1: 0, l2Params: 2 } }, ['demo'])
      expect(over.problems.some((p: string) => p.includes('L1'))).toBe(true)
      const overL2 = b.compareApiExemptionBudgets(tmp, { demo: { l1: 1, l2Params: 1 } }, ['demo'])
      expect(overL2.problems.some((p: string) => p.includes('L2'))).toBe(true)
      fs.writeFileSync(path.join(tmp, 'packages/demo/api-coverage-baseline.json'), '{}')
      const zombie = b.compareApiExemptionBudgets(tmp, { demo: { l1: 1, l2Params: 2 } }, ['demo'])
      expect(zombie.problems.some((p: string) => p.includes('zombie'))).toBe(true)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe('check-dist-clean.mjs — glob matching and orphan detection on a synthetic package', async () => {
  const d = await loadMod('check-dist-clean.mjs')

  it('globToRegExp supports ** zero-or-more directories and * single-segment', () => {
    expect(d.globToRegExp('src/**/*.ts').test('src/a.ts')).toBe(true)
    expect(d.globToRegExp('src/**/*.ts').test('src/x/y/a.ts')).toBe(true)
    expect(d.globToRegExp('src/**/*.ts').test('src/x/a.tsx')).toBe(false)
    expect(d.globToRegExp('dist/*.js').test('dist/sub/a.js')).toBe(false)
  })

  it('checkDistPackage passes clean dist and flags orphan stale output + missing export target', () => {
    const pkgRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'dist-clean-test-'))
    try {
      fs.mkdirSync(path.join(pkgRoot, 'src'), { recursive: true })
      fs.writeFileSync(path.join(pkgRoot, 'src/a.ts'), 'export const a = 1\n')
      fs.writeFileSync(path.join(pkgRoot, 'tsconfig.build.json'), JSON.stringify({
        compilerOptions: { rootDir: 'src', outDir: 'dist' },
        include: ['src/**/*.ts'],
        exclude: ['src/**/*.test.ts'],
      }))
      fs.mkdirSync(path.join(pkgRoot, 'dist'), { recursive: true })
      fs.writeFileSync(path.join(pkgRoot, 'dist/a.js'), 'export const a = 1\n')
      const pkgJson = { name: '@demo/pkg', main: './dist/a.js', exports: { '.': { default: './dist/a.js' } } }
      expect(d.checkDistPackage({ pkgRoot, pkgJson }).problems).toEqual([])

      fs.writeFileSync(path.join(pkgRoot, 'dist/deleted-module.js'), 'export {}\n')
      const orphan = d.checkDistPackage({ pkgRoot, pkgJson })
      expect(orphan.problems.some((p: string) => p.includes('orphan dist file'))).toBe(true)

      fs.rmSync(path.join(pkgRoot, 'dist/deleted-module.js'))
      const missingTarget = d.checkDistPackage({
        pkgRoot,
        pkgJson: { ...pkgJson, exports: { './sub': './dist/sub/index.js' } },
      })
      expect(missingTarget.problems.some((p: string) => p.includes('exports/main target missing'))).toBe(true)
    } finally {
      fs.rmSync(pkgRoot, { recursive: true, force: true })
    }
  })
})

describe('check-skips.mjs — AST focus/skip scan and ledger budget enforcement', async () => {
  const s = await loadMod('check-skips.mjs')

  it('scanTestSource uses AST so comments and strings mentioning it.only are not flagged', () => {
    const code = [
      "// it.only('comment only')",
      "const t = \"it.skip('string mention')\"",
      "it('runs', () => {})",
      "it.skip('real skip', () => {})",
      "describe.skip('block', () => {})",
      "it.only('focused!', () => {})",
    ].join('\n')
    const r = s.scanTestSource('packages/demo/test/x.test.ts', code)
    expect(r.only).toHaveLength(1)
    expect(r.skips).toHaveLength(2)
  })

  it('evaluateSkips rejects .only, unbudgeted skips, and expired reviewBy dates', () => {
    const cur = [{ file: 'a.test.ts', line: 3, callee: 'it.skip', argText: "'a'" }]
    const only = [{ file: 'a.test.ts', line: 9, callee: 'it.only', argText: "'b'" }]
    const baseline = [{ file: 'a.test.ts', callee: 'it.skip', argText: "'a'", reviewBy: '2026-01-01', rootCauseCode: 'BUG', planRef: 'x.md' }]
    // baseline matches current skip → only .only flagged when review check off
    const errs1 = s.evaluateSkips(cur, only, baseline)
    expect(errs1.some((e: string) => e.includes('E_TEST_ONLY_FORBIDDEN'))).toBe(true)
    expect(errs1.some((e: string) => e.includes('E_SKIP_UNREGISTERED'))).toBe(false)
    // without budget entry → unregistered skip flagged
    expect(s.evaluateSkips(cur, [], []).some((e: string) => e.includes('E_SKIP_UNREGISTERED'))).toBe(true)
    // expired review date caught with checkReviewDate
    const errs3 = s.evaluateSkips(cur, [], baseline, { checkReviewDate: true, today: new Date('2026-12-23T00:00:00Z') })
    expect(errs3.some((e: string) => e.includes('E_SKIP_LEDGER_EXPIRED'))).toBe(true)
  })
})

describe('check-package-exports-imports.mjs & check-runtime-cycles.mjs — graph & subpath boundaries', async () => {
  const exp = await loadMod('check-package-exports-imports.mjs')
  const cyc = await loadMod('check-runtime-cycles.mjs')

  it('matchesExportsKey respects exact and wildcard boundaries', () => {
    const keys = ['.', './api', './api/*']
    expect(exp.matchesExportsKey('.', keys)).toBe(true)
    expect(exp.matchesExportsKey('./api/box', keys)).toBe(true)
    expect(exp.matchesExportsKey('./apix/box', keys)).toBe(false)
    expect(exp.matchesExportsKey('./internal/secret', keys)).toBe(false)
  })

  it('scanImportsInSource flags undeclared deep subpath imports of workspace packages', () => {
    const ws = new Map([['@faicad/faijs', { '.': './dist/index.js' }]])
    const v = exp.scanImportsInSource('foo.test.ts', "import x from '@faicad/faijs/dist/internal/hidden.js'", ws)
    expect(v.length).toBe(1)
    expect(v[0].subpath).toBe('./dist/internal/hidden.js')
  })

  it('computeSccs and compareSccsToBaseline catch newly introduced and grown cycles', () => {
    const nodes = ['a.ts', 'b.ts', 'c.ts', 'd.ts']
    const adj = new Map<string, string[]>([
      ['a.ts', ['b.ts']],
      ['b.ts', ['a.ts']],
      ['c.ts', ['d.ts']],
      ['d.ts', []],
    ])
    const sccs = cyc.computeSccs(nodes, adj)
    expect(sccs).toEqual([['a.ts', 'b.ts']])
    const baseline = [['src/a.ts', 'src/b.ts', 'src/extra.ts']]
    const matched = cyc.compareSccsToBaseline([['src/a.ts', 'src/b.ts']], baseline, 'src', '/repo')
    expect(matched.problems).toEqual([])
    expect(matched.closedCount).toBe(0)
    const grown = cyc.compareSccsToBaseline([['src/a.ts', 'src/b.ts', 'src/new.ts']], baseline, 'src', '/repo')
    expect(grown.problems.length).toBeGreaterThan(0)
    const brandNew = cyc.compareSccsToBaseline(sccs, [], '/repo/src', '/repo')
    expect(brandNew.problems.length).toBeGreaterThan(0)
  })
})

describe('api-surface-snapshot.mjs & pack-smoke.mjs — pure surface classifiers', async () => {
  const snap = await loadMod('api-surface-snapshot.mjs')
  const pack = await loadMod('pack-smoke.mjs')

  it('diffSnapshots flags removed value exports, added type exports, and signature changes', () => {
    const base = {
      schemaVersion: 2,
      exportKeys: ['.'],
      missingSources: [],
      subpaths: {
        '.': { valueExports: ['foo'], typeExports: ['Foo'], signatures: { foo: { kind: 'value', sig: '(a: number) => void' }, Foo: { kind: 'type', sig: 'type = A' } } },
      },
    }
    expect(snap.diffSnapshots(base, structuredClone(base))).toEqual([])
    const mut = structuredClone(base)
    mut.subpaths['.'].valueExports = []
    mut.subpaths['.'].typeExports.push('Bar')
    mut.subpaths['.'].signatures.Foo.sig = 'type = B'
    const diffs = snap.diffSnapshots(base, mut)
    expect(diffs.some((d: string) => d.includes('E_API_EXPORT_REMOVED'))).toBe(true)
    expect(diffs.some((d: string) => d.includes('E_API_TYPE_EXPORT_ADDED'))).toBe(true)
    expect(diffs.some((d: string) => d.includes('E_API_SIGNATURE_CHANGED'))).toBe(true)
  })

  it('pack-smoke validators pass clean fixtures and reject broken font/dependency metadata', () => {
    const files = new Set(['package/LICENSE', 'package/dist/index.js', 'package/dist/assets/fonts/OpenSans-Regular.ttf'])
    const pj = { version: '0.53.0', main: './dist/index.js', exports: { '.': './dist/index.js' } }
    expect(pack.validateTarballManifest({ kind: 'core', pkgJson: pj, filePaths: files })).toEqual([])
    expect(
      pack.validateCrossPackageDeps({
        corePkg: { version: '0.53.0' },
        umbrellaPkg: { dependencies: { '@faicad/faijs': '^0.52.0' } },
      }),
    ).toHaveLength(1)
  })
})

describe('diff-coverage.mjs — P3-1 diff-cover hard gate', async () => {
  const dc = await loadMod('diff-coverage.mjs')
  const rel = 'packages/core/src/lang/example.ts'
  const abs = `fake/root/${rel}`
  const lines = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
  const coverage = {
    [abs]: {
      path: abs,
      statementMap: Object.fromEntries(lines.map((l, i) => [String(i), {
        start: { line: l, column: 0 }, end: { line: l, column: 20 },
      }])),
      s: Object.fromEntries(lines.map((l, i) => [String(i), l <= 10 ? 1 : 0])),
      branchMap: {
        0: {
          type: 'binary-expr',
          loc: { start: { line: 2, column: 4 } },
          locations: [{ start: { line: 2, column: 4 } }, { start: { line: 2, column: 10 } }],
        },
      },
      b: { 0: [1, 1] },
    },
  }
  const makeDiff = (list: number[]) =>
    `diff --git a/${rel} b/${rel}\n--- a/${rel}\n+++ b/${rel}\n` +
    list.map((l) => `@@ -${l},0 +${l},1 @@\n+line ${l}\n`).join('')

  it('parses unified diff added lines and ignores removed lines', () => {
    const parsed = dc.parseUnifiedDiff(
      `diff --git a/${rel} b/${rel}\n--- a/${rel}\n+++ b/${rel}\n@@ -10,2 +11,2 @@\n ctx\n-removed\n+added1\n+added2\n`,
    )
    expect([...parsed.get(rel)]).toEqual([12, 13])
  })

  it('passes full branch/line coverage and rejects half-covered branches even at 100% line coverage', () => {
    expect(dc.computeDiffCoverage({ diffText: makeDiff([1, 2, 3, 4, 5]), coverage }).status).toBe('ok')
    const half = structuredClone(coverage)
    half[abs].b[0] = [1, 0]
    const r = dc.computeDiffCoverage({ diffText: makeDiff([1, 2, 3]), coverage: half })
    expect(r.status).toBe('failed')
    expect(r.linePct).toBe(100)
    expect(r.problems.some((p: string) => p.includes('E_DIFF_BRANCH_COVERAGE'))).toBe(true)
  })

  it('enforces pure-logic line coverage >= 90% and ignores non-executable changes', () => {
    const low = dc.computeDiffCoverage({ diffText: makeDiff([1, 2, 3, 4, 5, 6, 7, 8, 11, 12]), coverage })
    expect(low.status).toBe('failed')
    expect(low.pureLinePct).toBe(80)
    expect(low.problems.some((p: string) => p.includes('E_DIFF_LINE_COVERAGE'))).toBe(true)
    const docs = dc.computeDiffCoverage({ diffText: makeDiff([1, 2]).replaceAll(rel, 'docs/plans/a.md'), coverage })
    expect(docs.status).toBe('no-executable-changes')
  })

  it('wires diff-cover gate into pr-fast and merge-queue profiles', async () => {
    const ci = await loadMod<any>('ci.mjs')
    expect(ci.PROFILES['pr-fast'].diffCoverage).toBe(true)
    expect(ci.PROFILES['merge-queue'].diffCoverage).toBe(true)
    expect(ci.PROFILES.static.diffCoverage).toBeUndefined()
  })
})

describe('check-mutation-proof.mjs — P3-2 P0/P1 PR mutation proof gate', async () => {
  const mp = await loadMod('check-mutation-proof.mjs')
  const valid = {
    target: 'cad.fuse',
    mutation: 'inflate union volume by 1%',
    baseline: 'E_VOLUME_MISMATCH in geometry-oracle',
    detected: true,
    test: 'packages/core/test/contract/geometry-oracle.test.ts',
    command: 'vitest run packages/core/test/contract/geometry-oracle.test.ts',
  }

  it('template fields match PROOF_FIELDS exactly', () => {
    const tpl = JSON.parse(readRepoText('scripts/mutation-proof.template.json'))
    expect(Object.keys(tpl)).toEqual(mp.PROOF_FIELDS)
  })

  it('only explicit P0/P1 bug markers trigger the gate (task ids like P1-3 do not)', () => {
    expect(mp.classifyBugFix('feat(types): close P1-3 with AnglePairs')).toBeNull()
    expect(mp.classifyBugFix('[P1] fix: handle leak on abort')).toBe('P1')
    expect(mp.classifyBugFix('P0 bug: wrong boolean result')).toBe('P0')
    expect(mp.checkMutationProof({ text: 'feat: add matrix', proof: undefined }).required).toBe(false)
  })

  it('rejects missing, incomplete, undetected or bad-test proofs and accepts a valid one', () => {
    const missing = mp.checkMutationProof({ text: '[P0] fix: bad fuse', proof: undefined })
    expect(missing.problems.some((p: string) => p.includes('E_MUTATION_PROOF_MISSING'))).toBe(true)
    expect(mp.checkMutationProof({ text: '[P1] fix: bad fuse', proof: { target: 'cad.fuse' } })
      .problems.some((p: string) => p.includes('E_MUTATION_PROOF_INCOMPLETE'))).toBe(true)
    expect(mp.checkMutationProof({ text: '[P1] fix: bad fuse', proof: { ...valid, detected: false } })
      .problems.some((p: string) => p.includes('E_MUTATION_PROOF_NOT_DETECTED'))).toBe(true)
    expect(mp.checkMutationProof({ text: '[P1] fix: bad fuse', proof: { ...valid, test: 'test/nope.test.ts' } })
      .problems.some((p: string) => p.includes('E_MUTATION_PROOF_BAD_TEST'))).toBe(true)
    expect(mp.checkMutationProof({ text: '[P0] fix: bad fuse', proof: valid })).toMatchObject({ status: 'ok', severity: 'P0' })
  })
})
