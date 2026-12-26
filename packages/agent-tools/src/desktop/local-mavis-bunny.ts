import { Schema } from 'effect';

import { BUNNY_MAVIS_COMMANDS } from './local-mavis-commands.js';
import { RETIRED_SPACE_UPDATE_FIELD_ERROR } from './local-mavis-coordinator-text.js';
import {
  emptyStrictObject,
  idString,
  LocalMavisValidationError,
  optionalString,
  requireSessionAdapter,
  strictObject,
  success,
  type CommandSchema,
  type LocalMavisCommandContext,
  type LocalMavisCommandHandler,
} from './local-mavis-shared.js';
import type { LocalMavisCronAdapter, LocalMavisSessionAdapter } from './types.js';

/** The operations only the coordinator (Bunny) has: its task spaces and the task model. */
export type BunnyMavisCommandName = (typeof BUNNY_MAVIS_COMMANDS)[number];

const worklineCreateFields = {
  name: idString,
  goal: optionalString,
  projects: Schema.optional(Schema.Array(idString)),
};
const worklineCreateSchema = strictObject(worklineCreateFields);
/**
 * The space memory fields `space update` used to take. They now live in context.md's
 * `<summary>`; passing one is a clear error instead of a silent drop.
 */
const RETIRED_SPACE_UPDATE_FIELDS = ['instructions', 'decisions', 'next_steps'] as const;
// Unknown keys pass through the struct so the refinement can report them the way
// the old passthrough object did.
const worklineUpdateFields = {
  space_id: idString,
  ...worklineCreateFields,
  name: optionalString,
};
const worklineUpdateSchema = Schema.StructWithRest(Schema.Struct(worklineUpdateFields), [
  Schema.Record(Schema.String, Schema.Unknown),
]).check(
    Schema.makeFilter((value) => {
      const issues: Array<{ path: ReadonlyArray<PropertyKey>; issue: string }> = [];
      const retired = RETIRED_SPACE_UPDATE_FIELDS.filter((field) => field in value);
      if (retired.length) {
        issues.push({ path: [retired[0]!], issue: RETIRED_SPACE_UPDATE_FIELD_ERROR });
      }
      const unknown = Object.keys(value).filter(
        (key) =>
          key !== 'space_id' &&
          !(key in worklineCreateFields) &&
          !(RETIRED_SPACE_UPDATE_FIELDS as readonly string[]).includes(key),
      );
      if (unknown.length) {
        issues.push({
          path: [],
          issue: `Unrecognized key(s) in object: ${unknown.map((key) => `'${key}'`).join(', ')}`,
        });
      }
      return issues.length > 0 ? issues : undefined;
    }),
  );
const contextReadSchema = strictObject({ space_id: idString });
/** Same limit and the same count (string length) as the runtime's SPACE_CONTEXT_SUMMARY_LIMIT. */
export const SPACE_CONTEXT_SUMMARY_MAX = 32000;
/**
 * An over-long summary says how long it is and how much to cut, so Bunny can shorten it in
 * one go instead of guessing. The check keeps the representation the JSON schema conversion
 * reads, so the schema the run_code SDK prints still carries maxLength.
 */
const contextSummarySchema = Schema.String.check(
  Schema.makeFilter(
    (value) =>
      value.length <= SPACE_CONTEXT_SUMMARY_MAX
        ? undefined
        : { path: [], issue: spaceContextSummaryTooLong(value.length) },
    {
      expected: `a string with a length of at most ${SPACE_CONTEXT_SUMMARY_MAX}`,
      representation: {
        id: 'effect/schema/isMaxLength',
        payload: { maxLength: SPACE_CONTEXT_SUMMARY_MAX },
      },
    },
  ),
);
const contextSectionSchema = strictObject({
  heading: Schema.Trim.check(Schema.isMinLength(1)),
  content: Schema.String,
});
const contextWriteSchema = strictObject({
  space_id: idString,
  summary: Schema.optional(contextSummarySchema),
  sections: Schema.optional(Schema.Array(contextSectionSchema).check(Schema.isMinLength(1))),
  revision: idString,
  end_turn: Schema.optional(Schema.Boolean),
}).check(
  Schema.makeFilter((value) =>
    (value.summary === undefined) !== (value.sections === undefined)
      ? undefined
      : { path: [], issue: 'summary 和 sections 只给一个：整份改写用 summary，只改几节用 sections' },
  ),
);

function spaceContextSummaryTooLong(length: number): string {
  return `当前 ${length} 个字符，上限 ${SPACE_CONTEXT_SUMMARY_MAX}，至少要删掉 ${length - SPACE_CONTEXT_SUMMARY_MAX} 个字符`;
}
const taskModelSetSchema = strictObject({ model: idString });

