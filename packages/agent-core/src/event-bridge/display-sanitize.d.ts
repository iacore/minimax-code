import type { RuntimeToolCall } from '../protocol/runtime-event.js';

export declare function INLINE_BINARY_INLINE_THRESHOLD(): number;
export declare function isInlineBinaryContentBlock(block: unknown): boolean;
export declare function isLikelyBase64(input: string): boolean;
export declare function stripInlineBinaryFromContent(content: unknown): unknown;
export declare function sanitizeToolResultForDisplay(raw: unknown): unknown;
export declare function sanitizeToolCallForDisplay(tc: RuntimeToolCall): RuntimeToolCall;
export declare function sanitizeWireToolCallResultData(raw: string): string;
