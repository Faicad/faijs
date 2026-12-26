# .faijs Language Design

English | [中文](language-design.zh.md)

> Position: this document is the **language contract** and **incremental execution contract** of `.faijs` — what may be written, how the text is executed, how generated code is named, how terminals are derived, and how the engine replays only what changed.
>
> Related: [`docs/api-contract.md`](api-contract.md) owns the interface contract (identity, statement model, terminal detection, execution, geometry dispatch); [`docs/ops-api-inventory.md`](ops-api-inventory.md) is the generated API manual for writing `.faijs` code.

---

## 1. Requirement baseline

### 1.1 Requirements (original wording)

> - **R1** Support brep / mesh / sdf (and even point-cloud reverse engineering) modeling at the same time.
> - **R2** Support multiple BREP engines — `occt` is the default and `smlib` is an opt-in alternative, with engine-exclusive APIs isolated in engine namespaces — while mesh uses manifold.
> - **R3** Support UI modeling (a click emits code) and AI modeling (text → source); this is the most important feature. Interactive running must work — UI and AI code alternate and stay compatible.
> - **R4** The faijs engine parses and validates code, eliminating errors and security risks up front; execution is handed to the JavaScript VM.
> - **R5** Geometry operations are handled by the geometry kernel; the engine embeds none — the host environment provides them via injection.
> - **R6** faijs does not handle UI state, only geometry — the biggest difference from macro languages like FreeCAD macros.
> - **R7** faijs supports UI recording and line-by-line incremental execution — the biggest difference from modeling languages like CadQuery and OpenSCAD.
> - **R8** faijs is a general-purpose language, not an op language: an op is just a function.
> - **R9** faijs must be a normal language with a normal design; every design that breaks this must go, and today's implementation does not matter. One exception: the UI generates code automatically, so AI and UI code coexist.
> - **R10** Control flow is forbidden — no `if` / `for` / `while`. Otherwise AI-generated code would break what the canvas shows and how the timeline displays.
> - **R11** The UI layer is dumb and needs deterministic naming to generate and replay code, so UI-generated code uses `partN` (N an integer index). The rule constrains only UI-generated code — hand-written and AI code may use any name.
> - **R12** In one sentence: DAG liveness, plus inputs declared as retained are not consumed. The survivors are what the canvas shows.
> - **R13** The same source code, re-executed under compliant environments with the geometry kernel and JS VM implementation switched, produces geometry equal within a given precision bound.
>
> **Current rule (authoritative definition in §2.1 and [`docs/api-contract.md`](api-contract.md) §5)**: R10 lands as — only `if`/`else` survives (at the top level and inside function bodies); `for` / `for-in` / `for-of` / `while` / `do-while` / `switch` / `try` / `throw` / `labeled` / `break` / `continue` are rejected at every AST position (top level, function body, arrow block body) with `E_CONTROL_FLOW`, independent of the security policy tier.

**Current namespace and topology boundary** (authoritative detail in [`docs/api-contract.md`](api-contract.md) §7–§8 and §11): the `cad` namespace supports BREP only, not mesh — there is no BREP/mesh switch inside `cad`. Mesh modelling lives in the separate `cad_mesh` namespace. Topology is BREP-only: mesh has no topology support at all, and only BREP shapes carry topology.


### 1.2 Hard constraints derived from them

1. **Legal JS subset** — acorn parses any `.faijs` file without error.
2. **parse-then-compile** — the parser performs syntax analysis and validation on the text and never executes it; `eval` / `new Function` / dynamic `import()` are rejected at the parser. Execution is environment-specific: on the web the text is hoisted first and then handed to the JavaScript VM; on the mini-program side faijs is interpreted. The faijs engine itself has no `ScriptIR`.
3. **Only `if`/`else` survives** — the single language-level syntax prohibition (§2.1): every other control-flow construct is rejected at every AST position; it keeps the canvas set and one-timeline-node-per-line derivable.
4. **Zero function knowledge** — no parser / compile / codegen / runtime branch depends on a function name; the machine-generated symbol table carries key existence only.
5. **UI and AI converge on the same source text** — the engine never distinguishes provenance; icons, colors and display names are host concerns.
6. **Incremental execution is mandatory** — line-by-line recording and recomputation (§6.3).
7. **Code is the single source of truth** — text is the only source; `StatementSummary` (from `analyzeCode`) is just a flat projection of the text, for host display and orchestration. `formatCodeLine` is the host editor's pure-data → text printing tool. One operation per line is a flat-format (UI recording) convention, not a consequence of the projection.
8. **Naming is a generating-side responsibility** — UI / AI / CLI call `derivePartName` when emitting code; the parser neither names nor renames.

