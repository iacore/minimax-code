import type { Static, TSchema } from '@sinclair/typebox';

import type {
  RuntimeTool,
  RuntimeToolSource,
  ToolDefinition,
  ToolExecutionContext,
  ToolImpl,
} from './types.js';

export type RuntimeToolDeclaration<
  S extends TSchema,
  TCtx extends ToolExecutionContext = ToolExecutionContext,
> = ToolDefinition<S> & {
  source?: RuntimeToolSource;
  execute: ToolImpl<S, TCtx>['execute'];
};

export declare function defineRuntimeTool<
  S extends TSchema,
  TCtx extends ToolExecutionContext = ToolExecutionContext,
>(tool: RuntimeToolDeclaration<S, TCtx>): RuntimeTool<S, TCtx>;
