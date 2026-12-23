/**
 * lockstep-lib — shared definition of the faijs package-family lockstep rule.
 *
 * The family is every publishable `@faicad/*` package under `packages/`. They all
 * ship under ONE version, declared once in the root `package.json`
 * (`config.faijsVersion`) and mirrored into every family member's `version` field
 * by `set-version.mjs`. `check-lockstep.mjs` enforces both halves of the rule:
 *
 *   1. version equality — every family member's `version` == `config.faijsVersion`;
 *   2. range coherence — every registry-range `@faicad/*` dependency points at the
 *      family version line (`^<major>.<minor>.0`).
 *
 * The second half exists because of a 2026-09 incident: `faijs-gears` had bumped
 * itself to 0.16.x while its `dependencies` still declared `"@faicad/faijs-cadquery":
 * "^0.14.0"`, so a CDN build resolved a stale `cq-compat@0.14.1` and the package
 * graph broke. Version equality alone cannot catch that; both halves are needed.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const packagesDir = join(repoRoot, 'packages')

/**
 * Packages excluded from the family. They are `private: true` and never published,
 * so their version fields are not release-relevant. The `private` filter in
 * `readFamily` already covers them; the explicit set documents the intent and
 * guards against a package being un-privatized by accident.
 */
export const FAMILY_EXCLUDE = new Set([
  '@faicad/faijs-fixtures',
  '@faicad/faijs-tests',
  '@faicad/faijs-demo',
])

/**
 * Packages that are part of the local workspace but are NOT published to the
 * npm registry (or are frozen and no longer re-published). They are excluded
 * from:
 *   - rule 2 (range coherence): no current registry version exists to check
 *     against, so a registry range pointing at them would always be a broken
 *     promise. No family member should declare a registry range to a
 *     never-published package; if a build needs its dist, the dist must be
 *     copied into the consumer's tarball (as `faijs-all` does with
 *     `dist-bundled/` and `dist-cli/`).
 *   - rule 3 (CDN pin): the CDN pin table must not contain a URL that does not
 *     exist on the registry.
 *   - gen-importmap.mjs: the CDN pin/importmap must skip them.
 *
 * 2026-12-20 publish-scope reduction: only `@faicad/faijs` and
 * `@faicad/faijs-all` are published from now on. The other family members
 * (mesh, viewer, gears, fasteners, sheetmetal, cam, cli) are no longer
 * re-published — their dist is bundled into `faijs-all`'s `dist-bundled/`
 * directory by the umbrella build, so external consumers get the full family
 * API from a single `@faicad/faijs-all` install without needing the individual
 * sub-packages on the registry.
 */
export const NEVER_PUBLISHED = new Set([
  '@faicad/faijs-cli',
  '@faicad/faijs-mesh',
  '@faicad/faijs-viewer',
  '@faicad/faijs-gears',
  '@faicad/faijs-fasteners',
  '@faicad/sheetmetal',
  '@faicad/cam',
])

/**
 * Packages frozen on the registry (2026-12-20 publish-scope reduction): they
 * are never re-published. Only `@faicad/faijs` and `@faicad/faijs-all` move
 * with the family version line through npm.
 *
 * What is frozen is the VERSION ON NPM, not the local `version` field: every
 * family member's local `version` follows `config.faijsVersion` (rule 1 applies
 * to all). The map below records, per frozen package, the last version actually
 * published to the registry — the only version a registry range or a CDN pin
 * may point at, because nothing newer will ever exist there.
 *
 * Since 2026-12-20 all six family members have been moved to `NEVER_PUBLISHED`
 * and their dist is bundled into `faijs-all`. This map is now empty; it is kept
 * as a structural anchor in case a package is ever re-published and needs a
 * frozen-version pin again.
 *
 * Effect on the lockstep rules:
 *   - rule 1 (version equality) applies to every family member, frozen or not;
 *   - rule 2 (range coherence): a registry range pointing AT a frozen package
 *     must stay on that package's frozen npm line (set-version must not rewrite
 *     it to the family line);
 *   - rule 3 (CDN pins): a frozen package is pinned at its frozen npm version,
 *     a moving package at its local (= family) version.
 *
 * When a frozen package is ever published again, move it out of this map and
 * back onto the family line in the same PR.
 */
