import { describe, expect, it, vi } from "vitest";
import {
  RuntimeEventStatus,
  RuntimeEventType,
} from "@mavis/agent-core/protocol";

import {
  createV1AttachmentRegistration,
  createV1AgentHostProductCapabilities,
  createV1ChannelProductCapabilities,
} from "./agent-host.js";

describe("createV1AttachmentRegistration", () => {
  it("exposes durable asset registration and source resolution to v2", () => {
    const register = vi.fn();
    const discard = vi.fn();
    const resolveSource = vi.fn();
    const registration = createV1AttachmentRegistration({
      createHostedAgentCapabilities: () => ({
        attachments: { register, discard, resolveSource },
      }),
    } as never);

    expect(registration).toEqual({ register, discard, resolveSource });
    expect(registration).not.toHaveProperty("materialize");
  });
});

describe("createV1AgentHostProductCapabilities", () => {
  it("maps the hosted checkpoint snapshot into the product capability", async () => {
    const captureSubagents = vi.fn(async () => undefined);
    const hosted = buildHostedCapabilities({
      buildUserPromptPrefix: vi.fn(),
      beforeLlmCall: vi.fn(),
      afterLlmCall: vi.fn(),
      beforeToolCall: vi.fn(),
      projectRuntimeEvent: vi.fn((_identity, event) => event),
      endTurn: vi.fn(),
    });
    hosted.checkpointState = { captureSubagents };
    const product = createV1AgentHostProductCapabilities({
      createHostedAgentCapabilities: () => hosted,
    } as never);

    await product.checkpointState.captureSubagents({ sessionId: "session-a" });

    expect(captureSubagents).toHaveBeenCalledWith({ sessionId: "session-a" });
  });

  it("injects raw v1 product capabilities into the native v2 composition shape", async () => {
    const websiteDeploy = createWebsiteDeployCapabilities();
    const turnRuntimeFacts = {
      snapshot: vi.fn(() => ({ cuModeActive: true })),
    };
    const toolSources = { resolve: vi.fn() };
    const hosted = {
      config: vi.fn(() => ({ dataDir: "/data", provider: {} })),
      authContextGetter: vi.fn(),
      providerAuthGetter: vi.fn(),
      fetchImpl: vi.fn<typeof fetch>(),
      skills: {
        listRuntimeSkills: vi.fn(),
        renderCatalog: vi.fn(),
      },
      memory: { collectReminderMemory: vi.fn(), getDaily: vi.fn() },
      turnRuntimeFacts,
      toolSources,
      reminders: {
        buildBackground: vi.fn(),
        buildSystem: vi.fn(),
        confirmBackgroundTaskReads: vi.fn(),
      },
      attachments: { materialize: vi.fn() },
      websiteDeploy,
      permissions: { decisions: { check: vi.fn() } },
      hooks: { beforeToolCall: vi.fn(), afterToolCall: vi.fn() },
      review: {
        buildUserPromptPrefix: vi.fn(),
        beforeLlmCall: vi.fn(),
        afterLlmCall: vi.fn(),
        beforeToolCall: vi.fn(),
        projectRuntimeEvent: vi.fn((_identity, event) => event),
        endTurn: vi.fn(),
      },
      reviewContent: vi.fn(),
      fileChanges: { begin: vi.fn(), finalize: vi.fn(), markFailed: vi.fn() },
      turnLifecycle: {
        started: vi.fn(),
        settled: vi.fn(),
      },
      terminalMemory: { record: vi.fn() },
      contextUsage: { isEnabled: vi.fn(), prepareAttempt: vi.fn() },
      runnerLogger: { error: vi.fn() },
      llmRequestFailureHook: vi.fn(),
      reportFailure: vi.fn(),
      metricsClient: undefined,
    };
    const evalReporterFactory = {
      canReport: vi.fn(() => true),
      getReporter: vi.fn(),
      releaseReporter: vi.fn(),
      flush: vi.fn(),
    };
    const product = createV1AgentHostProductCapabilities(
      { createHostedAgentCapabilities: () => hosted } as never,
      evalReporterFactory,
    );

    expect(product.preparation.configBuilder.config).toBe(hosted.config);
    expect(typeof product.preparation.configBuilder.skills.listCatalogEntries).toBe("function");
    expect(typeof product.preparation.configBuilder.skills.listRuntimeSkills).toBe("function");
    expect(product.preparation.configBuilder.memory).toBe(hosted.memory);
    expect(product.preparation.modelResolver.fetchImpl).toBe(hosted.fetchImpl);
    expect(typeof product.turnRuntimeFacts.snapshot).toBe("function");
    expect(typeof product.toolSources.resolve).toBe("function");
    expect(product.inputPreparation.materializePrompt).toBe(
      websiteDeploy.materializeSources,
    );
    await product.inputPreparation.reminders.buildSystem({
      session: { sessionId: "session-1" },
      agent: { agentName: "mavis", resourceAgentName: "main" },
      agentConfig: {},
      promptText: "hello",
      turnId: "turn-1",
    } as never);
    expect(hosted.reminders.buildSystem).toHaveBeenCalledWith({
      session: { sessionId: "session-1" },
      resourceAgentName: "main",
      promptText: "hello",
      turnId: "turn-1",
      deferTelemetry: true,
    });
    await product.inputPreparation.reminders.buildSystem({
      session: { sessionId: "session-1" },
      agent: { agentName: "mavis", resourceAgentName: "main" },
      agentConfig: {},
      promptText: "again",
      turnId: "turn-2",
      sessionIdInContext: true,
    } as never);
    expect(hosted.reminders.buildSystem).toHaveBeenLastCalledWith({
      session: { sessionId: "session-1" },
      resourceAgentName: "main",
      promptText: "again",
      turnId: "turn-2",
      deferTelemetry: true,
      sessionIdInContext: true,
    });
    expect(product.executor.fileChanges.begin).toBe(hosted.fileChanges.begin);
    expect(product.runner.contextUsage).toBe(hosted.contextUsage);
    expect(product.runner.logger).toBe(hosted.runnerLogger);
    expect(product.runner.onLLMRequestFailure).toBe(
      hosted.llmRequestFailureHook,
    );
    expect(product.runner.evalReporterFactory).toBe(evalReporterFactory);
    expect(product.runner).not.toHaveProperty("reviewContent");
    expect(product).not.toHaveProperty("agents");
    expect(product.normalExtensions?.map((extension) => extension.id)).toEqual([
      "local-v1-website-deploy-projection",
      "local-builtin-tool-hooks",
      "local-code-review",
    ]);
    expect(product.eventObserver).toBeDefined();
    expect(product.terminalMemory).toBe(hosted.terminalMemory);
    expect(product).not.toHaveProperty("legacyHistory");
    expect(product).not.toHaveProperty("sessionSystem");
  });
});

