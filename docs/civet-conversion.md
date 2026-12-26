# Converting a module to Civet

The repo compiles `.civet` sources to TypeScript through the lean4civet fork
(`~/computing/compiler/lean4civet`, Civet 2.0). The same module is consumed by
three toolchains, so a conversion is always a three-file layout:

| File | Role |
| --- | --- |
| `foo.civet` | the implementation, in Civet |
| `foo.d.ts` | the public types and signatures that `tsc` checks |
| `foo.js` | one line: `export * from './foo.civet';` |

Delete `foo.ts`. Importers keep their `./foo.js` specifier: esbuild's Civet
plugin rewrites it to `.civet`, Vitest loads the `.js` shim into the Vite
Civet plugin, and `tsc` resolves it to `foo.d.ts`. Keep package entry points
(`src/index.ts`) as `.ts` barrels; convert the modules they re-export.

## Toolchain

- `bun scripts/build.mjs` / `node scripts/build.mjs` — loads the `lean4civet`
  package from the git submodule at `lean4civet/dist/main.mjs`
  (`scripts/lib/lean4civet.mjs`; probed with a tiny snippet, since a broken
  FFI build compiles to the empty string), then the compiled CLI binary
  `lean4civet/.lake/build/bin/civet --stdin`. `dist/` is gitignored in the
  submodule, so run `lake build` in `lean4civet/` first. An empty compile
  fails the build.
- `vitest.oss.config.mjs` and `scripts/civet-preload.ts` use the same submodule
  loader, probe and CLI fallback, so tests and `bun start` work without a
  `bun link` and even when the FFI package is mid-rebuild.
- To check one file by hand: `bun -e "…compile(src, {filename})"` against
  `lean4civet/dist/main.mjs`, or run the CLI binary on the file.

## Syntax that fails in this fork

Verified against the current compiler. Work around them; do not rely on them.

- `for x of xs then body` — the body compiles to `then(body)`. Always use an
  indented `for` body.
- Multi-line ternary (`const x = a` newline `? b` newline `: c`) — write
  `if/else`, or keep the ternary on one line.
- Multi-line `if (` condition with `)` on its own line — put the condition on
  one line, or hoist parts into `const`s.
- `(a ?? 0) < 2` at the start of an `if` condition — hoist the parenthesised
  value into a variable first.
- Object method shorthand (`{ f(x) { … } }`) — use `f: (x) => …` or declare
  the function first and put it in the object.
- Chained `.map((x) => { … })` / `.flatMap((x) => { … })` with brace bodies
  in a method chain — use a `for` loop and `push`, or an expression-bodied
  arrow.
- Generic function / class / arrow declarations (`function f<T>`, `class W<T>`)
  — put the generic signature in `foo.d.ts`, or annotate a const with a
  generic function type: `const f: <T>(x: T) => T = (x: any) => x`. Generic
  interfaces and type aliases are fine.
- `x as Map<string, number>` (generic cast), `satisfies`, and `as const` —
  cast to a non-generic type or through `as unknown`; put `as const` tuples
  in the `.d.ts`.
- `class X extends Y` in indentation form — use the brace form.
- Object property values cannot start on the next line; computed keys
  (`{ [k]: v }`) fail.
- `export { x } from './mod'` miscompiles to `from('./mod')` — import then
  export, or re-export with `export *`.
- Implicit returns are not inserted inside `try`/`catch` blocks — write an
  explicit `return`. A `try` statement auto-returns its last statement only
  in tail position (same as `if`); a statement-position `try` keeps its body
  as statements. lean4civet 17dcf51 briefly applied implicit return to every
  `try`/`catch` body (`Codegen.lean` try used `braced ... true`), breaking
  every statement-position `try`; fixed to the `if` rule (tail-only IR).
- `ident / ident` at statement start can misparse as a regex — parenthesize
  the numerator or hoist it into a `const`.
- An indented arrow body that starts with a bare identifier call (`foo(x)`)
  fails — use a `function` declaration or a member expression.
- An indent-bodied arrow (`const f = () =>` + deeper body) directly followed by
  an `if` statement miscompiles: the arrow declaration is emitted inside the
  `if` block. Use a brace arrow (`() => { ... }`) or a `function` declaration.
- Regex escapes are preserved verbatim, but a missing backslash is not
  diagnosed: copy regex literals from the original source when converting.
- Tagged templates (`String.raw\`...\``) compile to a plain call
  (`String.raw("...")`), which throws at runtime — rewrite them as a normal
  template literal or a `JSON.stringify`-escaped string.
- Never let a converted id leak into a file path or an upstream-validated
  shape: session ids must stay `mvs_` + 32 hex (`sequentialHex32`), instance
  ids and file-name tags use `sequentialUuid`; only agent-facing ids
  (tool-call, message, turn) take `sequentialId()` (`2026-12-26T21:08Z/id=0`).

## Style

Civet indentation syntax, with the concision rules we take from Lean and
Effect:

- No braces or semicolons; implicit returns for the trailing expression; early
  `return` for guards.
- Data tables over if-chains (`new Set([...])`, lookup objects).
- Small local functions; name a value instead of repeating an expression.
- `const` / `let` (or `:= ` for a new binding) — both work; prefer explicit
  `const`/`let` in mixed code.
- Keep the `.d.ts` to the public surface only; internal helpers stay untyped in
  the `.civet` body.