---

## 2. Syntax contract: a legal JS subset

### 2.1 Allowed and forbidden

| Allowed | Notes |
|---|---|
| Top-level `import` | Module declaration, not control flow: one contiguous top block; the namespace must be registered |
| Top-level function definitions | Recorded as `FunctionDefIR`; not statements, they do not enter the DAG; the body may contain `if`/`else` and flat statements (§2.3) |
| **`if`/`else` blocks** | Allowed both at the top level and inside function bodies: at the top level they become a read-only block node (`kind='condition'`) executed as one unit; inside a body they are ordinary statements. All other control-flow constructs are rejected at every AST position (below) |
| **Local function calls** | `myFn(input, { … })` — bare-identifier callee from the script's own function set; four forms (§2.3), ABI in §6.2 |
| **Runtime expressions (`ExprIR`)** | A statement-variable expression is evaluated at runtime instead of folded (§2.4) |
| Statically foldable expressions | Binary / template / ternary / spread over parameters and literals fold to literals, marking `hasComputedArgs` (§2.4) |
| Any callee, any destructuring keys | The parser neither knows nor validates namespace function names |
| Member method calls | `asm1.add_constraint({ … })`; the receiver is consumed only when the statement's assignment produces geometry — a bare call (R2) or a pure-data return (R3) consumes nothing |
| `return { shape: … }` / `return [ … ]` | An explicit terminal set, overriding DAG derivation |
| `await` | Optional and stripped; codegen never emits it |

| Forbidden | Diagnostic |
|---|---|
| **All control flow except `if`/`else`** | `for` / `for-in` / `for-of` / `while` / `do-while` / `switch` / `try` / `catch` / `finally` / `throw` / `labeled` / `break` / `continue` — `E_CONTROL_FLOW` at top level, in function bodies and in arrow block bodies alike, independent of the security policy tier; array generation uses comprehensions (`map` / `filter` / `flatMap`, whose callbacks are pure data arrows: expression body or controlled block body (`const`/`let`, `if`/`else`, `return`, pure expression statements), identifier or simple destructuring params, and only whitelisted synchronous pure calls (`Math.<pure>`, `DEGREE`/`RADIAN`/`toRadians`/`parseInt`, etc., with unshadowed global root); calling `cad.*`, any registered namespace op, user functions, native methods or non-deterministic calls (`Math.random`) inside a callback is `E_CONTROL_FLOW` or `E_VALUE` in both `check()` and execution; see `packages/core/src/lang/syntax-capabilities.ts`) |
| Dynamic `import()` | `E_IMPORT` — a control-flow construct |
| `eval` / `new Function` / `new` | `E_SYNTAX` — security red line (also inside function bodies) |
| `export` | `E_SYNTAX` — declaring outputs is the engine's job |
| Imports in a function body, non-contiguous top-level imports | `E_IMPORT` |
| Calling a local function **inside a function body** | `E_STATEMENT` — callable from the top level only (v1) |
| Unknown local function name at the top level | `E_REFERENCE` — the parser knows the script's function set |
| Duplicate function names | `E_STATEMENT` — a function name must be unique |

### 2.2 File container

- **Flat format** (recommended for UI recording): a plain statement sequence; with no `export default`, the parser wraps it into a legal container before acorn and reports line numbers against the original text.
- **`export default async (cad) => { … }`** is equally legal; **`// apiVersion: N`** is an optional header, default `1`.

### 2.3 Statement forms

```
script   = import* function* (comment | param | stmt)*
param    = const <name> = <literal | foldable expression>
stmt     = (const|let) <id> = [await] <ns>.<fn>(<expr>*, { <k>:<v>, … }?)
         | const { <k1>: <id1>, … } = [await] <ns>.<fn>(<expr>*, {…}?)
         | <id> = [await] <ns>.<fn>(<expr>*, {…}?)
         | <id>.<method>({ <k>:<v>, … }?)
         | (const|let) <id> = [await] (<ns>.<fn>(<expr>*, {…}?) | <id>).<method>(<expr>*, {…}?)*   // chained modeling — the default idiom
         | (const|let) <id> = [await] <localFn>(<expr>*, { <k>:<v>, … }?)
         | <id> = [await] <localFn>(<expr>*, {…}?)          // re-assignment
         | const { <k1>: <id1>, … } = [await] <localFn>(<expr>*, {…}?)
         | [await] <localFn>(<expr>*, {…}?)                  // side-effect call
         | return { shape: <id>, name?, color?, … }
         | return [ { shape: <id>, … }, … ]
         | if (<expr>) { <stmt>* } [else { <stmt>* }]          // top-level if = read-only block node (kind=condition)
function = function <name>(<param>, …) { <body> }             // body: if/else + flat statements
```