describe("createV1AgentHostProductCapabilities website projection", () => {
  it("keeps website projection state in the v2 event and extension owners", async () => {
    const projectRuntimeEvent = vi.fn((event: unknown) => event);
    const afterToolCallHook = vi.fn();
    const afterLlmCallHook = vi.fn();
    const createTurnProjection = vi.fn(() => ({
      projectRuntimeEvent,
      afterToolCallHook,
      afterLlmCallHook,
    }));
    const hosted = buildHostedCapabilities({
      buildUserPromptPrefix: vi.fn(),
      beforeLlmCall: vi.fn(),
      afterLlmCall: vi.fn(),
      beforeToolCall: vi.fn(),
      projectRuntimeEvent: vi.fn((_identity, event) => event),
      endTurn: vi.fn(),
    });
    hosted.websiteDeploy = {
      materializeSources: vi.fn(
        async ({ content }: { content: string }) => content,
      ),
      createTurnProjection,
    };
    const product = createHostProduct(hosted);
    const handlers = new Map<string, (...args: never[]) => unknown>();
    const extension = product.normalExtensions?.find(
      (candidate) => candidate.id === "local-v1-website-deploy-projection",
    );
    if (!extension)
      throw new Error("expected website deploy projection extension");
    extension.init({
      params: {},
      on: (event: string, handler: (...args: never[]) => unknown) => {
        handlers.set(event, handler);
      },
    } as never);
    const turn = { sessionId: "session-1", turnId: "turn-1" };
    const event = {
      type: RuntimeEventType.STREAM_RESP,
      payload: { stream_resp: "{}" },
    };
    const projectEvent = product.executor.projectRuntimeEvent;
    if (!projectEvent)
      throw new Error("expected website deploy event projector");

    await projectEvent({
      sessionId: turn.sessionId,
      turnId: turn.turnId,
      event: event as never,
    });
    await handlers.get("after_tool_call")?.(
      { toolCall: { name: "website_deploy" } } as never,
      undefined as never,
      turn as never,
    );
    await handlers.get("after_llm_call")?.(
      { message: { content: [] } } as never,
      turn as never,
    );
    await handlers.get("turn_end")?.(
      { reason: "completed" } as never,
      turn as never,
    );

    expect(createTurnProjection).toHaveBeenCalledOnce();
    expect(projectRuntimeEvent).toHaveBeenCalledWith(event);
    expect(afterToolCallHook).toHaveBeenCalledOnce();
    expect(afterLlmCallHook).toHaveBeenCalledOnce();

    await projectEvent({
      sessionId: turn.sessionId,
      turnId: turn.turnId,
      event: event as never,
    });
    expect(createTurnProjection).toHaveBeenCalledTimes(2);
  });
});

