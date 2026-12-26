const runtime =
  typeof Bun !== 'undefined' ? await import('bun:test') : await import('vitest');
const { ptcOnlyRequestTests } = await import('./ptc-only-request.civet');
ptcOnlyRequestTests(runtime.describe, runtime.expect, runtime.it);
