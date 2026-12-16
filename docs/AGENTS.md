# docs/AGENTS.md — Documentation Standard

This file defines the documentation standard for the faijs repository. Read this before writing or editing any documentation.

## Tier taxonomy

| Tier | Path | Purpose | Bilingual | Notes |
|---|---|---|---|---|
| Standing docs | `docs/*.md` | Current-state reference: architecture, API, syntax, development | Yes (`.md` + `.zh.md` + `.i18n.yaml`) | One home per fact |
| Plans | `docs/plans/` | Design documents: requirements, technical analysis, implementation plan | No | Archived monthly into `yyyy-mm/` folders |
| Analysis | `docs/analysis/` | Technical analysis/comparison documents | No | No user requirements |
| Skills | `.agents/skills/` | Reusable workflows | No | SKILL.md per skill |
| Root instructions | `AGENTS.md` | Session-level standing instructions | No (English only) | |
| Subtree instructions | `*/AGENTS.md` | Subtree-specific instructions | No (English only) | |

## One home per fact

Each rule has exactly one authoritative home. Other locations link, never duplicate. If a fact changes, update the authoritative source — do not add a changelog entry.

## JSDoc documents one canonical form only

JSDoc describes exactly one canonical call form for each API. Compatibility forms, syntactic sugar, historical aliases, and deprecated forms must not appear in JSDoc prose, `@param` descriptions, or `@example` blocks. They exist only as runtime fallbacks for callers (especially AI) that did not read the documentation carefully and wrote a plausible non-canonical form; runtime errors and hints guide those callers back to the canonical form. Documentation generated from JSDoc inherits the same restriction.

## Build artifacts are generated, not authoritative

`packages/core/dist/**` is a build output (`npm run build`), gitignored, and never the source of truth. Generated *source* files — `packages/core/src/lang/symbol-table.generated.ts` and `packages/core/src/api/generated/**` — are tracked and ARE authoritative; they are produced by generators (`scripts/gen-symbol-table.ts`, `packages/core/scripts/gen-l3-surface.ts`) that you must re-run after changing their inputs (`npm run gen:surface`, `npm run gen-ops-api-inventory`). Never enumerate ops or capabilities from a built `dist` — it can lag `src` by any number of symbols (v1 勘误 M4 就是这么踩的：读 dist 比源码少一整批 op，误判 faijs 缺能力). `scripts/check-dist-sync.mjs` guards this after every build in CI (it fails when the built symbol table drifts from the source one); run `npm run build` before trusting any built artifact, and rebuild before publishing.

## Record current state, not history

Documentation describes the current state of the system. Change history lives in commit messages and PRs. Do not write "previously we did X, now we do Y" — just describe Y.

## One physical line per paragraph

Prose paragraphs must not span multiple physical lines (hard wraps). Each paragraph is one long line. Code blocks and tables are exempt.

## Slop checklist

Avoid:
- **Duplicated rules**: the same rule in multiple places
- **Narrative history**: "we used to do X, then we switched to Y"
- **Implementation status comments**: "TODO", "FIXME", "not yet implemented"
- **Hand-written tables of contents**: let the renderer generate them
- **Reasoning trails**: explaining why you decided something in the doc (put it in the commit message or PR)
- **Paragraph walls**: unbroken walls of text — use structure (headings, lists)
- **Emphasis inflation**: excessive bold/italic

## Bilingual pairing

In-scope documents (standing docs, README) must have:
- `foo.md` (English)
- `foo.zh.md` (Chinese)
- `foo.i18n.yaml` (consistency record with git blob hashes)

**Exceptions** (not in scope): `docs/plans/`, `docs/analysis/`, `AGENTS.md`, `docs/AGENTS.md`, `SKILL.md` files.

See [docs/i18n/README.md](i18n/README.md) for the pairing contract.

## `docs/plans/` management

- New design documents go in `docs/plans/` root with `yyyy-mm-dd-topic.md` naming
- Status field: **方案（未实施）** / **实施中** / **已落地** / **已废弃**
- Monthly on the 1st, last month's documents are moved into `docs/plans/yyyy-mm/` folders
- Yearly on January 1st, the previous year's month folders are wrapped into `docs/plans/yyyy/`
- Archived documents are frozen; only status annotations may be updated
- **严禁修改或引用已归档的 plans 子文件夹（`docs/plans/yyyy-mm/`）里的文件**

## Non-`docs/plans/` documents must not reference `docs/plans/`

`docs/plans/` documents are provisional: they record an in-session proposal, get archived monthly, and their status flips from 方案（未实施） to 已落地/已废弃. No document outside `docs/plans/` may reference or link to a `docs/plans/` document — a plan must never become a citation target. Every non-`docs/plans/` document is self-contained: standing facts live in standing docs and technical analysis in `docs/analysis/`. Mentioning the `docs/plans/` tier itself in governing text (this file, `AGENTS.md`) is governance prose, not a reference.
