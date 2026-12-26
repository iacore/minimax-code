import type { TSchema } from '@sinclair/typebox';

import type { RuntimeTool, ToolDefinition, ToolExecutionContext, ToolImpl } from './types.js';

export declare function bindTool<S extends TSchema>(
  def: ToolDefinition<S>,
): <
  TCtx extends ToolExecutionContext,
  C extends new (...args: never[]) => ToolImpl<S, TCtx>,
>(
  target: C,
  _context: ClassDecoratorContext<C>,
) => C;

export declare function toRuntimeTool<
  S extends TSchema = TSchema,
  TCtx extends ToolExecutionContext = ToolExecutionContext,
>(instance: ToolImpl<S, TCtx>): RuntimeTool<S, TCtx>;
