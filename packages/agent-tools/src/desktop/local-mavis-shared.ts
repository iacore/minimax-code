import { Schema } from 'effect';
import type { AST } from 'effect/SchemaAST';

import type {
  LocalMavisAgentAdapter,
  LocalMavisCronAdapter,
  LocalMavisMcpAdapter,
  LocalMavisSessionAdapter,
} from './types.js';

export type LocalMavisErrorKind = 'validation' | 'local_runtime' | 'unknown';

interface LocalMavisSuccess {
  ok: true;
  command: string;
  response: unknown;
}

export interface LocalMavisFailure {
  ok: false;
  command: string;
  error: {
    kind: LocalMavisErrorKind;
    message: string;
    [extra: string]: unknown;
  };
}

export type LocalMavisOutput = LocalMavisSuccess | LocalMavisFailure;

export interface LocalMavisCommandContext {
  command: string;
  agentAdapter: LocalMavisAgentAdapter;
  cronAdapter?: LocalMavisCronAdapter;
  mcpAdapter?: LocalMavisMcpAdapter;
  sessionAdapter?: LocalMavisSessionAdapter;
  currentAgentName?: string;
  /**
   * True only when the calling Turn's trusted built-in profile declares the
   * coordinator role (`x-mavis.coordination`); trusted runtime context, never a model argument.
   */
  currentCoordinator?: boolean;
  currentSessionId?: string;
  /** The Turn running this tool call; trusted runtime context, never a model argument. */
  currentTurnId?: string;
  currentModel?: string;
}

export type CommandSchema = Schema.ConstraintDecoder<unknown>;

export type LocalMavisCommandHandler<T extends Schema.Top = any> = (
  ctx: LocalMavisCommandContext,
  args: T['Type'],
  signal?: AbortSignal,
) => Promise<LocalMavisOutput>;

export const optionalString = Schema.optional(Schema.String);
export const optionalNumber = Schema.optional(
  Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
);
export const optionalBoolean = Schema.optional(Schema.Boolean);
export const idString = Schema.String.check(
  Schema.isMinLength(1, { message: 'ID must be a non-empty string' }),
);

const STRICT_PARSE_OPTIONS = { errors: 'all', onExcessProperty: 'error' } as const;
const OPEN_PARSE_OPTIONS = { errors: 'all' } as const;

/** A struct that rejects unknown keys. */
export function strictObject<Fields extends Schema.Struct.Fields>(fields: Fields) {
  return Schema.Struct(fields).annotate({ mavisStrict: true });
}

/** A struct with no fields that rejects every key. */
export const emptyStrictObject = Schema.Record(Schema.String, Schema.Never);

/** True when the schema or a nested member is a strict object. */
export function isClosedSchema(ast: AST): boolean {
  switch (ast._tag) {
    case 'Objects':
      if (((ast.annotations ?? {}) as Record<string, unknown>).mavisStrict === true) return true;
      return (
        ast.propertySignatures.some((prop) => isClosedSchema(prop.type)) ||
        ast.indexSignatures.some((signature) => isClosedSchema(signature.type))
      );
    case 'Union':
      return ast.types.some(isClosedSchema);
    case 'Arrays':
      return [...ast.elements, ...ast.rest].some(isClosedSchema);
    default:
      return false;
  }
}

/** Decodes command arguments, collecting every issue and rejecting excess keys on closed schemas. */
export function decodeCommandArgs<S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  input: unknown,
) {
  const options = isClosedSchema(schema.ast) ? STRICT_PARSE_OPTIONS : OPEN_PARSE_OPTIONS;
  return Schema.decodeUnknownResult(schema, options)(input);
}

export function success(command: string, response: unknown): LocalMavisSuccess {
  return { ok: true, command, response };
}

export function failure(
  command: string,
  kind: LocalMavisErrorKind,
  message: string,
  extra: Record<string, unknown> = {},
): LocalMavisFailure {
  return { ok: false, command, error: { kind, message, ...extra } };
}

export class LocalMavisValidationError extends Error {
  constructor(
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'LocalMavisValidationError';
  }
}

export class LocalMavisRuntimeError extends Error {
  readonly status?: number;
  readonly code?: string;

  constructor(message: string, details: { status?: number; code?: string } = {}) {
    super(message);
    this.name = 'LocalMavisRuntimeError';
    this.status = details.status;
    this.code = details.code;
  }
}

export function requireSessionAdapter(ctx: LocalMavisCommandContext): LocalMavisSessionAdapter {
  if (!ctx.sessionAdapter) {
    throw new LocalMavisRuntimeError('Local session service is not configured', {
      code: 'SESSION_UNAVAILABLE',
      status: 503,
    });
  }
  return ctx.sessionAdapter;
}
