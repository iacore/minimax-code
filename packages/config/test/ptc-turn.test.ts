import { describe, expect, it } from 'vitest';

import { isPtcTurnEnabled } from '../src/index.js';

describe('isPtcTurnEnabled', () => {
  it('follows the Session mode alone', () => {
    // PTC is the only tool call mode.
    expect(isPtcTurnEnabled()).toBe(true);
  });
});
