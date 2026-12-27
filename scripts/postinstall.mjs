import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
// An install must produce the version its copied sources describe, so the
// build always runs here: the copied bin/ and dist/ of a checkout are stale
// the moment its source moved past the last build.
const result = Bun.spawnSync([process.execPath, path.join(root, "scripts/build.mjs")], {
  cwd: root,
  stdio: ["inherit", "inherit", "inherit"],
});
process.exit(result.exitCode ?? 1);
