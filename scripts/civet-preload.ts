// Bun preload that loads the lean4civet compiler lazily: the runtime pays
// nothing at startup, and the first .civet import triggers the import below.
import type { BunPlugin } from 'bun';

const plugin: BunPlugin = {
  name: 'lean4civet-lazy',
  setup(build) {
    build.onLoad({ filter: /\.civet$/ }, async (args) => {
      const { compile } = await import('lean4civet');
      const source = await Bun.file(args.path).text();
      const ts = await compile(source, args.path);
      return { contents: String(ts), loader: 'ts' };
    });
  },
};
// bunfig preload does not auto-register a default-exported plugin in the
// runtime; registration is explicit.
Bun.plugin(plugin);
export default plugin;
