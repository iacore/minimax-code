import { describe, expect, it } from 'vitest';

import { resolveModelThinkingProtocol } from '../../src/model-provider/thinking.js';

describe('resolveModelThinkingProtocol disabled effort', () => {
  it.each([
    [
      'anthropic-messages',
      { requestPatch: { thinking: { type: 'disabled' }, output_config: undefined } },
    ],
    [
      'openai-completions',
      {
        completionsThinkingFormat: 'openai',
        requestPatch: { reasoning_effort: 'none' },
      },
    ],
    ['openai-responses', { requestPatch: { reasoning: { effort: 'none' } } }],
  ] as const)('maps none/off to the native %s disabled signal', (api, expected) => {
    for (const effort of ['none', 'off'] as const) {
      expect(resolveModelThinkingProtocol(api, effort, 'custom-model')).toMatchObject({
        effort,
        enabled: false,
        piLevel: 'high',
        thinkingLevelMap: { high: effort },
        minimumMaxTokens: 1,
        ...expected,
      });
    }
  });

  it('keeps default distinct from disabled', () => {
    const protocol = resolveModelThinkingProtocol('openai-completions', 'default', 'custom-model');
    expect(protocol).toMatchObject({
      effort: 'default',
      enabled: true,
      requestPatch: { reasoning_effort: undefined },
    });
  });

  it('sends default literally when the model declares it', () => {
    const protocol = resolveModelThinkingProtocol('openai-completions', 'default', 'custom-model', [
      'default',
      'low',
    ]);
    expect(protocol).toMatchObject({
      effort: 'default',
      requestPatch: { reasoning_effort: 'default' },
    });
  });
});
