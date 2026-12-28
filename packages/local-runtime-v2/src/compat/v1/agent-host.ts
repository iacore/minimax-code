import {
  RuntimeEventStatus,
  RuntimeEventType,
  type RuntimeEvent,
} from "@mavis/agent-core/protocol";
import { createHookExtension, type AgentExtension } from "@mavis/agent-runtime";
import type {
  CreatedLocalRuntimeHost,
  LocalRuntimeApiHost,
} from "@mavis/local-runtime";

import type {
  AgentEventBestEffortObserver,
  AgentEventContext,
  ProductionAgentProductCapabilities,
} from "../../service/turn-system/index.js";

type HostedAgentCapabilitySource = Pick<
  LocalRuntimeApiHost,
  "createHostedAgentCapabilities"
>;
type HostedEvalReporterFactory = CreatedLocalRuntimeHost["evalReporterFactory"];
type HostedAgentCapabilities = ReturnType<
  LocalRuntimeApiHost["createHostedAgentCapabilities"]
>;
type V1ModelResolver =
  V1AgentHostProductCapabilities["preparation"]["modelResolver"];
type HostedAttachmentCapabilities = ReturnType<
  LocalRuntimeApiHost["createHostedAgentCapabilities"]
>["attachments"];
type HostedWebsiteDeployCapabilities = ReturnType<
  LocalRuntimeApiHost["createHostedAgentCapabilities"]
>["websiteDeploy"];
type HostedWebsiteDeployProjection = ReturnType<
  HostedWebsiteDeployCapabilities["createTurnProjection"]
>;
type HostedChannelCapabilitySource = Pick<
  LocalRuntimeApiHost,
  "createHostedChannelCapabilities"
>;
type HostedChannelFinalReplyInput = Parameters<
  ReturnType<
    LocalRuntimeApiHost["createHostedChannelCapabilities"]
  >["finalReplies"]["deliver"]
>[0];
type HostedChannelTypingInput = Parameters<
  ReturnType<
    LocalRuntimeApiHost["createHostedChannelCapabilities"]
  >["typing"]["start"]
>[0];

interface V1GeneratedAssetRegistrationInput {
  readonly fileName: string;
  readonly mimeType: string;
  readonly kind: "image";
  readonly sourceKind: "generated";
  readonly dataUrl: string;
  readonly sessionId: string;
  readonly turnId: string;
  readonly generatedBy: string;
}

interface V1GeneratedAssetRegistration {
  readonly assetId: string;
  readonly absolutePath: string;
  readonly fileName: string;
  readonly mimeType: string;
  readonly bytes: number;
}

/** Temporary neutral local asset bridge; it contains no product policy. */
export interface V1GeneratedAssetInfrastructure {
  readonly registerGeneratedAsset: (
    input: V1GeneratedAssetRegistrationInput,
  ) => Promise<V1GeneratedAssetRegistration>;
}

export interface V1ChannelProductCapabilities {
  readonly finalReplies: {
    deliver(input: HostedChannelFinalReplyInput): Promise<void>;
  };
  readonly typing: {
    start(input: HostedChannelTypingInput): Promise<void>;
    end(input: HostedChannelTypingInput): Promise<void>;
  };
}

export type V1AgentHostProductCapabilities = Omit<
  ProductionAgentProductCapabilities,
  "agents"
>;

export interface V1AttachmentRegistration {
  readonly register: HostedAttachmentCapabilities["register"];
  readonly discard: HostedAttachmentCapabilities["discard"];
  readonly resolveSource: HostedAttachmentCapabilities["resolveSource"];
}

/** Exposes only durable local attachment registration to v2 ingress owners. */
export function createV1AttachmentRegistration(
  source: HostedAgentCapabilitySource,
): V1AttachmentRegistration {
  const attachments = source.createHostedAgentCapabilities().attachments;
  return {
    register: attachments.register,
    discard: attachments.discard,
    resolveSource: attachments.resolveSource,
  };
}

/**
 * Optional model-resolver ports are spread only when the host supplies them.
 * Extracted so the adapter below stays within its complexity budget.
 */
function createV1ModelResolver(
  hosted: HostedAgentCapabilities,
): V1ModelResolver {
  return {
    ...(hosted.authContextGetter
      ? { authContextGetter: hosted.authContextGetter }
      : {}),
    ...(hosted.authContextInvalidator
      ? { authContextInvalidator: hosted.authContextInvalidator }
      : {}),
    ...(hosted.routingContextGetter
      ? { routingContextGetter: hosted.routingContextGetter }
      : {}),
    providerAuthGetter: hosted.providerAuthGetter,
    ...(hosted.fetchImpl ? { fetchImpl: hosted.fetchImpl } : {}),
  };
}