- `<ns>` is `cad` or an imported namespace such as `mech`. Positional arguments are full expressions (§2.4): literals (`cad.box(10, 20, 30)`), declared variables, member access (`cad.hem(p0.solid, …)`), nested namespace calls, and runtime expressions are all accepted. A trailing plain object is the options slot — it carries op options only; retention is never an option there (§5.1). When several object arguments are passed positionally, every one is kept — no overwrite, no merge.
- A bare reassignment is an ordinary JS assignment to a declared variable; it is how "modify this model" reads in code.
- **Local function calls** use a bare-identifier callee from the script's own function set; positional inputs bind to the first `M` parameters, the trailing object's keys to the rest by name (ABI in §6.2). A body may not call another local function (v1).
- **Chained statements** are the default modeling idiom: `let f = cad.box(20, 20, 20).fillet({ edges: '|Z', radius: 2 })`, sketch chains `let f = cad.beginSketch('XY').rect(60, 40).extrude(10)`, and assigned member calls `let part1 = part0.hole({ … })` all execute as-is on both backends. The linkable methods are exactly the faces faijs provides — the Shape method face (`fillet` / `chamfer` / `cut` / `join` / `intersect` / `hole` / `pocket` / `shell`), the sketch builder, and the appearance/meta/PMI methods; an unknown method fails at run time, as in JS. Statement-position chains emit **no warning**; they register no metadata, so a UI host that wants per-step feature nodes calls `expandChains(code)` (env-agnostic face) to get the one-call-per-line form whose statements register normally.
- **Function bodies** may contain `if`/`else` and flat statements (loops / `switch` / exception / jump constructs are rejected at every AST position), local `let` / `const` / `var`, conditional expressions, nested functions, and any `return` value; safety red lines (`eval` / `new` / dynamic `import()` / `import` / `export` / `class` / `with`) still apply inside bodies.
### 2.4 Expressions

| Form | Result |
|---|---|
| Literal (number / string / boolean / null) | `JsonValue` |
| Parameter name, or shorthand `{ size }` | `ParamRefIR { $param }` — resolved at execution time, never folded |
| Declared variable name | `VarRefIR { $ref }` |
| Member access chain (`p0.solid`) | **`ExprIR { $expr }`** — evaluated at runtime; the walked identifiers become refs |
| Array / object (recursive) | `JsonValue[]` / `Record<string, ArgIR>` |
| Nested `<ns>.<fn>(…)` call | `CallRefIR { $call }` — a read-only query, it consumes nothing |
| Binary / template / ternary / spread over parameters and literals | Folded to a literal; the statement is marked `hasComputedArgs: true` |
| **Expression referencing a statement variable** (`n > 10 ? 20 : 10`) | **`ExprIR { $expr }`** — kept verbatim, evaluated at runtime via an arrow wrapper; marked `hasComputedArgs: true` |

An `ExprIR` is a whitelisted grammar — `Literal` / `Identifier` / `Unary` / `Binary` / `Logical` / `Conditional` / `Array` / `MemberExpression` (object chain only) / `CallExpression` over parameters, variables and literals, evaluated at runtime via an arrow wrapper; its value may be a Shape, not just JSON (this is how `cad.hem(p0.solid, …)` reaches the sheet-metal API). Folding still wins for pure parameter/literal expressions — the runtime form only kicks in when folding fails. A folded statement keeps only the literal, so the host degrades it to read-only; `hasComputedArgs` gives the host the same cue. Explicit red lines remain: `new` expressions, `await`, namespace-rooted calls and non-whitelisted calls inside expressions are rejected at parse time (`E_VALUE`), not silently accepted. Arrow functions *are* accepted as `expr-ref` argument values when they satisfy the pure data arrow rules (expression or controlled block body, `!async`, identifier or simple destructuring params, whitelisted synchronous pure calls with unshadowed global root); violations report `E_VALUE`, while calling a registered namespace inside a HOF callback reports `E_CONTROL_FLOW` first.

### 2.5 Positional arguments

