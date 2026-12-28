import { formatTuiActionFailure } from '../../../user-facing-failure.js';
import { ReloadLatch } from './reload-latch.js';

export interface TuiReloadFlowOptions {
  readonly reloadTui?: () => Promise<void>;
  /** Refreshes the TUI's skill slash commands from the reloaded plugins and skills. */
  readonly refreshSkills?: () => Promise<unknown>;
  readonly hasLiveRun: () => boolean;
  readonly hasPendingInteraction: () => boolean;
  readonly showPendingInteraction: () => void;
  readonly queuedCount: () => number;
  readonly isStopped?: () => boolean;
  readonly append: (content: string, kind?: 'final-summary' | 'warning' | 'error') => void;
  readonly setHint: (message: string | undefined) => void;
  readonly onChanged: () => void;
}

/**
 * `/reload` command flow: reloads TUI configuration, plugins, MCP servers,
 * hooks and skill commands now when the product is idle, or latches the request
 * while a Turn is live and commits it at the next interruption point.
 */
export type TuiReloadRequestOutcome = 'reloaded' | 'queued' | 'refused';

export class TuiReloadFlow {
  private readonly latch = new ReloadLatch();

  constructor(private readonly options: TuiReloadFlowOptions) {}

  /** `refused` tells the command flow to retain the submitted /reload text. */
  async request(): Promise<TuiReloadRequestOutcome> {
    if (!this.options.reloadTui) {
      this.options.append('TUI reload is unavailable in this host.', 'warning');
      return 'refused';
    }
    if (this.options.hasPendingInteraction()) {
      this.options.setHint('Resolve the pending Agent interaction before reloading TUI.');
      this.options.showPendingInteraction();
      this.options.onChanged();
      return 'refused';
    }
    if (this.options.hasLiveRun()) {
      this.latch.request();
      this.options.setHint('TUI reload queued; it applies at the next interruption point.');
      this.options.onChanged();
      return 'queued';
    }
    if (this.options.queuedCount() > 0) {
      this.options.setHint('Clear the Queue before reloading TUI.');
      this.options.onChanged();
      return 'refused';
    }
    await this.run();
    return 'reloaded';
  }

  /** The clock: runs a latched reload at the next interruption point. */
  commitIfPending(): void {
    if (this.options.isStopped?.() === true) return;
    if (!this.latch.take()) return;
    void this.run();
  }

  pending(): boolean {
    return this.latch.isPending();
  }

  private async run(): Promise<void> {
    this.options.setHint('Reloading TUI configuration…');
    this.options.onChanged();
    try {
      await this.options.reloadTui?.();
    } catch (error) {
      this.options.append(
        formatTuiActionFailure(error, {
          summary: "Couldn't reload TUI configuration.",
          nextStep: 'Resolve the reported configuration or plugin refresh error, then retry /reload.',
        }),
        'warning',
      );
      this.options.onChanged();
      return;
    }
    try {
      await this.options.refreshSkills?.();
    } catch (error) {
      this.options.append(
        formatTuiActionFailure(error, {
          summary: 'TUI configuration reloaded, but its Skills could not be refreshed.',
          nextStep: 'Retry /reload or restart MCode.',
        }),
        'warning',
      );
    }
    this.options.setHint('TUI configuration reloaded.');
    this.options.onChanged();
  }
}
