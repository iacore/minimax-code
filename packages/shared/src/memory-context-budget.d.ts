/** 同一轮的记忆片段按调用顺序共享预算；完整块与片段均计入包装和分隔符。 */
export declare function createMemoryContextBudget(maxChars?: number): {
  take(content: string, render: (content: string) => string, keep?: 'head' | 'tail', cap?: number): string | undefined;
  include(block: string): boolean;
};
/** Prompt range 已由组装器标注，宿主据此为动态记忆扣除本轮静态占用。 */
export declare function memoryContextCharsUsed(ranges: unknown): number;