Positional arguments are first-class: every argument position accepts the full expression table above, in any mix — `cad.box(10, 20, 30)` (literals), `cad.union(part0, part1)` (variable references), `cad.hem(p0.solid, { kFactor: 0.44 })` (member access + options), `cad.box(w * 2, h, d)` (foldable expressions). The last positional argument, when a plain object, is the options slot (`args` projection on the IR); object arguments in non-final positions are preserved as-is.

**A key the callee does not declare is an error, not a no-op.** Silently ignoring an unknown key is what turns a typo into a wrong model that still runs: `{ kind: 'polar' }` read as "no pattern at all" produces one instance instead of six, and nothing complains. Declared parameter objects are therefore closed sets — an undeclared key raises `E_ARGS_UNKNOWN_KEY` with the allowed keys listed, and the check runs at `check` time as well so the typo never reaches execution. Local function calls already behaved this way (`E_ARG`, §6.2); the rule now covers op parameters too.

**One concept, several spellings, normalized in one place.** Where the vocabulary of a parameter is genuinely contested in the wild (the same idea written `mode` in one tutorial page and `kind` in the next), the language absorbs the difference instead of making every author guess: aliases are declared once in a single table that the runtime, the static checker and the `check`-time counter all read. `pattern`'s mode tag (`mode` / `kind` / `type`) is the reference case — the same value spelled twice is accepted, two different values raise `E_ARGS_CONFLICT`, and an unknown value is still an error naming the legal set. This is tolerance in the *language*, not a special case inside one op: a second op needing aliases extends the same table rather than inventing a second mechanism.

### 2.6 Identifiers

Identifiers this project emits (codegen variable and parameter names, the fixed vocabulary `cad`, function names, argument names) must not be reserved in JavaScript (strict mode and module reserved words included), Python 3, C11 or Java. AI and hand-written code may use any legal JS identifier.

### 2.7 Built-in globals

A set of bare identifiers is available **without any `import`** — they resolve outside the script scope, and writing them directly is the intended usage (`cad.box(Math.max(w, 20), 1, 1)`, `cad.box(10 * INCH, 1, 1)`). The set is fixed, and its two groups differ in how they evaluate:

| Group | Names | Evaluation semantics |
|---|---|---|
| Unit constants | `MM` `CM` `METER` `MICRON` `INCH` `FOOT` `YARD` `DEGREE` `RADIAN` `GRAM` `KILOGRAM` `SECOND` | Folded statically to their base-unit number (`10 * INCH` → `254`); the folded value is never written back to source. They are reserved: a script may neither declare nor assign to them (`SEC_RESERVED_ASSIGN`). |
| JS language globals | `Math` `Number` `String` `Boolean` `Array` `Object` `JSON` `Date` `Map` `Set` `Promise` `Symbol` `RegExp` `Error` `Infinity` `NaN` `undefined` `parseInt` `parseFloat` `isNaN` `isFinite` `console` | Kept verbatim and resolved at runtime from `globalThis`; both execution backends (VM and interpreter) agree. A script declaration of the same name shadows the global. |

The authoritative list lives in `lang/security-scanner.ts` (`S4_SAFE_GLOBALS`, with `isSafeGlobalIdent()` as the single admission point) and is exposed at runtime through the `@faicad/faijs/script-globals` subpath, so editors can drive completion and live validation without reading faijs source. A name outside this set that the script has not declared is rejected — `SEC_FREE_IDENT` at the static gate, `E_REFERENCE` at extraction.

---

## 3. Statement model ↔ `StatementSummary` mapping

The field-level contract of `StatementSummary` belongs to [`docs/api-contract.md`](api-contract.md); this section owns the text ↔ summary mapping.

### 3.1 Mapping rules

