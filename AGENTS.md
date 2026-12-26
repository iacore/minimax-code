# Agent guide

This repository is **`mcode`** (the MiniMax Code CLI), living at
`~/cairn/mcode` beside the cairnd daemon (`~/cairn/cairnd`, which shares the
libduckdb data layer). It descends from the reviewed public projection of the
upstream monorepo: every published file is listed in `release/public-source.json`,
and upstream changes arrive through a three-way merge described in
`docs/source-sync.md`. Moving or renaming files therefore has a cost that a normal
repository does not have: it shows up as a conflict or an unreviewed new file at the
next synchronization. Prefer changing content over changing layout.

## Git workflow

- Work directly on the current branch; do not cut a fresh feature branch for each
  change. `custom` is the working branch that merges land on.
- The fork remote `fork` (`https://github.com/iacore/minimax-code.git`) is the only
  push target: `git push fork custom`. `origin` is fetch-only (upstream
  synchronization); never push to `origin` or to `main`/`upstream-main`.
- No pull requests: local verification is the gate.
- Do not commit account data, sessions, logs, credentials, or real user content;
  use temporary data directories and synthetic test inputs. `bin/` (the AOT binary
  and its copied assets) and `dist/` are gitignored — never commit them.

## Layout

- `packages/` — first-party workspace packages. `packages/agent-modules/*` is a second level of packages, not a package itself.
- `third_party/` — vendored upstream packages (`pi-mono`, `sandbox-runtime`) with their own licenses. Their test suites are not part of this distribution's verification.
- `release/` — machine-read release contracts. `extraction.json` pins the source baseline and package scope, `public-source.json` is the file inventory, `dependency-licenses.json` records declared dependency licenses. Build, type-check, test resolution, and source checks all read from here.
- `docs/` — human-readable documentation and supporting media.
- `scripts/` — build and verification tooling. Shared constants live in `scripts/lib/`; import them instead of repeating literal paths or lists.
- `test/` — repository-level tests and `vitest-suites.json`, the declaration of every Vitest file this distribution runs.

## Generated files

Do not edit these by hand; regenerate them and commit the result.

| File | Regenerate with | Checked by |
| --- | --- | --- |
| `release/public-source.json` | `node scripts/source-inventory.mjs --write` | `pnpm check:source` |
| `tsconfig.standalone.json` (the `paths` block) | `pnpm gen:tsconfig` | `pnpm check:tsconfig` |

Review added, removed, and renamed files before regenerating the inventory: recording a file does not make it suitable for publication. Content-only edits to existing files do not require inventory regeneration. Keep private review material, verification reports, and temporary artifacts outside the repository; the inventory scans the working tree, including untracked files outside its explicit exclusions.

## Running and installing

- `bun start` runs the TypeScript source directly (root `tsconfig.json` extends the
  generated standalone config; `bunfig.toml` preloads `scripts/civet-preload.ts`,
  which needs the linked `lean4civet` compiler). `node dist/cli.js` still runs the
  esbuild bundle.
- `scripts/build.mjs` bundles into `.dist-staging/` and swaps it into `dist/` at the
  end, so an interrupted build never corrupts the live `dist/`.
- There is no AOT binary (tried and dropped: a compiled Bun binary resolves
  imports from `/$bunfs`, sees no `node_modules`, and cannot find runtime assets
  beside itself). `bin/mcode` is a committed bash launcher that runs
  `bun dist/cli.js` (symlink-resolving, so it works from any cwd). The bundle
  carries its assets beside `dist/cli.js` and uses `bun:sqlite`, so it needs no
  `node_modules`.
- `bun i -g .` installs the package as a COPY (not a symlink) and puts `mcode` on
  PATH. Run `pnpm build` before installing so the copy carries a fresh `dist/`;
  the copy has no workspace `node_modules`, so source-running `packages/tui/src`
  from the copy cannot resolve npm dependencies — only the bundle works there.
  No install scripts are needed.

## PTC sandbox

- `run_code` and Browser-program guests are plain `bun` processes under `bwrap`
  (`packages/harness/src/agent-host/runner/ptc/bun-sandbox.ts`): all namespaces
  unshared, no network, script roots mounted read-only. The host executor engine is
  `ptc-executor.ts`; `PTC_LIMITS` has compute and tool-call budgets disabled.
