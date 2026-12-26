import type { RuntimeTool, ToolDefinition, ToolResult } from '@mavis/agent-core/tools';
import type { TSchema } from '@sinclair/typebox';
import type { AST } from 'effect/SchemaAST';

/**
 * Shared PTC mavis split machinery: what a `mavis_*` run_code tool stands for,
 * how it is built, and how a Host's command schema becomes its argument schema.
 *
 * A mavis_* tool is a name, never an identity. run_code sends each call to the
 * executor as the mavis call it stands for, `mavis({ command, args })`, so
 * permission rules, Plugin hook matchers, history and display keep seeing tool
 * `mavis` with its command. Its own execute only refuses; nothing routes a call
 * to it. Desktop (local-mavis-ptc.ts) and cloud (cloud/mavis/ptc.ts) each pick
 * their own command list and top-level wording; both register here.
 */

/** The mavis call a mavis_* run_code tool stands for. */
export interface PtcMavisChildTarget {
  /** The mavis command this tool stands for, in normalized `<group> <action>` form. */
  readonly command: string;
  /** The Turn's original mavis tool; run_code executes this one. */
  readonly tool: RuntimeTool;
}

/** One Host's mavis split for a PTC Turn. */
export interface PtcMavisToolSplit {
  /** Top-level mavis: only the commands this Host keeps out of run_code. */
  readonly direct: RuntimeTool;
  /** run_code tools, one per command this Host flattens. */
  readonly children: readonly RuntimeTool[];
}

export interface PtcMavisChildDefinition {
  readonly name: string;
  readonly command: string;
  readonly description: string;
  readonly schema: TSchema;
}

const childTargets = new WeakMap<ToolDefinition, PtcMavisChildTarget>();
const childToolNames = new Set<string>();

/** Binds a mavis_* tool definition to the mavis call run_code runs it as. */
export function registerPtcMavisChildTarget(
  def: ToolDefinition,
  target: PtcMavisChildTarget,
): void {
  childTargets.set(def, target);
  childToolNames.add(def.name);
}

/** The mavis call a mavis_* run_code tool stands for; undefined for every other tool. */
export function readPtcMavisChildTarget(tool: RuntimeTool): PtcMavisChildTarget | undefined {
  return childTargets.get(tool.def);
}

/**
 * True for a name some split in this process registered as a mavis_* run_code
 * tool. Name-based, for the metric `tool` label, which only has the name.
 */
export function isRegisteredPtcMavisChildToolName(name: string): boolean {
  return childToolNames.has(name);
}

/** The call a model writes inside run_code for a flattened command. */
export function ptcMavisRunCodeCall(toolName: string, args = '{ ... }'): string {
  return `await tools.${toolName}(${args})`;
}

/** A mavis_* tool never runs as itself; only run_code runs it as its mavis call. */
export function refusedPtcMavisChildExecution(name: string, command: string): ToolResult {
  const text = JSON.stringify({
    ok: false,
    command,
    error: {
      kind: 'validation',
      code: 'PTC_MAVIS_RUN_CODE_ONLY',
      message: `${name} runs only inside run_code: ${ptcMavisRunCodeCall(name)}.`,
    },
  });
  return { tool_name: name, text, content: [{ type: 'text', text }], isError: true };
}

/**
 * The run_code tool standing for one mavis command: the mavis tool's own
 * execution mode and source, an execute that only refuses, and the target
 * binding run_code resolves the call through.
 */
export function createPtcMavisChildTool(
  mavis: RuntimeTool,
  definition: PtcMavisChildDefinition,
): RuntimeTool {
  const def: ToolDefinition = {
    name: definition.name,
    description: definition.description,
    schema: definition.schema,
    ...(mavis.def.executionMode ? { executionMode: mavis.def.executionMode } : {}),
  };
  registerPtcMavisChildTarget(def, { command: definition.command, tool: mavis });
  return {
    def,
    impl: {
      execute: async () => refusedPtcMavisChildExecution(definition.name, definition.command),
    },
    ...(mavis.source !== undefined ? { source: mavis.source } : {}),
  };
}

export type JsonSchema = Record<string, unknown>;

/** Adds each argument's line to the top-level object, or to every branch of a top-level union. */
export function describeProperties(
  schema: JsonSchema,
  toolName: string,
  fields: Readonly<Record<string, string>>,
): JsonSchema {
  const branches = Array.isArray(schema.anyOf) ? (schema.anyOf as JsonSchema[]) : [schema];
  for (const branch of branches) {
    const properties = branch.properties as Record<string, JsonSchema> | undefined;
    for (const [key, property] of Object.entries(properties ?? {})) {
      const description = fields[key];
      if (!description) throw new Error(`${toolName}: argument ${key} has no description`);
      property.description = description;
    }
  }
  return schema;
}

type ObjectsAst = Extract<AST, { _tag: 'Objects' }>;
type ArraysAst = Extract<AST, { _tag: 'Arrays' }>;
type LiteralAst = Extract<AST, { _tag: 'Literal' }>;
type CheckAst = ObjectsAst['checks'] extends readonly (infer T)[] | undefined ? T : never;