| Text (flat format) | IR |
|---|---|
| `const size = 20` | A parameter statement: `params += { name:'size', default:20 }`; a reference is `ParamRefIR { $param:'size' }`, compiling to `ctx.size = 20` |
| `let part0 = cad.box(size, size, size)` | `{ id:'s2', callee:'box', positional:[{$param:'size'},{$param:'size'},{$param:'size'}], outputs:['part0'] }` — the parameter reference stays in `positional` |
| `let part1 = cad.drill(part0, { diameter:5 })` | `{ callee:'drill', positional:[{$ref:'part0'},{diameter:5}], args:{diameter:5}, outputs:['part1'] }` — the trailing object is both the last positional element and the `args` projection |
| `cad.faceCenter(part0)` nested in args | `args.at = CallRefIR { $call:{ callee:'faceCenter', … } }` — the library owns the semantics |
| `const { front: part1, back: part2 } = cad.split(part0)` | `{ callee:'split', positional:[{$ref:'part0'}], outputs:['part1','part2'], outputKeys:['front','back'] }` |
| `let part2 = cad.union(part0, part1)` | `{ callee:'union', positional:[{$ref:'part0'},{$ref:'part1'}], outputs:['part2'] }` |
| `let p1 = cad.box(10, 20, 30)` | `{ callee:'box', positional:[10,20,30], outputs:['p1'] }` — literals stay in `positional` |
| `let h = cad.hem(p0.solid, { kFactor:0.44 })` | `{ callee:'hem', positional:[{$expr:…}, {kFactor:0.44}], outputs:['h'] }` — member access becomes `ExprIR` |
| `let g = cad.group({ members: [part0, part1] })` | `{ callee:'group', positional:[{members:[{$ref:'part0'},{$ref:'part1'}]}], args:{ members:[{$ref:'part0'},{$ref:'part1'}] }, outputs:['g'] }` |
| `asm1.add_constraint({ type:'face_mate' })` | `{ callee:'add_constraint', receiver:'asm1', positional:[{type:'face_mate'}], args:{type:'face_mate'}, outputs:[] }` |
| `let part3 = mech.makeHeadstock({ length:120 })` | `{ namespace:'mech', callee:'makeHeadstock', outputs:['part3'] }` |
| `let f = cad.box(10, 20, 30).fillet(1)` | **no mapping row at all** — a statement-position chain registers zero metadata and produces no warning; a UI host that wants per-step nodes calls `expandChains` (env-agnostic face) first, then maps the expanded statements individually |
| `return [{ shape: part0 }, { shape: part2 }]` | `terminalShapes = [{ id:'part0' }, { id:'part2' }]` |

### 3.2 The summary is a projection of the text

Direction is one-way: text → `analyzeCode` → `StatementSummary` (a one-way projection for host display and orchestration, see §6.1); `formatCodeLine` is the host editor's tool for printing pure data (the `HostArg` surface) back to text (shared by `buildCode` / line reordering), not a source of text. The rules are mechanical: a declared name is reassigned bare (`part0 = …`), an undeclared one declared (`let part0 = …`), destructuring rendered as `const { front: a, back: b } = ns.callee(…)`, numbers printed with at most six decimals, no trailing zeros.

---

## 4. Naming on the generating side

### 4.1 `derivePartName` — always a fresh name

| Rule | Condition | Result |
|---|---|---|
| R0 | `outputCount === 0` | No name (a member call or a void call) |
| Only rule | Every other case | One fresh `partN` per output |
| R4 | `inputCount > 1 && outputCount > 1 && inputCount === outputCount` | Rejected: `Shape[]` batch operations are not a language feature |

The input carries syntax facts only — `inputCount`, `outputCount`, and the code text, from which a lexical scan (`/\bpart(\d+)\b/g`) takes the next free index; no parse, no function metadata. Naming is decoupled from retention: a fresh name is allocated either way, and retention is expressed with `keep` (§5).

### 4.2 The parser does not name

The parser performs syntax analysis only: it copies lexical names into `positional` (`VarRefIR`) / `outputs` / `receiver` / `$ref` and checks that referenced variables are declared. It never allocates or renames a name, so a UI-generated `partN` and an AI-written `asm1` survive verbatim.

---

## 5. `keep` and terminal detection

### 5.1 Declaring retention

A retention declaration says "this variable is never consumed", keeping it on the canvas. It is **always its own statement** — written by the script author as `<var>.keep()` / `<var>.keepHidden()` / `<var>.hide()` — or declared once inside a library function body; a script-level statement wins over the library default.

```js
let part0 = cad.box(20, 20, 20)
let part1 = cad.copy(part0)     // copy's body keeps part0
let part2 = cad.drill(part0, { diameter: 8 })   // drill consumes part0 …
part0.keep()                    // … unless the script says otherwise (own line, after the consumer)
part1.keepHidden()              // kept, but not rendered on canvas
part2.hide()                    // consumed as usual, and not rendered on canvas
```

```js
export function group(params) {
  keep(...params.members)
  return compound(params.members)
}
```

A keep statement takes **no arguments**, and its receiver must be a declared variable: `part0.keep(x)` is `E_STATEMENT`, `cad.keep(part0)` is `E_STATEMENT` (declare on the variable, not through the namespace), a chained `cad.extrude(f, 10).keep()` is `E_STATEMENT` (declare on a variable, on its own line), and `part0.keep()` on an undeclared name is `E_REFERENCE`. The same rejection covers the old argument form — a `keep` / `keepHidden` / `hide` key anywhere in an argument object is `E_STATEMENT` at extraction time, so `cad.assembly({ …, members: [p], keep: [p] })` no longer compiles (assembly members are retained by the library itself).

