/**
 * A message with nothing in it, for any turn role. Emptiness is exact:
 * a block counts only when it carries a character or performs an action.
 * Never whitespace-stripped — whitespace-only text is tokens the model
 * emitted, which is not empty.
 */
export function isEmptyTurnMessage(message: {
  readonly content: ReadonlyArray<{
    readonly type: string;
    readonly text?: string;
    readonly thinking?: string;
  }>;
}): boolean {
  return !message.content.some((block) => {
    if (block.type === 'text') return (block.text ?? '').length > 0;
    if (block.type === 'thinking') return (block.thinking ?? '').length > 0;
    // toolCall, media, redacted thinking, provider-specific blocks:
    // all count as content; only their absence is emptiness.
    return true;
  });
}