export const PUBLISH_FROZEN_NPM_VERSION = new Map()

/** Names of the publish-frozen packages (derived from `PUBLISH_FROZEN_NPM_VERSION`). */
export const PUBLISH_FROZEN = new Set(PUBLISH_FROZEN_NPM_VERSION.keys())

/** Local path protocols: resolved from disk, never from the registry. */
export const LOCAL_PROTOCOLS = ['file:', 'workspace:', 'link:']

/** package.json sections scanned for `@faicad/*` ranges. */
export const DEP_SECTIONS = ['dependencies', 'peerDependencies', 'devDependencies']

/** @param {string} range @returns {boolean} */
export function isLocalRange(range) {
  return typeof range === 'string' && LOCAL_PROTOCOLS.some((p) => range.startsWith(p))
}

/** The single allowed registry range for a given family version, e.g. 0.16.1 -> `^0.16.0`. */
export function expectedRange(version) {
  const m = /^(\d+)\.(\d+)\./.exec(String(version))
  if (!m) return null
  return `^${m[1]}.${m[2]}.0`
}

/** @returns {object} the root package.json */
export function readRootPackage() {
  return JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8'))
}

/**
 * The lockstep family version: root `config.faijsVersion`. The root package is
 * `private`, so its own `version` field is not the release version — `config.faijsVersion` is.
 * @returns {string|null} the declared family version, or null if absent/invalid
 */
export function familyVersion(rootPkg = readRootPackage()) {
  const v = rootPkg?.config?.faijsVersion
  return typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v) ? v : null
}

/**
 * The CDN release pin mirror (`cdn/versions.json`), generated by `gen-importmap.mjs`
 * and consumed by the plan-b exact-pin browser lib loader. It is a second home for
 * the same version fact, so the guard asserts it tracks the family.
 * @returns {Record<string, string>|null} the parsed map, or null when the file is absent
 */
export function readCdnVersions() {
  const p = join(repoRoot, 'cdn', 'versions.json')
  if (!existsSync(p)) return null
  return JSON.parse(readFileSync(p, 'utf8'))
}

/**
 * Read every `@faicad/*` workspace package under `packages/`.
 * @param {{ includePrivate?: boolean }} [opts] - include `private: true` packages
 *   (fixtures / tests / demo) in the result; off by default.
 * @returns {Map<string, { name: string, dir: string, version: string, private: boolean, pj: object }>}
 */
