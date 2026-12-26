/**
 * The continue client intent: an empty prompt from the TUI becomes a hidden
 * continuation Turn — the user message carries the continuation prompt and is
 * never shown, and typed content keeps behaving like a normal message.
 */

import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_CONTINUE_TURN_PROMPT,
  DEFAULT_RETRY_CONTINUATION_PROMPT,
} from "../../service/turn-system/index.js";
import { createConversationApplication } from "./conversation-application.js";

function createApplication() {
  const open = vi.fn(async () => ({
    accepted: false as const,
    reason: "active-model-override-unsupported" as const,
  }));
  const application = createConversationApplication({
    directSend: { open } as never,
    continuation: {} as never,
    turn: {} as never,
    queue: {} as never,
    stream: {} as never,
    sessionReader: { find: vi.fn(async () => undefined) } as never,
    attachmentRegistration: { register: vi.fn() } as never,
    threadGoal: {} as never,
    steer: vi.fn() as never,
    queueSteer: {} as never,
  });
  return { application, open };
}

function sentInput(open: ReturnType<typeof vi.fn>) {
  return open.mock.calls[0]?.[0] as {
    readonly input: { readonly text: string };
    readonly hideUserMessage?: boolean;
    readonly clientIntent?: string;
  };
}

describe("conversation continue intent", () => {
  it("turns an empty continue prompt into a hidden continuation message", async () => {
    const { application, open } = createApplication();
    await application.sendMessage({}, { id: "session-1", content: "", clientIntent: "continue" });
    expect(open).toHaveBeenCalledTimes(1);
    const sent = sentInput(open);
    expect(sent.input.text).toBe(DEFAULT_CONTINUE_TURN_PROMPT);
    expect(sent.hideUserMessage).toBe(true);
    expect(sent.clientIntent).toBe("continue");
  });

  it("keeps the retry prompt for the retry-continuation intent", async () => {
    const { application, open } = createApplication();
    await application.sendMessage(
      {},
      { id: "session-1", content: "", clientIntent: "retry-continuation" },
    );
    const sent = sentInput(open);
    expect(sent.input.text).toBe(DEFAULT_RETRY_CONTINUATION_PROMPT);
    expect(sent.hideUserMessage).toBe(true);
    expect(sent.clientIntent).toBe("retry-continuation");
  });

  it("treats a continue intent with typed content as a normal message", async () => {
    const { application, open } = createApplication();
    await application.sendMessage({}, { id: "session-1", content: "keep going", clientIntent: "continue" });
    const sent = sentInput(open);
    expect(sent.input.text).toBe("keep going");
    expect(sent.hideUserMessage).toBeUndefined();
  });

  it("rejects an empty message with no continuation intent", async () => {
    const { application, open } = createApplication();
    const result = await application.sendMessage({}, { id: "session-1", content: "" });
    expect(open).not.toHaveBeenCalled();
    expect(result).toMatchObject({ ok: false });
  });
});
