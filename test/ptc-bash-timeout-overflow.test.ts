/**
 * Regression: a PTC child Bash timeout above Node's timer range used to be
 * handed to setTimeout, which clamps any delay > 2^31-1 ms to 1 ms, so the
 * command "timed out" at once (observed: "Command timed out after
 * 9007199254741 seconds" for an unbounded program). On overflow the timeout
 * is unset — no timeout, the same as omitting timeout_ms.
 */
import { describe, expect, test } from 'bun:test';
import { resolvePtcForegroundTimeout } from '../packages/agent-tools/src/core-tools/bash-tool.js';

const UNBOUNDED_DEADLINE = Number.MAX_SAFE_INTEGER;
const MAX_TIMER_SECONDS = 2_147_483; // 2^31-1 ms, rounded down to whole seconds

describe('PTC child bash timeout overflow', () => {
  test('an unbounded program leaves the timeout unset', () => {
    const decision = resolvePtcForegroundTimeout({}, UNBOUNDED_DEADLINE, 0);
    expect(decision.source).toBe('program_remaining');
    expect(decision.timeoutSeconds).toBeUndefined();
  });

  test('a requested timeout above the timer range is unset, not armed', () => {
    const decision = resolvePtcForegroundTimeout(
      { timeout: 9_000_000_000_000 },
      UNBOUNDED_DEADLINE,
      0,
    );
    expect(decision.timeoutSeconds).toBeUndefined();
  });

  test('a timeout at the timer boundary is kept', () => {
    const decision = resolvePtcForegroundTimeout({ timeout: MAX_TIMER_SECONDS }, 10 ** 15, 0);
    expect(decision.timeoutSeconds).toBe(MAX_TIMER_SECONDS);
  });

  test('one second past the boundary is unset', () => {
    const decision = resolvePtcForegroundTimeout(
      { timeout: MAX_TIMER_SECONDS + 1 },
      UNBOUNDED_DEADLINE,
      0,
    );
    expect(decision.timeoutSeconds).toBeUndefined();
  });

  test('an ordinary bounded program keeps its remaining time', () => {
    const decision = resolvePtcForegroundTimeout({}, 600_000, 0);
    expect(decision.source).toBe('program_remaining');
    expect(decision.timeoutSeconds).toBe(600);
  });
});
