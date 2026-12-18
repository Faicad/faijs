# @faicad/faijs

English | [中文](README.zh.md)

Faicad CAD execution engine for AI-assisted modeling: a `faijs` script language parser, a BREP geometry layer, a separate mesh namespace, and the `CadRuntime` orchestrator. Scripts express modeling intent; the engine executes them on the selected BREP kernel.

## Language and execution model

`faijs` is a legal subset of JavaScript that keeps only `if`/`else` control flow; all other control flow (`for`/`while`/`do`/`switch`/`try`, etc.) is rejected at every AST position. Scripts are parsed with acorn, compiled to a zero-import ESM module, and executed by the JS VM (never `eval`/`new Function`).

## Architecture layers

- **L0 text layer** (`src/lang/`): parser, metadata extraction, symbol table, static preflight.
- **L1 geometry layer**: BREP engine chain (`src/brep/`, OCCT and smlib) and the BREP-only modeling namespace.
- **L2 orchestration** (`src/cad-runtime/`): `CadRuntime` + `HostPorts`.
- **L3 host** (`src/node-host/` / `src/browser-host/`).

## Namespaces

- `cad` — the portable modeling surface. Every member carries an explicit `kernel` tag (`'common' | 'occt' | 'smlib'`); ops that smlib only partially supports carry `partial: true`.
- `occt` / `smlib` — engine-unique native methods, statically generated from each wasm package's type declarations. Common modelling capabilities are intentionally absent; use `cad` for portable scripts.
- `cad_mesh` — separate mesh modelling namespace (`@faicad/faijs-mesh`); BREP and mesh cross only through `cad.fromMesh` (mesh → BREP, lossy) and `cad_mesh.fromBrep` (BREP → mesh).

## Engine compatibility preflight

`faijs check <script> --engine <occt|smlib>` statically reports per-statement engine compatibility: `ok`, `partial`, `unsupported`, or `unknown`. `partial` means the op is only partially supported on smlib and the concrete arguments must be verified by actually running the script; `--strict` blocks on any non-`ok` finding.

## Conventions

Millimeters, +Z up, angles in degrees.

## Entry points

| Import | Contents |
|---|---|
| `@faicad/faijs` | Full API (L0–L3, incl. Node host) |
| `@faicad/faijs/browser` | Browser-safe subset (no `node:*`) |
| `@faicad/faijs/node` | Node host entry |
| `@faicad/faijs/sdk` | Third-party library authoring surface (zero heavy deps) |
| `@faicad/faijs/symbol-table` | Built-in `cad` symbol table plus the host extension registry |

## Documentation

- API contract: `docs/api-contract.md`
- Language design: `docs/language-design.md`
- Sketch contract: `docs/sketch-contract.md`
- Third-party libraries: `docs/library-dev-guide.md`
- Archive format: `docs/fai-zip-format.md`