export const BUNNY_MAVIS_COMMAND_SCHEMAS: Record<BunnyMavisCommandName, CommandSchema> = {
  'space create': worklineCreateSchema,
  'space update': worklineUpdateSchema,
  'space list': emptyStrictObject,
  'space get': strictObject({ space_id: idString }),
  'space context read': contextReadSchema,
  'space context write': contextWriteSchema,
  'task model list': emptyStrictObject,
  'task model set': taskModelSetSchema,
};

export const BUNNY_MAVIS_COMMAND_HANDLERS: Record<BunnyMavisCommandName, LocalMavisCommandHandler> =
  {
    'space create': handleWorklineCreate,
    'space update': handleWorklineUpdate,
    'space list': handleWorklineList,
    'space get': handleWorklineGet,
    'space context read': handleContextRead,
    'space context write': handleContextWrite,
    'task model list': handleTaskModelList,
    'task model set': handleTaskModelSet,
  };

type CreateAssignmentRequest = Parameters<
  NonNullable<LocalMavisSessionAdapter['createAssignment']>
>[0];

/**
 * The createAssignment request of `assignment_create`.
 * `project` is passed through as given; the other optional fields are sent only when set,
 * and an empty string counts as unset.
 */
export function buildCreateAssignmentRequest(
  input: CreateAssignmentRequest,
): CreateAssignmentRequest {
  return {
    callerSessionId: input.callerSessionId,
    project: input.project,
    ...(input.space ? { space: input.space } : {}),
    ...(input.worktree !== undefined ? { worktree: input.worktree } : {}),
    title: input.title,
    content: input.content,
    ...(input.attachments !== undefined ? { attachments: [...input.attachments] } : {}),
    userWords: input.userWords,
    ...(input.doneWhen !== undefined ? { doneWhen: input.doneWhen } : {}),
    ...(input.agent ? { agent: input.agent } : {}),
    ...(input.reportBack !== undefined ? { reportBack: input.reportBack } : {}),
    ...(input.requestId ? { requestId: input.requestId } : {}),
    ...(input.reviewOf ? { reviewOf: input.reviewOf } : {}),
    ...(input.callerTurnId ? { callerTurnId: input.callerTurnId } : {}),
    ...(input.originChannel ? { originChannel: input.originChannel } : {}),
    ...(input.computerUse ? { computerUse: input.computerUse } : {}),
  };
}

function requireBunnyCaller(ctx: LocalMavisCommandContext, message: string): string {
  if (ctx.currentCoordinator !== true || !ctx.currentSessionId)
    throw new LocalMavisValidationError(message);
  return ctx.currentSessionId;
}
const WORKLINE_CALLER_ERROR = 'Only bunny sessions can manage worklines';

type OptionalSessionHandlerName = {
  [K in keyof LocalMavisSessionAdapter]-?: undefined extends LocalMavisSessionAdapter[K]
    ? K
    : never;
}[keyof LocalMavisSessionAdapter];

/** The adapter's optional handler, or an error naming the unavailable capability. */
function requireHandler<K extends OptionalSessionHandlerName>(
  ctx: LocalMavisCommandContext,
  name: K,
  unavailable: string,
): NonNullable<LocalMavisSessionAdapter[K]> {
  const handler = requireSessionAdapter(ctx)[name];
  if (!handler) throw new Error(unavailable);
  return handler;
}

