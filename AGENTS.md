# Agent guide

`mcode` (the MiniMax Code CLI) lives at `~/cairn/mcode` beside cairnd (`~/cairn/cairnd`, shared libduckdb layer). Upstream changes arrive via [docs/source-sync.md](docs/source-sync.md); prefer content edits over renames (sync conflicts). `release/public-source.json` lists every published file.

Whenever `bun run verify` pass, you MUST commit and push.

## Language choice

Write new code in Civet. Port TypeScript to Civet. Port to Lean when a theorem is needed.

## Verification policy

All external I/O MUST be virtualized (FS, Network): every access goes through a recorded seam, so verification asserts what was reached, with what payload, and what came back. In-memory state does NOT need virtualizing: a real in-memory implementation (in-memory sqlite/duckdb, in-process locks and queues) is preferred over shimming.

## Database

- Never block the main thread with a DB operation: the access layer is async only on the main thread.
- Both engines may be used against the same on-disk SQLite files.
- `bun:sqlite` for transactional point reads/writes: synchronous, so it runs only in the long-lived engine owner process (a dedicated thread); clients await async responses.
- DuckDB via official `@duckdb/node-api`, wrapped in Effect ([effect-duckdb.ts](packages/shared/src/effect-duckdb.ts)), for analytical/bulk queries over the same SQLite files via its sqlite extension (`ATTACH ... (TYPE sqlite)`).

## Tiers

theorem >> proptest >> unittest; non duplicate higher tier in lower tier; use `by native_decide` in theorem.

## Tooling

Read `skill:bun` and prefer Bun-bundled technology (e.g. `bun test`).

## PTC and turns

- PTC MUST be async.
- mcode MUST NOT hand an assistant turn tool definitions; there MUST NOT be tool turns.
- PTC results are sent as system turns.
- Every event (steer, PTC result, ...) MUST immediately start an assistant turn when no assistant turn is concurrent.
- After each PTC invocation during an assistant turn, the turn MUST be cut short; pending events enter the turn list FIFO.

## Git workflow

- Work on `custom`; do not cut feature branches.
- Commit often: small coherent commits; keep the tree clean between commits.
- `bun run verify` MUST pass before every push to remote.
- Push only to `fork` (`git push fork custom`); `origin` is fetch-only — never push to `origin`, `main`, or `upstream-main`.
- No pull requests: local verification is the gate.
- Never commit account data, sessions, logs, credentials, or real user content; use temporary dirs and synthetic inputs. `bin/` and `dist/` are gitignored.

## Layout and generated files

Do not edit generated files by hand; regenerate `release/public-source.json` with `node scripts/source-inventory.mjs --write` and `tsconfig.standalone.json` paths with `pnpm gen:tsconfig` (see [package.json](package.json)). Content-only edits need no regeneration. Keep private material and temporary artifacts outside the repository: the inventory scans the working tree.

## PTC sandbox

- `run_code` and Browser-program guests are plain `bun` processes under `bwrap` ([bun-sandbox.ts](packages/harness/src/agent-host/runner/ptc/bun-sandbox.ts)): namespaces unshared, no network, script roots read-only. `PTC_LIMITS` disables compute and tool-call budgets.
- The running app spawns the guest from `dist/bun-worker.js` (or TS source). Deleting `dist/` while running kills the PTC worker and every shell/file tool behind it until restart.
- Long commands (typecheck, AOT compile, `bun` startup) exceed an older running host's PTC compute budget: run them detached (`run_in_background`) and poll.

## Traps encountered

- Import `undici` as `undici/index.js`: Bun aliases bare `undici` to a shim lacking `Socks5ProxyAgent`.
- SQLite: the runtime uses Bun's built-in `bun:sqlite` via `packages/shared/src/bun-sqlite-compat.ts`; there is no SQLite npm dependency.
- `package.json` edits: watch trailing commas — an invalid manifest breaks `scripts/build.mjs` with a bare JSON parse error.

## Verification

See [scripts/verify.mjs](scripts/verify.mjs). `bun run verify` validates the precompiled state in memory in under 1.3 seconds; `bun run precompile` refreshes that state. Precompile reuses content-addressed per-gate results, an incremental tsc build, and Vitest `--sinceLastRun` so unchanged gates and tests are skipped. A dirty tree or stale cache fails fast.

## Boundaries

Do not reference internal hosts, generated IDL, or private services; `check:source` catches known patterns but does not replace publication review. Do not restore retired paths or remove supported capabilities to pass standalone checks. Docs and commit messages are in English; preserve required languages of localized product strings and bundled runtime prompts.
