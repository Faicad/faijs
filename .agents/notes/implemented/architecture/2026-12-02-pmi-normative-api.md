# Agent Note: PMI API aligned with normative characteristics and general/local split

Status: implemented

English | [中文](2026-12-02-pmi-normative-api.zh.md)

## Problem

The faijs PMI model used non-normative names and left gaps against the drawing pipeline's ann-class characteristic set. `surfaceFinish` is not a standard category — the normative name is surface texture (GB/T 131 / ISO 21920), and roughness is only its R-profile; one `surfaceFinish` type also forced every unified drawing-level indication to fabricate a `faceBySelector('>Z')` face. Four GD&T values used ASME spellings (`circularity` / `concentricity` / `profileLine` / `profileSurface`) that the ann-class node had already standardized to ISO/GB names, so an ann-class result could not be written straight into `gdtType`. Eleven GB/T 4458.4 dimension indications had no `dimType`, and six structural-element marks (center hole, spline, weld, gear data, knurl, undercut, undefined shape edge) had no PMI type at all.

## Decision

Reworked the PMI API so ann-class output maps onto faijs with no translation table, and split the ambiguous categories into separate general/local APIs.

1. **Names follow the standard.** `PmiSurfaceFinish` / `surfaceFinish()` / `addSurfaceFinish()` / `kind:'surfaceFinish'` are gone from the write side; the four ASME GD&T spellings became `roundness` / `coaxiality` / `lineProfile` / `surfaceProfile`. Legacy literals are accepted on the read side only (`kind-alias.ts`, STEP import), including the `theoreticalExact` flag promoted to `dimType:'theoreticallyExactDimension'`. `Rmax` is deliberately NOT remapped into the current parameter set.
2. **General and local are two APIs.** `addGeneralSurfaceTexture()` (target-free, written by the program for a drawing-level unified indication) and `addLocalSurfaceTexture()` (requires a `FaceTopoRef`, written by the AI/model stage). Note already had this split (`generalNote` / `localNote`). The `scope` field was not introduced — the kind and API name carry the scope, and `target` presence is type-enforced. Dimension / gdt / datum / threadHole stay single: they are inherently local.
3. **Full characteristic coverage.** `dimType` gained the eleven missing GB/T 4458.4 indications; a new `PmiFeatureDesignation` type carries the seven structural-element `featureType` values verbatim from ann-class. Two query helpers (`pmiGeneralSurfaceTextures` / `pmiLocalSurfaceTextures`) were registered in the cad namespace, the symbol table, and the ops manual.
4. **Rendering and export follow the split.** A general surface texture renders into the drawing-level global block as its parameter line — no leader, no fabricated symbol anchor; a local one renders the √ symbol on its target face. STEP export keeps explicit skip branches for both kinds (occt-wasm exposes no AP242 surface-texture binding).

## Alternatives considered

- **Keep one `surfaceTexture` type with a `scope:'general'|'local'` field.** Rejected: the field and the conditional `target` are exactly the ambiguity the user asked to remove; two kinds make the scope and the target rule compile-time facts.
- **Keep the ASME GD&T names and add a translation table in the drawing pipeline.** Rejected: ann-class already standardized on ISO/GB names, and a table adds a second source of truth; renaming faijs to the standard name makes the values identical.
- **Cover structural elements with `generalNote` text only.** Rejected for the API: a structural element has a normative category and structured parameters, so `PmiFeatureDesignation` gives ann-class a typed landing spot. Drawing-side code still emits general notes today; adopting the new type is a later node's work.
- **Write a general surface texture with `faceBySelector('>Z')`.** Rejected: that invents a face the drawing never specified; the global block needs no target at all.

## Consequences

- Scripts using `addSurfaceFinish` must move to `addLocalSurfaceTexture` (face-targeted) or `addGeneralSurfaceTexture` (drawing-level). There is no write-side alias; old data migrates on read.
- New write-side closed sets: 20 `dimType` values, 14 ISO/GB `gdtType` values. `theoreticalExact:true` still reads but new writes use the dimType value.
- The drawing pipeline (ann-class / pmi_claims / note_pmi / model prompt) must be updated separately to emit the new names and the general/local split; regression stub files and manifest stay the single source of truth for that side.
- Verified with 254 PMI/view tests, `doc-sync`, typecheck, lint and the API test-coverage gate, all green.
