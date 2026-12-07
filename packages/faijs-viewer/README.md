# @faicad/faijs-viewer

English | [中文](README.zh.md)

The reference way for **any third-party host** to open and render a project `.fai.zip` 3D document. The viewer reads the container, executes the active (or requested) model through `@faicad/faijs`, and returns host-agnostic tessellated mesh data — no THREE, no DOM, and no GL library required on the return value.

This package does **not** depend on `sheetmetal` or `cq-compat`. Its preset libraries — `@faicad/faijs`, `@faicad/faijs-sketch` and `@faicad/faijs-extra` — are family peers the host provides, and third-party faijs libraries (e.g. `@faicad/faijs-gears`) are loaded on demand at execution time (see [Dynamic library loading](#dynamic-library-loading)). It is the reference SDK for "a third party needs only one **viewer** package to view a `.fai.zip`".

## v1 API

```ts ignore-check
import { openFaiZip } from '@faicad/faijs-viewer'

const result = await openFaiZip(bytes, {
  wasm: {
    occtUrl: 'https://your-cdn/occt-wasm.wasm',          // BREP-chain engine
    manifoldUrl: 'https://your-cdn/manifold.wasm',        // mesh / CSG engine
  },
  // modelId?: string                      // pick a model; default is manifest.active, else models[0]
  // mode?: 'auto' | 'brep' | 'mesh'       // default 'auto' (static BREP/mesh dispatch)
  // sketch?: { planegcsUrl: '...' }       // browser-only: constraint-solver wasm URL (see below)
  // libs?: { allow: ['@faicad/faijs-gears'], versions: { '@faicad/faijs-gears': '0.29.2' } }
  //                                       // dynamic third-party libraries (see below)
})

// result.meshes — structured mesh data; the host does the actual rendering.
for (const mesh of result.meshes) {
  // mesh.name       display label
  // mesh.positions  Float32Array, interleaved x/y/z triangle vertices
  // mesh.indices    Uint32Array, groups of 3 triangle indices
}
```

Three outcomes:

| case | form |
|---|---|
| `wasm` missing or either of the two urls empty | **throws** (`E_WASM_URL`; a caller contract violation, never returned as `error`) |
| invalid bytes / empty source / execution failure / no visible geometry | returns `result.error`, `code ∈ { E_CONTAINER, E_SOURCE, E_EXECUTION, E_NO_GEOMETRY }` |
| success | returns structured `meshes` |

Real FreeCAD-converted containers call `cad.createSketch` and the editor-extension ops (`cad.fai_*`, `cad.group`, `cad.text`, …); the viewer merges the sketch + faijs-extra namespaces into the default `cad` binding and backs sketch with a constraint solver (see below). `@faicad/faijs-draw` is deprecated and deliberately not merged — a `cad.draw` call fails as an unknown callee.

## Single `.fai.js` scripts

A `.fai.js` file on disk has no container manifest. `openFaiSource` executes the source text directly and shares the same engine wiring, options and `OpenFaiResult` as `openFaiZip`:

```ts ignore-check
import { openFaiSource } from '@faicad/faijs-viewer'

const source = await file.text() // or any host-side read
const result = await openFaiSource(source, {
  wasm,
  entryKey: 'Box.fai.js',        // relative-import base + result.sourceFile
  // projectLoader: hostModules, // optional: resolves `import './other.fai.js'`
  // assets: hostAssets,         // optional: backs `cad.load` / `cad.loadByKey`
})
```

`result.modelId` is empty because a single script has no container model id. Without `projectLoader` / `assets`, the script must be self-contained; a relative import or a `cad.load` of a sibling file needs the host-supplied resolver. Render failures use `E_SOURCE` (empty source), `E_EXECUTION` and `E_NO_GEOMETRY`; `E_CONTAINER` never occurs.

## `cad.createSketch` and the constraint solver

`cad.createSketch` (from `@faicad/faijs-sketch`) requires a separate **planegcs** constraint-solver wasm. How it is sourced differs by runner:

- **Node / worker** — the solver auto-loads from the installed `@salusoft89/planegcs` package; no `sketch` option is needed.
- **Browser** — self-host `planegcs.wasm` and pass its URL: `openFaiZip(bytes, { wasm, sketch: { planegcsUrl: 'https://your-cdn/planegcs.wasm' } })`. Without a URL the solver is not installed; a `cad.createSketch` op fails with `E_SKETCHC_NO_SOLVER`, reported through `result.error`.

Note: the converted sketch input must follow the sketch op's contract (`shapes` or `geoms`). A converter that emits `cad.createSketch({ contours: [...] })` is not currently accepted and fails with `E_SKETCHC_NO_GEOMS` — tracked in the faijs family, not this viewer package.

## Dynamic library loading

A `.fai.zip` model may `import` any third-party faijs library — the set cannot be known in advance. The engine already loads namespace imports lazily at execute time (`autoLoadLibsFromImports` → `HostPorts.libLoader`), and this viewer builds that loader for you:

- **browser host** — dynamic `import()` from the jsDelivr CDN (version-pinned `+esm` direct links when `libs.versions` is provided);
- **Node host** — `import(pkg)` from installed packages, defaulting to `@faicad/`-scoped libraries unless `libs.allow` is given.

Configure it through `OpenFaiZipOptions.libs`:

```ts ignore-check
const result = await openFaiZip(bytes, {
  wasm,
  libs: {
    allow: ['@faicad/faijs-gears'],                        // whitelist (a .fai.zip is untrusted input — production hosts should set this)
    versions: { '@faicad/faijs-gears': '0.29.2' },          // pin to the host engine's version line
    // aliases?: { gears: '@faicad/faijs-gears' },          // script specifier → npm package name
    // cdnBase?: 'https://cdn.jsdelivr.net/npm/',            // browser CDN base
    // enabled?: true,                                      // false disables dynamic loading entirely
  },
})
```

Preset libraries (core, sketch, faijs-extra — merged into `cad`) never pass through the loader. Loading or version-verification failures surface as structured `E_EXECUTION` on `result.error`, never a throw. A library whose `contractVersion` does not match the host engine is rejected loudly — keep `libs.versions` pinned to the same version line as `@faicad/faijs` the host runs.

## Both wasm urls are required, and they must be self-hosted

A `.fai.zip` has **no baked mesh** — models execute at runtime, which requires the engine wasm. v1 does not bundle them; the host provides and self-hosts:

- **occt-wasm** — BREP-chain engine (default-required).
- **manifold** — mesh/CSG engine (also used for the tessellation of BREP output).

The viewer's BREP chain runs on OCCT only. **Do not depend on `brepkit-wasm`**: this package never registers a brepkit kernel, so a brepkit wasm shipped or fetched by a host is dead weight.

Self-host the two files (do not rely on an upstream CDN's uptime) and pass their urls to `openFaiZip`:

1. Copy `dist/occt-wasm.wasm` from the `occt-wasm` npm package into your static directory.
2. Copy `manifold.wasm` (package root) from `manifold-3d` into your static directory.

For a concrete browser binding, see `packages/demo/main.ts#initOcct`, which registers `OcctKernel.init({ wasm: occtUrl })` on core's `setOcctWasmInitFn`; this viewer package installs the two urls into core's `setOcctWasmInitFn` / `setManifoldWasmUrl` hooks for you in a browser.

## Node / tests

In a Node/worker runner the two urls are still validated (v1 contract), but the engine falls back to core's locally-bundled occt/manifold auto-load — no network fetch. So a host without public internet can still fully run `openFaiZip` in a test process.

## Dependencies

- preset peers `@faicad/faijs`, `@faicad/faijs-sketch`, `@faicad/faijs-extra` — merged into the default `cad` binding (a host provides all three family packages).
- peer `three` — carried by faijs-extra's B-group ops (`cad.text` / `cad.svgExtrude` mesh path); not touched by the return value.
- peer `occt-wasm` — lazily imported only by the browser path (`bindBrowserWasm`); never loaded in Node tests.
