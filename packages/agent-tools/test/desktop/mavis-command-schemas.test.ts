/**
 * Effect Schema command schemas: the JSON Schema the mavis_* tools publish,
 * strict/passthrough argument decoding, cross-field rules, and the plain-JSON
 * issue projection in ToolResult.details.
 */

import { Result, Schema } from 'effect';
import { describe, expect, it } from 'vitest';

import { BUNNY_MAVIS_COMMAND_SCHEMAS, SPACE_CONTEXT_SUMMARY_MAX } from '../../src/desktop/local-mavis-bunny.js';
import { RETIRED_SPACE_UPDATE_FIELD_ERROR } from '../../src/desktop/local-mavis-coordinator-text.js';
import { LOCAL_MAVIS_COMMAND_SCHEMAS } from '../../src/desktop/local-mavis.js';
import {
  decodeCommandArgs,
  emptyStrictObject,
  strictObject,
} from '../../src/desktop/local-mavis-shared.js';
import { schemaToJsonSchema } from '../../src/shared/ptc-mavis-child.js';
import { serializeSchemaIssues } from '../../src/shared/schema-issue-json.js';

function issuesOf(schema: Parameters<typeof decodeCommandArgs>[0], input: unknown) {
  const result = decodeCommandArgs(schema, input);
  if (Result.isSuccess(result)) return undefined;
  return serializeSchemaIssues(result.failure.issue);
}

function messagesOf(schema: Parameters<typeof decodeCommandArgs>[0], input: unknown): string {
  return (issuesOf(schema, input) ?? []).map((issue) => String(issue.message)).join('; ');
}

describe('schemaToJsonSchema', () => {
  it('emits strict command objects with required fields and constraints', () => {
    const schema = schemaToJsonSchema(LOCAL_MAVIS_COMMAND_SCHEMAS['session send']);
    expect(schema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['session_id', 'content'],
      properties: {
        session_id: { type: 'string', minLength: 1 },
        content: { type: 'string', minLength: 1 },
        sync: { type: 'boolean' },
        source: { type: 'string', enum: ['local', 'ssh', 'rc', 'cloud'] },
      },
    });
  });

  it('keeps open command objects without additionalProperties', () => {
    const schema = schemaToJsonSchema(LOCAL_MAVIS_COMMAND_SCHEMAS['agent list']);
    expect(schema).not.toHaveProperty('additionalProperties');
    expect(schema).not.toHaveProperty('required');
    expect(schema).toMatchObject({
      type: 'object',
      properties: {
        search: { type: 'string' },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 0 },
        include_primary: { type: 'boolean' },
      },
    });
  });

  it('emits anyOf branches for discriminated unions', () => {
    const schema = schemaToJsonSchema(LOCAL_MAVIS_COMMAND_SCHEMAS['mcp create']);
    const branches = schema.anyOf as Array<Record<string, unknown>>;
    expect(branches).toHaveLength(2);
    expect(branches[0]).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: {
        transport: { const: 'stdio' },
        command: { type: 'string', minLength: 1 },
      },
    });
    expect(branches[1]).toMatchObject({
      type: 'object',
      additionalProperties: false,
      properties: {
        transport: { type: 'string', enum: ['http', 'streamable-http', 'sse'] },
        url: { type: 'string', minLength: 1 },
      },
    });
  });

  it('emits session list union branches and enum literals', () => {
    const schema = schemaToJsonSchema(LOCAL_MAVIS_COMMAND_SCHEMAS['session list']);
    const branches = schema.anyOf as Array<Record<string, unknown>>;
    expect(branches).toHaveLength(2);
    expect(branches[0]).toMatchObject({
      required: ['mode', 'session_id'],
      properties: { mode: { const: 'peers' } },
    });
    expect(branches[1]).toMatchObject({
      properties: {
        mode: { const: 'sessions' },
        archive_filter: { type: 'string', enum: ['Unarchived', 'Archived'] },
      },
    });
  });

  it('emits record value schemas and array constraints', () => {
    expect(schemaToJsonSchema(Schema.Record(Schema.String, Schema.String))).toEqual({
      type: 'object',
      additionalProperties: { type: 'string' },
    });
    const schema = schemaToJsonSchema(BUNNY_MAVIS_COMMAND_SCHEMAS['space context write']);
    expect(schema).toMatchObject({
      type: 'object',
      additionalProperties: false,
      required: ['space_id', 'revision'],
      properties: {
        summary: { type: 'string', maxLength: SPACE_CONTEXT_SUMMARY_MAX },
        sections: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['heading', 'content'],
            properties: {
              heading: { type: 'string', minLength: 1 },
              content: { type: 'string' },
            },
          },
        },
      },
    });
  });

  it('emits empty strict objects that reject every key', () => {
    expect(schemaToJsonSchema(BUNNY_MAVIS_COMMAND_SCHEMAS['space list'])).toEqual({
      type: 'object',
      additionalProperties: false,
    });
    const update = schemaToJsonSchema(BUNNY_MAVIS_COMMAND_SCHEMAS['space update']);
    expect(update).toMatchObject({ type: 'object', required: ['space_id'] });
    expect(update).not.toHaveProperty('additionalProperties');
  });

  it('covers every registered mavis command schema', () => {
    for (const schema of Object.values(LOCAL_MAVIS_COMMAND_SCHEMAS)) {
      const json = schemaToJsonSchema(schema);
      expect(json.type === 'object' || Array.isArray(json.anyOf)).toBe(true);
    }
    for (const schema of Object.values(BUNNY_MAVIS_COMMAND_SCHEMAS)) {
      const json = schemaToJsonSchema(schema);
      expect(json.type === 'object' || Array.isArray(json.anyOf)).toBe(true);
    }
  });

  it('rejects constructs the emitter does not support', () => {
    expect(() => schemaToJsonSchema(Schema.Tuple([Schema.String]))).toThrow(
      /schemaToJsonSchema: a tuple is not supported/,
    );
  });
});

