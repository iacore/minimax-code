// Load the lean4civet compiler package from the git submodule at lean4civet/.
// dist/ is gitignored in the submodule, so run `lake build` in lean4civet/
// first; the compiled CLI is the fallback when dist/ is not built yet.
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const lean4civetRoot = fileURLToPath(new URL("../../lean4civet/", import.meta.url));
export const lean4civetDist = path.join(lean4civetRoot, "dist");
export const lean4civetCli = path.join(lean4civetRoot, ".lake", "build", "bin", "civet");

export async function loadLean4civet() {
  return import(pathToFileURL(path.join(lean4civetDist, "main.mjs")).href);
}
