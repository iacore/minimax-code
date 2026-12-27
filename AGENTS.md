# Agent guide

`mcode` (the MiniMax Code CLI) lives at `~/cairn/mcode` beside cairnd (`~/cairn/cairnd`, shared libduckdb layer). `release/public-source.json` lists every published file; upstream changes arrive via `docs/source-sync.md`. Prefer content edits over renames, which create sync conflicts.

## Language choice

Write new code in Civet.

Port TypeScript to Civet btw.

Port TypeScript & Civet to Lean when theorem is needed.

## Verification

all external I/O MUST be virtualized, including (not limited to) FS & Network

rationale: the point of virtualizing network access is that its trace is
checkable — every access goes through a recorded seam, so verification can
assert what was reached, with what payload, and what came back; nothing
talks to the real network where the trace would be invisible

in-memory state does NOT need virtualizing: a real in-memory implementation
(in-memory sqlite/duckdb, in-process locks and queues) is preferred over shimming

## Database

- never block the main thread with a DB operation: the DB access layer is
  async only on the main thread
- both engines may be used against the same on-disk SQLite files
- `bun:sqlite` for transactional point reads/writes: it is synchronous by
  nature, so it runs only inside the long-lived engine owner process (a
  dedicated thread), never on the main thread; clients await async responses
- DuckDB through the official `@duckdb/node-api` package, wrapped in Effect
  (`packages/shared/src/effect-duckdb.ts`), for analytical/bulk queries: it
  reads and writes the same SQLite files via its sqlite extension
  (`ATTACH ... (TYPE sqlite)`)

theorem >> proptest >> unittest

non duplicate higher tier in lower tier

use `by native_decide` in theorem

## Tooling

Read `skill:bun` and prefer Bun-bundled technology — for example, use `bun test` instead of whatever test framework the repository currently uses.

## PTC and turns

- PTC MUST be async.
- mcode MUST NOT hand an assistant turn tool definitions.
- There MUST NOT be tool turns.
- PTC results are sent as system turns.
- Every event (steer, PTC result, etc.) MUST immediately start an assistant turn when there is no concurrent assistant turn.
- After each PTC invocation during an assistant turn, the turn MUST be cut short; all pending events enter the turn list FIFO.

## Git workflow

- Work on the current branch; `custom` is the working branch. Do not cut feature branches.
- Commit often: make small, coherent commits as each unit of work lands instead of batching large changes; keep the working tree clean between commits.
- `bun run verify` MUST pass before every push to remote.
- Push only to `fork` (`https://github.com/iacore/minimax-code.git`): `git push fork custom`. `origin` is fetch-only; never push to `origin`, `main`, or `upstream-main`.
- No pull requests: local verification is the gate.
- Never commit account data, sessions, logs, credentials, or real user content; use temporary data directories and synthetic inputs. `bin/` and `dist/` are gitignored.

## Layout

- `packages/` — first-party packages; `packages/agent-modules/*` is a second level, not a package itself.
- `third_party/` — vendored packages (`pi-mono`, `sandbox-runtime`); their tests are not verified here.
- `release/` — contracts: `extraction.json` (baseline, package scope), `public-source.json` (inventory), `dependency-licenses.json`.
- `docs/` — documentation and media. `scripts/` — tooling; import constants from `scripts/lib/`.
- `test/` — repository tests and `vitest-suites.json`.

## Generated files

Do not edit by hand; regenerate.

| File | Regenerate | Check |
| --- | --- | --- |
| `release/public-source.json` | `node scripts/source-inventory.mjs --write` | `pnpm check:source` |
| `tsconfig.standalone.json` (`paths`) | `pnpm gen:tsconfig` | `pnpm check:tsconfig` |

Review file changes before regenerating. Content-only edits need no regeneration. Keep private material and temporary artifacts outside the repository; the inventory scans the working tree, including untracked files outside explicit exclusions.

## Running and installing

- `bun start` runs TypeScript source (root `tsconfig.json` extends the generated config; `bunfig.toml` preloads `scripts/civet-preload.ts`, which compiles `.civet` through the `lean4civet` tarball dependency). `bun dist/cli.js` runs the JS bundle.
- `scripts/build.mjs` uses `Bun.build`: it AOT-compiles the CLI to `bin/cairn` and bundles the workers/assets into `.dist-staging/`, then swaps them into `dist/`. The AOT executable finds assets and workers in `../dist` beside it.
- `bun i -g .` installs a COPY (not symlink) and puts the AOT `cairn` on PATH. Run the build first (or verify); the copy has no workspace `node_modules`, so only the compiled executable and `dist/` work there. `bun run verify` runs smoke, BYOK and artifact tests against `bin/cairn`.

## PTC sandbox

- `run_code` and Browser-program guests are plain `bun` processes under `bwrap` (`packages/harness/src/agent-host/runner/ptc/bun-sandbox.ts`): namespaces unshared, no network, script roots read-only. Host executor: `ptc-executor.ts`; `PTC_LIMITS` disables compute and tool-call budgets.
- The running app spawns the guest from `dist/bun-worker.js` (or TS source). Deleting `dist/` while running kills the PTC worker and every shell/file tool behind it until restart.
- Long commands (typecheck, AOT compile, `bun` startup) exceed an older running host's PTC compute budget: run them detached (`run_in_background`) and poll, never in the foreground.

## Traps encountered

- Import `undici` as `undici/index.js`: Bun aliases bare `undici` to a shim lacking `Socks5ProxyAgent`.
- SQLite: the runtime uses Bun's built-in `bun:sqlite` via `packages/shared/src/bun-sqlite-compat.ts`. There is no SQLite npm dependency.
- `package.json` edits: watch trailing commas — an invalid manifest breaks `scripts/build.mjs` with a bare JSON parse error.

## Verification

`bun run precompile` runs the full build and verification pipeline once and records a content-addressed verification state under `.cache/verify/`. `bun run verify` validates that precompiled state in memory with Effect's virtual `FileSystem`/`HttpClient` services (no system filesystem or internet work) and finishes in under 1.3 seconds. On a git checkout it never runs the slow gate pipeline: a dirty tree or stale cache fails fast with a message to run `bun run precompile` (fixture/source-only runs without `.git` still execute the full pipeline). `bun run verify --list` shows applicable gates; `MCODE_VERIFY_NO_CACHE=1` forces the full pipeline. Individual gates (`bun run typecheck`, `bun run build`, `bun run test:byok`) work for iteration.

The full profile is the local default; `platform` omits duplicate type checking. `pnpm verify --profile docs` runs only when every changed path qualifies under `scripts/ci-changes.mjs`; `AGENTS.md`, bundled prompts, and `release/` changes do not qualify. `archive` skips Git export; the candidate workflow authenticates the archive first.

Source export reads committed `HEAD` and rejects uncommitted tracked changes. Before merging, run the complete applicable profile on the reviewed commit with a clean tracked working tree. Report checks actually run and any blocked/untested boundaries. Offline tests do not establish live-service or cross-platform acceptance.

## Boundaries

Do not reference internal hosts, generated IDL, or private services; `check:source` catches known patterns but does not replace publication review. Do not restore retired paths or remove supported capabilities to pass standalone checks. Docs and commit messages are in English; preserve required languages of localized product strings and bundled runtime prompts.
