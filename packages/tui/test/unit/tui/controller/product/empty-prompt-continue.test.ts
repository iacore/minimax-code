/**
 * An empty prompt continues the conversation: an idle Session starts a hidden
 * continuation Turn, and nothing else changes (no user message is appended).
 */

import { describe, expect, it, vi } from "vitest";

import { TuiCommandFlow } from "../../../../../src/tui/controller/product/command-flow.js";

interface FlowOptions {
  readonly snapshot?: Record<string, unknown>;
  readonly submit?: ReturnType<typeof vi.fn>;
  readonly hasPending?: boolean;
}

function createFlow(options: FlowOptions = {}) {
  const submit = options.submit ?? vi.fn(async () => "succeeded" as const);
  const snapshot = {
    status: "idle",
    sessions: [],
    session: { sessionId: "session-a" },
    ...options.snapshot,
  };
  const onChanged = vi.fn();
  const flow = new TuiCommandFlow({
    workspaceDir: "/workspace",
    controller: {
      snapshot: vi.fn(() => snapshot),
      submit,
      refreshSessionMetadata: vi.fn(async () => undefined),
    } as never,
    activeRunFlow: {} as never,
    featureFlow: {
      skillCommands: () => [],
      waitForWelcomeModelSelection: vi.fn(async () => undefined),
      applyPendingModelSelection: vi.fn(async () => undefined),
      showChangelog: vi.fn(async () => undefined),
    } as never,
    feedbackFlow: {} as never,
    updateFlow: {} as never,
    interactionFlow: {
      handleCommand: vi.fn(async () => false),
      hasPending: vi.fn(() => options.hasPending === true),
    } as never,
    sessionFlow: {} as never,
    queueFlow: {} as never,
    composerDraft: {
      hasContent: vi.fn(() => false),
      completeSubmission: vi.fn(async () => undefined),
    } as never,
    workspaceRoots: { additionalDirectories: () => [] } as never,
    runProjection: { snapshot: () => ({ queuedCount: 0 }) } as never,
    editor: {} as never,
    surface: {} as never,
    surfaceHost: {} as never,
    queueEnabled: false,
    liveRunId: () => undefined,
    runtimeStopping: () => false,
    abortLiveTurn: vi.fn(async () => false),
    leaveUi: vi.fn(async () => undefined),
    whenReady: vi.fn(async () => undefined),
    append: vi.fn(),
    setHint: vi.fn(),
    onChanged,
  });
  return { flow, submit };
}

describe("empty prompt continuation", () => {
  it("starts a hidden continuation Turn for an idle Session and appends no turn", async () => {
    const { flow, submit } = createFlow();
    await expect(flow.submit("")).resolves.toBe("consumed");
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(
      "",
      expect.objectContaining({ clientIntent: "continue" }),
    );
  });

  it("does nothing while a Turn is running", async () => {
    const { flow, submit } = createFlow({ snapshot: { status: "running", activeTurnId: "t1" } });
    await expect(flow.submit("")).resolves.toBe("consumed");
    expect(submit).not.toHaveBeenCalled();
  });

  it("does nothing without a Session", async () => {
    const { flow, submit } = createFlow({ snapshot: { session: undefined } });
    await expect(flow.submit("")).resolves.toBe("consumed");
    expect(submit).not.toHaveBeenCalled();
  });

  it("does nothing while an interaction is pending", async () => {
    const { flow, submit } = createFlow({ hasPending: true });
    await expect(flow.submit("")).resolves.toBe("consumed");
    expect(submit).not.toHaveBeenCalled();
  });
});