export function readFamily({ includePrivate = false } = {}) {
  const out = new Map()
  for (const entry of readdirSync(packagesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const pjPath = join(packagesDir, entry.name, 'package.json')
    if (!existsSync(pjPath)) continue
    const pj = JSON.parse(readFileSync(pjPath, 'utf8'))
    if (!pj.name || !pj.name.startsWith('@faicad/')) continue
    const isPrivate = pj.private === true
    if (isPrivate && !includePrivate) continue
    if (!includePrivate && FAMILY_EXCLUDE.has(pj.name)) continue
    out.set(pj.name, {
      name: pj.name,
      dir: entry.name,
      version: String(pj.version ?? ''),
      private: isPrivate,
      pj,
    })
  }
  return out
}

/**
 * The two lockstep rules, as a pure function over an in-memory family.
 *
 * Split out of `check-lockstep.mjs` so the rules can be exercised against synthetic
 * package sets (`--self-test`) instead of only against whatever the working tree
 * happens to contain — a guard that has never been seen to fail is not evidence.
 *
 * @param {Map<string, {name: string, version: string, pj: object}>} family
 * @param {string|null} declared - the root `config.faijsVersion`
 * @param {Record<string, string>|null} [cdnVersions] - parsed `cdn/versions.json`
 *   (the release-path version mirror); rule 3 is skipped when null/undefined and
 *   never applies to `private` members (they are not published, so they have no pin).
 * @param {{ frozenNpmVersions?: Map<string, string>, neverPublished?: Set<string> }} [policy] -
 *   optional policy override used ONLY by `--self-test` to exercise frozen-member rules
 *   even when the real release policy currently has an empty `PUBLISH_FROZEN_NPM_VERSION`.
 *   Real callers pass 3 args and always use the real policy constants.
 * @returns {string[]} human-readable violations, empty when the family is aligned
 */
export function collectViolations(family, declared, cdnVersions = null, policy = {}) {
  const frozenMap = policy.frozenNpmVersions ?? PUBLISH_FROZEN_NPM_VERSION
  const neverPublished = policy.neverPublished ?? NEVER_PUBLISHED
  const violations = []

  // Rule 1: version equality against the single source of truth — for every
  // family member. Publish-frozen packages freeze their version ON NPM, not
  // locally: their local `version` follows the family line like everyone else's.
  if (!declared) {
    violations.push(
      'root package.json config.faijsVersion is missing or not a valid MAJOR.MINOR.PATCH — declare the family version there',
    )
  } else {
    for (const [name, info] of family) {
      if (info.version !== declared) {
        violations.push(
          `${name} is ${info.version || '(no version)'} but the family version is ${declared} ` +
            `— run \`node scripts/set-version.mjs ${declared}\` to align the whole family`,
        )
      }
    }
  }

  // Rule 2: every registry-range @faicad/* entry points at the version line that
  // actually exists for the target on the registry — the frozen npm line for a
  // publish-frozen target, the family line for everything else. Never-published
  // targets are skipped: no registry version exists, so a range is always wrong;
  // a family member that needs their dist must copy it (as faijs-all does with
  // dist-bundled/ and dist-cli/), not declare a registry range.
  //
  // Never-published packages are also skipped as *declarers*: their
  // dependencies are resolved via the local workspace, not the registry, so
  // a registry range in their package.json is inert. Only published packages
  // (those NOT in NEVER_PUBLISHED) are checked as declarers — their
  // dependencies end up in the npm tarball and must resolve on the registry.
  for (const [name, info] of family) {
    if (neverPublished.has(name)) continue // not published — its deps are workspace-internal
    for (const section of DEP_SECTIONS) {
      for (const [dep, range] of Object.entries(info.pj[section] ?? {})) {
        if (!dep.startsWith('@faicad/')) continue
        if (isLocalRange(range)) continue
        const target = family.get(dep)
        if (!target) continue // not a family member (external package)
        if (neverPublished.has(dep)) {
          violations.push(
            `${name} -> ${dep} (${section}): "${range}" but ${dep} is never published to npm — ` +
              `copy its dist into the consumer tarball instead of declaring a registry range`,
          )
          continue
        }
        const registryVersion = frozenMap.get(dep) ?? target.version
        const expected = expectedRange(registryVersion)
        if (!expected) {
          violations.push(
            `${name} -> ${dep} (${section}): cannot derive the expected range from target registry version "${registryVersion}"`,
          )
          continue
        }
        if (range !== expected) {
          violations.push(
            `${name} (${info.version}) -> ${dep} (${section}): "${range}" but the registry line for ${dep} is ${registryVersion}; ` +
              `expected "${expected}" — a stale range makes a CDN build resolve an old ${dep}`,
          )
        }
      }
    }
  }

  // Rule 3: the CDN release pin mirror tracks the registry version — the frozen
  // npm line for a publish-frozen member, the family (= local) line otherwise.
  // Never-published members are exempt: they have no registry version, so the
  // mirror must not contain a pin for them.
  if (cdnVersions) {
    for (const [name, info] of family) {
      // Private packages are never published, so `gen-importmap.mjs` emits no pin
      // for them (it skips `private: true`) — and a pin would name a URL that does
      // not exist on the CDN. `--include-private` widens rules 1 and 2 (keep the
      // whole workspace on one version line) but must not widen rule 3.
      if (info.private) continue
      if (neverPublished.has(name)) continue
      const expectedPin = frozenMap.get(name) ?? info.version
      const pinned = cdnVersions[name]
      if (pinned === undefined) {
        violations.push(
          `cdn/versions.json has no pin for ${name} — run \`node scripts/gen-importmap.mjs\` ` +
            `(the plan-b exact-pin loader would fall back to unpinned resolution for it)`,
        )
      } else if (pinned !== expectedPin) {
        violations.push(
          `cdn/versions.json pins ${name}@${pinned} but the registry line for ${name} is ${expectedPin} — ` +
            `run \`node scripts/gen-importmap.mjs\``,
        )
      }
    }
  }

  return violations
}
