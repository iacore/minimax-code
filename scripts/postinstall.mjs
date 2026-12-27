import { existsSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dir, "..");
const binaryName = process.platform === "win32" ? "cairn.exe" : "cairn";
// A global install copies the built AOT executable and dist/ with the package.
// Only a source checkout without build artifacts needs to compile them.
if (existsSync(path.join(root, "bin", binaryName)) && existsSync(path.join(root, "dist", "bun-worker.js"))) {
  process.exit(0);
}
const result = Bun.spawnSync([process.execPath, path.join(root, "scripts/build.mjs")], {
  cwd: root,
  stdio: "inherit",
});
process.exit(result.exitCode ?? 1);
