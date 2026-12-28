import { describe, expect, it, vi } from 'vitest';
import { TuiReloadFlow } from '../../../../../src/tui/controller/product/reload-flow.js';

function createFlow(
  overrides: Partial<ConstructorParameters<typeof TuiReloadFlow>[0]> = {},
) {
  const options = {
    reloadTui: vi.fn(async () => undefined),
    refreshSkills: vi.fn(async () => undefined),
    hasLiveRun: () => false,
    hasPendingInteraction: () => false,
    showPendingInteraction: vi.fn(),
    queuedCount: () => 0,
    append: vi.fn(),
    setHint: vi.fn(),
    onChanged: vi.fn(),
    ...overrides,
  };
  return { flow: new TuiReloadFlow(options), options };
}

describe('TuiReloadFlow', () => {
  it('reloads TUI configuration, plugins and skills immediately when idle', async () => {
    const { flow, options } = createFlow();

    await expect(flow.request()).resolves.toBe('reloaded');

    expect(options.reloadTui).toHaveBeenCalledOnce();
    expect(options.refreshSkills).toHaveBeenCalledOnce();
    expect(options.setHint).toHaveBeenNthCalledWith(1, 'Reloading TUI configuration…');
    expect(options.setHint).toHaveBeenLastCalledWith('TUI configuration reloaded.');
  });

  it('latches while a Turn is live and commits once at the next interruption point', async () => {
    let live = true;
    const { flow, options } = createFlow({ hasLiveRun: () => live });

    await expect(flow.request()).resolves.toBe('queued');
    await expect(flow.request()).resolves.toBe('queued');

    expect(options.reloadTui).not.toHaveBeenCalled();
    expect(flow.pending()).toBe(true);
    expect(options.setHint).toHaveBeenLastCalledWith(
      'TUI reload queued; it applies at the next interruption point.',
    );

    live = false;
    flow.commitIfPending();
    await vi.waitFor(() => expect(options.reloadTui).toHaveBeenCalledOnce());
    expect(options.refreshSkills).toHaveBeenCalledOnce();
    expect(flow.pending()).toBe(false);

    flow.commitIfPending();
    await Promise.resolve();
    expect(options.reloadTui).toHaveBeenCalledOnce();
  });

  it('reports a reload failure and clears the latch without retrying', async () => {
    const append = vi.fn();
    const { flow, options } = createFlow({
      hasLiveRun: () => true,
      reloadTui: vi.fn(async () => {
        throw new Error('Plugin refresh failed');
      }),
      append,
    });
    await flow.request();
    flow.commitIfPending();

    await vi.waitFor(() =>
      expect(append).toHaveBeenCalledWith(expect.stringContaining('Plugin refresh failed'), 'warning'),
    );
    expect(append).toHaveBeenCalledWith(
      expect.stringContaining('configuration or plugin refresh error'),
      'warning',
    );
    expect(flow.pending()).toBe(false);
    flow.commitIfPending();
    await Promise.resolve();
    expect(options.reloadTui).toHaveBeenCalledOnce();
    expect(options.refreshSkills).not.toHaveBeenCalled();
  });

  it('reports a skill refresh failure after the configuration reloaded', async () => {
    const append = vi.fn();
    const { flow, options } = createFlow({
      refreshSkills: vi.fn(async () => {
        throw new Error('Skills unavailable');
      }),
      append,
    });

    await expect(flow.request()).resolves.toBe('reloaded');

    expect(append).toHaveBeenCalledWith(expect.stringContaining('Skills unavailable'), 'warning');
    expect(options.setHint).toHaveBeenLastCalledWith('TUI configuration reloaded.');
  });

  it('refuses while an Agent interaction is pending and does not latch', async () => {
    const showPendingInteraction = vi.fn();
    const { flow, options } = createFlow({
      hasLiveRun: () => true,
      hasPendingInteraction: () => true,
      showPendingInteraction,
    });

    await expect(flow.request()).resolves.toBe('refused');

    expect(showPendingInteraction).toHaveBeenCalledOnce();
    expect(flow.pending()).toBe(false);
    expect(options.setHint).toHaveBeenLastCalledWith(
      'Resolve the pending Agent interaction before reloading TUI.',
    );
    expect(options.reloadTui).not.toHaveBeenCalled();
  });

  it('refuses while queued work is present on an idle product', async () => {
    const { flow, options } = createFlow({ queuedCount: () => 1 });

    await expect(flow.request()).resolves.toBe('refused');

    expect(options.setHint).toHaveBeenLastCalledWith('Clear the Queue before reloading TUI.');
    expect(flow.pending()).toBe(false);
    expect(options.reloadTui).not.toHaveBeenCalled();
  });

  it('refuses a host without a TUI reload implementation', async () => {
    const append = vi.fn();
    const { flow } = createFlow({ reloadTui: undefined, append });

    await expect(flow.request()).resolves.toBe('refused');

    expect(append).toHaveBeenCalledWith('TUI reload is unavailable in this host.', 'warning');
  });

  it('does not commit a latched reload after the app stopped', async () => {
    let stopped = false;
    const { flow, options } = createFlow({
      hasLiveRun: () => true,
      isStopped: () => stopped,
    });
    await flow.request();

    stopped = true;
    flow.commitIfPending();
    await Promise.resolve();

    expect(options.reloadTui).not.toHaveBeenCalled();
  });
});
