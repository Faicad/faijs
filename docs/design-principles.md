# faijs Design Principles

English | [中文](design-principles.zh.md)

> Position: This document is the standing design-principles contract for adding or changing faijs APIs, covering the script-facing `cad` namespace and the supporting library layers behind it. It governs how to choose API shapes, aliases and input forms, defaults, and exception handling. It does not track plans or defects and does not reference `docs/plans/` documents.
>
> Related: [`docs/api-contract.md`](api-contract.md) owns the interface contract; [`docs/language-design.md`](language-design.md) owns the language contract; [`docs/ops-api-inventory.md`](ops-api-inventory.md) is the API manual for script authors. For a specific API, the JSDoc and those documents remain authoritative for signatures and defaults; this document states the principles used to decide them.

---

## 1. Scope and authority

These principles apply whenever an API is added, renamed, extended, or when a default or failure behavior is chosen. They apply to the `.fai.js` script surface (`cad.*`) and to faijs library exports that hosts consume. When a concrete contract (`api-contract`, `language-design`, `sketch-contract`, JSDoc) conflicts with this document, the concrete contract wins for that API and should be changed deliberately, not silently.

The goal is not to accept arbitrary input. The goal is that a semantically correct program written from the natural meaning of the API, especially by an AI that knows mainstream CAD APIs, runs without ceremony, while genuinely ambiguous or unsupported semantics fail with a clear, actionable message.

---

## 2. Reference mature CAD APIs first

New and changed APIs must be checked against comparable APIs in mature CAD libraries before choosing names, parameter order, defaults, and result shapes. Do not invent faijs-only rules when a mature library already defines the concept. Primary references are CadQuery, build123d, FreeCAD, OpenCASCADE (OCCT), and OpenSCAD; Onshape and SolidWorks are useful secondary references for feature terminology.

Representative precedents:

| Concept | Established precedent |
|---|---|
| Oriented primitive axis | CadQuery `Solid.makeCylinder(radius, height, pnt, dir, angleDegrees)` and `Solid.makeCone(..., pnt, dir, angleDegrees)` use `pnt` for the base point and `dir` for the extrusion axis |
| Plane description | CadQuery `Plane(origin, xDir, normal)` and `Workplane(inPlane, origin=...)`; named planes such as `XY`, `YZ`, `XZ`, `front`, `top` |
| Extrude up to geometry | build123d `extrude(..., until=Until.NEXT/LAST, target=...)` and `Face.extrude_until(profile, target, direction, until)`; FreeCAD PartDesign Pad `UpToFace` and custom direction |
| Draft neutral plane | OCCT `BRepOffsetAPI_DraftAngle` takes a `gp_Pln` neutral plane; Onshape extrude draft uses the sketch plane as the neutral plane and exposes pull direction separately |
| Operation history | CadQuery `History` / `Op` track `generated`, `modified`, `deleted` and `images` |
| Point membership | CadQuery/OCCT `isInside` style boolean queries; OCCT `TopAbs_State` is four-valued: `IN`, `OUT`, `ON`, `UNKNOWN` |
| Assembly import | CadQuery `Assembly.importStep(path)` / `Assembly.load(path)` read a STEP assembly tree with names, colors, and locations |

When references disagree, choose the vocabulary that is most widely used and most obvious to an AI or new user, and record the choice in the change's design note. Existing faijs names that have shipped stay canonical; a mature-library synonym is added as a runtime alias rather than silently renamed.

---

## 3. Compatibility by default

Changes to a standing API are additive. An existing script that parsed and executed must keep executing with the same geometric meaning. Do not silently reinterpret an already accepted form; removing or renaming an accepted form requires explicit approval and a migration path.

Deprecated and compatibility forms remain callable as runtime fallbacks. They are not advertised in JSDoc, parameter tables, or prompts; the canonical form is the only documented one. Existing scripts never need to be rewritten to benefit from new aliases or input forms.

A behavior may only become stricter when the previous behavior produced a misleading result (for example a silent geometric approximation); even then the new error must include the supported alternative and the canonical rewriting.

---

## 4. Write for AI intuition: semantically correct code should run

The working test is: if a competent CAD programmer or an AI, reading the API's meaning, writes a call that differs only in naming or input shape, and its geometric intent is unambiguous, it should execute. If two interpretations would produce different geometry, the call is ambiguous and must be rejected with a message that names the valid canonical forms instead of guessing.