async function handleWorklineCreate(
  ctx: LocalMavisCommandContext,
  args: Schema.Schema.Type<typeof worklineCreateSchema>,
) {
  const callerSessionId = requireBunnyCaller(ctx, WORKLINE_CALLER_ERROR);
  const handler = requireHandler(ctx, 'createWorkline', 'Workline creation is unavailable');
  const { projects, ...rest } = args;
  return success(
    ctx.command,
    await handler({
      ...rest,
      ...(projects ? { projects: [...projects] } : {}),
      callerSessionId,
    }),
  );
}
async function handleWorklineUpdate(
  ctx: LocalMavisCommandContext,
  args: Schema.Schema.Type<typeof worklineUpdateSchema>,
) {
  const callerSessionId = requireBunnyCaller(ctx, WORKLINE_CALLER_ERROR);
  const handler = requireHandler(ctx, 'updateWorkline', 'Workline update is unavailable');
  const { space_id, ...changes } = args;
  return success(
    ctx.command,
    await handler({
      callerSessionId,
      workline_id: space_id,
      ...(changes.name !== undefined ? { name: changes.name } : {}),
      ...(changes.goal !== undefined ? { goal: changes.goal } : {}),
      ...(changes.projects !== undefined ? { projects: [...changes.projects] } : {}),
    }),
  );
}
// get and project list report an unavailable handler before checking the caller.
async function handleWorklineGet(ctx: LocalMavisCommandContext, args: { space_id: string }) {
  const handler = requireHandler(ctx, 'getWorkline', 'Space details are unavailable');
  return success(
    ctx.command,
    await handler({
      callerSessionId: requireBunnyCaller(ctx, WORKLINE_CALLER_ERROR),
      spaceId: args.space_id,
    }),
  );
}
async function handleContextRead(
  ctx: LocalMavisCommandContext,
  args: Schema.Schema.Type<typeof contextReadSchema>,
) {
  const handler = requireHandler(ctx, 'readSpaceContext', 'Space context is unavailable');
  return success(
    ctx.command,
    await handler({
      callerSessionId: requireBunnyCaller(ctx, WORKLINE_CALLER_ERROR),
      spaceId: args.space_id,
    }),
  );
}
async function handleContextWrite(
  ctx: LocalMavisCommandContext,
  args: Schema.Schema.Type<typeof contextWriteSchema>,
  signal?: AbortSignal,
) {
  const handler = requireHandler(ctx, 'writeSpaceContext', 'Space context is unavailable');
  return success(
    ctx.command,
    await handler({
      callerSessionId: requireBunnyCaller(ctx, WORKLINE_CALLER_ERROR),
      spaceId: args.space_id,
      ...(args.summary !== undefined ? { summary: args.summary } : {}),
      ...(args.sections ? { sections: args.sections } : {}),
      revision: args.revision,
      ...(signal ? { signal } : {}),
    }),
  );
}
const TASK_MODEL_CALLER_ERROR = 'Only bunny sessions can manage the task model';
async function handleTaskModelList(ctx: LocalMavisCommandContext) {
  const handler = requireHandler(ctx, 'listTaskModels', 'Task model listing is unavailable');
  return success(
    ctx.command,
    await handler({ callerSessionId: requireBunnyCaller(ctx, TASK_MODEL_CALLER_ERROR) }),
  );
}
async function handleTaskModelSet(
  ctx: LocalMavisCommandContext,
  args: Schema.Schema.Type<typeof taskModelSetSchema>,
) {
  const handler = requireHandler(ctx, 'setTaskModel', 'Task model update is unavailable');
  return success(
    ctx.command,
    await handler({
      callerSessionId: requireBunnyCaller(ctx, TASK_MODEL_CALLER_ERROR),
      model: args.model,
    }),
  );
}
async function handleWorklineList(ctx: LocalMavisCommandContext) {
  const callerSessionId = requireBunnyCaller(ctx, WORKLINE_CALLER_ERROR);
  const handler = requireHandler(ctx, 'listWorklines', 'Workline listing is unavailable');
  return success(ctx.command, await handler({ callerSessionId }));
}

/** First prompt line that ties a coordinator schedule to one of its task spaces; stored as is. */
const SPACE_MARKER = /^<!-- bunny-space:[A-Za-z0-9_-]+ -->\r?\n/;

/**
 * Prompt of a schedule the coordinator creates with `space`: the marker line ties it to that
 * task space. Only the coordinator passes `space` (the dispatcher rejects it for any other
 * Agent), and only for a schedule that wakes the coordinator itself.
 */
export function coordinatorSchedulePrompt(
  ctx: Pick<LocalMavisCommandContext, 'currentCoordinator' | 'currentAgentName'>,
  agentName: string,
  prompt: string,
  space?: string,
): string {
  if (space === undefined) return prompt;
  if (ctx.currentCoordinator !== true || agentName !== ctx.currentAgentName)
    throw new LocalMavisValidationError('space is only supported for Bunny schedules');
  return `<!-- bunny-space:${space} -->\n${prompt}`;
}

/**
 * The task space of a coordinator schedule lives only in its stored prompt, so replacing that
 * prompt carries the existing marker over, whoever makes the edit; otherwise one edit silently
 * unlinks the space. Whether the schedule is a coordinator's comes from its owner's trusted
 * capability, not from the caller; a host without such Agents never reads the stored schedule.
 */
export async function keepScheduleSpaceMarker(
  adapter: LocalMavisCronAdapter,
  cronId: string,
  prompt: string,
  signal?: AbortSignal,
): Promise<string> {
  if (!adapter.targetsMainConversation || SPACE_MARKER.test(prompt)) return prompt;
  const current = (await adapter.getCron({ cronId }, signal)).task;
  if (!current?.agentName || !adapter.targetsMainConversation(current.agentName)) return prompt;
  const marker = SPACE_MARKER.exec(current.prompt ?? '');
  return marker ? `${marker[0]}${prompt}` : prompt;
}
