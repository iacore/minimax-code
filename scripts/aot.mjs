// Builds the AOT `cairn` binary: the standalone esbuild bundle, then
// `bun build --compile` over it. No cache: every run rebuilds from source.
// Output: bin/cairn (with the worker bundles and assets in dist/ beside it).
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// `bun pm trust` runs this through the global install's symlink; without the
// realpath, module resolution happens in the global node_modules, not the repo.
const root = realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const bun = process.env.BUN_BIN ?? 'bun';
const outfile = path.join(root, 'bin/cairn');

// bun's global install copies the package without workspace node_modules, so a
// source build cannot run there. The copy already carries bin/cairn: keep it.
// MCODE_FORCE_AOT=1 rebuilds regardless.
if (existsSync(outfile) && process.env.MCODE_FORCE_AOT !== '1') {
  console.log(`AOT binary already present: ${outfile}`);
  process.exit(0);
}

execFileSync(process.execPath, [path.join(root, 'scripts/build.mjs')], {
  cwd: root,
  stdio: 'inherit',
});

mkdirSync(path.join(root, 'bin'), { recursive: true });
const staging = path.join(root, 'bin/cairn.tmp');
// Compiled to a staging path and renamed, so an interrupted compile never
// leaves a half-written cairn on PATH.
execFileSync(
  bun,
  ['build', path.join(root, 'dist/cli.js'), '--compile', `--outfile=${staging}`],
  { cwd: root, stdio: 'inherit' },
);
chmodSync(staging, 0o755);
renameSync(staging, outfile);

// The sandboxed guests run as separate bun processes, so they live beside the
// binary (ptc-executor's defaultPtcGuestUrl looks in execDir). Bundled here —
// self-contained, no workspace deps — so run_code works from the binary alone.
const guests = [
  ['packages/harness/src/agent-host/runner/ptc/bun-worker.ts', 'bun-worker.js'],
  [
    'packages/local-runtime-v2/src/service/browser-use/program/browser-program-worker.ts',
    'browser-program-worker.js',
  ],
];
for (const [entry, name] of guests) {
  const guestOut = path.join(path.dirname(outfile), name);
  execFileSync(
    bun,
    ['build', path.join(root, entry), '--target=bun', `--outfile=${guestOut}`],
    { cwd: root, stdio: 'inherit' },
  );
}
console.log(`AOT binary: ${outfile}`);

// The bundle's external modules ("must travel with an installation") sit beside
// the binary: node_modules/<name> under bin/, resolvable at require time.
import { createRequire } from 'node:module';
import { cpSync } from 'node:fs';
import { cliExternalModules } from './lib/cli-release.mjs';
const binNodeModules = path.join(path.dirname(outfile), 'node_modules');
mkdirSync(binNodeModules, { recursive: true });
const rootRequire = createRequire(path.join(root, 'package.json'));
for (const name of cliExternalModules) {
  cpSync(resolvePackageDir(name), path.join(binNodeModules, name), {
    recursive: true,
    dereference: true,
  });
}
console.log(`Copied external modules beside the binary: ${cliExternalModules.join(', ')}`);

// Runtime assets beside the binary, same layout as dist/: prompts, configs,
// embedded resources, tools and the dist package.json that names the bundle.
const binDir = path.dirname(outfile);
const distDir = path.join(root, 'dist');
for (const name of ['assets', 'configs', 'embedded', 'vendor', 'internal-bin']) {
  const source = path.join(distDir, name);
  if (existsSync(source)) {
    cpSync(source, path.join(binDir, name), { recursive: true, dereference: true });
  }
}
for (const name of ['mcode-tools.js', 'package.json', 'MCODE_TOOLS_NOTICES.md']) {
  const source = path.join(distDir, name);
  if (existsSync(source)) cpSync(source, path.join(binDir, name));
}
console.log('Copied runtime assets beside the binary.');

/** The package's real directory; ./package.json is not exported everywhere. */
function resolvePackageDir(name) {
  try {
    return path.dirname(rootRequire.resolve(`${name}/package.json`));
  } catch {}
  let directory = path.dirname(rootRequire.resolve(name));
  while (path.dirname(directory) !== directory) {
    if (existsSync(path.join(directory, 'package.json'))) {
      const manifest = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
      if (manifest.name === name) return directory;
    }
    directory = path.dirname(directory);
  }
  throw new Error(`Could not locate the package directory of ${name}`);
}