When it is unambiguous, accept multiple aliases and multiple input forms:

- **Option-value synonyms** that denote the same concept: for example `point` and `origin` in a plane specification, `normal` and `direction` for a plane normal, `dir`, `direction`, `axis`, and `direct` for an axis vector, or a named plane string versus an explicit plane object.
- **Scalar, list, variadic, and spread forms** for set-valued operands: for example `subtract(base, tool)`, `subtract(base, [t1, t2])`, `subtract(base, t1, t2)`, and a one-level nested or spread array, plus a single-element `[base]` where a single base is expected.
- **Value shapes**: a 3-vector as `[x, y, z]` or `{ x, y, z }`; a point as a tuple or an object; a boolean option or its object shorthand where both mean the same thing.
- **Common synonyms for the operation itself**, such as camelCase and snake_case spellings of a shipped operation name, when they do not collide with another operation. The canonical name stays the one shown in JSDoc and parameter tables.

Aliases must be implemented as a runtime normalization layer in front of the canonical implementation, not as duplicate implementations. Normalization must preserve exact semantics: units, signs, axis orientation, and copy/consume behavior may never be silently changed to make a variant fit. A variant that cannot be normalized without changing meaning is rejected.

Errors are part of the interface. Every rejection must state what was wrong, which canonical form to use, and a copy-pasteable corrected call when possible. A bare "unsupported" or parser-shaped message is a defect. Unsupported capability is still an error, not a silent approximation.

---

## 5. Default behavior for abnormal conditions follows purpose and consequence

Defaults are decided by what the caller is using the result for, not by implementation convenience. Three tiers apply.

- **Tier A, result-trust failures: fail fast by default.** Anything that would silently corrupt geometry or data that a downstream consumer trusts (measurement, comparison, export, downstream modeling) must raise a stable error code with the supported alternative. This includes unsupported approximations (curved targets before an exact kernel operation exists), wrong units, dropped geometry, and lossy fallbacks. No automatic downgrade is allowed.
- **Tier B, deterministic lossless self-repair: repair and report.** When a repair is exact in meaning and does not move geometry (tolerance alignment, sewing, the coplanar boolean recovery ladder), faijs may repair automatically, but it must emit a runtime notice with a stable `W_*` or `I_*` code. Diagnostic-strict mode may escalate the notice to a failure.
- **Tier C, omittable or stylistic differences: tolerate with conventional defaults.** Missing optional metadata, alias spelling, nested versus flat array, or an omitted redundant field is accepted without noise beyond an informational notice. Defaults follow industry convention: millimetres, +Z up, radians as the angle base with explicit `DEGREE()` and `RADIAN()` helpers, and the axis or plane orientations documented by the referenced CAD API.

For acceptance and verification tooling, the verdict stays strict by default. Evidence that is suspect but not proven (for example a sliver or degenerate boolean residual) is labelled with a diagnostic grade and still counts as unverified; relaxing a pass criterion requires an explicit caller flag. Export paths that fall back to a lossy reconstruction must warn rather than pretend to be exact.

An operation must never guess when the outcome would be a different solid. If a kernel capability is missing, reject the call with the nearest exact alternative and do not expose a parameter that silently degrades; once the kernel capability lands, the same call can become exact without an API change.

---

## 6. Checklist for every new or changed API

Before implementation, confirm all of the following in the design note and cover them in tests:

1. Comparable APIs in mature CAD libraries were checked and the chosen naming, default, and semantics are recorded.
2. The canonical call form is defined, and all accepted aliases and input forms are listed with their normalization rules and ambiguity checks.
3. Existing accepted call forms keep their exact behavior, and the compatibility forms are tested.
4. Each failure or repair path is assigned to Tier A, B, or C, with a stable error code or notice code; no path silently approximates.
5. Plausible AI-written variants (the "semantically correct but differently spelled" calls) are tested to either run or produce a corrective error.
6. JSDoc documents the canonical form only; runtime aliases are not advertised there; the relevant contract and inventory documents are updated.
7. New behavior is covered by tests for the canonical form, each alias or input form, and every failure or notice path; tests include a `GOTCHA:` note when actual behavior differs from naive expectation.