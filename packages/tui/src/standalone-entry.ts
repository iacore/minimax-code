#!/usr/bin/env bun
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { standaloneFiles } from "standalone:payload";

// This import runs before the application, so aot-location reads the payload
// synchronously: a top-level await there would let later import statements of
// the entry module evaluate before the location globals exist.
(globalThis as { __mavisStandalonePayloadFiles?: unknown }).__mavisStandalonePayloadFiles =
  standaloneFiles;

// The compiled executable is also the JavaScript runtime for every child it
// spawns (sandboxed guests, stdio servers, helper and miniapp scripts): a
// child runs as `cairn --run-module <script>`, which imports the script the
// way `bun <script>` would, with the same process.argv shape.
const argv = process.argv.slice(2);
if (argv[0] === "--run-module") {
  const script = argv[1];
  if (script === undefined || script === "") {
    process.stderr.write("--run-module requires a script path.\n");
    process.exit(64);
  }
  process.argv = [process.argv[0], script, ...argv.slice(2)];
  await import(pathToFileURL(resolve(script)).href);
} else {
  await import("./index.js");
}