describe('decodeCommandArgs', () => {
  it('trims trimmed strings and rejects empty or excess input', () => {
    const send = LOCAL_MAVIS_COMMAND_SCHEMAS['session send'];
    const ok = decodeCommandArgs(send, { session_id: 's', content: '  hi  ' });
    expect(Result.isSuccess(ok)).toBe(true);
    if (Result.isSuccess(ok)) expect(ok.success).toEqual({ session_id: 's', content: 'hi' });

    expect(messagesOf(send, { session_id: 's', content: '   ' })).toContain(
      'content must be a non-empty string',
    );
    expect(issuesOf(send, { session_id: 's', content: 'hi', extra: 1 })).toContainEqual({
      code: 'unrecognized_keys',
      path: ['extra'],
      message: expect.any(String),
    });
  });

  it('enforces mcp update cross-field rules', () => {
    const update = LOCAL_MAVIS_COMMAND_SCHEMAS['mcp update'];
    expect(messagesOf(update, { name: 'x' })).toContain('at least one field must be updated');
    expect(messagesOf(update, { name: 'x', command: 'c', url: 'u' })).toContain(
      'cannot mix stdio and remote fields',
    );
    expect(messagesOf(update, { name: 'x', transport: 'stdio', url: 'u' })).toContain(
      'stdio does not accept remote fields',
    );
    expect(messagesOf(update, { name: 'x', transport: 'http', command: 'c' })).toContain(
      'remote does not accept stdio fields',
    );
    expect(
      Result.isSuccess(
        decodeCommandArgs(update, { name: 'x', transport: 'http', url: 'u', timeout_ms: null }),
      ),
    ).toBe(true);
  });

  it('reports cron creation owner rules at agent_name', () => {
    const create = LOCAL_MAVIS_COMMAND_SCHEMAS['cron create'];
    const base = { cron_name: 'c', schedule: '0 9 * * *', prompt: 'p' };
    expect(issuesOf(create, { ...base, session: { mode: 'new' } })).toContainEqual({
      code: 'invalid_value',
      path: ['agent_name'],
      message: 'agent_name is required when creating a new target session',
    });
    expect(
      issuesOf(create, { ...base, agent_name: 'a', session: { mode: 'sessionId', session_id: 's' } }),
    ).toContainEqual({
      code: 'invalid_value',
      path: ['agent_name'],
      message: 'agent_name must be omitted when session.mode=sessionId',
    });
    expect(
      Result.isSuccess(decodeCommandArgs(create, { ...base, agent_name: 'a', session: { mode: 'new' } })),
    ).toBe(true);
  });

  it('reports cron update fixed-session rejection at session.session_id', () => {
    const update = LOCAL_MAVIS_COMMAND_SCHEMAS['cron update'];
    const issues = issuesOf(update, { cron_id: 'c1', session: { mode: 'sessionId', session_id: 'fixed' } });
    expect(issues).toContainEqual({
      code: 'invalid_value',
      path: ['session', 'session_id'],
      message:
        '"fixed" is only accepted when creating a task; updating re-points the target to a real session ID',
    });
  });

  it('requires a name or display_name for agent create', () => {
    const create = LOCAL_MAVIS_COMMAND_SCHEMAS['agent create'];
    expect(messagesOf(create, {})).toContain(
      'agent create requires either `name` or `display_name`',
    );
    expect(Result.isSuccess(decodeCommandArgs(create, { display_name: 'D' }))).toBe(true);
  });

  it('rejects retired and unknown space update fields', () => {
    const update = BUNNY_MAVIS_COMMAND_SCHEMAS['space update'];
    const issues = issuesOf(update, { space_id: 's', instructions: 'x', junk: 1 });
    expect(issues).toContainEqual({
      code: 'invalid_value',
      path: ['instructions'],
      message: RETIRED_SPACE_UPDATE_FIELD_ERROR,
    });
    expect(issues?.some((issue) => String(issue.message).includes("Unrecognized key(s) in object: 'junk'"))).toBe(true);
    expect(Result.isSuccess(decodeCommandArgs(update, { space_id: 's', name: 'n' }))).toBe(true);
  });

  it('enforces space context write summary/sections rules and length limits', () => {
    const write = BUNNY_MAVIS_COMMAND_SCHEMAS['space context write'];
    const base = { space_id: 's', revision: 'r' };
    expect(messagesOf(write, base)).toContain('summary 和 sections 只给一个');
    expect(
      messagesOf(write, { ...base, summary: 'x', sections: [{ heading: 'h', content: 'c' }] }),
    ).toContain('summary 和 sections 只给一个');
    expect(Result.isSuccess(decodeCommandArgs(write, { ...base, summary: 'x' }))).toBe(true);
    const long = 'a'.repeat(SPACE_CONTEXT_SUMMARY_MAX + 1);
    expect(messagesOf(write, { ...base, summary: long })).toContain(
      `当前 ${long.length} 个字符，上限 ${SPACE_CONTEXT_SUMMARY_MAX}`,
    );
    expect(messagesOf(write, { ...base, sections: [] })).not.toBe('');
    expect(messagesOf(write, { ...base, sections: [{ heading: '   ', content: 'c' }] })).not.toBe('');
    const trimmed = decodeCommandArgs(write, { ...base, sections: [{ heading: '  h  ', content: 'c' }] });
    expect(Result.isSuccess(trimmed)).toBe(true);
    if (Result.isSuccess(trimmed)) {
      expect(trimmed.success.sections?.[0]?.heading).toBe('h');
    }
  });

  it('rejects every key on empty strict objects', () => {
    expect(Result.isSuccess(decodeCommandArgs(emptyStrictObject, {}))).toBe(true);
    expect(Result.isFailure(decodeCommandArgs(emptyStrictObject, { any: 1 }))).toBe(true);
  });
});