describe("createV1AgentHostProductCapabilities lifecycle", () => {
  it("starts hosted Turn timing on runtime status and settles through the hosted lifecycle", async () => {
    const hosted = buildHostedCapabilities({});
    const product = createHostProduct(hosted);
    const observer = product.eventObserver;
    if (!observer) throw new Error("expected v1 lifecycle observer");
    const context = {
      sessionId: "session-1",
      turnId: "turn-1",
      turnSequence: 1,
      provenance: {
        source: "api" as const,
        routingFingerprint: "api:turn-1",
      },
    };

    await observer.observeRuntimeEvent?.({
      context,
      event: {
        type: RuntimeEventType.SESSION_STATUS,
        payload: { status: RuntimeEventStatus.RUNNING },
      } as never,
    });

    expect(hosted.turnLifecycle.started).toHaveBeenCalledOnce();
    expect(hosted.turnLifecycle.started).toHaveBeenCalledWith({
      sessionId: "session-1",
      turnId: "turn-1",
      source: "api",
    });
    expect(hosted.turnLifecycle.settled).not.toHaveBeenCalled();
    await product.turnSettlement?.settle({
      sessionId: "session-1",
      turnId: "turn-1",
      status: "completed",
    });
    expect(hosted.turnLifecycle.settled).toHaveBeenCalledWith({
      sessionId: "session-1",
      turnId: "turn-1",
      status: "completed",
      tokens: 0,
      retracted: false,
    });
  });

  it("releases the Turn when TurnSystem gives up settling it", async () => {
    const hosted = buildHostedCapabilities({});
    const product = createHostProduct(hosted);
    const context = {
      sessionId: "session-1",
      turnId: "turn-abandoned",
      turnSequence: 1,
    };

    await product.eventObserver?.observeRuntimeEvent?.({
      context,
      event: {
        type: RuntimeEventType.SESSION_STATUS,
        payload: { status: RuntimeEventStatus.RUNNING },
      } as never,
    });
    await product.turnSettlement?.abandon?.({
      sessionId: context.sessionId,
      turnId: context.turnId,
    });

    expect(hosted.turnLifecycle.abandoned).toHaveBeenCalledWith({
      sessionId: context.sessionId,
      turnId: context.turnId,
    });
    expect(hosted.turnLifecycle.settled).not.toHaveBeenCalled();
  });
});

