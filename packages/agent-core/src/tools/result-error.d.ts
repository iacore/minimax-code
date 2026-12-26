import type { ToolResult } from './types.js';

export declare const TOOL_REJECTION_REASONS: readonly ['validation', 'business', 'safety_block'];
export type ToolRejectionReason = (typeof TOOL_REJECTION_REASONS)[number];

export declare function markToolRejection<T extends object>(carrier: T, reason: ToolRejectionReason): T;

export declare function readToolRejectionReason(carrier: unknown): ToolRejectionReason | undefined;

export declare function toolResultIsError(result: Pick<ToolResult, 'isError' | 'details'>): boolean;
