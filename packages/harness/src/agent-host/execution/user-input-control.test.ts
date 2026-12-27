import { describe, expect, it } from 'vitest';

import { userSteeringToolContext } from './user-input-control.js';

describe('userSteeringToolContext', () => {
  it('uses the preempting user steering probe for interruptOnSteer tools', () => {
    const control = {
      hasPreemptingUserSteering: () => true,
      steeringSignal: () => undefined,
    } as never;
    expect(userSteeringToolContext(control).userSteering?.pending()).toBe(true);
  });

  it('falls back to the pending user steering probe', () => {
    const control = {
      hasPendingUserSteering: () => true,
      steeringSignal: () => undefined,
    } as never;
    expect(userSteeringToolContext(control).userSteering?.pending()).toBe(true);
  });

  it('omits user steering when the control has no probe', () => {
    expect(userSteeringToolContext({} as never)).toEqual({});
  });
});