describe("createV1ChannelProductCapabilities", () => {
  it("injects v1 Channel transport into the independent v2 ChannelSystem port", async () => {
    const finalReplies = { deliver: vi.fn() };
    const typing = { start: vi.fn(), end: vi.fn() };
    const product = createV1ChannelProductCapabilities({
      createHostedChannelCapabilities: () => ({ finalReplies, typing }),
    } as never);

    const input = {
      channelContext: {
        platform: "wechat",
        chatType: "p2p",
        chatId: "chat-1",
        senderId: "user-1",
        clientName: "wechat",
      },
      sessionId: "session-1",
      messages: [],
    };
    await product.finalReplies.deliver(input);
    await product.typing.start(input);
    await product.typing.end(input);

    expect(finalReplies.deliver).toHaveBeenCalledOnce();
    expect(typing.start).toHaveBeenCalledWith(input);
    expect(typing.end).toHaveBeenCalledWith(input);
  });
});

describe("createV1AgentHostProductCapabilities system reminders", () => {
  it("forwards the prepared model to the v1 system reminder service", async () => {
    const hosted = buildHostedCapabilities({
      buildUserPromptPrefix: vi.fn(),
      beforeLlmCall: vi.fn(),
      afterLlmCall: vi.fn(),
      beforeToolCall: vi.fn(),
      projectRuntimeEvent: vi.fn((_identity, event) => event),
      endTurn: vi.fn(),
    });
    const product = createHostProduct(hosted);

    await product.inputPreparation.reminders.buildSystem({
      session: { sessionId: "session-1" },
      agent: { agentName: "mavis", resourceAgentName: "main" },
      agentConfig: {
        model: {
          provider: "minimax",
          model_id: "MiniMax-M2.7-highspeed",
          variant: "thinking",
        },
      },
      promptText: "hello",
      turnId: "turn-1",
    } as never);

    expect(hosted.reminders.buildSystem).toHaveBeenCalledWith({
      session: { sessionId: "session-1" },
      resourceAgentName: "main",
      promptText: "hello",
      turnId: "turn-1",
      deferTelemetry: true,
      model: {
        providerID: "minimax",
        modelID: "MiniMax-M2.7-highspeed",
        variant: "thinking",
      },
    });
  });

  it("accepts the compatible model id field and omits an absent variant", async () => {
    const hosted = buildHostedCapabilities({});
    const product = createHostProduct(hosted);

    await product.inputPreparation.reminders.buildSystem({
      session: { sessionId: "session-1" },
      agent: { agentName: "mavis", resourceAgentName: "main" },
      agentConfig: { model: { provider: "minimax", id: "MiniMax-M2.7" } },
      promptText: "hello",
      turnId: "turn-1",
    } as never);

    expect(hosted.reminders.buildSystem).toHaveBeenCalledWith({
      session: { sessionId: "session-1" },
      resourceAgentName: "main",
      promptText: "hello",
      turnId: "turn-1",
      deferTelemetry: true,
      model: { providerID: "minimax", modelID: "MiniMax-M2.7" },
    });
  });
});

describe("local code review extension lifecycle", () => {
  it("keeps after-LLM validation step-scoped and cleanup turn-terminal", async () => {
    const handlers = new Map<string, (...args: never[]) => unknown>();
    const review = {
      buildUserPromptPrefix: vi.fn(),
      beforeLlmCall: vi.fn(),
      afterLlmCall: vi.fn(),
      beforeToolCall: vi.fn(),
      projectRuntimeEvent: vi.fn((_identity, event) => event),
      endTurn: vi.fn(),
    };
    const hosted = buildHostedCapabilities(review);
    const product = createHostProduct(hosted);
    const extension = product.normalExtensions?.find(
      (candidate) => candidate.id === "local-code-review",
    );
    if (!extension) throw new Error("expected local-code-review extension");
    extension.init({
      params: {},
      contributeUserPromptPrefix: vi.fn(),
      on: (event: string, handler: (...args: never[]) => unknown) => {
        handlers.set(event, handler);
      },
    } as never);
    const turn = {
      sessionId: "session-1",
      turnId: "turn-1",
      model: { provider: "test", model: "model" },
    };

    await handlers.get("after_llm_call")?.({} as never, turn as never);
    await handlers.get("after_llm_call")?.({} as never, turn as never);

    expect(review.afterLlmCall).toHaveBeenCalledTimes(2);
    expect(review.endTurn).not.toHaveBeenCalled();

    await handlers.get("turn_end")?.(
      { reason: "completed" } as never,
      turn as never,
    );
    expect(review.endTurn).toHaveBeenCalledOnce();
    expect(review.endTurn).toHaveBeenCalledWith({
      sessionId: "session-1",
      turnId: "turn-1",
    });
  });
});

