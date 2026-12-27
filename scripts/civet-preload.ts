// Bun preload that loads the Civet compiler lazily: the runtime pays nothing
// at startup, and the first .civet import triggers resolution below. The
// lean4civet package is installed from its Tangled release tarball; the
// package's own CLI is the fallback.
import type { BunPlugin } from 'bun';
import { compileLeanFile, loadLean4civet, lean4civetCli } from './lib/lean4civet.mjs';

type Compile = (source: string, options?: unknown) => unknown;

async function loadCompiler(): Promise<Compile> {
  const works = async (compile: Compile) => {
    try {
      const out = await compile('export const probe = 1\n', { filename: 'probe.civet' });
      return typeof out === 'string' && out.includes('probe');
    } catch {
      return false;
    }
  };
  try {
    const mod = await loadLean4civet();
    if (typeof mod.compile === 'function' && (await works(mod.compile))) return mod.compile;
  } catch {}
  const cli = lean4civetCli;
  if (await Bun.file(cli).exists()) {
    return (source: string) => {
      const result = Bun.spawnSync([cli, '--stdin'], {
        stdin: new TextEncoder().encode(String(source)),
        stdout: 'pipe',
        stderr: 'pipe',
      });
      if (result.exitCode !== 0) {
        throw new Error(new TextDecoder().decode(result.stderr));
      }
      return new TextDecoder().decode(result.stdout);
    };
  }
  throw new Error('No working Civet compiler: lean4civet package and CLI binary are both unavailable');
}

let compiler: Promise<Compile> | undefined;
const compileCivet = (source: string): Promise<string> => {
  compiler ??= loadCompiler();
  return compiler.then((compile) => String(compile(source, {})));
};

const plugin: BunPlugin = {
  name: 'lean4civet-lazy',
  setup(build) {
    build.onLoad({ filter: /\.civet$/ }, async (args) => {
      const source = await Bun.file(args.path).text();
      const ts = await compileCivet(source);
      if (!ts.trim()) throw new Error(`Civet compiled ${args.path} to nothing; the compiler is unusable`);
      return { contents: ts, loader: 'ts' };
    });
    build.onLoad({ filter: /\.lean$/ }, async (args) => ({
      contents: compileLeanFile(args.path),
      loader: 'ts',
    }));
  },
};
// bunfig preload does not auto-register a default-exported plugin in the
// runtime; registration is explicit.
Bun.plugin(plugin);
export default plugin;