/**
 * The only v1 -> v2 AgentHost adapter. It maps product owners into native
 * composition ports and never exposes the v1 Host to TurnSystem.
 */
export function createV1AgentHostProductCapabilities(
  source: HostedAgentCapabilitySource,
  evalReporterFactory?: HostedEvalReporterFactory,
): V1AgentHostProductCapabilities {
  const hosted = source.createHostedAgentCapabilities();
  const websiteDeploy = createV1WebsiteDeployProjectionAdapter(
    hosted.websiteDeploy,
  );
  const turnLifecycle = createV1HostedTurnLifecycle(hosted.turnLifecycle);
  return {
    preparation: {
      configBuilder: {
        config: hosted.config,
        memory: hosted.memory,
        skills: {
          listRuntimeSkills: (scope) => hosted.skills.listRuntimeSkills(scope),
          listCatalogEntries: async (scope) =>
            (await hosted.skills.listRuntimeSkills(scope)).skills.map((skill) => ({
              name: skill.name,
              description: skill.description ?? "",
              builtin: skill.sourceKind === "builtin",
            })),
        },
        modelRepairLogger: hosted.runnerLogger,
      },
      modelResolver: createV1ModelResolver(hosted),
    },
    turnRuntimeFacts: {
      snapshot: () => ({
        computerUseGloballyEnabled: hosted.turnRuntimeFacts.snapshot().cuModeActive,
      }),
    },
    checkpointState: hosted.checkpointState,
    toolSources: {
      resolve: (input) =>
        hosted.toolSources.resolve({
          ...input,
          cuModeActive: input.computerUseActive,
        }),
    },
    inputPreparation: {
      assets: hosted.attachments,
      materializePrompt: hosted.websiteDeploy.materializeSources,
      reminders: {
        buildBackground: hosted.reminders.buildBackground,
        buildSystem: (input) => {
          const model = systemReminderModel(input.agentConfig);
          return hosted.reminders.buildSystem({
            session: input.session,
            resourceAgentName:
              input.agent.resourceAgentName ?? input.agent.agentName,
            promptText: input.promptText,
            turnId: input.turnId,
            deferTelemetry: true,
            ...(input.sessionIdInContext ? { sessionIdInContext: true } : {}),
            ...(model ? { model } : {}),
          });
        },
        confirmBackgroundTaskReads: async (input) => {
          const confirmed =
            await hosted.reminders.confirmBackgroundTaskReads(input);
          return confirmed.flatMap((value) => {
            if (typeof value === "string") return [value];
            const taskId = Reflect.get(Object(value), "taskId");
            return typeof taskId === "string" ? [taskId] : [];
          });
        },
      },
    },
    permission: hosted.permissions,
    sessionAssets: { listSessionReadablePaths: hosted.attachments.listSessionReadablePaths },
    terminalMemory: hosted.terminalMemory,
    runner: {
      contextUsage: hosted.contextUsage,
      logger: hosted.runnerLogger,
      ...(hosted.metricsClient ? { metricsClient: hosted.metricsClient } : {}),
      ...(hosted.llmRequestFailureHook
        ? { onLLMRequestFailure: hosted.llmRequestFailureHook }
        : {}),
      ...(hosted.observeLLMRequest
        ? { observeLLMRequest: hosted.observeLLMRequest }
        : {}),
      ...(evalReporterFactory ? { evalReporterFactory } : {}),
    },
    fileApi: {
      ...(hosted.fetchImpl ? { fetchImpl: hosted.fetchImpl } : {}),
      logger: hosted.runnerLogger,
    },
    executor: {
      createChildBashLifecycle: hosted.createChildBashLifecycle,
      fileChanges: {
        begin: hosted.fileChanges.begin,
        finalize: (input) => hosted.fileChanges.finalize(input),
        markFailed: async (input) => {
          await hosted.fileChanges.markFailed(input);
        },
      },
      reportFailure: hosted.reportFailure,
      projectRuntimeEvent: async ({ sessionId, turnId, event }) => {
        const reviewed = hosted.review.projectRuntimeEvent(
          { sessionId, turnId },
          event,
        );
        return reviewed
          ? websiteDeploy.projectRuntimeEvent({
              sessionId,
              turnId,
              event: reviewed,
            })
          : undefined;
      },
    },
    eventObserver: turnLifecycle.observer,
    turnSettlement: turnLifecycle.settlement,
    normalExtensions: [
      websiteDeploy.extension,
      createHookExtension({
        id: "local-builtin-tool-hooks",
        description: "Product-internal tool policies and result handlers.",
        handlers: {
          before_tool_call: (toolContext, _signal, turn) =>
            hosted.hooks.beforeToolCall({
              agentName: turn.agentName,
              sessionId: turn.sessionId,
              turnId: turn.turnId,
              model: modelIdentity(turn.model),
              toolContext,
            }),
          after_tool_call: (toolContext, _signal, turn) =>
            hosted.hooks.afterToolCall({
              agentName: turn.agentName,
              sessionId: turn.sessionId,
              turnId: turn.turnId,
              toolContext,
            }),
        },
      }),
      createHostedReviewExtension(hosted.review),
    ],
  };
}