- The running app spawns the guest from `dist/bun-worker.js` (or the TS source
  when running from source). Deleting `dist/` while the app runs from it kills the
  PTC worker and every shell/file tool behind it until the app restarts.
- Long commands (typecheck, AOT compile, `bun` startup) exceed the PTC compute
  budget of an older running host: run them detached (`run_in_background`) and
  poll, never in the foreground.

## Traps encountered

- `pnpm typecheck` OOMs with the default heap: run it with
  `NODE_OPTIONS=--max-old-space-size=12288`.
- The Vitest config imports `lean4civet`; run `bun link lean4civet` once per
  checkout or every Vitest suite fails at startup.
- Import `undici` as `undici/index.js`: Bun aliases the bare `undici` to its own
  shim, which lacks `Socks5ProxyAgent`.
- SQLite: under Bun the loaders use the built-in `bun:sqlite` through
  `packages/shared/src/bun-sqlite-compat.ts`; under Node they load
  `better-sqlite3`. `MAVIS_SQLITE3_MODULE_PATH` overrides both. A compiled Bun
  binary resolves `require` from `/$bunfs`, which sees no `node_modules` — keep the
  beside-executable fallbacks in the loaders.

- `package.json` edits: watch for trailing commas — an invalid manifest breaks
  `scripts/build.mjs` at startup with a bare JSON parse error.

## Single sources of truth

| Concern | Declared in | Consumed by |
| --- | --- | --- |
| Package scope | `release/extraction.json` (`packageRoots`) | build, type-check paths, Vitest aliases, source check, source sync |
| Package export → source file | each package's `exports` via `scripts/lib/package-exports.mjs` | `tsconfig.standalone.json`, `vitest.oss.config.mjs` |
| Vitest files per gate | `test/vitest-suites.json` | `vitest.oss.config.mjs`, `scripts/run-vitest-suite.mjs` |
| Retired source paths | `scripts/lib/retired-sources.mjs` | `check:source` (must not exist), `check:standalone` (must not be bundled) |
| Verification pipeline | `scripts/verify.mjs` | local verification, `pnpm verify` |
| Documentation-only classification | `scripts/ci-changes.mjs` | source verification, release audit |
| Source archive validation/extraction | `scripts/lib/source-archive.mjs` | source export, candidate validation |

## Common changes

Adding a workspace package: add it to `pnpm-workspace.yaml` and to `packageRoots` in `release/extraction.json`, then run `pnpm gen:tsconfig` and `node scripts/source-inventory.mjs --write`.

Changing package exports: run `pnpm gen:tsconfig` after adding or changing an export subpath.

Adding a Vitest file: add its path to the appropriate group in `test/vitest-suites.json`. Do not hard-code Vitest file paths in `package.json` scripts or the Vitest config. Repository-level `node:test` suites remain in their existing gates; add workflow safety and release-tool regressions to `test/source-sync.test.mjs`.

Adding a verification gate: add a step to `scripts/verify.mjs`, with `platforms` when it cannot run everywhere. Do not add steps to a workflow file; there is no CI — `pnpm verify` is the only gate.

## Verification

`pnpm verify` runs the same gates in the same order; `pnpm verify --list` shows which apply on the current platform. Individual gates such as `pnpm typecheck`, `pnpm build`, and `pnpm test:byok` remain available for iteration.

The full profile is the local default. `platform` omits only duplicate type checking. Use `pnpm verify --profile docs` only when every changed path qualifies under `scripts/ci-changes.mjs`; it runs source inventory, generated-path, source-export, and release-tool checks. `AGENTS.md`, bundled runtime prompts, and `release/` changes do not qualify for that profile. `archive` skips Git export for source archives; the candidate workflow authenticates the archive before invoking it. Keep profile selection in the shared verifier.

Source export reads committed `HEAD` and rejects uncommitted tracked changes. During editing, run the relevant individual gates; run the complete applicable profile on the reviewed commit with a clean tracked working tree before merging locally. Report the checks actually run and any blocked or untested boundaries. Offline tests do not establish live-service or cross-platform acceptance.

## Boundaries

Do not reference internal hosts, generated IDL, or private services; `check:source` catches known patterns but does not replace publication review. Do not restore paths listed in `scripts/lib/retired-sources.mjs` or remove supported capabilities to make standalone checks pass. Documentation and commit messages are written in English; preserve the required languages of localized product strings and bundled runtime prompts.
