# Agent Note: Chain-first AI-facing documentation sweep (P3)

Status: implemented

English | [中文](2026-12-06-chained-docs-sweep.zh.md)

## Problem

P1 (expandChains + the check() chain warning) and P2 (the Shape method face) made chained modeling executable and addressable, but every AI-facing surface still demonstrated the split or functional form: sketch-contract §6 mandated "one call per statement" as the visibility contract (with a stale claim that the extractor reports a chained statement's first call — statement-position chains register nothing at all); language-design's statement grammar (§2.3) had no production for statement-position chains, the mapping table (§3.1) had no row for them, and the §8 walkthrough modeled `cad.drill(part0, …)` / `cad.union(part3, part5)`; the 8 method-face verbs' own op JSDoc examples showed the functional form. Separately, the ops manual (docs/ops-api-inventory.md) had silently drifted: `beginSketch` (2026-12-05) had no chapter, and the six query ops from 1dd6e01 (`bounds3D` / `faceCount` / `edgeCount` / `vertexCount` / `isSolid` / `shapeType`) were never classified in `DERIVED_GROUP`, so `npm run gen-ops-api-inventory` refused to run — the regen gate is not wired into CI, and nothing had regenerated the manual since either commit.

## Decision

Docs sweep per the proposal's migration discipline (same capability demonstrates only the chained form; functional signatures stay in the API reference tables):

- **sketch-contract §6**: the "one call per statement" contract is lifted — the sketch chain is the default idiom, a statement-position chain registers **zero** metadata (not even its first call), `check` warns per line (`chained statement (line N): metadata invisible; UI hosts should expandChains`), hosts that need per-step nodes call `expandChains(code)` first, and the split form still registers one node per statement. The English side of §6's intro was also rewritten (it carried a Chinese draft).
- **language-design**: §2.3 gains a grammar production for chained statements (head = namespace call or variable, one or more method links); §3.1 gains a mapping row ("no mapping row at all" — zero registration, warning, expandChains); §8's walkthrough is chain-ified (`part0.hole({ at: cad.faceCenter(part0), radius: 2.5 })`, `part3.join(part5)`).
- **8-verb @example sweep**: the verbs' own op JSDoc examples are rewritten to the method-face chain form — `part0.fillet(...)` / `part0.chamfer(...)` / `part0.cut(...)` / `part0.join(...)` / `part0.intersect(...)` / `part0.shell(...)` (subtract → `cut`, fuse → `join`, mesh-chain lines included).
- **beginSketch gets its own manual chapter** (`@group 创建`) with the four golden examples chain-ified (plate with hole → `.extrude(10)`, slot sites, `as:'wire'` sweep spine, cursor pen + `close()`); the per-method builder examples moved out of the sketch chapter, which now keeps only the object-form `cad.sketch` parameter reference (builder parameter reference lives in sketch-contract §6).
- **Inventory regeneration**: `DERIVED_GROUP` gains the six 1dd6e01 query ops (查询 group); `docs/ops-api-inventory.md` / `.zh.md` / their i18n record regenerated — `npm run check-ops-api-inventory` reports in sync.

## Alternatives considered

- **Demonstrating both forms side by side ("equivalent form" footnotes).** Rejected: AI imitates mixed styles; the ruling keeps a single demonstrated form per capability, with functional signatures preserved in the API reference tables.
- **Wiring `check-ops-api-inventory` into CI as part of this change.** Not done: an infra decision beyond P3's scope, flagged as a follow-up. The drift this sweep fixed (missing beginSketch chapter, six unclassified ops) is exactly what that gate would have caught at 1dd6e01.
- **Keeping the builder-method examples in the sketch chapter.** Rejected: `beginSketch` is the builder entry, and the manual now points chain-form builder examples there; leaving them under `sketch` kept two authoring idioms in one chapter.

## Consequences

- AI-facing surfaces (manual chapters, walkthroughs, op JSDoc examples) demonstrate only the chained idiom; an AI reading the manual once writes chain-first code.
- The ops manual now covers `beginSketch` and the six query ops; the sketch chapter shrank to the object-form reference.
- The inventory check remains a manual gate (`npm run check-ops-api-inventory`); wiring it into CI is a proposed follow-up.
- Code blocks inside bilingual doc pairs must be byte-identical (the pairing check rejects diverging fences) — the §2.3 grammar comment stays English on both sides.
