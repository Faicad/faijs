# sheetmetal test fixtures

## `i35.step`

- Source: `D:/Faicad/faijs-step/library/027.step`, 0-based solid index 35 (the `i35` specimen).
- Exported with `extract-i35.mjs`: `182116` bytes, SHA-256 `CF2A9D98663904389EE9ABF8E9606EB375E17B6B0136FD8D3A03685BFFEDA09A`.
- The automated tests (`test/i35.test.ts`) only read this checked-in file; they never read the repository-external source STEP.

Regenerate the checked-in fixture from the source library STEP with:

```powershell
node packages/sheetmetal/test/fixtures/extract-i35.mjs
```

Optional arguments: `node packages/sheetmetal/test/fixtures/extract-i35.mjs [source.step] [output.step]`.
The script uses the faijs OCCT kernel STEP importer/exporter and selects `getSubShapes(root, 'solid')[35]`.

## `reconstruct-i35.ts`

Reference reconstruction of the same specimen using only the public `@faicad/sheetmetal` API
(`authorPart`, `addCutouts`, `addForm`). `test/i35.test.ts` imports and calls `reconstructI35()`
directly; the module maps the canonical modeling frame back into the fixture pose for STEP
export and comparison via the repository's `compareStepFiles` flow.