function createV1WebsiteDeployProjectionAdapter(
  capability: HostedWebsiteDeployCapabilities,
) {
  const projections = new Map<string, HostedWebsiteDeployProjection>();
  const projectionFor = (
    sessionId: string,
    turnId: string,
  ): HostedWebsiteDeployProjection => {
    const key = turnKey({ sessionId, turnId });
    const existing = projections.get(key);
    if (existing) return existing;
    const created = capability.createTurnProjection();
    projections.set(key, created);
    return created;
  };
  return {
    projectRuntimeEvent: (input: {
      readonly sessionId: string;
      readonly turnId: string;
      readonly event: Parameters<
        HostedWebsiteDeployProjection["projectRuntimeEvent"]
      >[0];
    }) =>
      projectionFor(input.sessionId, input.turnId).projectRuntimeEvent(
        input.event,
      ),
    extension: {
      id: "local-v1-website-deploy-projection",
      description:
        "Project local website deploy output through the v2 turn owner.",
      init(pi) {
        pi.on("after_tool_call", (input, _signal, turn) =>
          projectionFor(turn.sessionId, turn.turnId).afterToolCallHook(input),
        );
        pi.on("after_llm_call", (input, turn) =>
          projectionFor(turn.sessionId, turn.turnId).afterLlmCallHook(input),
        );
        pi.on("turn_end", (_event, turn) => {
          projections.delete(turnKey(turn));
        });
      },
    } satisfies AgentExtension,
  } as const;
}

function createHostedReviewExtension(
  review: ReturnType<
    LocalRuntimeApiHost["createHostedAgentCapabilities"]
  >["review"],
): AgentExtension {
  return {
    id: "local-code-review",
    description:
      "Activate and validate the local structured code review workflow.",
    init(pi) {
      pi.contributeUserPromptPrefix((turn) =>
        review.buildUserPromptPrefix({
          sessionId: turn.sessionId,
          turnId: turn.turnId,
          agentName: turn.agentName,
          workspaceDir: turn.workspaceDir,
          userInput: turn.userInput.text,
          ...(turn.promptRead ? { promptRead: turn.promptRead } : {}),
          ...(turn.turnIntent ? { intent: turn.turnIntent } : {}),
        }),
      );
      pi.on("before_llm_call", (input, turn) =>
        review.beforeLlmCall(input, {
          sessionId: turn.sessionId,
          turnId: turn.turnId,
        }),
      );
      pi.on("after_llm_call", (input, turn) =>
        review.afterLlmCall(
          input,
          { sessionId: turn.sessionId, turnId: turn.turnId },
          modelIdentity(turn.model),
        ),
      );
      pi.on("before_tool_call", (input, signal, turn) =>
        review.beforeToolCall(input, signal, {
          sessionId: turn.sessionId,
          turnId: turn.turnId,
        }),
      );
      pi.on("turn_end", (_event, turn) => {
        review.endTurn({ sessionId: turn.sessionId, turnId: turn.turnId });
      });
    },
  };
}

interface V1HostedTurnLifecycle {
  started(input: {
    readonly sessionId: string;
    readonly turnId: string;
    readonly source?: string;
  }): void;
  settled(input: {
    readonly sessionId: string;
    readonly turnId: string;
    readonly status: "completed" | "failed" | "aborted";
    readonly tokens: number;
    readonly retracted: boolean;
  }): Promise<void>;
  abandoned(input: {
    readonly sessionId: string;
    readonly turnId: string;
  }): void;
}