The three verbs set two independent bits — *kept* (never consumed) and *hidden* (not rendered) — and the **last declaration wins on both bits**:

| Verb | Kept | Hidden | Meaning |
|---|---|---|---|
| `keep()` | yes | no | immune to consumption, drawn on canvas |
| `keepHidden()` | yes | yes | immune to consumption, kept out of the canvas |
| `hide()` | **no** | yes | drawn nowhere, but consumption still applies — `hide()` is a display decision, not a retention one |

So `part0.hide()` followed by `part0.keep()` makes `part0` visible again, while `part0.keep()` followed by `part0.hide()` **withdraws the protection**: `part0` goes back to being consumed by the statement that reads it.

### 5.2 Effect

| Script | Terminals |
|---|---|
| `let part0 = cad.box(…)` | `part0` |
| `let part0 = cad.box(…)` then `let part1 = cad.drill(part0, …)` | `part1` — drill consumed `part0` |
| `let part1 = cad.copy(part0)` | `part0`, `part1` — the function body keeps the source |
| `const { front: part1, back: part2 } = cad.split(part0)` | `part1`, `part2` |
| `let g = cad.group({ members: [part0, part1] })` | `part0`, `part1`, `g` |
| `let a = cad.assembly({ members: [part0] })` then `a.do_assemble()` | `part0`, `a` — the bare member call consumes nothing (R2); an assigned member call consumes its receiver only when it produces geometry (`let part1 = part0.hole({ … })`) |
| `let c = cad.bboxCenter(part0)` | `part0`, `c` — all outputs non-geometric, so nothing is consumed |
| `cad.projectView(part0, 'front')` | `part0` — a bare call without assignment never consumes, read-only or self-assigning alike |
| `cad.fai_drill(part0, …)` | `part0` — the drilled result is written back into `part0` (rule 2), and `part0` stays a terminal |
| `let p1 = cad.drill(part0, …)` then `part0.keep()` | `part0`, `p1` — the statement protects `part0` no matter where it is written |
| `part0.keepHidden()` | `part0` with `hidden: true` — kept out of the canvas, still exported with `--include-hidden` |
| `part0.hide()` | unaffected in terms of consumption — `hidden: true`, no protection (see §5.1) |
| `let w = cad.outerWire(f)` | `w` **and** `f` — a wire is non-volumetric, so reading `f` consumes nothing (R6), and both get `hiddenSource: 'implicit'` (R7) |

The decision chain behind this table — retention first, "no-assignment bare call never consumes" (rule 1), then "the variable is non-volumetric" (R6), then the default — and the leaf-terminal algorithm are owned by [`docs/api-contract.md`](api-contract.md). **Local function calls** (§2.3) follow the same chain with an opaque body: body intermediates never become terminals, and body-internal `cad.*` calls do not register retention on the top-level DAG (a script-level `keep` statement is the script's channel; a library body's own `keep()` belongs to the library channel).

### 5.3 Implicit hiding

Non-volumetric geometry is never consumed (R6), so a sketch or a wire that feeds an extrude stays alive — but nobody wants the source wire drawn on top of the solid. R7 therefore marks it **implicitly hidden**: when a volumetric statement reads a non-volumetric variable, that variable and its whole non-volumetric derivation chain — **both directions**, ancestors and descendants — are flagged `hidden`, and the flag stops at any variable carrying an explicit declaration (`keep()` / `keepHidden()` / `hide()`). An explicit declaration always wins; implicit hiding never overrides it.

Implicit hiding exists only in the run's output metadata (`hiddenSource: 'implicit'`), never in the `.faijs` source: the script is not rewritten.

---

## 6. Execution and incremental execution

### 6.1 Pipeline

```
.faijs text
  → acorn parse (security gate, zero function knowledge) → execution units
    (per top-level statement: mechanical text transform — ctx hoisting + await)
  → backend dispatch: vm backend (new Function; web / Node)
                    | interpreter backend (AST walk; mini-program / strict CSP)
  → shared persistent ctx, units run in source order
  → collectResult: outputs / terminals / compounds / brepSolids / topology
```

The per-unit text transform is mechanical and semantics-preserving (not IR compilation), and the shared `ctx` is the only persistent state. The vm backend is the only place in core allowed to use `new Function` (SDF compilation is the other exemption); constrained environments (WeChat mini-program, strict CSP) take the interpreter backend, executing directly on the retained acorn AST — no `new Function`, no `eval`, no dynamic `import()`. The two backends must keep observable semantics identical.

