import type { Component } from '../rendering/component.js';
import { truncateToWidth } from '../rendering/text.js';
import { tuiChalk as chalk, tuiColors as colors } from '../theme/runtime.js';
import { sanitizeTerminalText } from '../rendering/terminal-text.js';

/** Footer row for a /compact queued while a live Turn runs, shown until quiescence. */
export class TuiCompactPanel implements Component {
  private pending = false;
  private instructions = '';

  setCompactPending(pending: boolean, instructions = ''): void {
    this.pending = pending;
    this.instructions = instructions;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const safeWidth = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
    if (!this.pending || safeWidth < 4) return [];
    const detail = sanitizeTerminalText(this.instructions).replace(/\s+/gu, ' ').trim();
    const status = `${chalk.bold.hex(colors.signal)('○')} ${chalk.bold.hex(colors.signal)('Compact')}${chalk.hex(colors.dim)(' · ')}${chalk.hex(colors.muted)('at quiescence')}`;
    const suffix = detail
      ? `${chalk.hex(colors.dim)(' · ')}${chalk.hex(colors.muted)(detail)}`
      : '';
    return [truncateToWidth(`${status}${suffix}`, safeWidth, chalk.hex(colors.muted)('…'))];
  }
}