/**
 * Bridges the v2 Turn lifecycle into the hosted timing/settlement owner: a
 * Turn's timing starts when its first runtime status is observed and is
 * settled or abandoned when the Turn system reports it.
 */
function createV1HostedTurnLifecycle(
  lifecycle: V1HostedTurnLifecycle,
): {
  readonly observer: AgentEventBestEffortObserver;
  readonly settlement: {
    settle(input: {
      readonly sessionId: string;
      readonly turnId: string;
      readonly status: "completed" | "failed" | "aborted";
    }): Promise<void>;
    abandon(input: {
      readonly sessionId: string;
      readonly turnId: string;
    }): Promise<void>;
  };
} {
  const started = new Set<string>();
  const keyFor = (context: Pick<AgentEventContext, "sessionId" | "turnId">) =>
    turnKey(context);
  const ensureStarted = (
    context: Pick<AgentEventContext, "sessionId" | "turnId" | "provenance">,
  ): void => {
    const key = keyFor(context);
    if (started.has(key)) return;
    started.add(key);
    lifecycle.started({
      sessionId: context.sessionId,
      turnId: context.turnId,
      ...(context.provenance?.source ? { source: context.provenance.source } : {}),
    });
  };
  return {
    observer: {
      observeRuntimeEvent: ({ context, event }) => {
        if (!observedRuntimeStatus(event)) return;
        ensureStarted(context);
      },
    },
    settlement: {
      settle: async (input) => {
        ensureStarted(input);
        await lifecycle.settled({
          ...input,
          tokens: 0,
          retracted: false,
        });
        started.delete(keyFor(input));
      },
      abandon: async (input) => {
        started.delete(keyFor(input));
        lifecycle.abandoned(input);
      },
    },
  };
}

function observedRuntimeStatus(
  event: RuntimeEvent,
): "running" | "completed" | "failed" | "aborted" | undefined {
  if (
    event.type !== RuntimeEventType.SESSION_STATUS &&
    event.type !== RuntimeEventType.TURN_TERMINAL
  ) {
    return undefined;
  }
  if (event.payload.status === RuntimeEventStatus.RUNNING) return "running";
  if (event.payload.status === RuntimeEventStatus.COMPLETED) return "completed";
  if (event.payload.status === RuntimeEventStatus.FAILED) return "failed";
  return event.payload.status === RuntimeEventStatus.ABORTED
    ? "aborted"
    : undefined;
}

function turnKey(
  context: Pick<AgentEventContext, "sessionId" | "turnId">,
): string {
  return `${context.sessionId}\0${context.turnId}`;
}

/**
 * Temporary v1 product transport for the v2 ChannelSystem owner. Inbound
 * Channel orchestration can migrate behind the same owner without entering
 * TurnSystem or SessionSystem.
 */
export function createV1ChannelProductCapabilities(
  source: HostedChannelCapabilitySource,
): V1ChannelProductCapabilities {
  const channel = source.createHostedChannelCapabilities();
  return {
    finalReplies: {
      deliver: async (input) => {
        await channel.finalReplies.deliver(input);
      },
    },
    typing: {
      start: async (input) => {
        await channel.typing.start(input);
      },
      end: async (input) => {
        await channel.typing.end(input);
      },
    },
  };
}

function modelIdentity(
  model: Readonly<Record<string, unknown>>,
): string | undefined {
  const provider =
    typeof model.provider === "string" ? model.provider : undefined;
  const id = readModelId(model);
  return provider && id ? `${provider}/${id}` : id;
}

function readModelId(
  model: Readonly<Record<string, unknown>>,
): string | undefined {
  if (typeof model.model_id === "string") return model.model_id;
  return typeof model.id === "string" ? model.id : undefined;
}

function systemReminderModel(agentConfig: Readonly<Record<string, unknown>>):
  | {
      providerID: string;
      modelID: string;
      variant?: string;
    }
  | undefined {
  const raw = agentConfig.model;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const model = raw as Readonly<Record<string, unknown>>;
  const providerID =
    typeof model.provider === "string" ? model.provider : undefined;
  const modelID = readModelId(model);
  if (!providerID || !modelID) return undefined;
  return {
    providerID,
    modelID,
    ...(typeof model.variant === "string" && model.variant
      ? { variant: model.variant }
      : {}),
  };
}