function buildHostedCapabilities(review: Record<string, unknown>) {
  return {
    config: vi.fn(() => ({ dataDir: "/data", provider: {} })),
    authContextGetter: vi.fn(),
    providerAuthGetter: vi.fn(),
    skills: { listRuntimeSkills: vi.fn(), renderCatalog: vi.fn() },
    memory: { collectReminderMemory: vi.fn(), getDaily: vi.fn() },
    turnRuntimeFacts: { snapshot: vi.fn(() => ({ cuModeActive: false })) },
    toolSources: { resolve: vi.fn() },
    checkpointState: { captureSubagents: vi.fn(async () => undefined) },
    reminders: {
      buildBackground: vi.fn(),
      buildSystem: vi.fn(),
      confirmBackgroundTaskReads: vi.fn(),
    },
    attachments: { materialize: vi.fn() },
    websiteDeploy: createWebsiteDeployCapabilities(),
    permissions: { decisions: { check: vi.fn() } },
    hooks: { beforeToolCall: vi.fn(), afterToolCall: vi.fn() },
    review,
    reviewContent: vi.fn(),
    fileChanges: { begin: vi.fn(), finalize: vi.fn(), markFailed: vi.fn() },
    turnLifecycle: {
      started: vi.fn(),
      settled: vi.fn(),
      abandoned: vi.fn(),
    },
    terminalMemory: { record: vi.fn() },
    contextUsage: { isEnabled: vi.fn(), prepareAttempt: vi.fn() },
    runnerLogger: { error: vi.fn() },
    reportFailure: vi.fn(),
    metricsClient: undefined,
  };
}

/** The single-argument product construction every capability test shares. */
function createHostProduct(hosted: unknown) {
  return createV1AgentHostProductCapabilities({
    createHostedAgentCapabilities: () => hosted,
  } as never);
}

type HostProduct = ReturnType<typeof createHostProduct>;
type HistoryCommitInput = Parameters<
  NonNullable<
    NonNullable<HostProduct["eventObserver"]>["observeHistoryCommitted"]
  >
>[0];

/**
 * Commits one durable assistant message the way TurnSystem does.
 *
 * The observer only ever reads `role`, `content`, `usage`, and the operation, so
 * tests state those three and let this fixture own the `messageDelta` envelope.
 */
async function commitAssistantMessage(
  product: HostProduct,
  context: HistoryCommitInput["context"],
  message: {
    readonly content?: unknown;
    readonly usage?: unknown;
    readonly operation: { readonly id: string; readonly kind: string };
  },
): Promise<void> {
  await product.eventObserver?.observeHistoryCommitted?.({
    context,
    change: {
      reason: "messageDelta",
      messages: [
        {
          role: "assistant",
          ...(message.content === undefined
            ? {}
            : { content: message.content }),
          ...(message.usage === undefined ? {} : { usage: message.usage }),
        },
      ],
      operation: message.operation,
    } as never,
  });
}

function createWebsiteDeployCapabilities() {
  return {
    materializeSources: vi.fn(
      async ({ content }: { content: string }) => content,
    ),
    createTurnProjection: vi.fn(() => ({
      projectRuntimeEvent: vi.fn((event: unknown) => event),
      afterToolCallHook: vi.fn(),
      afterLlmCallHook: vi.fn(),
    })),
  };
}
