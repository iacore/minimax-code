const runtime = process.env.VITEST ? await import('vitest') : await import('bun:test');
const { ptcOnlyRequestTests } = await import('./ptc-only-request.civet');
ptcOnlyRequestTests(runtime.describe, runtime.expect, runtime.it);
