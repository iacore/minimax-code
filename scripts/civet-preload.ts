// Bun preload that loads the Civet compiler lazily: the runtime pays nothing
// at startup, and the first .civet import triggers resolution below. The
// linked lean4civet is probed first; the compiled Lean CLI binary is the
// fallback when the package cannot load.
import type { BunPlugin } from 'bun';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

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
    const mod = await import('lean4civet');
    if (typeof mod.compile === 'function' && (await works(mod.compile))) return mod.compile;
  } catch {}
  const cli = join(
    process.env.HOME ?? '',
    'computing/compiler/lean4civet/.lake/build/bin/civet',
  );
  if (existsSync(cli)) {
    return (source: string) => execFileSync(cli, ['--stdin'], { input: String(source), encoding: 'utf8' });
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
  },
};
// bunfig preload does not auto-register a default-exported plugin in the
// runtime; registration is explicit.
Bun.plugin(plugin);
export default plugin;