### 6.2 Uniform ABI

A library function signature is exactly what the source says — no implicit injection, no trailing context parameter. Compilation emits four forms:

```
assignment:      ctx.<out> = await ns.<ns>.<callee>(<pos1>, …, <posM>, { …options })
destructuring:   const { <keys> } = await ns.<ns>.<callee>(…); ctx.<out_i> = <key_i>
member call:     await ctx.<receiver>.<callee>({ …args })
no assignment:   await ns.<ns>.<callee>(…)
```

The `no assignment` form is **dual-semantic** (P25 rule 2): a read-only result passes through unwritten, while a geometry result writes back into the first shape-position argument (a member call writes back into its receiver), under a runtime guard that both values are geometry. The bare call never consumes its input (rule 1) and the write-back line is recorded so producer anchoring stays precise.

Every positional element is emitted in its IR form: `$param` and `$ref` compile to `ctx.<name>`, a nested `$call` to `await ns.<ns>.<callee>(…)`, an `ExprIR` to an arrow wrapper `((<names>) => <text>)(<args>)` guarded by a module-local `__FaiExprEvalError` marker class (an evaluation failure becomes `E_EXPR` on the owning statement, never a raw throw into unrelated code). The trailing options object is emitted verbatim — there is nothing to strip, since a `keep` / `keepHidden` / `hide` key is rejected during extraction. A parameter declaration is a statement too (`ctx.size = 20`), which is why a parameter change cascades like any other dependency.

A keep statement emits **nothing**: `part0.keep()` compiles to `/* keep directive */`, an empty statement. It is a compile-time declaration read by the language layer, not a method on `Shape` (which is a pure data interface) — emitting the call would raise `__ctx.part0.keep is not a function`.

**Local function ABI** (§2.3): `function <name>(<p1>, …, <pk>)` compiles to `async function <name>(__ctx, __ns, <p1>, …, <pk>)` — user parameters preserved verbatim after two injected engine parameters. A call binds positional-plus-named:
```
positional inputs  a1..aM  →  p1..pM        (M ≤ k, more → E_ARG)
args object keys   key_i   →  p_{M+1}..p_k  (by name; unknown key / collision → E_ARG)
unbound parameters          →  undefined    (JS semantics, no error)
emission:  await localFns.<name>(ctx, ns, <p1>, …, <pM>, <v_{M+1}>, …, <vk>)
```

The wrapped body injects `const <binding> = __ns.<binding>` for `cad` and each top-level import binding, then embeds the user's body verbatim. A body may not call another local function (v1); its internal `cad.*` calls never enter the top-level DAG or register retention on it (a script-level `keep` statement is the script's channel, §5), and transient OCCT handles are released on return except those reachable from the return value.

### 6.3 Incremental execution (three entries)

| API | Behavior |
|---|---|
| `execute(code)` | Full run: load the module, then execute every statement |
| `append(code, newIds)` | Execute only the new statements — the prefix is already in the persistent ctx |
| `update(code)` | `plan()` computes the stale set → `reconcileCtx` → recompute from that set in topological order; zero execution when nothing is stale |

All three take code text. `plan()` is content-addressed, not an id diff. `statementKey` is the namespace-qualified callee, the JSON of the whole `positional` slot, and each dependency's `outputContentKey`; a parameter statement uses `param|JSON(value)`; a local-function call uses `local.<callee>#<bodyHash>` — editing a body changes every caller's key, so downstream recomputes; untouched bodies cost zero. Retention and visibility cost nothing: a keep statement is not a statement at all (no summary, no output, no key), so toggling it recomputes no geometry. A statement is stale when a dependency is stale or its key changed.

### 6.4 `check()`

`CadRuntime.check(code)` is a dry run with no geometry side effects: one extraction pass over the text, whose `ParseError`s carry the stage label (`parse` / `symbol` / `reference` / `security` / `dimension`) and the line — acorn gate and statement shape (`parse`, which includes every keep-statement rule: `part0.keep(x)`, `cad.keep(part0)`, and any `keep` key inside an argument object are `E_STATEMENT`); `cad` calls checked against the symbol table, namespaced calls against registered libraries (`symbol`); every input and explicit terminal defined earlier (`reference`); the security scanner; and unit/dimension validity of literal arguments (`dimension`). Value ranges are checked by each library, surfaced via `ExecutionResult.failedAt`.

