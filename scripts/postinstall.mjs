import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
const bootstrapEnv = "MCODE_POSTINSTALL_BOOTSTRAP";

// A global install copies this workspace's sources into node_modules without
// the workspace's npm dependencies, and the build resolves imports from
// node_modules. So an installed tree installs its own dependencies first;
// bun install re-runs this root postinstall, and that nested run exits here.
if (process.env[bootstrapEnv] === "1") process.exit(0);
if (root.split(path.sep).includes("node_modules")) {
  const install = Bun.spawnSync([process.execPath, "install"], {
    cwd: root,
    env: { ...process.env, [bootstrapEnv]: "1" },
    stdio: ["inherit", "inherit", "inherit"],
  });
  if (install.exitCode !== 0) process.exit(install.exitCode ?? 1);
}

// An install must produce the version its copied sources describe, so the
// build always runs here: the copied bin/ and dist/ of a checkout are stale
// the moment its source moved past the last build.
const result = Bun.spawnSync([process.execPath, path.join(root, "scripts/build.mjs")], {
  cwd: root,
  stdio: ["inherit", "inherit", "inherit"],
});
process.exit(result.exitCode ?? 1);
