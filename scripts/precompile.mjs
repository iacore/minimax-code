import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
// Precompilation runs the full build and verification pipeline once and
// records the result for the fast `bun run verify` check.
const result = Bun.spawnSync([process.execPath, path.join(root, "scripts/verify.mjs")], {
  cwd: root,
  env: { ...Bun.env, MCODE_VERIFY_PRECOMPILE: "1" },
  stdin: "inherit",
  stdout: "inherit",
  stderr: "inherit",
});
process.exit(result.exitCode ?? 1);
