import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { configuredMcpNameKey, McpNameRegistry } from '@mavis/mcp';
import { planMcpDisclosure } from '@mavis/agent-tools/mcp-disclosure';
import { LocalMcpService } from './local-mcp.service.js';
import { normalizeServerConfig } from './config.js';
import { projectNativeTools } from './native-tool-projection.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

it('normalizes eager as a strict boolean flag', () => {
  expect(normalizeServerConfig({ command: 'run', eager: true }).eager).toBe(true);
  expect(normalizeServerConfig({ command: 'run', eager: 'true' }).eager).toBe(false);
  expect(normalizeServerConfig({ command: 'run' }).eager).toBe(false);
});

it('keeps an eager server inline when progressive disclosure defers the rest', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'mcp-eager-'));
  dirs.push(dir);
  const rawTools = [{ name: 'probe', description: 'Probe tool', inputSchema: { type: 'object' } }];
  const registry = new McpNameRegistry();
  registry.assignServers(
    ['eager', 'lazy'].map((name) => ({ key: configuredMcpNameKey(name), name })),
  );
  const project = (server: string, eager: boolean) =>
    projectNativeTools({
      server,
      config: normalizeServerConfig({ command: 'run', ...(eager ? { eager: true } : {}) }),
      rawTools,
      registry,
      matrixWebSearchOnly: false,
      onError: (error) => {
        throw new Error(error);
      },
    });
  const native = [...project('eager', true), ...project('lazy', false)];
  expect(native.find((tool) => tool.server === 'eager')?.eager).toBe(true);
  expect(native.find((tool) => tool.server === 'lazy')?.eager).toBe(false);

  const service = new LocalMcpService(() => dir);
  try {
    const tools = service.runtimeToolsFromNative(native);
    const loading = new Map(tools.map((tool) => [tool.def.name, tool.def.loading]));
    expect(loading.get('mcp__eager__probe')).toBe('default');
    expect(loading.get('mcp__lazy__probe')).toBeUndefined();

    // Deferral forced by a 1-token budget: only the non-eager server's tool
    // moves behind tool_search; the eager definition stays in the inline list.
    const plan = planMcpDisclosure({
      entries: tools.map((tool) => ({ tool, source: tool.source ?? 'configured' })),
      model: { provider: 'test', id: 'eager-model', contextWindow: 1_000 },
      options: {
        enabled: true,
        modelWhitelist: ['*'],
        thresholdPct: 1,
        minDeferCount: 1,
        topKDefault: 5,
        topKMax: 20,
        systemHint: false,
        maxSchemaTextLen: 4096,
        deferBudgetTokens: 1,
      },
    });
    expect(plan.deferred).toBe(true);
    expect([...plan.deferredRegistry.keys()]).toEqual(['mcp__lazy__probe']);
    expect(plan.inlineTools.map((tool) => tool.def.name)).toEqual(['mcp__eager__probe']);
  } finally {
    await service.close();
  }
});