### 6.5 Error and robustness contract

- Every expected business failure from a public op carries a stable `E_*` code, the op name, and a non-empty `hint` in `ExecutionResult.failedAt`; callers branch on the code, never on the prose message.
- `src/api/**` and `src/brep/**` contain no bare `throw new Error` (`scripts/quality-budgets.json` enforces `bareThrowNewError = 0`).
- Parser and geometry entry points are fuzz-tested (AST/parameter `fast-check` suites) and wasm traps are isolated in child-process canaries; large mesh stitching is rejected up front with `E_MESH_STITCH_LIMIT` instead of hanging.
- Angle convention: `.faijs` angles are radians; declare degree values with the `DEGREE(x)` function (the deprecated `* DEGREE` suffix form is not documented or generated).

---

## 7. AI and UI interleaving

### 7.1 AI submits the full text

1. A model is best at producing complete runnable code and worst at producing reliable structured patches.
2. Incremental recognition belongs to the engine — a deterministic algorithm — not the model.
3. "Double the size" is, in a full-text view, "keep the line, change the value of `size`".

The AI contract: read the whole current `.faijs` text, return the whole new text — keep every existing statement unless deletion was requested, change only values or the callee on existing lines, append new statements at the end; never reorder or rename existing variables, never write `export default` or `return`. `if`/`else` may appear at the top level or **inside a function body**, and a top-level statement may call a function containing `if`; loop-driven work uses comprehensions (`map` / `filter` / `flatMap`) or flat statements, and all other control-flow constructs are unavailable. Conditional expressions may appear in any argument value.

### 7.2 Host-side identity alignment

The engine's increment is content-addressed (§6.3); classifying a statement as added, modified or deleted is the host's job, by aligning identities (`StmtId` / `PartName`) before calling `append` or `update`.

| Comparison | Category |
|---|---|
| Same identity, same callee and args | UNCHANGED |
| Same identity, same callee, different args | PARAM change |
| Same identity, different callee | STRUCT change |
| Present only in the new script | ADD → `append` |
| Present only in the old script | DELETE → invalidate its cache and its downstream |

Alignment ignores line position, so renaming `part0` to `p0` reads as "delete part0, add p0" and breaks every downstream `positional: [{$ref:'part0'}]`. A deleted statement whose output is still referenced is an orphan: reject the submission.

### 7.3 Scenarios

| Scenario | Change in the full text | Engine action |
|---|---|---|
| Double the block size | Change `size` on the existing box line | Recompute that statement and cascade |
| Make the part taller | Append an `extrude` line | `append`: execute only the new statement |
| Turn a drill into an engrave | Change the callee on that line | Replay from that statement |
| A human knurls a face | The UI appends a `knurl` line | `append` |
| Split, then boolean two parts | Append the split, a post and a union | `append`; cross-part references hit the ctx |

---

## 8. End-to-end walkthrough

```js
// 0. UI creates a block
let part0 = cad.box(20, 20, 20)
// 1. UI drills a hole at the top-face center (part0 consumed)
let part1 = part0.hole({ at: cad.faceCenter(part0), radius: 2.5 })
// 2. AI makes it taller
let part2 = cad.extrude(part1, { length: 3 })
// 3. AI doubles the size: set size to 40 on the box line (a PARAM change)
// 4. UI splits (part2 consumed)
const { front: part3, back: part4 } = cad.split(part2, { normal: [0, 0, 1], offset: 0, cutMode: 'plane' })
// 5. AI adds a post and unions (part3, part5 consumed)
let part5 = cad.cylinder({ radius: 5, height: 40 })
let part6 = part3.join(part5)
// 6. UI assembles part4 — members are retained by the assembly's own body, no keep key needed
let asm1 = cad.assembly({ name: 'A', members: [part4], constraints: [] })
asm1.do_assemble()
```

Terminals after step 6: `part4` (retained by the assembly), `part6`, `asm1`; the rest were consumed. Steps 1, 2, 4, 5, 6 execute only the new statement; step 3 recomputes the box line and cascades; the untouched prefix stays in the ctx.

---

## 9. Adjacent channels and non-goals

- **Whole-module TypeScript** (removed 2026-09-23): the faqts/faits whole-module `.ts` execution channel has been deleted. Scripts are `.faijs` only; library code is TS compiled to JS by `tsc` at build time — the runtime performs no type stripping. See `docs/api-contract.md` §10.5 for the historical record.
- **Non-goals**: control flow other than `if`/`else`, `Shape[]` batch operations, in-place mutation of a published Shape.