/**
 * Effect Schema to JSON Schema for exactly the constructs of the mavis command
 * schemas. Anything else throws, so a schema change that this cannot express
 * fails the unit test instead of drifting from what the executor accepts.
 * Refinements (cross-field rules such as mcp update's) cannot be expressed;
 * the tool description states them and the executor still enforces them.
 */
export function schemaToJsonSchema(schema: { readonly ast: AST }): JsonSchema {
  return emitAst(schema.ast);
}

function emitAst(ast: AST): JsonSchema {
  switch (ast._tag) {
    case 'Objects':
      return emitObjects(ast);
    case 'String':
      return emitChecks(ast.checks, { type: 'string' });
    case 'Number':
      return emitChecks(ast.checks, { type: 'number' });
    case 'Boolean':
      return { type: 'boolean' };
    case 'Null':
      return { type: 'null' };
    case 'Literal':
      return { const: ast.literal };
    case 'Arrays':
      return emitArray(ast);
    case 'Union':
      return emitUnion(ast.types);
    case 'Unknown':
    case 'Any':
      return {};
    default:
      throw unsupported(ast._tag);
  }
}

function emitObjects(ast: ObjectsAst): JsonSchema {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  for (const prop of ast.propertySignatures) {
    const name = prop.name as string;
    const optional = prop.type.context?.isOptional === true;
    const members = optional
      ? unionMembers(prop.type).filter((member) => member._tag !== 'Undefined')
      : unionMembers(prop.type);
    properties[name] =
      members.length === 1 ? emitAst(members[0]!) : emitUnion(members);
    if (!optional) required.push(name);
  }
  const additional = restSchema(ast);
  if (ast.propertySignatures.length === 0 && additional !== undefined) {
    return { type: 'object', additionalProperties: additional };
  }
  const strict = ((ast.annotations ?? {}) as Record<string, unknown>).mavisStrict === true;
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    ...(strict
      ? { additionalProperties: false }
      : additional !== undefined
        ? { additionalProperties: additional }
        : {}),
  };
}

/** The index signature as JSON Schema; undefined keeps the object open. */
function restSchema(ast: ObjectsAst): JsonSchema | false | undefined {
  const signature = ast.indexSignatures[0];
  if (!signature) return undefined;
  if (signature.type._tag === 'Never') return false;
  if (signature.type._tag === 'Unknown' || signature.type._tag === 'Any') return undefined;
  return emitAst(signature.type);
}

function emitUnion(types: readonly AST[]): JsonSchema {
  if (types.every((member) => member._tag === 'Literal' && typeof member.literal === 'string')) {
    return { type: 'string', enum: types.map((member) => (member as LiteralAst).literal) };
  }
  return { anyOf: types.map(emitAst) };
}

function unionMembers(ast: AST): readonly AST[] {
  return ast._tag === 'Union' ? ast.types : [ast];
}

function emitArray(ast: ArraysAst): JsonSchema {
  const item =
    ast.elements.length === 0 && ast.rest.length === 1 ? ast.rest[0] : undefined;
  if (!item) throw unsupported('a tuple');
  return emitChecks(ast.checks, { type: 'array', items: emitAst(item) }, true);
}

function emitChecks(
  checks: readonly CheckAst[] | undefined,
  schema: JsonSchema,
  arrayLength = false,
): JsonSchema {
  for (const check of checks ?? []) applyCheck(check, schema, arrayLength);
  return schema;
}

function applyCheck(check: CheckAst, schema: JsonSchema, arrayLength: boolean): void {
  const annotations = (check as { annotations?: Record<string, unknown> }).annotations;
  const representation = annotations?.representation as
    | { id?: string; payload?: Record<string, unknown> | null }
    | undefined;
  const id = representation?.id;
  const payload = representation?.payload;
  switch (id) {
    case 'effect/schema/isInt':
      schema.type = 'integer';
      return;
    case 'effect/schema/isMinLength':
      schema[arrayLength ? 'minItems' : 'minLength'] = payload?.minLength;
      return;
    case 'effect/schema/isMaxLength':
      schema[arrayLength ? 'maxItems' : 'maxLength'] = payload?.maxLength;
      return;
    case 'effect/schema/isPattern':
      schema.pattern = payload?.source;
      return;
    case 'effect/schema/isGreaterThan':
      schema.exclusiveMinimum = payload?.exclusiveMinimum;
      return;
    case 'effect/schema/isGreaterThanOrEqualTo':
      schema.minimum = payload?.minimum;
      return;
    case 'effect/schema/isLessThan':
      schema.exclusiveMaximum = payload?.exclusiveMaximum;
      return;
    case 'effect/schema/isLessThanOrEqualTo':
      schema.maximum = payload?.maximum;
      return;
    default:
      return;
  }
}

function unsupported(construct: string): Error {
  return new Error(`schemaToJsonSchema: ${construct} is not supported`);
}