describe('serializeSchemaIssues', () => {
  it('projects issues as plain JSON objects with paths and messages', () => {
    const result = decodeCommandArgs(LOCAL_MAVIS_COMMAND_SCHEMAS['mcp update'], { name: 'x' });
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      const issues = serializeSchemaIssues(result.failure.issue);
      expect(issues.length).toBeGreaterThan(0);
      expect(JSON.parse(JSON.stringify(issues))).toEqual(issues);
      for (const issue of issues) {
        expect(Object.getPrototypeOf(issue)).toBe(Object.prototype);
        expect(issue).toMatchObject({ code: expect.any(String), path: expect.any(Array), message: expect.any(String) });
      }
    }
  });

  it('accumulates nested paths and keeps custom filter paths', () => {
    const nested = strictObject({ inner: strictObject({ a: Schema.String }) });
    const invalid = decodeCommandArgs(nested, { inner: { a: 5 } });
    expect(Result.isFailure(invalid)).toBe(true);
    if (Result.isFailure(invalid)) {
      expect(serializeSchemaIssues(invalid.failure.issue)).toContainEqual({
        code: 'invalid_type',
        path: ['inner', 'a'],
        message: expect.any(String),
      });
    }
    const custom = strictObject({ a: Schema.String }).check(
      Schema.makeFilter((value) =>
        value.a === 'x' ? { path: ['a'], issue: 'a cannot be x' } : undefined,
      ),
    );
    const filtered = decodeCommandArgs(custom, { a: 'x' });
    expect(Result.isFailure(filtered)).toBe(true);
    if (Result.isFailure(filtered)) {
      expect(serializeSchemaIssues(filtered.failure.issue)).toEqual([
        { code: 'invalid_value', path: ['a'], message: 'a cannot be x' },
      ]);
    }
  });

  it('reports a union failure when no branch matches', () => {
    const union = Schema.Union([
      Schema.Struct({ mode: Schema.Literal('a') }),
      Schema.Struct({ mode: Schema.Literal('b') }),
    ]);
    const result = Schema.decodeUnknownResult(union, { errors: 'all' })({ mode: 'c' });
    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(serializeSchemaIssues(result.failure.issue)).toEqual([
        { code: 'invalid_union', path: [], message: expect.any(String) },
      ]);
    }
  });
});
