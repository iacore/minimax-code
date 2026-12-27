import { readdirSync, statSync } from "node:fs";
import path from "node:path";

// Check the Lean models and theorems that mirror runtime modules.
// Every `*.lean` file under packages/ (outside node_modules) is elaborated by
// the Lean compiler, so a broken theorem fails verification.
const root = path.resolve(import.meta.dir, "..");
const packagesDir = path.join(root, "packages");

function collect(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".git") continue;
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) collect(full, out);
    else if (entry.endsWith(".lean")) out.push(full);
  }
  return out;
}

const files = collect(packagesDir).sort();
if (files.length === 0) {
  console.error("check:lean: no .lean files found under packages/");
  process.exit(1);
}
const leanBin = Bun.env.MCODE_LEAN_BIN ?? "lean";
let failed = false;
for (const file of files) {
  const rel = path.relative(root, file);
  const result = Bun.spawnSync([leanBin, file], { cwd: root, stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) {
    failed = true;
    console.error(`check:lean: ${rel} failed`);
    process.stderr.write(new TextDecoder().decode(result.stdout));
    process.stderr.write(new TextDecoder().decode(result.stderr));
  } else {
    console.log(`check:lean: ${rel} ok`);
  }
}
process.exit(failed ? 1 : 0);
