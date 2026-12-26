export declare const OPENROUTER_ATTRIBUTION_HEADERS: {
  readonly 'HTTP-Referer': 'https://agent.minimax.io/';
  readonly 'X-OpenRouter-Title': 'MiniMax Code';
  readonly 'X-OpenRouter-Categories': 'cli-agent';
};
export declare function isOpenRouterApiUrl(value: string | undefined): boolean;
export declare function withOpenRouterAttributionHeaders(baseUrl: string | undefined, headers?: Readonly<Record<string, string>>): Record<string, string> | undefined;
